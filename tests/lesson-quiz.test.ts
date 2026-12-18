/**
 * The lesson quiz, pure side: reading the questions out of saved lessons in
 * every stored shape, the round order (missed first, then shuffled), the
 * option shuffle, grading, and the "last quiz" note. Synthetic lessons only.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	buildRound,
	collectLessonQuestions,
	formatLastQuiz,
	gradeAnswer,
	needsReview,
	orderQuestions,
	parseQuizSize,
	presentQuestion,
	quizHref,
	scopeFromFields,
	scopeKey,
	standingOutcome,
	type LessonQuizQuestion,
	type QuizHistoryEntry,
} from "../src/core/lesson-quiz.ts";
import { seededRandom } from "../src/core/question-core.ts";
import { chatgptLesson, claudeCodeLesson, legacyLesson, practiceLesson } from "./lesson-quiz-fixtures.ts";

const collect = (lesson: { id: string; messages: unknown[] }) => collectLessonQuestions(lesson.id, lesson.messages);
const byQuestion = (list: LessonQuizQuestion[], start: string) => list.find((q) => q.question.startsWith(start));

describe("collecting questions: ChatGPT-shaped lesson", () => {
	const questions = collect(chatgptLesson());
	it("keeps the pre-test, the checks and the lettered question, in lesson order", () => {
		assert.deepEqual(
			questions.map((q) => q.question),
			["Which two are true of alpha?", "What does alpha do first?", "Where does alpha end?", "How many parts has alpha?", "Best next step for the alpha case?"],
		);
	});
	it("never takes warm-up probes, free recall, the teacher's own questions, skips or failed calls", () => {
		const text = questions.map((q) => q.question).join("|");
		for (const banned of ["Probe", "Explain alpha", "Which topic next", "Skipped one", "Broken"]) assert.ok(!text.includes(banned), banned);
	});
	it("carries the options, the right answers, the explanation and the role", () => {
		const pre = byQuestion(questions, "Which two")!;
		assert.equal(pre.type, "predict");
		assert.deepEqual(pre.options, ["Alpha one", "Alpha two", "Alpha three", "Alpha four"]);
		assert.deepEqual(pre.correct, [0, 2]);
		assert.equal(pre.multi, true);
		assert.match(pre.explanation, /made-up reasons/);
		const check = byQuestion(questions, "Where does")!;
		assert.equal(check.type, "check");
		assert.deepEqual(check.correct, [2]);
		assert.equal(check.context, "Pick one place.");
		assert.equal(check.multi, false);
	});
	it("records how the lesson itself went", () => {
		assert.equal(byQuestion(questions, "Which two")!.outcome, "right");
		assert.equal(byQuestion(questions, "Where does")!.outcome, "wrong");
		assert.equal(byQuestion(questions, "How many")!.outcome, "unknown");
	});
	it("recognises a lettered single best answer", () => {
		assert.equal(byQuestion(questions, "Best next")!.lettered, true);
		assert.equal(byQuestion(questions, "What does")!.lettered, false);
	});
	it("gives every question a distinct, stable id", () => {
		assert.equal(new Set(questions.map((q) => q.id)).size, questions.length);
		assert.deepEqual(collect(chatgptLesson()).map((q) => q.id), questions.map((q) => q.id));
		assert.ok(questions.every((q) => q.id.startsWith("chat_gpt1:")));
	});
});

describe("collecting questions: Claude-CLI-shaped lesson", () => {
	const questions = collect(claudeCodeLesson());
	it("reads the same fields from the other provider's records", () => {
		assert.ok(questions.length >= 3);
		const pre = byQuestion(questions, "Which are parts of beta")!;
		assert.equal(pre.type, "predict");
		assert.deepEqual(pre.correct, [1, 2]);
		assert.equal(pre.outcome, "wrong"); // picked only one of the two
	});
	it("keeps a question asked twice once, with the newest answer", () => {
		const same = questions.filter((q) => q.question === "Beta is mostly what?");
		assert.equal(same.length, 1);
		assert.equal(same[0]!.outcome, "right");
		assert.deepEqual(same[0]!.options, ["Dry", "Wet"]);
	});
});

describe("collecting questions: an older record", () => {
	const questions = collect(legacyLesson());
	it("takes checks asked after the warm-up ended, with no tool, role or verdict stored", () => {
		assert.deepEqual(questions.map((q) => q.question), ["Gamma check one?", "Gamma check two?"]);
		assert.ok(questions.every((q) => q.type === "check"));
	});
	it("works out the verdict itself and reads string indices", () => {
		assert.equal(byQuestion(questions, "Gamma check one")!.outcome, "wrong");
		assert.deepEqual(byQuestion(questions, "Gamma check one")!.correct, [1]);
		assert.equal(byQuestion(questions, "Gamma check two")!.outcome, "right");
	});
	it("leaves out a warm-up quiz that was asked before the warm-up ended", () => {
		assert.ok(!questions.some((q) => q.question.startsWith("Warm-up")));
	});
});

describe("collecting questions: damaged input", () => {
	it("returns nothing, and never throws, for anything that is not a message list", () => {
		for (const bad of [null, undefined, "x", 3, {}, [null, 1, "x", { role: "toolResult" }, { role: "toolResult", details: 5 }]]) {
			assert.deepEqual(collectLessonQuestions("c", bad), []);
		}
	});
	it("skips an answer whose options or explanation are missing or whose right answer is out of range", () => {
		const base = { role: "toolResult", toolName: "quiz", toolCallId: "t1", isError: false };
		const good = { kind: "quiz", tool: "quiz", questionType: "check", questionText: "Q?", options: [{ index: 1, label: "A" }, { index: 2, label: "B" }], dontKnow: false, answers: [], answeredAt: "2026-12-01T00:00:00Z", correctIndices: [1], explanation: "E" };
		assert.equal(collectLessonQuestions("c", [{ ...base, details: good }]).length, 1);
		for (const broken of [
			{ ...good, explanation: "" },
			{ ...good, options: [{ index: 1, label: "A" }] },
			{ ...good, correctIndices: [] },
			{ ...good, correctIndices: [7] },
			{ ...good, questionText: " " },
			{ ...good, options: [{ index: 1, label: "A" }, { index: 2, label: "" }] },
		]) {
			assert.equal(collectLessonQuestions("c", [{ ...base, details: broken }]).length, 0);
		}
	});
	it("gives a reused call id a distinct question id", () => {
		const row = (q: string) => ({ role: "toolResult", toolName: "quiz", toolCallId: "same", isError: false, details: { kind: "quiz", tool: "quiz", questionType: "check", questionText: q, options: [{ index: 1, label: "A" }, { index: 2, label: "B" }], dontKnow: false, answers: [], answeredAt: "", correctIndices: [1], explanation: "E" } });
		const got = collectLessonQuestions("c", [row("First?"), row("Second?")]);
		assert.equal(got.length, 2);
		assert.notEqual(got[0]!.id, got[1]!.id);
	});
});

describe("the order of a round", () => {
	const make = (id: string, outcome: LessonQuizQuestion["outcome"], answeredAt = "2026-12-01T00:00:00.000Z") =>
		({ id, outcome, answeredAt }) as LessonQuizQuestion;
	const qs = [make("r1", "right"), make("w1", "wrong"), make("r2", "right"), make("u1", "unknown"), make("r3", "right"), make("w2", "wrong")];
	it("puts questions missed or skipped in the lesson first, then the rest", () => {
		const order = orderQuestions(qs, {}, seededRandom("a")).map((q) => q.id);
		assert.deepEqual([...order.slice(0, 3)].sort(), ["u1", "w1", "w2"]);
		assert.deepEqual([...order.slice(3)].sort(), ["r1", "r2", "r3"]);
	});
	it("counts a miss in an earlier quiz round, and lets a later right answer clear a lesson miss", () => {
		const history: Record<string, QuizHistoryEntry> = {
			r2: { outcome: "wrong", at: "2026-12-05T00:00:00.000Z" }, // missed in a quiz after the lesson
			w1: { outcome: "right", at: "2026-12-05T00:00:00.000Z" }, // fixed in a quiz after the lesson
			r1: { outcome: "unknown", at: "2026-11-01T00:00:00.000Z" }, // older than the lesson answer: the lesson wins
		};
		assert.equal(needsReview(qs[2]!, history.r2), true);
		assert.equal(needsReview(qs[1]!, history.w1), false);
		assert.equal(standingOutcome(qs[0]!, history.r1), "right");
		const first = orderQuestions(qs, history, seededRandom("b")).slice(0, 3).map((q) => q.id).sort();
		assert.deepEqual(first, ["r2", "u1", "w2"]);
	});
	it("shuffles each group, and the same seed gives the same order", () => {
		const a = orderQuestions(qs, {}, seededRandom("x")).map((q) => q.id);
		const b = orderQuestions(qs, {}, seededRandom("x")).map((q) => q.id);
		assert.deepEqual(a, b);
		const orders = new Set(Array.from({ length: 30 }, (_, i) => orderQuestions(qs, {}, seededRandom(`s${i}`)).map((q) => q.id).join(",")));
		assert.ok(orders.size > 5, "different seeds give different orders");
	});
	it("does not change the list it was given", () => {
		const copy = qs.map((q) => q.id);
		orderQuestions(qs, {}, seededRandom("z"));
		assert.deepEqual(qs.map((q) => q.id), copy);
	});
});

describe("building a round", () => {
	const lesson = collect(chatgptLesson()).concat(collect(claudeCodeLesson()));
	const titles = { chat_gpt1: "Alpha lesson", chat_cc1: "Beta lesson" };
	it("cuts to the size picked, keeping the missed ones first", () => {
		const many: LessonQuizQuestion[] = Array.from({ length: 25 }, (_, i) => ({
			id: `c:${i}`, chatId: "chat_gpt1", question: `Q${i}?`, type: "check", options: ["a", "b"], correct: [0], multi: false, lettered: false,
			explanation: "e", outcome: i < 6 ? "wrong" : "right", answeredAt: "2026-12-01T00:00:00.000Z",
		}));
		const ten = buildRound(many, {}, 10, titles, seededRandom("k"));
		assert.equal(ten.length, 10);
		assert.equal(ten.slice(0, 6).filter((q) => q.review).length, 6, "the six missed come first");
		assert.ok(ten.slice(6).every((q) => !q.review));
		assert.equal(buildRound(many, {}, 20, titles, seededRandom("k")).length, 20);
		assert.equal(buildRound(many, {}, "all", titles, seededRandom("k")).length, 25);
		assert.equal(buildRound(lesson, {}, 10, titles, seededRandom("k")).length, lesson.length, "a short list is not padded");
		const four = buildRound(many.slice(0, 6), {}, 10, titles, seededRandom("k"));
		assert.equal(four.length, 6);
	});
	it("names the lesson each question came from", () => {
		const round = buildRound(lesson, {}, "all", titles, seededRandom("k"));
		assert.ok(round.every((q) => q.chatTitle === titles[q.chatId as keyof typeof titles]));
	});
	it("shuffles the options and keeps the right answers pointing at the right options", () => {
		const q = byQuestion(lesson, "Which two")!;
		const seen = new Set<string>();
		for (let i = 0; i < 40; i++) {
			const shown = presentQuestion(q, "T", false, seededRandom(`o${i}`));
			assert.deepEqual([...shown.options].sort(), [...q.options].sort());
			assert.deepEqual(shown.correct.map((c) => shown.options[c]).sort(), q.correct.map((c) => q.options[c]).sort());
			seen.add(shown.options.join("|"));
		}
		assert.ok(seen.size > 4, "the order varies between rounds");
	});
	it("leaves a lettered question in its order", () => {
		const q = byQuestion(lesson, "Best next")!;
		for (let i = 0; i < 10; i++) {
			const shown = presentQuestion(q, "T", false, seededRandom(`l${i}`));
			assert.deepEqual(shown.options, q.options);
			assert.deepEqual(shown.correct, q.correct);
		}
	});
	it("parses sizes, defaulting to all", () => {
		assert.equal(parseQuizSize(10), 10);
		assert.equal(parseQuizSize(20), 20);
		assert.equal(parseQuizSize("all"), "all");
		for (const odd of [5, "10", null, undefined, "x"]) assert.equal(parseQuizSize(odd), "all");
	});
});

describe("grading", () => {
	const q = { correct: [0, 2] };
	it("needs exactly the right set on a multi-answer question", () => {
		assert.deepEqual(gradeAnswer(q, [0, 2]), { outcome: "right", correct: true });
		assert.deepEqual(gradeAnswer(q, [2, 0]), { outcome: "right", correct: true });
		assert.equal(gradeAnswer(q, [0]).outcome, "wrong");
		assert.equal(gradeAnswer(q, [0, 1, 2]).outcome, "wrong");
		assert.equal(gradeAnswer(q, [1]).outcome, "wrong");
	});
	it("treats I don't know, and no pick at all, as unknown", () => {
		assert.equal(gradeAnswer(q, null).outcome, "unknown");
		assert.equal(gradeAnswer(q, []).outcome, "unknown");
	});
});

describe("scopes and links", () => {
	it("takes exactly one of chat, subject or topic", () => {
		assert.deepEqual(scopeFromFields({ chat: "c1" }), { chat: "c1" });
		assert.deepEqual(scopeFromFields({ topic: "t1" }), { topic: "t1" });
		assert.equal(scopeFromFields({}), null);
		assert.equal(scopeFromFields({ chat: "a", topic: "b" }), null);
		assert.equal(scopeFromFields({ chat: "" }), null);
		assert.equal(scopeFromFields({ chat: 3 }), null);
	});
	it("round-trips through the link", () => {
		assert.equal(scopeKey({ subject: "s9" }), "subject:s9");
		assert.equal(quizHref({ chat: "chat_a b" }), "/quiz?chat=chat_a%20b");
		assert.equal(quizHref({ topic: "top_1" }), "/quiz?topic=top_1");
	});
});

describe("the last quiz note", () => {
	const now = new Date(2026, 11, 19, 15, 0, 0);
	const at = (daysAgo: number) => new Date(2026, 11, 19 - daysAgo, 8, 0, 0).toISOString();
	it("says it plainly, with the number of days", () => {
		assert.equal(formatLastQuiz({ right: 14, total: 20, at: at(3) }, now), "last quiz 14/20 - 3 days ago");
		assert.equal(formatLastQuiz({ right: 2, total: 5, at: at(1) }, now), "last quiz 2/5 - yesterday");
		assert.equal(formatLastQuiz({ right: 5, total: 5, at: at(0) }, now), "last quiz 5/5 - today");
	});
	it("does not fail on a time it cannot read", () => {
		assert.equal(formatLastQuiz({ right: 1, total: 2, at: "garbage" }, now), "last quiz 1/2 - today");
	});
});

describe("practice sessions", () => {
	it("still parse (the folder code is what leaves them out)", () => {
		assert.equal(collect(practiceLesson()).length, 1);
	});
});
