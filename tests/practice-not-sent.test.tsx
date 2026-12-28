/** Practice thinking that did not go through returns to its box with the chosen option, and survives leaving the page. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
const kept = new Map<string, string>();
Object.assign(dom.window, {
	localStorage: {
		getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k),
		key: (i: number) => [...kept.keys()][i] ?? null, get length() { return kept.size; },
	},
});
Object.assign(globalThis, { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });
const { PracticeDock } = await import("../components/practice-dock.tsx");
const { giveBack, sendFrom, settleArrived } = await import("../components/unsent-text.ts");
const { saveDraft } = await import("../components/draft-storage.ts");

const input = { statement: "Why does the pain move?", options: { A: "Visceral", B: "Somatic", C: "Referred", D: "Colic", E: "None" } };
async function mount(id: string, onSubmit: (t: string) => void = () => {}) {
	const host = dom.document.body.appendChild(dom.document.createElement("div"));
	const root = createRoot(host as never);
	await act(async () => root.render(<PracticeDock problemCallId={id} input={input} expanded onExpand={() => {}} onSubmit={onSubmit} />));
	return {
		field: () => host.querySelector("[data-file-path-input]")!.textContent!,
		hint: () => host.querySelector('[data-testid="practice-hint"]')!.textContent!,
		button: () => host.querySelector('[data-testid="practice-send"]') as unknown as HTMLButtonElement,
		close: () => act(async () => root.unmount()),
	};
}

it("comes back as typed with the reason, and clears again if it had arrived after all", async () => {
	saveDraft("practice:p1", "the peritoneum is somatic");
	const sent: string[] = [];
	const dock = await mount("p1", (t) => sent.push(t));
	assert.equal(dock.field(), "the peritoneum is somatic", "restored on opening");
	await act(async () => dock.button().dispatchEvent(new dom.window.Event("click", { bubbles: true })));
	assert.deepEqual(sent, ["the peritoneum is somatic"]);
	assert.equal(dock.field(), "");
	assert.equal(kept.size, 0, "a submitted thought is no longer a draft");
	await act(async () => { await sendFrom("chat_x", "p1", sent[0]!, [], async () => false); });
	assert.equal(dock.field(), "the peritoneum is somatic");
	assert.match(dock.hint(), /Not sent/);
	await act(async () => { settleArrived("chat_x", [{ details: { problemCallId: "p1", text: sent[0] } }]); });
	assert.equal(dock.field(), "");
	assert.doesNotMatch(dock.hint(), /Not sent/);
	await dock.close();
});

it("another problem's text never lands here", async () => {
	const dock = await mount("p2");
	await act(async () => giveBack("practice:p1", "for the other problem"));
	assert.equal(dock.field(), "");
	await dock.close();
});

it("a claimed answer that failed while the box was closed comes back as an option and a thought", async () => {
	kept.clear();
	giveBack("practice:p3", "Claimed answer: B. Somatic\n\nYour thinking:\nit localises");
	const dock = await mount("p3");
	assert.equal(dock.field(), "it localises");
	assert.equal(dock.button().disabled, false);
	await dock.close();
});
