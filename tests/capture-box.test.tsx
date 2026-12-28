/**
 * The capture box and queue rows in a mounted page: nothing typed is lost on a
 * slow save, a reload or a turned phone; an over-long paste is not cut; a save
 * whose answer was lost is not stored twice; delete asks once; one question
 * never becomes two sessions.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { CaptureBox, QueueContents, useCaptures } from "../components/captures.tsx";
import { readDraft } from "../components/draft-storage.ts";
import { readOpeningPrompt } from "../components/opening-prompt.ts";

const dom = parseHTML("<html><body></body></html>");
function storage() {
	const map = new Map<string, string>();
	return {
		getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, String(v)), removeItem: (k: string) => void map.delete(k),
		key: (i: number) => [...map.keys()][i] ?? null, get length() { return map.size; }, clear: () => map.clear(),
	};
}
const local = storage();
const session = storage();
Object.defineProperty(dom.window, "localStorage", { configurable: true, value: local });
Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: session });
Object.assign(globalThis, {
	window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement,
	CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
});

type Item = { id: string; text: string; status: "open"; createdAt: string; updatedAt: string; chatId?: string };
let items: Item[];
let posts: { url: string; body: Record<string, unknown> }[];
let onSave: () => Promise<void>;
let onStart: (id: string) => Response | Promise<Response>;
let pushed: string[];
let deleted: string[];
const realFetch = globalThis.fetch;
const wait = (ms = 0) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

function Page() {
	const state = useCaptures(true);
	return <><CaptureBox state={state} />{state.error && <p role="alert">{state.error}</p>}<QueueContents captures={state.captures} actions={state} /></>;
}
const router = { push: (href: string) => void pushed.push(href), replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
async function mount() {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => root.render(<AppRouterContext.Provider value={router as never}><Page /></AppRouterContext.Provider>));
	await wait(5);
}
async function unmount() {
	await act(async () => root.unmount());
	host.remove();
}
const box = () => host.querySelector("textarea") as HTMLTextAreaElement;
/** React's own change handler, as a keystroke would reach it. */
const type = (value: string) => act(async () => {
	const el = box();
	const props = (el as unknown as Record<string, { onChange: (e: unknown) => void }>)[Object.keys(el).find((k) => k.startsWith("__reactProps$"))!]!;
	props.onChange({ target: { value } });
});
const shown = () => {
	const el = box();
	return (el as unknown as Record<string, { value: string }>)[Object.keys(el).find((k) => k.startsWith("__reactProps$"))!]!.value;
};
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent!.includes(text)) as HTMLButtonElement;
const press = (b: HTMLElement) => act(async () => { b.click(); });
/** linkedom does not submit a form from its button, so hand React the submit. */
const save = () => act(async () => {
	assert.equal(button("Save to queue").disabled, false);
	const form = host.querySelector("form")!;
	(form as unknown as Record<string, { onSubmit: (e: unknown) => void }>)[Object.keys(form).find((k) => k.startsWith("__reactProps$"))!]!.onSubmit({ preventDefault() {} });
});

beforeEach(() => {
	local.clear();
	session.clear();
	items = []; posts = []; pushed = []; deleted = [];
	onSave = async () => {};
	onStart = (id) => Response.json({ id: `chat_${id}`, text: items.find((i) => i.id === id)!.text, started: false });
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		if (url.startsWith("/api/captures?")) return Response.json({ captures: items });
		if (url === "/api/captures") {
			const body = JSON.parse(String(init?.body)) as { text: string; requestId?: string };
			posts.push({ url, body });
			await onSave();
			const item: Item = { id: `cp_${posts.length}`, text: body.text, status: "open", createdAt: "", updatedAt: "" };
			items = [...items, item];
			return Response.json({ capture: item }, { status: 201 });
		}
		if (url.endsWith("/start")) { posts.push({ url, body: {} }); return onStart(url.split("/")[3]!); }
		if (init?.method === "DELETE") { deleted.push(url); return Response.json({ ok: true }); }
		return new Response("{}", { status: 404 });
	}) as typeof fetch;
});
afterEach(async () => {
	await unmount();
	globalThis.fetch = realFetch;
});

describe("nothing typed is lost", () => {
	it("keeps what is typed while a slow save is still going", async () => {
		await mount();
		let finish!: () => void;
		onSave = () => new Promise((r) => { finish = r; });
		await type("FIRST question");
		await save();
		await type("FIRST question SECOND question");
		finish();
		await wait(5);
		assert.equal(posts[0]!.body.text, "FIRST question");
		assert.equal(shown(), "SECOND question");
		assert.equal(readDraft("capture"), "SECOND question");
	});
	it("empties the box after an ordinary save", async () => {
		await mount();
		await type("Only one");
		await save();
		await wait(5);
		assert.equal(shown(), "");
		assert.equal(readDraft("capture"), "");
	});
	it("brings unsaved text back after the page or the box went away", async () => {
		await mount();
		await type("typed on the ward");
		await unmount();
		await mount();
		assert.equal(shown(), "typed on the ward");
	});
	it("a save that finishes after the box went away does not bring the saved text back", async () => {
		await mount();
		let finish!: () => void;
		onSave = () => new Promise((r) => { finish = r; });
		await type("saved while leaving");
		await save();
		await unmount();
		finish();
		await wait(5);
		await mount();
		assert.equal(shown(), "");
	});
});

describe("the capture limit", () => {
	it("keeps an over-long paste whole, says how much too long it is, and does not save it", async () => {
		await mount();
		assert.equal(box().getAttribute("maxlength"), null, "a limit on the box would cut the paste silently");
		await type("x".repeat(2108));
		assert.equal(shown().length, 2108);
		assert.match(host.querySelector('[data-testid="capture-too-long"]')!.textContent!, /108/);
		assert.equal(button("Save to queue").disabled, true);
		assert.equal(button("start now").disabled, true);
		await type("x".repeat(2000));
		assert.equal(host.querySelector('[data-testid="capture-too-long"]'), null);
		assert.equal(button("Save to queue").disabled, false);
	});
});

describe("a save whose answer was lost", () => {
	it("repeats the same request id, also after a reload, and uses a new one for the next question", async () => {
		await mount();
		onSave = async () => { throw new TypeError("Load failed"); };
		await type("Why is the QT long?");
		await save();
		await wait(5);
		await unmount();
		await mount();
		onSave = async () => {};
		await save();
		await wait(5);
		await type("Why is the QT long?");
		await save();
		await wait(5);
		const ids = posts.map((p) => p.body.requestId);
		assert.equal(typeof ids[0], "string");
		assert.equal(ids[1], ids[0]);
		assert.notEqual(ids[2], ids[0]);
	});
});

describe("a queue row", () => {
	const item = (over: Partial<Item> = {}): Item => ({ id: "cp_1", text: "Why does the tip perforate?", status: "open", createdAt: "", updatedAt: "", ...over });
	const bin = () => host.querySelector('[data-testid="capture-delete"]') as HTMLElement;
	it("deletes on the second tap only", async () => {
		items = [item()];
		await mount();
		await press(bin());
		assert.deepEqual(deleted, []);
		assert.match(bin().textContent!, /Delete\?/);
		await press(bin());
		await wait(5);
		assert.deepEqual(deleted, ["/api/captures/cp_1"]);
	});
	it("a double tap on Start asks the server once", async () => {
		items = [item()];
		await mount();
		await act(async () => { button("Start session").click(); button("Start session").click(); });
		await wait(5);
		assert.equal(posts.length, 1);
		assert.deepEqual(pushed, ["/chat/chat_cp_1"]);
	});
	it("just opens a session that already has the question, without sending it again", async () => {
		items = [item()];
		await mount();
		onStart = () => Response.json({ id: "chat_used", text: "Why does the tip perforate?", started: true });
		await press(button("Start session"));
		await wait(5);
		assert.deepEqual(pushed, ["/chat/chat_used"]);
		assert.equal(readOpeningPrompt("chat_used"), undefined);
	});
	it("says so when its session is open but the question was never sent", async () => {
		items = [item({ chatId: "chat_x" })];
		await mount();
		assert.match(host.querySelector('[data-testid="capture-unsent"]')!.textContent!, /not sent/);
		assert.ok(button("Continue session"));
	});
	it("shows that right after a start whose answer was lost", async () => {
		items = [item()];
		await mount();
		onStart = () => { items = [item({ chatId: "chat_x" })]; throw new TypeError("Load failed"); };
		await press(button("Start session"));
		await wait(5);
		assert.ok(host.querySelector('[role="alert"]'));
		assert.ok(host.querySelector('[data-testid="capture-unsent"]'));
	});
});
