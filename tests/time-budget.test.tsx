import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { DraftShell, startDraftSession } from "../components/new-session.tsx";
import { CaptureBox, QueueContents } from "../components/captures.tsx";
import type { useCaptures } from "../components/captures.tsx";
import { readOpeningPrompt } from "../components/opening-prompt.ts";
import {
	budgetSentence, readTimeBudget, saveTimeBudget, TimeBudgetPicker, TIME_BUDGET_CHOICES, TIME_BUDGET_KEY, withTimeBudget,
} from "../components/time-budget.tsx";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-time-budget-"));
process.env.LH_DATA_DIR = tmp;
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const { composeInstructions } = await import("../src/agent/teacher-agent.ts");

const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
beforeEach(() => {
	const data = new Map<string, string>();
	Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
		getItem: (key: string) => data.get(key) ?? null,
		setItem: (key: string, value: string) => { data.set(key, value); },
		removeItem: (key: string) => { data.delete(key); },
	} });
});
afterEach(() => {
	if (originalStorage) Object.defineProperty(globalThis, "sessionStorage", originalStorage);
	else Reflect.deleteProperty(globalThis, "sessionStorage");
});

const fakeStore = () => {
	const data = new Map<string, string>();
	return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
};
const documentFor = (node: React.ReactNode) => parseHTML(`<html><body>${renderToStaticMarkup(node)}</body></html>`).document;

describe("time budget choice", () => {
	it("offers 45, 60, 90, 120 minutes and no limit", () => {
		assert.deepEqual(TIME_BUDGET_CHOICES, [45, 60, 90, 120, null]);
	});

	it("starts at no limit and remembers the last choice, including no limit", () => {
		const store = fakeStore();
		assert.equal(readTimeBudget(store), null);
		saveTimeBudget(90, store);
		assert.equal(store.getItem(TIME_BUDGET_KEY), "90");
		assert.equal(readTimeBudget(store), 90);
		saveTimeBudget(null, store);
		assert.equal(readTimeBudget(store), null);
	});

	it("ignores anything it does not recognise and survives a missing or broken store", () => {
		const store = fakeStore();
		for (const junk of ["75", "abc", "-5", "0", ""]) {
			store.setItem(TIME_BUDGET_KEY, junk);
			assert.equal(readTimeBudget(store), null, junk);
		}
		assert.equal(readTimeBudget({ getItem: () => { throw new Error("blocked"); } }), null);
		assert.doesNotThrow(() => saveTimeBudget(60, { setItem: () => { throw new Error("full"); } }));
	});
});

describe("how the budget reaches the teacher", () => {
	it("is one plain sentence on its own last line; no limit adds nothing", () => {
		assert.equal(budgetSentence(90), "I have about 90 minutes for this lesson.");
		assert.equal(withTimeBudget("Approach to fever in a child", 45), "Approach to fever in a child\n\nI have about 45 minutes for this lesson.");
		assert.equal(withTimeBudget("Approach to fever in a child", null), "Approach to fever in a child");
		assert.equal(budgetSentence(null), "");
	});

	it("new lesson: the title stays the learner's words, the opening message carries the budget", async () => {
		const calls: unknown[] = [];
		const f = (async (_url: string, init?: RequestInit) => {
			calls.push(JSON.parse(String(init?.body)));
			return new Response(JSON.stringify({ id: "c_budget" }), { status: 200 });
		}) as typeof fetch;
		const target = await startDraftSession("Approach to fever in a child", f, undefined, undefined, undefined, undefined, undefined, 90);
		assert.equal(target, "/chat/c_budget");
		assert.deepEqual(calls, [{ title: "Approach to fever in a child" }], "the budget never reaches the server's create call or the title");
		assert.equal(readOpeningPrompt("c_budget"), "Approach to fever in a child\n\nI have about 90 minutes for this lesson.");
	});

	it("new lesson with no limit sends exactly what it did before", async () => {
		const f = (async () => new Response(JSON.stringify({ id: "c_none" }), { status: 200 })) as typeof fetch;
		await startDraftSession("Approach to fever in a child", f, undefined, undefined, undefined, undefined, undefined, null);
		assert.equal(readOpeningPrompt("c_none"), "Approach to fever in a child");
		await startDraftSession("Approach to fever in a child", f);
		assert.equal(readOpeningPrompt("c_none"), "Approach to fever in a child");
	});
});

describe("where the choice is shown", () => {
	it("is a radio group with the remembered choice selected", () => {
		const document = documentFor(<TimeBudgetPicker value={60} onChange={() => {}} />);
		const radios = [...document.querySelectorAll('[role="radio"]')];
		assert.deepEqual(radios.map((r) => r.textContent), ["45 min", "60 min", "90 min", "120 min", "No limit"]);
		assert.deepEqual(radios.map((r) => r.getAttribute("aria-checked")), ["false", "true", "false", "false", "false"]);
	});

	it("the new-lesson screen has it; practice and Explain my miss do not", () => {
		const shell = (mode: "teach" | "practice" | "miss", withHandler = true) => documentFor(
			<DraftShell busy={false} text="" onChange={() => {}} onSend={() => {}} mode={mode} budget={90} {...(withHandler ? { onBudgetChange: () => {} } : {})} />);
		assert.ok(shell("teach").querySelector('[data-testid="time-budget-90"][aria-checked="true"]'));
		assert.equal(shell("practice").querySelector('[data-testid="time-budget"]'), null);
		assert.equal(shell("miss").querySelector('[data-testid="time-budget"]'), null);
	});

	it("the capture box (Save & start now) and the Study queue (Start session) have it", () => {
		const noop = async () => {};
		const state = { captures: [], error: null, busyId: null, add: async () => null, markDone: noop, remove: noop, start: noop, refresh: noop, budget: 120, setBudget: () => {} } as unknown as ReturnType<typeof useCaptures>;
		assert.ok(documentFor(<CaptureBox state={state} />).querySelector('[data-testid="time-budget-120"][aria-checked="true"]'));
		const queued = { ...state, captures: [{ id: "cp_a_00000000", text: "Fever", status: "open" as const, createdAt: "", updatedAt: "" }] };
		assert.ok(documentFor(<QueueContents captures={queued.captures} actions={queued} />).querySelector('[data-testid="time-budget-120"][aria-checked="true"]'));
		assert.equal(documentFor(<QueueContents captures={[]} actions={queued} />).querySelector('[data-testid="time-budget"]'), null, "nothing to start, nothing to choose");
	});
});

describe("the planning guidance", () => {
	const teacher = composeInstructions("teacher");

	it("tells the teacher to honour the budget in the plan by postponing, never by teaching faster", () => {
		for (const text of [
			"When the learner has a time budget",
			"never the teaching",
			"Never by teaching shallower or faster",
			"To build holds only what this sitting will teach",
			"goes under Optional deeper",
			"Do the arithmetic",
			"15 to 20 minutes",
			"The rough time you state is for this sitting and sits inside the budget",
			"propose splitting it into sittings",
			"No budget, or \"no limit\"",
		]) assert.ok(teacher.includes(text), text);
	});

	it("adds no timer or hard stop to the teacher's tools", () => {
		assert.equal(/time_budget|timeBudget|minutes_left/.test(teacher), false);
	});
});
