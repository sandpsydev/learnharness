/** Unsent text always finds its way back: with the box covered, after leaving, after a reload, in a background tab. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { it } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
const kept = new Map<string, string>();
Object.assign(dom.window, {
	location: { pathname: "/chat/chat_x" },
	localStorage: {
		getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k),
		key: (i: number) => [...kept.keys()][i] ?? null, get length() { return kept.size; },
	},
});
Object.assign(globalThis, { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true });
let visibility = "visible";
Object.defineProperty(dom.document, "visibilityState", { get: () => visibility });

const { ServerEventsProvider } = await import("../components/server-events.tsx");
const { useChatSession } = await import("../components/session.ts");
const { Composer } = await import("../components/composer.tsx");
const { readDraft } = await import("../components/draft-storage.ts");

const user = (text: string) => ({ id: `m_${text}`, role: "user", content: text, timestamp: 1 });

async function page(messages: unknown[] = [], composerShown = true) {
	let session!: ReturnType<typeof useChatSession>, setText!: (t: string) => void, show!: (v: boolean) => void, open = () => {};
	let connects = 0;
	function Page() {
		session = useChatSession({ chatId: "chat_x", initialMessages: messages as never });
		const [text, set] = React.useState("");
		const [shown, setShown] = React.useState(composerShown);
		setText = set; show = setShown;
		return shown ? React.createElement(Composer, { busy: false, value: text, onChange: set, onSend() {}, onStop() {}, canSend: true }) : null;
	}
	const connect = () => { connects++; return { close() {}, onOpen(cb: () => void) { open = cb; }, onEvent() {} }; };
	const host = dom.document.body.appendChild(dom.document.createElement("div"));
	const root = createRoot(host as never);
	await act(async () => root.render(<ServerEventsProvider connect={connect}><Page /></ServerEventsProvider>));
	return {
		session: () => session,
		box: () => host.querySelector("[data-file-path-input]")?.textContent ?? "(no box)",
		type: (t: string) => act(async () => setText(t)),
		show: (v: boolean) => act(async () => show(v)),
		open: () => act(async () => { open(); await new Promise((r) => setTimeout(r, 5)); }),
		connects: () => connects,
		close: () => act(async () => root.unmount()),
	};
}
const offline = () => { globalThis.fetch = (async () => { throw new TypeError("Failed to fetch"); }) as never; };

it("message fails while a question covers the composer, student leaves: text must be kept", async () => {
	kept.clear(); offline();
	const p = await page([], false);
	await act(async () => { await p.session().send({ type: "text", text: "typed as the question arrived" }); });
	await p.close();
	assert.equal(readDraft("chat:chat_x"), "typed as the question arrived");
});

it("two messages fail while a question covers the composer: both must return", async () => {
	kept.clear(); offline();
	const p = await page([], false);
	await act(async () => { p.session().steer("first message"); await new Promise((r) => setTimeout(r, 5)); });
	await act(async () => { p.session().steer("second message"); await new Promise((r) => setTimeout(r, 5)); });
	await p.show(true);
	const text = p.box();
	await p.close();
	assert.match(text, /first message/); assert.match(text, /second message/);
});

it("left and returned before a hanging send failed: text must not be overwritten by new typing", async () => {
	kept.clear();
	let fail!: (e: Error) => void;
	globalThis.fetch = (() => new Promise((_, rej) => { fail = rej; })) as never;
	const p = await page();
	let sending!: Promise<unknown>;
	await act(async () => { sending = p.session().send({ type: "text", text: "my long question" }); });
	await p.close();
	const back = await page();
	await act(async () => { fail(new TypeError("Failed to fetch")); await sending; });
	const seen = back.box();
	await back.type("x");
	const stored = readDraft("chat:chat_x");
	await back.close();
	assert.ok(/my long question/.test(seen) || /my long question/.test(stored), `box "${seen}", stored "${stored}"`);
});

it("confirmation lost, page reloaded, message is in the chat: box must not offer it again", async () => {
	kept.clear(); offline();
	const p = await page();
	await act(async () => { await p.session().send({ type: "text", text: "what is preload" }); });
	assert.equal(p.box(), "what is preload");
	await p.close();
	const back = await page([user("what is preload")]);
	const seen = back.box();
	await back.close();
	assert.notEqual(seen, "what is preload");
});

it("a session opened in a background tab catches up when first shown", async () => {
	kept.clear();
	const asked: string[] = [];
	globalThis.fetch = (async (u: string) => { asked.push(String(u)); return Response.json({ messages: [], turnInFlight: false, compacting: false }); }) as never;
	visibility = "hidden";
	const p = await page();
	assert.equal(p.connects(), 0, "no connection while hidden");
	visibility = "visible";
	await act(async () => dom.document.dispatchEvent(new dom.window.Event("visibilitychange")));
	assert.equal(p.connects(), 1);
	await p.open();
	await p.close();
	assert.deepEqual(asked, ["/api/chats/chat_x"]);
});

it("only the confirmation was lost while a reply runs: the box empties by itself and the reply is followed", async () => {
	kept.clear();
	const record = { messages: [] as unknown[], turnInFlight: false };
	globalThis.fetch = (async (u: string) => {
		if (u === "/api/chat") {
			Object.assign(record, { messages: [user("what is preload")], turnInFlight: true });
			throw new TypeError("Failed to fetch");
		}
		if (u.endsWith("/stream")) return new Response("data: [DONE]\n\n");
		return Response.json(record);
	}) as never;
	const p = await page();
	await act(async () => { await p.session().send({ type: "text", text: "what is preload" }); });
	assert.equal(p.box(), "what is preload");
	await act(async () => { await new Promise((r) => setTimeout(r, 1_700)); });
	assert.equal(p.box(), "");
	assert.equal(p.session().error, null);
	await p.close();
});
