/**
 * A quiz on an unreliable connection: the round survives a reload, answers that
 * could not be saved are kept and sent again, and a failed Redo keeps the results.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { QuizScreen } from "../components/lesson-quiz.tsx";
import type { RoundQuestion } from "../src/core/index.ts";

const dom = parseHTML("<html><body></body></html>");
function storage() {
	const map = new Map<string, string>();
	return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, String(v)), removeItem: (k: string) => void map.delete(k), clear: () => map.clear() };
}
const local = storage();
const session = storage();
Object.defineProperty(dom.window, "localStorage", { configurable: true, value: local });
Object.defineProperty(dom.window, "sessionStorage", { configurable: true, value: session });
Object.assign(globalThis, { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, self: dom.window, IS_REACT_ACT_ENVIRONMENT: true });

const q = (id: string, question: string, options: string[], correct: number[]): RoundQuestion => ({
	id, chatId: "c1", chatTitle: "Alpha", question, type: "check", options, correct, multi: false, lettered: false, explanation: "Because.", lessonOutcome: "right", review: false,
});
const questions = [q("c1:a", "First made-up?", ["Right", "Wrong"], [0]), q("c1:b", "Second made-up?", ["No", "Yes"], [1])];
let online: boolean;
let refuse: boolean;
let redoStatus: number;
let asked: string[];
let saved: string[];
const realFetch = globalThis.fetch;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });
let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
async function mount(scope: { chat: string } = { chat: "c1" }) {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => root.render(<QuizScreen scope={scope} />));
	await settle();
}
const unmount = async () => { await act(async () => root.unmount()); host.remove(); };
const at = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (id: string, nth = 0) => { await act(async () => host.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)[nth]!.click()); await settle(); };
const answer = async () => { await click("quiz-show-options"); await click("quiz-option", 0); await click("quiz-submit"); };

beforeEach(async () => {
	local.clear(); session.clear();
	online = true; refuse = false; redoStatus = 200; asked = []; saved = [];
	globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
		const url = String(input);
		asked.push(url);
		if (!online) throw new TypeError("Load failed");
		const body = init?.body ? JSON.parse(String(init.body)) : {};
		if (url.startsWith("/api/quiz?")) return Response.json({ label: "Alpha", lessons: 1, questions: 2, toReview: 0 });
		if (url === "/api/quiz/rounds") return body.questionIds
			? new Response(JSON.stringify({ roundId: "qr_redo", available: 1, questions: questions.filter((x) => body.questionIds.includes(x.id)) }), { status: redoStatus })
			: Response.json({ roundId: "qr_test", available: 2, questions });
		if (refuse) return Response.json({ error: "Bad answer" }, { status: 400 });
		saved.push(`${body.roundId} ${body.questionId} ${body.outcome}`);
		return Response.json({ ok: true });
	}) as typeof fetch;
	await mount();
	await click("quiz-size-10");
});
afterEach(async () => {
	await unmount();
	globalThis.fetch = realFetch;
});

describe("the round survives a reload", () => {
	it("comes back at the same question with the earlier answers, and counts them at the end", async () => {
		await answer();
		await click("quiz-next");
		await unmount();
		await mount();
		assert.match(at("quiz-progress")!.textContent!, /Question 2 of 2/);
		assert.ok(at("quiz-resumed"));
		await answer();
		await click("quiz-next");
		assert.equal(at("quiz-score")!.textContent, "1/2");
	});
	it("an answered question comes back answered, and the results come back too", async () => {
		await answer();
		await unmount();
		await mount();
		assert.ok(at("quiz-verdict"));
		assert.equal(at("quiz-option")!.hasAttribute("disabled"), true);
		await click("quiz-next");
		await answer();
		await click("quiz-next");
		await unmount();
		await mount();
		assert.equal(at("quiz-score")!.textContent, "1/2");
	});
	it("Start over drops the kept round, New round does too, and another lesson never sees it", async () => {
		await unmount();
		await mount({ chat: "c2" });
		assert.ok(at("quiz-setup"));
		await unmount();
		await mount();
		await click("quiz-start-over");
		assert.ok(at("quiz-setup"));
		await unmount();
		await mount();
		assert.ok(at("quiz-setup"), "the kept round is gone");
	});
	it("switching to another lesson's quiz on the same screen does not carry the round over", async () => {
		await act(async () => root.render(<QuizScreen scope={{ chat: "c2" }} />));
		await settle();
		assert.ok(at("quiz-setup"));
		assert.equal(session.getItem("lh:quiz:round:chat:c2"), null);
	});
	it("ignores a damaged kept round", async () => {
		await unmount();
		session.setItem("lh:quiz:round:chat:c1", '{"at":' + Date.now() + ',"stage":{"name":"round","position":9,"round":{"questions":[]}},"answers":{}}');
		await mount();
		assert.ok(at("quiz-setup"));
	});
});

describe("answers that could not be saved", () => {
	it("are kept, said on screen, and sent in order with the next answer", async () => {
		online = false;
		await answer();
		assert.match(at("quiz-unsaved")!.textContent!, /1 answer/);
		assert.deepEqual(saved, []);
		online = true;
		await click("quiz-next");
		await answer();
		assert.deepEqual(saved, ["qr_test c1:a right", "qr_test c1:b wrong"]);
		assert.equal(at("quiz-unsaved"), null);
	});
	it("are sent after a reload", async () => {
		online = false;
		await answer();
		await unmount();
		online = true;
		await mount();
		assert.deepEqual(saved, ["qr_test c1:a right"]);
		assert.equal(at("quiz-unsaved"), null);
	});
	it("an answer the app refuses is said, and does not hold up the others", async () => {
		refuse = true;
		await answer();
		assert.match(at("quiz-unsaved")!.textContent!, /1 answer could not be saved/);
		refuse = false;
		await click("quiz-next");
		await answer();
		assert.deepEqual(saved, ["qr_test c1:b wrong"]);
	});
});

describe("Redo missed that cannot start", () => {
	const toEnd = async () => { await answer(); await click("quiz-next"); await answer(); await click("quiz-next"); };
	it("keeps the results and the missed list, and works on the next try", async () => {
		await toEnd();
		online = false;
		await click("quiz-redo");
		assert.equal(at("quiz-score")!.textContent, "1/2");
		assert.ok(at("quiz-missed"));
		assert.match(at("quiz-redo-error")!.textContent!, /results are still here/);
		online = true;
		await click("quiz-redo");
		assert.match(at("quiz-progress")!.textContent!, /Question 1 of 1/);
	});
	it("says so when the lesson is gone, results kept", async () => {
		await toEnd();
		redoStatus = 404;
		await click("quiz-redo");
		assert.ok(at("quiz-missed"));
		assert.match(at("quiz-redo-error")!.textContent!, /no longer/);
	});
});
