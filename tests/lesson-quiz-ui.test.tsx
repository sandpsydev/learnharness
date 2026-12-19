/**
 * The lesson quiz screens: set-up, one question (options hidden until asked
 * for, single and multi-answer, verdict and explanation), the end screen, the
 * whole screen against a pretend server, and the entry points on lesson rows
 * and folder headers. Made-up questions only. The real browser click-through
 * is a separate check (see the PR).
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { QuizEndView, QuizQuestionView, QuizScreen, QuizSetupView, type QuizAnswerState } from "../components/lesson-quiz.tsx";
import { GroupedSessions } from "../components/chat-folders.tsx";
import { PhoneSessionRow } from "../components/phone-home.tsx";
import { SessionRow } from "../components/sidebar.tsx";
import { gradeAnswer, type ChatListItem, type QuizOverview, type RoundQuestion } from "../src/core/index.ts";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
	// next/link reads `self` (its prefetch scheduling) when it mounts.
	self: dom.window,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const markup = (node: React.ReactNode) => parseHTML(`<html><body>${renderToStaticMarkup(node)}</body></html>`).document;
const q = (over: Partial<RoundQuestion> = {}): RoundQuestion => ({
	id: "c1:q1", chatId: "c1", chatTitle: "Alpha lesson", question: "What does alpha do first?", type: "check",
	options: ["Opens", "Closes", "Waits"], correct: [1], multi: false, lettered: false, explanation: "It closes first.",
	lessonOutcome: "right", review: false, ...over,
});

let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});
afterEach(async () => {
	await act(async () => root.unmount());
	host.remove();
});
const click = async (testid: string, nth = 0) =>
	act(async () => { host.querySelectorAll<HTMLElement>(`[data-testid="${testid}"]`)[nth]!.click(); });
const has = (testid: string) => host.querySelector(`[data-testid="${testid}"]`) !== null;
const count = (testid: string) => host.querySelectorAll(`[data-testid="${testid}"]`).length;

describe("set-up", () => {
	const overview: QuizOverview = { label: "Alpha lesson", lessons: 1, questions: 12, toReview: 3, lastQuiz: { right: 14, total: 20, at: new Date(Date.now() - 3 * 86_400_000).toISOString() } };
	it("offers 10, 20 and all, says what comes first, and shows the last quiz as plain information", () => {
		const d = markup(<QuizSetupView overview={overview} onStart={() => {}} />);
		assert.deepEqual(["10", "20", "all"].map((s) => d.querySelector(`[data-testid="quiz-size-${s}"]`)!.textContent!.trim()), ["10", "20", "All (12)"]);
		assert.match(d.querySelector('[data-testid="quiz-review-note"]')!.textContent!, /3 missed or skipped last time come first/);
		assert.match(d.querySelector('[data-testid="quiz-last"]')!.textContent!, /^last quiz 14\/20 - 3 days ago$/);
		const text = d.body.textContent!.toLowerCase();
		for (const banned of ["due", "streak", "reminder", "notification", "schedule"]) assert.ok(!text.includes(banned), banned);
	});
	it("says so when there is nothing to ask, and offers no start button", () => {
		const d = markup(<QuizSetupView overview={{ label: "Empty", lessons: 2, questions: 0, toReview: 0 }} onStart={() => {}} />);
		assert.match(d.body.textContent!, /no answered check or pre-test questions yet/);
		assert.equal(d.querySelector('[data-testid="quiz-size-10"]'), null);
	});
	it("a size button starts the round at that size", async () => {
		const sizes: unknown[] = [];
		await act(async () => root.render(<QuizSetupView overview={overview} onStart={(s) => sizes.push(s)} />));
		await click("quiz-size-20");
		await click("quiz-size-all");
		assert.deepEqual(sizes, [20, "all"]);
	});
});

describe("one question", () => {
	function Harness({ question, onDone }: { question: RoundQuestion; onDone?: (a: QuizAnswerState) => void }) {
		const [answer, setAnswer] = React.useState<QuizAnswerState | null>(null);
		return (
			<QuizQuestionView
				question={question} index={2} total={10} answer={answer} last={false} onNext={() => {}}
				onAnswer={(picked) => { const a = { picked, grade: gradeAnswer(question, picked) }; setAnswer(a); onDone?.(a); }}
			/>
		);
	}
	it("hides the options until Show options, and shows the position and role", async () => {
		await act(async () => root.render(<Harness question={q()} />));
		assert.equal(count("quiz-option"), 0);
		assert.match(host.querySelector('[data-testid="quiz-progress"]')!.textContent!, /Question 3 of 10/);
		assert.ok(host.textContent!.includes("What does alpha do first?"));
		assert.ok(!host.textContent!.includes("Closes"), "no option text before the owner asks");
		await click("quiz-show-options");
		assert.equal(count("quiz-option"), 3);
		assert.equal(has("quiz-show-options"), false);
	});
	it("a single-answer question takes one pick and grades it, with the explanation", async () => {
		const got: QuizAnswerState[] = [];
		await act(async () => root.render(<Harness question={q()} onDone={(a) => got.push(a)} />));
		await click("quiz-show-options");
		assert.equal(host.querySelector<HTMLButtonElement>('[data-testid="quiz-submit"]')!.disabled, true, "nothing picked yet");
		await click("quiz-option", 0);
		await click("quiz-option", 2); // picking another replaces the first
		assert.deepEqual([...host.querySelectorAll('[data-testid="quiz-option"]')].map((o) => o.getAttribute("aria-checked")), ["false", "false", "true"]);
		await click("quiz-submit");
		assert.deepEqual(got[0]!.picked, [2]);
		assert.equal(got[0]!.grade.outcome, "wrong");
		const verdict = host.querySelector('[data-testid="quiz-verdict"]')!;
		assert.equal(verdict.getAttribute("data-outcome"), "wrong");
		assert.ok(host.querySelector('[data-testid="quiz-explanation"]')!.textContent!.includes("It closes first."));
		const states = [...host.querySelectorAll('[data-testid="quiz-option"]')].map((o) => o.getAttribute("data-state"));
		assert.deepEqual(states, ["plain", "missed", "wrong"], "the right one is marked, the wrong pick is marked");
		assert.ok([...host.querySelectorAll<HTMLButtonElement>('[data-testid="quiz-option"]')].every((o) => o.disabled), "no changing the answer after the reveal");
	});
	it("a right answer reads as right", async () => {
		await act(async () => root.render(<Harness question={q()} />));
		await click("quiz-show-options");
		await click("quiz-option", 1);
		await click("quiz-submit");
		assert.equal(host.querySelector('[data-testid="quiz-verdict"]')!.getAttribute("data-outcome"), "right");
		assert.equal(host.querySelectorAll('[data-testid="quiz-option"][data-state="right"]').length, 1);
	});
	it("a multi-answer question toggles picks and needs the whole right set", async () => {
		const multi = q({ multi: true, type: "predict", options: ["One", "Two", "Three", "Four"], correct: [0, 2] });
		const got: QuizAnswerState[] = [];
		await act(async () => root.render(<Harness question={multi} onDone={(a) => got.push(a)} />));
		assert.match(host.textContent!, /Pre-test · select all that apply/);
		await click("quiz-show-options");
		await click("quiz-option", 0);
		await click("quiz-option", 2);
		await click("quiz-option", 3);
		await click("quiz-option", 3); // toggled off again
		assert.deepEqual([...host.querySelectorAll('[data-testid="quiz-option"]')].map((o) => o.getAttribute("aria-checked")), ["true", "false", "true", "false"]);
		await click("quiz-submit");
		assert.equal(got[0]!.grade.outcome, "right");
	});
	it("one of two right answers is wrong", async () => {
		const multi = q({ multi: true, options: ["One", "Two", "Three"], correct: [0, 2] });
		const got: QuizAnswerState[] = [];
		await act(async () => root.render(<Harness question={multi} onDone={(a) => got.push(a)} />));
		await click("quiz-show-options");
		await click("quiz-option", 0);
		await click("quiz-submit");
		assert.equal(got[0]!.grade.outcome, "wrong");
		assert.deepEqual([...host.querySelectorAll('[data-testid="quiz-option"]')].map((o) => o.getAttribute("data-state")), ["right", "plain", "missed"]);
	});
	it("I don't know works before the options are shown, and then shows the answer", async () => {
		const got: QuizAnswerState[] = [];
		await act(async () => root.render(<Harness question={q()} onDone={(a) => got.push(a)} />));
		await click("quiz-dont-know");
		assert.equal(got[0]!.picked, null);
		assert.equal(got[0]!.grade.outcome, "unknown");
		assert.match(host.querySelector('[data-testid="quiz-verdict"]')!.textContent!, /did not know[\s\S]*The answer: Closes/);
		assert.equal(count("quiz-option"), 3, "the options appear with the verdict");
	});
	it("flags a question missed before, until it is answered", async () => {
		await act(async () => root.render(<Harness question={q({ review: true })} />));
		assert.ok(has("quiz-review-flag"));
		await click("quiz-dont-know");
		assert.equal(has("quiz-review-flag"), false);
	});
	it("a lettered question wears its letters", async () => {
		await act(async () => root.render(<Harness question={q({ lettered: true, options: ["Wait", "Treat", "Refer"], correct: [2] })} />));
		await click("quiz-show-options");
		assert.deepEqual([...host.querySelectorAll('[data-testid="quiz-option"]')].map((o) => o.textContent!.trim().slice(0, 1)), ["A", "B", "C"]);
	});
	it("the last question says See results", async () => {
		await act(async () => root.render(<QuizQuestionView question={q()} index={0} total={1} last answer={{ picked: [1], grade: gradeAnswer(q(), [1]) }} onAnswer={() => {}} onNext={() => {}} />));
		assert.equal(host.querySelector('[data-testid="quiz-next"]')!.textContent!.trim(), "See results");
	});
});

describe("the end screen", () => {
	const qs = [q({ id: "a" }), q({ id: "b", question: "Second made-up question?", explanation: "Second why." }), q({ id: "c", question: "Third made-up question?" })];
	const answers: Record<string, QuizAnswerState> = {
		a: { picked: [1], grade: gradeAnswer(qs[0]!, [1]) },
		b: { picked: [0], grade: gradeAnswer(qs[1]!, [0]) },
		c: { picked: null, grade: gradeAnswer(qs[2]!, null) },
	};
	it("gives the score, the missed questions with their explanations, and Redo missed", async () => {
		const redone: string[][] = [];
		await act(async () => root.render(<QuizEndView questions={qs} answers={answers} backHref="/" onAgain={() => {}} onRedo={(m) => redone.push(m.map((x) => x.id))} />));
		assert.equal(host.querySelector('[data-testid="quiz-score"]')!.textContent, "1/3");
		const missed = [...host.querySelectorAll('[data-testid="quiz-missed-item"]')];
		assert.equal(missed.length, 2);
		assert.ok(missed[0]!.textContent!.includes("Second why."));
		assert.ok(missed[0]!.textContent!.includes("You chose: Opens"));
		assert.ok(missed[1]!.textContent!.includes("You did not know this one."));
		assert.ok(missed[1]!.textContent!.includes("Right answer: Closes"));
		await click("quiz-redo");
		assert.deepEqual(redone, [["b", "c"]]);
	});
	it("offers no Redo when everything was right", async () => {
		const all = { a: answers.a! };
		await act(async () => root.render(<QuizEndView questions={[qs[0]!]} answers={all} backHref="/" onAgain={() => {}} onRedo={() => {}} />));
		assert.equal(host.querySelector('[data-testid="quiz-score"]')!.textContent, "1/1");
		assert.equal(has("quiz-redo"), false);
		assert.equal(has("quiz-missed"), false);
	});
});

describe("the whole screen against a pretend server", () => {
	const realFetch = globalThis.fetch;
	afterEach(() => { globalThis.fetch = realFetch; });
	const round = {
		roundId: "qr_test", available: 2,
		questions: [q({ id: "c1:a", question: "First made-up?", correct: [0], options: ["Right", "Wrong"] }), q({ id: "c1:b", question: "Second made-up?", correct: [1], options: ["No", "Yes"] })],
	};
	function pretendServer() {
		const calls: { url: string; method: string; body?: any }[] = [];
		globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
			const url = String(input);
			const call = { url, method: init?.method ?? "GET", ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) };
			calls.push(call);
			if (url.startsWith("/api/quiz?")) return Response.json({ label: "Alpha lesson", lessons: 1, questions: 2, toReview: 0 });
			if (url === "/api/quiz/rounds") return Response.json(call.body.questionIds ? { ...round, roundId: "qr_redo", questions: round.questions.filter((x) => call.body.questionIds.includes(x.id)) } : round);
			if (url === "/api/quiz/answers") return Response.json({ ok: true });
			throw new Error(`unexpected request ${url}`);
		}) as typeof fetch;
		return calls;
	}
	const settle = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };

	it("runs a round, remembers each answer, redoes the missed question, and only ever talks to the quiz routes", async () => {
		const calls = pretendServer();
		await act(async () => root.render(<QuizScreen scope={{ chat: "c1" }} />));
		await settle();
		assert.ok(has("quiz-setup"));
		await click("quiz-size-10");
		await settle();
		// Question 1: answer right.
		await click("quiz-show-options");
		await click("quiz-option", 0);
		await click("quiz-submit");
		await click("quiz-next");
		// Question 2: answer wrong (picks "No", right is "Yes").
		await click("quiz-show-options");
		await click("quiz-option", 0);
		await click("quiz-submit");
		await click("quiz-next");
		assert.equal(host.querySelector('[data-testid="quiz-score"]')!.textContent, "1/2");
		assert.equal(count("quiz-missed-item"), 1);
		await click("quiz-redo");
		await settle();
		assert.match(host.querySelector('[data-testid="quiz-progress"]')!.textContent!, /Question 1 of 1/);
		assert.ok(host.textContent!.includes("Second made-up?"));
		const answers = calls.filter((c) => c.url === "/api/quiz/answers").map((c) => c.body);
		assert.deepEqual(answers.map((a) => [a.questionId, a.outcome, a.roundId, a.redo ?? false]), [["c1:a", "right", "qr_test", false], ["c1:b", "wrong", "qr_test", false]]);
		assert.ok(answers.every((a) => a.chat === "c1" && a.chatId === "c1"));
		const rounds = calls.filter((c) => c.url === "/api/quiz/rounds");
		assert.deepEqual(rounds.map((r) => [r.body.size, r.body.questionIds ?? null]), [[10, null], ["all", ["c1:b"]]]);
		assert.ok(calls.every((c) => c.url.startsWith("/api/quiz")), "no other request, and certainly no model");
	});

	it("says so when the lesson is gone", async () => {
		globalThis.fetch = (async () => new Response("{}", { status: 404 })) as typeof fetch;
		await act(async () => root.render(<QuizScreen scope={{ chat: "gone" }} />));
		await settle();
		assert.ok(has("quiz-missing"));
	});

	it("says it could not start when the server fails, with a way to try again", async () => {
		globalThis.fetch = (async () => new Response("{}", { status: 500 })) as typeof fetch;
		await act(async () => root.render(<QuizScreen scope={{ topic: "t1" }} />));
		await settle();
		assert.match(host.querySelector('[role="alert"]')!.textContent!, /could not start/);
	});
});

describe("entry points", () => {
	const chat = (over: Partial<ChatListItem> = {}): ChatListItem => ({
		id: "c1", title: "Alpha lesson", kind: "teach", createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z",
		messageCount: 4, phase: "teach", pendingQuestion: false, pendingProblem: false, busy: false, compacting: false, ...over,
	});
	it("a lesson row on the desktop has a Quiz button, and shows the last quiz as a plain line", async () => {
		const opened: string[] = [];
		const d = markup(<SessionRow chat={chat({ lastQuiz: { right: 14, total: 20, at: new Date().toISOString() } })} active={false} onOpen={() => {}} onToggleDone={() => {}} onQuiz={() => opened.push("c1")} />);
		assert.ok(d.querySelector('[data-testid="row-quiz"]'));
		assert.match(d.querySelector('[data-testid="last-quiz"]')!.textContent!, /^last quiz 14\/20 - today$/);
		await act(async () => root.render(<SessionRow chat={chat()} active={false} onOpen={() => {}} onToggleDone={() => {}} onQuiz={() => opened.push("c1")} />));
		await click("row-quiz");
		assert.deepEqual(opened, ["c1"]);
		assert.equal(has("last-quiz"), false, "no note before any quiz");
	});
	it("a lesson row on the desktop and on the phone shows the recap line after the done tick, and nothing without one", () => {
		const note = { state: "waiting" as const, text: "Recap waiting for another one to finish" };
		const desktop = markup(<SessionRow chat={chat({ done: true, recapNote: note })} active={false} onOpen={() => {}} onToggleDone={() => {}} />);
		assert.equal(desktop.querySelector('[data-testid="recap-note"]')!.textContent, note.text);
		const phone = markup(<ul><PhoneSessionRow chat={chat({ done: true, recapNote: { state: "problem", text: "Recap not written: No model is set for writing recaps yet." } })} onToggleDone={() => {}} /></ul>);
		assert.equal(phone.querySelector('[data-testid="recap-note"]')!.getAttribute("data-state"), "problem");
		assert.equal(markup(<SessionRow chat={chat()} active={false} onOpen={() => {}} onToggleDone={() => {}} />).querySelector('[data-testid="recap-note"]'), null);
	});
	it("a plain row (no handler) has no Quiz button", () => {
		assert.equal(markup(<SessionRow chat={chat()} active={false} onOpen={() => {}} onToggleDone={() => {}} />).querySelector('[data-testid="row-quiz"]'), null);
	});
	it("a lesson row on the phone links to its quiz, and a practice row does not", () => {
		const teach = markup(<ul><PhoneSessionRow chat={chat({ lastQuiz: { right: 3, total: 5, at: new Date().toISOString() } })} onToggleDone={() => {}} /></ul>);
		assert.equal(teach.querySelector('[data-testid="row-quiz"]')!.getAttribute("href"), "/quiz?chat=c1");
		assert.match(teach.querySelector('[data-testid="last-quiz"]')!.textContent!, /last quiz 3\/5/);
		const practice = markup(<ul><PhoneSessionRow chat={chat({ kind: "practice" })} /></ul>);
		assert.equal(practice.querySelector('[data-testid="row-quiz"]'), null);
	});
	it("Subject and Topic folders with lessons have a Quiz button that names the folder", async () => {
		const tree = { subjects: [{ id: "s1", name: "One", topics: [{ id: "t1", name: "Alpha" }] }, { id: "s2", name: "Two", topics: [] }] };
		const chats = [chat({ id: "a", folder: { subjectId: "s1", topicId: "t1" } })];
		const scopes: unknown[] = [];
		await act(async () => root.render(
			<GroupedSessions chats={chats} tree={tree} renderRow={(c) => <div key={c.id} />} collapsed={new Set()} onToggleCollapsed={() => {}} onNewChat={() => {}} onQuiz={(s) => scopes.push(s)} />,
		));
		const buttons = [...host.querySelectorAll<HTMLElement>('[data-testid="folder-quiz"]')];
		assert.deepEqual(buttons.map((b) => b.getAttribute("aria-label")), ["Quiz One", "Quiz Alpha"], "the empty folder Two has nothing to quiz");
		await act(async () => buttons[0]!.click());
		await act(async () => buttons[1]!.click());
		assert.deepEqual(scopes, [{ subject: "s1" }, { topic: "t1" }]);
	});
});
