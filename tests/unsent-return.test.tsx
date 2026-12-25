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
const { readDraft, saveDraft } = await import("../components/draft-storage.ts");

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

const T = "what is preload";
const sleep = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

it("confirmation lost, reply running: the student's message is visible in the chat", async () => {
	kept.clear();
	const record = { messages: [] as unknown[], turnInFlight: false };
	globalThis.fetch = (async (u: string) => {
		if (u === "/api/chat") { Object.assign(record, { messages: [user(T)], turnInFlight: true }); throw new TypeError("Failed to fetch"); }
		if (u.endsWith("/stream")) return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('data: {"type":"agent_start"}\n\n')); } }));
		return Response.json(record);
	}) as never;
	const p = await page();
	await act(async () => { await p.session().send({ type: "text", text: T }); });
	await sleep(1_700);
	const box = p.box(), seen = p.session().nativeMessages.map((m) => (m as { content?: unknown }).content), status = p.session().status;
	await p.close();
	assert.ok(box === T || seen.includes(T), `status ${status}, box "${box}", chat shows ${JSON.stringify(seen)}`);
});

it("left and came back while the send hung, message had arrived: not offered again", async () => {
	kept.clear();
	let fail!: (e: Error) => void;
	globalThis.fetch = ((u: string) => u === "/api/chat" ? new Promise((_, rej) => { fail = rej; }) : Promise.resolve(Response.json({ messages: [user(T)], turnInFlight: false }))) as never;
	const p = await page();
	let sending!: Promise<unknown>;
	await act(async () => { sending = p.session().send({ type: "text", text: T }); });
	await p.close();
	const back = await page([user(T)]);
	await act(async () => { fail(new TypeError("Failed to fetch")); await sending; });
	await sleep(1_800);
	const box = back.box(), error = back.session().error;
	await back.close();
	assert.equal(box, "", `box offers "${box}" though the chat shows it; error ${JSON.stringify(error)}`);
});

async function droppedAfter(first: string | null) {
	kept.clear();
	let mode = "fail";
	globalThis.fetch = (async (u: string) => {
		if (u === "/api/chat") { if (mode === "fail") throw new TypeError("Failed to fetch"); return Response.json({ ok: true }); }
		if (u.endsWith("/stream")) throw new TypeError("Failed to fetch");
		return Response.json({ messages: [user("hello")], turnInFlight: false, compacting: false });
	}) as never;
	const p = await page();
	await p.open();
	if (first) await act(async () => { await p.session().send({ type: "text", text: first }); });
	mode = "ok";
	await p.type("");
	await act(async () => { await p.session().send({ type: "text", text: "hello" }); });
	const before = p.session().error;
	await p.open(); // the connection is back
	await p.open();
	const after = p.session().error;
	await p.close();
	assert.ok(before, "the dropped reply shows an error first");
	return after;
}
it("a dropped reply, after an earlier failed message was corrected and sent: the error goes too", async () => { assert.equal(await droppedAfter("helo"), null); });

it("record with the message and a question arrive together: after the question the box is empty", async () => {
	kept.clear();
	globalThis.fetch = (async () => { throw new TypeError("Failed to fetch"); }) as never;
	const p = await page();
	await act(async () => { await p.session().send({ type: "text", text: T }); });
	assert.equal(p.box(), T);
	await act(async () => { p.session().setMessages([user(T)] as never); p.show(false); });
	await p.show(true);
	const box = p.box();
	await p.close();
	assert.equal(box, "");
});

it("three failed messages, the middle one had arrived: it is taken out", async () => {
	kept.clear();
	globalThis.fetch = (async () => { throw new TypeError("Failed to fetch"); }) as never;
	const p = await page();
	for (const t of ["first", "second", "third"]) await act(async () => { p.session().steer(t); await new Promise((r) => setTimeout(r, 5)); });
	const all = p.box();
	await act(async () => p.session().setMessages([user("second")] as never));
	const box = p.box();
	await p.close();
	assert.doesNotMatch(box, /second/, `box before ${JSON.stringify(all)}, after ${JSON.stringify(box)}`);
});

/** Two copies of the program over the same storage: two tabs, or a page and the one that follows it. */
let pages = 0;
const newPage = async () => (await import(`../components/unsent-text.ts?page=${++pages}`)) as typeof import("../components/unsent-text.ts");
async function twoPages() {
	kept.clear();
	return [await newPage(), await newPage()] as const;
}

it("a page that dies while sending: the next one puts the words back, unless the chat shows them", async () => {
	const [gone, next] = await twoPages();
	void gone.sendFrom("chat_y", "composer", T, [], () => new Promise(() => {}));
	assert.equal(next.settleArrived("chat_y", []), false);
	next.returnOrphans("chat_y");
	assert.equal(readDraft("chat:chat_y"), T);
	assert.equal(next.settleArrived("chat_y", [user(T)]), true, "it had arrived after all");
	assert.equal(readDraft("chat:chat_y"), "");
	next.returnOrphans("chat_y");
	assert.equal(readDraft("chat:chat_y"), "");
});

it("two tabs: each takes its own returned copy out, whichever sees the message first", async () => {
	const [a, b] = await twoPages();
	let box = "";
	a.openBox("chat:chat_y", (n) => { box = n.arrived ? a.withoutSent(box, n.text) : a.withUnsent(box, n.text); });
	await a.sendFrom("chat_y", "composer", T, [], async () => false);
	assert.equal(box, T);
	assert.equal(b.settleArrived("chat_y", [user(T)]), true);
	assert.equal(box, T, "the other tab cannot reach this box");
	assert.equal(a.settleArrived("chat_y", [user(T)]), true);
	assert.equal(box, "");
});

it("a second tab opened and closed during a send: once the message shows, no later page offers it", async () => {
	const [a, b] = await twoPages();
	let done!: (ok: boolean) => void;
	const sending = a.sendFrom("chat_y", "composer", T, [], () => new Promise((r) => { done = r; }));
	b.returnOrphans("chat_y");
	assert.equal(readDraft("chat:chat_y"), T, "the second tab cannot know the first is still sending");
	done(true);
	await sending;
	const later = await newPage();
	later.settleArrived("chat_y", [user(T)]);
	later.returnOrphans("chat_y");
	assert.equal(readDraft("chat:chat_y"), "");
});

it("another tab's send that is still under way keeps its note when this tab sends something else", async () => {
	const [a, b] = await twoPages();
	void a.sendFrom("chat_y", "composer", T, [], () => new Promise(() => {}));
	await b.sendFrom("chat_y", "composer", "something else", [], async () => true);
	b.returnOrphans("chat_y"); // the first tab died
	assert.equal(readDraft("chat:chat_y"), T);
});

it("an answer that was only an option comes back after a reload, and thinking is not doubled", async () => {
	for (const [sent, draft] of [["Claimed answer: C. Referred", ""], ["Claimed answer: C. Referred\n\nYour thinking:\nsame root", "same root"]] as const) {
		const [gone, next] = await twoPages();
		await gone.sendFrom("chat_y", "p9", sent, [], async () => false);
		saveDraft("practice:p9", draft); // what the open box keeps: the thinking, not the option
		next.returnOrphans("chat_y");
		assert.equal(readDraft("practice:p9"), sent);
	}
});

/** Something failed to send and was dealt with; then a reply is cut off. Is the error gone once the connection is back? */
async function errorAfterReconnect(before: (p: Awaited<ReturnType<typeof page>>, online: () => void) => Promise<void>, opening = false) {
	kept.clear();
	let up = false;
	globalThis.fetch = (async (u: string) => {
		if (!up || u.endsWith("/stream")) throw new TypeError("Failed to fetch");
		return Response.json({ ok: true, messages: [user("hello")], turnInFlight: false, compacting: false });
	}) as never;
	const p = await page();
	await p.open();
	await before(p, () => { up = true; });
	up = true;
	await act(async () => { await p.session().send({ type: "text", text: "hello" }, opening ? () => {} : undefined); });
	assert.ok(p.session().error, "the cut-off reply shows an error first");
	await p.open(); await p.open();
	const error = p.session().error;
	await p.close();
	return error;
}
it("a failed practice answer whose problem was skipped does not hold a later error on screen", async () => {
	assert.equal(await errorAfterReconnect(async (p, online) => {
		await act(async () => { await p.session().send({ type: "thinking", problemCallId: "p1", text: "somatic" }); });
		online();
		await act(async () => { p.session().dismissProblem("p1"); await new Promise((r) => setTimeout(r, 5)); });
	}), null);
});
it("a corrected opening message does not hold a later error on screen", async () => {
	assert.equal(await errorAfterReconnect(async (p) => {
		await act(async () => { await p.session().send({ type: "text", text: "helo" }, () => {}); });
	}, true), null);
});

it("thinking the student deleted after a failed answer stays deleted", async () => {
	const [gone, next] = await twoPages();
	await gone.sendFrom("chat_y", "p9", "Claimed answer: C. Referred\n\nYour thinking:\nsame root", [], async () => false);
	saveDraft("practice:p9", "");
	next.returnOrphans("chat_y");
	assert.equal(readDraft("practice:p9"), "");
});

it("a failed option that was replaced by another answer is not offered again", async () => {
	const [first, next] = await twoPages();
	await first.sendFrom("chat_y", "p9", "Claimed answer: B. Somatic", [], async () => false);
	await first.sendFrom("chat_y", "p9", "Claimed answer: C. Referred", [], async () => true);
	assert.deepEqual([...kept.keys()], []);
	next.returnOrphans("chat_y");
	assert.equal(readDraft("practice:p9"), "");
});
