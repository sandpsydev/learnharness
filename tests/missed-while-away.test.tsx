/** After the live channel reconnects, an open chat asks once where it stands and hears about the turn it missed. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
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
Object.assign(globalThis, { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true });
Object.defineProperty(dom.document, "visibilityState", { value: "visible" });
const { ServerEventsProvider, useServerEvent } = await import("../components/server-events.tsx");
const { useChatSession } = await import("../components/session.ts");
const { readDraft } = await import("../components/draft-storage.ts");

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

async function mount(record: { turnInFlight: boolean; compacting: boolean }) {
	const heard: string[] = [];
	const asked: string[] = [];
	let session!: ReturnType<typeof useChatSession>;
	let online = false;
	globalThis.fetch = (async (url: string) => {
		if (!online) throw new TypeError("Failed to fetch");
		asked.push(String(url));
		return Response.json({ messages: [], ...record });
	}) as typeof globalThis.fetch;
	function Probe() {
		session = useChatSession({ chatId: "chat_x", initialMessages: [] });
		useServerEvent("turn-started", () => heard.push("started"));
		useServerEvent("turn-settled", () => heard.push("settled"));
		useServerEvent("compaction-changed", (p) => heard.push(`compacting ${p.running}`));
		return null;
	}
	let open = () => {};
	const connect = () => ({ close() {}, onOpen(cb: () => void) { open = cb; }, onEvent() {} });
	const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as never);
	await act(async () => root.render(<ServerEventsProvider connect={connect}><Probe /></ServerEventsProvider>));
	return { heard, asked, session: () => session, reopen: () => act(async () => { online = true; open(); await new Promise((r) => setTimeout(r, 5)); }), close: () => act(async () => root.unmount()) };
}

it("the first connection asks nothing; a reconnect announces the finished turn and the end of compacting", async () => {
	const page = await mount({ turnInFlight: false, compacting: false });
	await page.reopen();
	assert.deepEqual(page.asked, []);
	await page.reopen();
	assert.deepEqual(page.asked, ["/api/chats/chat_x"]);
	assert.deepEqual(page.heard, ["compacting false", "settled"]);
	await page.close();
});

it("a reply still being written is announced as running", async () => {
	const page = await mount({ turnInFlight: true, compacting: false });
	await page.reopen();
	await page.reopen();
	assert.deepEqual(page.heard, ["compacting false", "started"]);
	await page.close();
});

it("clears a dropped view's error, but keeps the reason beside a message that never went out", async () => {
	const dropped = await mount({ turnInFlight: false, compacting: false });
	await act(async () => { await dropped.session().send({ type: "retry" }); });
	assert.equal(dropped.session().error?.message, "Failed to fetch");
	await dropped.reopen();
	await dropped.reopen();
	assert.equal(dropped.session().error, null);
	await dropped.close();
	const unsent = await mount({ turnInFlight: false, compacting: false });
	await act(async () => { await unsent.session().send({ type: "text", text: "my question" }); });
	await unsent.reopen();
	await unsent.reopen();
	assert.equal(unsent.session().error?.message, "Failed to fetch");
	await unsent.close();
});

it("a message that fails after the learner left the chat waits there as a draft", async () => {
	kept.clear();
	const page = await mount({ turnInFlight: false, compacting: false });
	let fail!: (e: Error) => void;
	globalThis.fetch = (() => new Promise((_, reject) => { fail = reject; })) as typeof globalThis.fetch;
	let sending!: Promise<unknown>;
	await act(async () => { sending = Promise.resolve(page.session().send({ type: "text", text: "my long question" })); });
	await page.close();
	fail(new TypeError("Failed to fetch"));
	await sending;
	assert.equal(readDraft("chat:chat_x"), "my long question");
});
