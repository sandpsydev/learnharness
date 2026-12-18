/**
 * Lesson quiz (medical fork, owner request 2026-12-19): a quiz the owner can
 * open whenever they like, made from the questions a lesson already stored.
 * No schedule, no model call: everything here is pure and works on the saved
 * records, so a round is instant and costs nothing.
 *
 * What counts as a quiz question: an ANSWERED teach-phase check or pre-test
 * (the `quiz` tool's answer record, QuestionAnswerData, in a toolResult's
 * `details`). Not counted: warm-up probes (the `probe` tool, or a `quiz`
 * answered before the probe concluded), free-recall questions (no options),
 * the teacher's own `ask_user_question`, skipped questions and failed calls.
 *
 * Old records: the collector reads the same fields the lesson's own answered
 * card reads (answerForPresentation), and every optional field is tolerated
 * missing (`tool`, `questionType`, `correct`, option values). Nothing in
 * here writes to a lesson.
 */

import { answerForPresentation } from "./answer-presentation.ts";
import {
	isCorrect,
	isLetteredChoice,
	normalizeOptions,
	normalizeQuizType,
	type QuestionAnswerData,
	type QuizQuestionType,
} from "./question-core.ts";
import { parseQuizInput } from "./tool-parts.ts";

// ─── Types ───────────────────────────────────────────────────────────────────

/** How one answer went. "unknown" is the "I don't know" button. */
export type QuizOutcome = "right" | "wrong" | "unknown";

/** One question as the lesson stored it. */
export interface LessonQuizQuestion {
	/** Stable across reads: the chat id plus the tool call id (with a counter
	 *  when a record reuses a call id). Never changes while the lesson is kept. */
	id: string;
	chatId: string;
	question: string;
	/** The extra context line the teacher attached to the question, if any. */
	context?: string;
	/** The question's role in the lesson: before the teaching or after it. */
	type: QuizQuestionType;
	/** Option labels in the stored order. */
	options: string[];
	/** The right options, 0-based into `options`. */
	correct: number[];
	/** More than one option is right ("select all that apply"). */
	multi: boolean;
	/** A lettered A to E single-best-answer: keeps its order and shows letters. */
	lettered: boolean;
	explanation: string;
	/** How the owner did in the lesson itself. */
	outcome: QuizOutcome;
	/** When they answered in the lesson (ISO). */
	answeredAt: string;
}

/** What an earlier quiz round remembers about one question. */
export interface QuizHistoryEntry {
	outcome: QuizOutcome;
	/** ISO time of that answer. */
	at: string;
}

/** A question as a round shows it: options already in display order. */
export interface RoundQuestion {
	id: string;
	chatId: string;
	chatTitle: string;
	question: string;
	context?: string;
	type: QuizQuestionType;
	/** Option labels in the order shown. */
	options: string[];
	/** The right options, 0-based into this round's `options`. */
	correct: number[];
	multi: boolean;
	lettered: boolean;
	explanation: string;
	/** How the lesson itself went, for the "you missed this before" hint. */
	lessonOutcome: QuizOutcome;
	/** True when this question was missed or skipped last time (it came first for that). */
	review: boolean;
}

/** The round sizes the owner can pick. */
export const QUIZ_SIZES = [10, 20, "all"] as const;
export type QuizSize = (typeof QUIZ_SIZES)[number];

export function parseQuizSize(raw: unknown): QuizSize {
	return raw === 10 || raw === 20 ? raw : "all";
}

// ─── Reading a lesson ────────────────────────────────────────────────────────

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** Calls by id, from every assistant message: the question's own arguments
 *  (the teacher's wording, the option values, multiSelect) ride the call. */
function callsById(messages: readonly unknown[]): Map<string, unknown> {
	const calls = new Map<string, unknown>();
	for (const message of messages) {
		if (!isObject(message) || message.role !== "assistant" || !Array.isArray(message.content)) continue;
		for (const block of message.content) {
			if (isObject(block) && block.type === "toolCall" && typeof block.id === "string") calls.set(block.id, block.arguments);
		}
	}
	return calls;
}

function outcomeOf(answer: QuestionAnswerData, correct: readonly number[]): QuizOutcome {
	if (answer.dontKnow === true) return "unknown";
	if (typeof answer.correct === "boolean") return answer.correct ? "right" : "wrong";
	const picked = Array.isArray(answer.answers) ? answer.answers.map((a) => a.index) : [];
	return isCorrect(picked, correct.map((i) => i + 1)) ? "right" : "wrong";
}

const sameQuestion = (a: LessonQuizQuestion): string =>
	`${a.question.toLowerCase().replace(/\s+/g, " ")}\u0000${[...a.options].map((o) => o.toLowerCase().replace(/\s+/g, " ")).sort().join("\u0001")}`;

/**
 * Every quiz question in one lesson, oldest first. A question asked twice
 * (same wording and options) appears once, with the newest answer.
 * `messages` is the chat record's message list; anything unreadable is
 * skipped, never thrown.
 */
export function collectLessonQuestions(chatId: string, messages: unknown): LessonQuizQuestion[] {
	if (!Array.isArray(messages)) return [];
	const calls = callsById(messages);
	const usedIds = new Map<string, number>();
	const found: LessonQuizQuestion[] = [];
	let probeConcluded = false;

	for (const message of messages) {
		if (!isObject(message) || message.role !== "toolResult") continue;
		if (message.toolName === "probe_done" && message.isError !== true) probeConcluded = true;
		if (message.isError === true || !isObject(message.details)) continue;
		const details = message.details as unknown as QuestionAnswerData;
		if (details.kind !== "quiz" || details.dismissed === true) continue;
		// Warm-up probes: the probe tool by name (new records), or by its own stamp.
		if (message.toolName === "probe" || details.tool === "probe") continue;
		if (message.toolName !== "quiz" && details.tool !== "quiz") continue;

		const args = typeof message.toolCallId === "string" ? calls.get(message.toolCallId) : undefined;
		const type = normalizeQuizType(details.questionType) ?? normalizeQuizType(isObject(args) ? args.type : undefined);
		const tagged = isObject(args) && typeof args.nodeId === "string" && args.nodeId !== "";
		// A teach question carries its role, or a plan node, or came after the
		// probe concluded. Older records with none of the three are warm-ups.
		if (!type && !tagged && !probeConcluded) continue;

		let shown: QuestionAnswerData = details;
		try {
			shown = answerForPresentation(details, args);
		} catch {
			/* keep the stored snapshot */
		}
		const question = text(shown.questionText);
		const explanation = text(shown.explanation);
		const saved = Array.isArray(shown.options) ? shown.options : [];
		const options = saved.map((o) => text(o?.label));
		// The saved index of each option, so the stored correct indices map to positions.
		const positions = saved.map((o) => (typeof o?.index === "number" ? o.index : NaN));
		if (question === "" || explanation === "" || options.length < 2 || options.some((o) => o === "")) continue;
		const correctSaved = Array.isArray(shown.correctIndices) ? shown.correctIndices.map((i) => (typeof i === "string" ? Number(i) : i)) : [];
		const correctAt = correctSaved.map((i) => positions.indexOf(i));
		if (correctAt.length === 0 || correctAt.some((p) => p < 0)) continue;
		const correct = [...new Set(correctAt)].sort((a, b) => a - b);

		const parsed = parseQuizInput(args);
		const multi = parsed?.multiSelect === true || correct.length > 1;
		let lettered = false;
		if (parsed && !multi) {
			try {
				const original = normalizeOptions(parsed.options);
				lettered = isLetteredChoice(original, multi) && original.length === options.length && original.every((o, i) => o.label === options[i]);
			} catch {
				lettered = false;
			}
		}
		const base = `${chatId}:${typeof message.toolCallId === "string" ? message.toolCallId : `m${found.length}`}`;
		const seen = usedIds.get(base) ?? 0;
		usedIds.set(base, seen + 1);

		found.push({
			id: seen === 0 ? base : `${base}#${seen}`,
			chatId,
			question,
			...(parsed?.details && text(parsed.details) !== "" ? { context: text(parsed.details) } : {}),
			type: type ?? "check",
			options,
			correct,
			multi,
			lettered,
			explanation,
			outcome: outcomeOf(shown, correct),
			answeredAt: typeof shown.answeredAt === "string" ? shown.answeredAt : "",
		});
	}

	// The same question asked twice: keep the newest answer, at its newest position.
	const newest = new Map<string, number>();
	found.forEach((q, i) => newest.set(sameQuestion(q), i));
	return found.filter((q, i) => newest.get(sameQuestion(q)) === i);
}

// ─── Ordering a round ────────────────────────────────────────────────────────

/** How the question stands now: the newest of the lesson answer and any
 *  earlier quiz round. An answer with no time loses to one with a time. */
export function standingOutcome(q: Pick<LessonQuizQuestion, "outcome" | "answeredAt">, history?: QuizHistoryEntry): QuizOutcome {
	if (!history) return q.outcome;
	return history.at >= q.answeredAt ? history.outcome : q.outcome;
}

/** Missed or "I don't know" the last time it was answered, in the lesson or a quiz. */
export function needsReview(q: Pick<LessonQuizQuestion, "outcome" | "answeredAt">, history?: QuizHistoryEntry): boolean {
	return standingOutcome(q, history) !== "right";
}

export function shuffled<T>(list: readonly T[], rand: () => number = Math.random): T[] {
	const out = [...list];
	for (let i = out.length - 1; i > 0; i--) {
		const j = Math.floor(rand() * (i + 1));
		[out[i], out[j]] = [out[j]!, out[i]!];
	}
	return out;
}

/** Missed questions first, then the rest, each group shuffled. */
export function orderQuestions<T extends Pick<LessonQuizQuestion, "id" | "outcome" | "answeredAt">>(
	questions: readonly T[],
	history: Readonly<Record<string, QuizHistoryEntry>>,
	rand: () => number = Math.random,
): T[] {
	const first: T[] = [];
	const rest: T[] = [];
	for (const q of questions) (needsReview(q, history[q.id]) ? first : rest).push(q);
	return [...shuffled(first, rand), ...shuffled(rest, rand)];
}

/** One question with its options shuffled (a lettered question keeps its order). */
export function presentQuestion(
	q: LessonQuizQuestion,
	chatTitle: string,
	review: boolean,
	rand: () => number = Math.random,
): RoundQuestion {
	const order = q.lettered ? q.options.map((_, i) => i) : shuffled(q.options.map((_, i) => i), rand);
	return {
		id: q.id,
		chatId: q.chatId,
		chatTitle,
		question: q.question,
		...(q.context ? { context: q.context } : {}),
		type: q.type,
		options: order.map((i) => q.options[i]!),
		correct: order.flatMap((from, to) => (q.correct.includes(from) ? [to] : [])),
		multi: q.multi,
		lettered: q.lettered,
		explanation: q.explanation,
		lessonOutcome: q.outcome,
		review,
	};
}

/**
 * The questions of one round: missed ones first, then the rest in shuffled
 * order, cut to the size the owner picked, options shuffled.
 */
export function buildRound(
	questions: readonly LessonQuizQuestion[],
	history: Readonly<Record<string, QuizHistoryEntry>>,
	size: QuizSize,
	titles: Readonly<Record<string, string>>,
	rand: () => number = Math.random,
): RoundQuestion[] {
	const ordered = orderQuestions(questions, history, rand);
	const picked = size === "all" ? ordered : ordered.slice(0, size);
	return picked.map((q) => presentQuestion(q, titles[q.chatId] ?? "", needsReview(q, history[q.id]), rand));
}

// ─── Grading (in the browser, no model) ──────────────────────────────────────

export interface QuizGrade {
	outcome: QuizOutcome;
	/** The picks were exactly the right set. */
	correct: boolean;
}

/** Grade one answer. `picked` are 0-based display indices; null = "I don't know". */
export function gradeAnswer(q: Pick<RoundQuestion, "correct">, picked: readonly number[] | null): QuizGrade {
	if (picked === null || picked.length === 0) return { outcome: "unknown", correct: false };
	const right = isCorrect([...picked].map((i) => i + 1), q.correct.map((i) => i + 1));
	return { outcome: right ? "right" : "wrong", correct: right };
}

// ─── The "last quiz" note ────────────────────────────────────────────────────

/** The most recent quiz that touched a lesson, as plain information. */
export interface LastQuiz {
	right: number;
	total: number;
	/** ISO time of the newest answer in that quiz. */
	at: string;
}

const DAY_MS = 86_400_000;

/** "last quiz 14/20 - 3 days ago" */
export function formatLastQuiz(last: LastQuiz, now: Date = new Date()): string {
	const then = new Date(last.at);
	const days = Number.isNaN(then.getTime()) ? 0 : Math.max(0, Math.floor((startOfDay(now) - startOfDay(then)) / DAY_MS));
	const when = days === 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
	return `last quiz ${last.right}/${last.total} - ${when}`;
}

const startOfDay = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

// ─── The API's shapes ────────────────────────────────────────────────────────

/** Which lessons a quiz draws on. */
export type QuizScope = { chat: string } | { subject: string } | { topic: string };

export function scopeKey(scope: QuizScope): string {
	return "chat" in scope ? `chat:${scope.chat}` : "subject" in scope ? `subject:${scope.subject}` : `topic:${scope.topic}`;
}

/** The link that opens the quiz for a lesson or a folder. */
export function quizHref(scope: QuizScope): string {
	const [kind, id] = scopeKey(scope).split(/:(.*)/s);
	return `/quiz?${kind}=${encodeURIComponent(id!)}`;
}

/** The scope a request names, from query or body fields (exactly one). */
export function scopeFromFields(fields: { chat?: unknown; subject?: unknown; topic?: unknown }): QuizScope | null {
	const given = (["chat", "subject", "topic"] as const).filter((k) => typeof fields[k] === "string" && (fields[k] as string) !== "");
	if (given.length !== 1) return null;
	const key = given[0]!;
	return { [key]: fields[key] as string } as QuizScope;
}

/** What the quiz screen shows before a round starts. */
export interface QuizOverview {
	/** A title for the screen: the lesson, or the folder. */
	label: string;
	lessons: number;
	/** Questions a round can draw on. */
	questions: number;
	/** How many of them come first (missed or skipped last time). */
	toReview: number;
	/** The last quiz over these lessons, when there was one. */
	lastQuiz?: LastQuiz;
}

export interface QuizRoundPayload {
	roundId: string;
	/** Everything the scope holds, however many the round shows. */
	available: number;
	questions: RoundQuestion[];
}

/** One answer reported back, so the next round knows what was missed. */
export interface QuizAnswerReport {
	roundId: string;
	questionId: string;
	chatId: string;
	outcome: QuizOutcome;
	/** This round is a "Redo missed". */
	redo?: boolean;
}

export const isQuizOutcome = (v: unknown): v is QuizOutcome => v === "right" || v === "wrong" || v === "unknown";
