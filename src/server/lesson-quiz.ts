import {
	buildRound,
	collectLessonQuestions,
	needsReview,
	scopeKey,
	type LastQuiz,
	type LessonQuizQuestion,
	type QuizAnswerReport,
	type QuizOverview,
	type QuizRoundPayload,
	type QuizScope,
	type QuizSize,
} from "../core/lesson-quiz.ts";
import { resolvePlacement } from "../core/chat-folders.ts";
import { stores } from "./stores.ts";

/**
 * Server side of the lesson quiz (core/lesson-quiz.ts says what it is).
 * Reads the saved lessons and the quiz file; calls no model, and never
 * writes a lesson.
 */

interface LessonInScope {
	id: string;
	title: string;
	questions: LessonQuizQuestion[];
}

/** The teaching lessons a scope covers, with their questions. Practice
 *  sessions are never part of a quiz (the owner keeps learning and past-paper
 *  practice apart). A scope naming something that is gone has no lessons. */
function lessonsOf(scope: QuizScope): { label: string; lessons: LessonInScope[] } | null {
	const tree = stores.chatFolderStore.snapshot();
	let label: string;
	let ids: string[];
	if ("chat" in scope) {
		label = "";
		ids = [scope.chat];
	} else if ("subject" in scope) {
		const subject = tree.subjects.find((s) => s.id === scope.subject);
		if (!subject) return null;
		label = subject.name;
		ids = Object.keys(tree.placements).filter((id) => resolvePlacement(tree.placements[id], tree)?.subjectId === subject.id);
	} else {
		const subject = tree.subjects.find((s) => s.topics.some((t) => t.id === scope.topic));
		const topic = subject?.topics.find((t) => t.id === scope.topic);
		if (!subject || !topic) return null;
		label = `${subject.name} › ${topic.name}`;
		ids = Object.keys(tree.placements).filter((id) => resolvePlacement(tree.placements[id], tree)?.topicId === topic.id);
	}
	const lessons: LessonInScope[] = [];
	for (const id of ids) {
		let record;
		try {
			record = stores.chatStore.getChat(id);
		} catch {
			record = null; // not a usable chat id
		}
		if (!record || (record.kind ?? "teach") === "practice") continue;
		lessons.push({ id, title: record.title, questions: collectLessonQuestions(id, record.messages) });
	}
	if ("chat" in scope) {
		if (lessons.length === 0) return null;
		label = lessons[0]!.title;
	}
	return { label, lessons };
}

/** Newest quiz over a set of lessons: the most recent one, by its newest answer. */
function newestOf(ids: readonly string[], last: Readonly<Record<string, LastQuiz>>): LastQuiz | undefined {
	let best: LastQuiz | undefined;
	for (const id of ids) {
		const q = last[id];
		if (q && (!best || q.at > best.at)) best = q;
	}
	return best;
}

/** What the quiz screen shows before a round: counts, no questions. */
export function quizOverview(scope: QuizScope): QuizOverview | null {
	const found = lessonsOf(scope);
	if (!found) return null;
	const history = stores.quizResultStore.history();
	const all = found.lessons.flatMap((l) => l.questions);
	const lastQuiz = newestOf(found.lessons.map((l) => l.id), stores.quizResultStore.lastQuizByChat());
	return {
		label: found.label,
		lessons: found.lessons.length,
		questions: all.length,
		toReview: all.filter((q) => needsReview(q, history[q.id])).length,
		...(lastQuiz ? { lastQuiz } : {}),
	};
}

let roundCounter = 0;
const newRoundId = () => `qr_${Date.now().toString(36)}_${(roundCounter++).toString(36)}_${crypto.randomUUID().slice(0, 8)}`;

/** Start a round: the first `size` questions, missed ones first. With `only`
 *  (a "Redo missed"), exactly those questions, still in review order. */
export function startQuizRound(
	scope: QuizScope,
	size: QuizSize,
	only?: readonly string[],
	rand?: () => number,
): QuizRoundPayload | null {
	const found = lessonsOf(scope);
	if (!found) return null;
	const titles: Record<string, string> = {};
	for (const l of found.lessons) titles[l.id] = l.title;
	let questions = found.lessons.flatMap((l) => l.questions);
	if (only) {
		const wanted = new Set(only);
		questions = questions.filter((q) => wanted.has(q.id));
	}
	return {
		roundId: newRoundId(),
		available: questions.length,
		questions: buildRound(questions, stores.quizResultStore.history(), only ? "all" : size, titles, rand),
	};
}

/** Remember one answer. */
export function recordQuizAnswer(scope: QuizScope, report: QuizAnswerReport): void {
	stores.quizResultStore.record({
		roundId: report.roundId,
		scope: scopeKey(scope),
		questionId: report.questionId,
		chatId: report.chatId,
		outcome: report.outcome,
		...(report.redo ? { redo: true } : {}),
	});
}

/** Attach each lesson's "last quiz" note. Reads the quiz file once. */
export function withLastQuiz<T extends { id: string }>(chats: readonly T[]): (T & { lastQuiz?: LastQuiz })[] {
	const last = stores.quizResultStore.lastQuizByChat();
	return chats.map((c) => (last[c.id] ? { ...c, lastQuiz: last[c.id]! } : c));
}
