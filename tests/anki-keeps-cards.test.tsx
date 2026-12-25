/**
 * The Anki panel never loses the learner's cards: edits that could not be
 * saved are kept and said so, asking for new cards keeps the old ones until
 * the new ones are there, cards drafted before a failure stay reachable, and
 * a draft left behind by a restart does not pretend to be running.
 * The real service with a made-up model behind a fetch stub; no network, no Anki.
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall, type FauxResponseStep, type ToolCall } from "@earendil-works/pi-ai";
import { parseHTML } from "linkedom";
import { createRoot } from "react-dom/client";
import type { AnkiCard, AnkiDraft } from "../src/core/contracts.ts";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-anki-kept-"));
process.env.LH_DATA_DIR = dataDir;
const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });
const { createAnkiService } = await import("../src/server/anki.ts");
const { createAnkiDraftStore } = await import("../src/store/anki.ts");
const { AnkiDialog } = await import("../components/anki-dialog.tsx");
after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

const ORIGIN = { kind: "session" as const, chatId: "chat_one" };
const LONG = Array.from({ length: 900 }, (_, i) => `Made-up paragraph ${i}: ${"word ".repeat(20)}`).join("\n\n");
const cards = (...fronts: string[]): FauxResponseStep => () =>
	fauxAssistantMessage([fauxToolCall("submit_cards", { cards: fronts.map((front) => ({ type: "basic", kind: "mechanism", system: "renal", topic: "T", front, back: "Made-up answer" })) } as ToolCall["arguments"], { id: "c" })], { stopReason: "toolUse" });
const refuse: FauxResponseStep = () => { throw new Error("You've hit your usage limit."); };

let service: ReturnType<typeof createAnkiService>;
let store: ReturnType<typeof createAnkiDraftStore>;
let lesson: string;
let online: boolean;
let saves: number;
const faux = createFauxCore({});
const realFetch = globalThis.fetch;
const realError = console.error;

beforeEach(() => {
	lesson = "Short made-up lesson.";
	online = true;
	saves = 0;
	console.error = () => {};
	store = createAnkiDraftStore(path.join(dataDir, crypto.randomUUID()));
	service = createAnkiService({
		drafts: store,
		chatStore: { getChat: (id) => (id === "chat_one" ? ({ id, title: "Made-up lesson", messages: [{ id: "u", role: "user", content: lesson, timestamp: 1 }] } as never) : null) },
		graphStore: { readNodes: () => [], readChains: () => [] },
		fetch: async () => { throw new TypeError("no Anki here"); },
		engine: () => ({ model: faux.getModel(), streamFn: faux.streamSimple }),
	});
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		if (!online) throw new TypeError("Failed to fetch");
		const url = new URL(String(input), "http://x");
		const [, , , , id, action] = url.pathname.split("/");
		const body = init?.body ? (JSON.parse(String(init.body)) as { origin?: unknown; replaces?: unknown }) : {};
		const answer = (out: { ok: boolean; status?: number }) => Response.json(out, { status: out.ok ? 200 : out.status });
		if (!id) return init?.method === "POST" ? answer(await service.start(body.origin, body.replaces)) : Response.json({ drafts: service.list(url.searchParams.get("originKey") ?? undefined) });
		if (action === "stop") return Response.json({}, { status: service.stop(id) ? 200 : 409 });
		if (init?.method === "PUT") { saves++; return answer(service.saveCards(id, body)); }
		if (init?.method === "DELETE") return Response.json({}, { status: service.discard(id) ? 200 : 404 });
		return Response.json({ draft: service.get(id) });
	}) as typeof fetch;
});

let host: HTMLElement;
let root: ReturnType<typeof createRoot> | undefined;
let closed: number;
const wait = (ms = 0) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
async function open() {
	closed = 0;
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => root!.render(<AnkiDialog origin={ORIGIN} onClose={() => void closed++} />));
	await wait(20);
}
async function shut() {
	if (!root) return;
	await act(async () => root!.unmount());
	root = undefined;
	host.remove();
}
afterEach(async () => {
	await shut();
	globalThis.fetch = realFetch;
	console.error = realError;
});
const el = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const text = () => el("anki-dialog")!.textContent!;
const props = (e: Element) => (e as unknown as Record<string, Record<string, unknown>>)[Object.keys(e).find((k) => k.startsWith("__reactProps$"))!]!;
const fronts = () => [...document.querySelectorAll('[data-testid="anki-card-front"]')].map((e) => props(e).value as string);
const type = (i: number, value: string) => act(async () => { (props(document.querySelectorAll('[data-testid="anki-card-front"]')[i]!).onChange as (e: unknown) => void)({ target: { value } }); });
const press = async (id: string) => { await act(async () => { el(id)!.click(); }); await wait(20); };
const onDisk = () => store.list().map((d) => ({ status: d.status, fronts: d.cards.map((c) => c.front) }));
async function settled(): Promise<void> {
	for (let i = 0; i < 200 && store.list().some((d) => d.status === "generating"); i++) await new Promise((r) => setTimeout(r, 10));
}
/** A finished draft of two cards, then the panel opened on it. */
async function openWithTwo() {
	faux.setResponses([cards("One?", "Two?")]);
	assert.ok((await service.start(ORIGIN)).ok);
	await settled();
	await open();
	assert.deepEqual(fronts(), ["One?", "Two?"]);
}

describe("edits made while the app can't be reached", () => {
	it("are said to be unsaved, and saved by themselves when it answers again", async () => {
		await openWithTwo();
		online = false;
		await type(1, "My edit?");
		await wait(900);
		assert.match(el("anki-unsaved")?.textContent ?? "", /aren’t saved yet/);
		online = true;
		await wait(3200);
		assert.equal(el("anki-unsaved"), null);
		assert.deepEqual(onDisk(), [{ status: "ready", fronts: ["One?", "My edit?"] }]);
		const done = saves;
		await wait(3200);
		assert.equal(saves, done, "nothing is saved again once it is safe");
	});

	it("Close keeps the panel open once, and saves when it can", async () => {
		await openWithTwo();
		online = false;
		await type(0, "My edit?");
		await press("anki-close");
		assert.equal(closed, 0);
		assert.match(text(), /Close again to leave without/);
		assert.deepEqual(fronts(), ["My edit?", "Two?"]);
		online = true;
		await press("anki-close");
		assert.equal(closed, 1);
		assert.deepEqual(onDisk()[0]!.fronts, ["My edit?", "Two?"]);
	});

	it("a second Close still leaves when the app stays away, and an edit just before Close is saved", async () => {
		await openWithTwo();
		await type(0, "Quick edit?");
		await press("anki-close");
		assert.equal(closed, 1);
		assert.deepEqual(onDisk()[0]!.fronts, ["Quick edit?", "Two?"]);
		online = false;
		await type(0, "Lost on purpose?");
		await press("anki-close");
		await press("anki-close");
		assert.equal(closed, 2);
	});
});

describe("Draft new ones instead", () => {
	it("keeps and shows the old cards when the new ones can't be drafted", async () => {
		await openWithTwo();
		await type(0, "My edit?");
		faux.setResponses([refuse]);
		await press("anki-redraft");
		await settled();
		await wait(1700);
		assert.deepEqual(fronts(), ["My edit?", "Two?"]);
		assert.match(el("anki-notice")!.textContent!, /earlier cards are still here/);
		await shut();
		await open();
		assert.deepEqual(fronts(), ["My edit?", "Two?"], "and again when reopened");
	});

	it("keeps the old cards when the app can't be reached, or no new cards come out", async () => {
		await openWithTwo();
		online = false;
		await press("anki-redraft");
		assert.deepEqual(fronts(), ["One?", "Two?"]);
		online = true;
		faux.setResponses([cards()]);
		await press("anki-redraft");
		await settled();
		await wait(1700);
		assert.deepEqual(fronts(), ["One?", "Two?"]);
	});

	it("replaces them once the new ones are ready, even with the panel closed", async () => {
		await openWithTwo();
		faux.setResponses([cards("New?")]);
		await press("anki-redraft");
		await shut();
		await settled();
		assert.deepEqual(onDisk(), [{ status: "ready", fronts: ["New?"] }]);
	});
});

describe("a limit part of the way through a long lesson", () => {
	it("shows the cards drafted so far with the reason, and they can be edited and sent", async () => {
		lesson = LONG;
		faux.setResponses([cards("Part one?"), refuse, refuse, refuse, refuse, refuse]);
		assert.ok((await service.start(ORIGIN)).ok);
		await settled();
		assert.deepEqual(onDisk(), [{ status: "error", fronts: ["Part one?"] }]);
		await open();
		assert.deepEqual(fronts(), ["Part one?"]);
		assert.match(el("anki-notice")!.textContent!, /only some of the cards.*usage limit/);
		await type(0, "Part one, edited?");
		await wait(900);
		assert.deepEqual(onDisk()[0]!.fronts, ["Part one, edited?"]);
		const pushed = await service.push(store.list()[0]!.id, {});
		assert.notEqual((pushed as { code?: string }).code, "not_ready");
	});

	it("stay in reach when asking for new ones fails, and a late answer about the failed try changes nothing", async () => {
		const now = new Date().toISOString();
		const cut = { id: "ank_cut1", originKey: "session:chat_one", origin: ORIGIN, title: "Made-up lesson", status: "error" as const, activity: "failed", error: "Stopped.", createdAt: now, updatedAt: now };
		faux.setResponses([cards("One?")]);
		assert.ok((await service.start(ORIGIN)).ok);
		await settled();
		const made = store.list()[0]!;
		store.save({ ...made, ...cut, id: made.id, originKey: made.originKey, createdAt: "2026-01-01T00:00:00.000Z" });
		await open();
		assert.deepEqual(fronts(), ["One?"]);
		faux.setResponses([refuse, refuse, refuse, refuse]);
		await press("anki-redraft");
		await settled();
		await wait(1700);
		assert.deepEqual(fronts(), ["One?"]);
		await shut();
		await open();
		assert.deepEqual(fronts(), ["One?"], "reopened: the same cards, not a new run");
	});

	it("an old failed draft does not come back once a newer one was made", async () => {
		lesson = LONG;
		faux.setResponses([cards("Part one?"), refuse, refuse, refuse, refuse, refuse]);
		await service.start(ORIGIN);
		await settled();
		await new Promise((r) => setTimeout(r, 5));
		lesson = "Short made-up lesson.";
		faux.setResponses([cards("Sent?")]);
		await service.start(ORIGIN);
		await settled();
		const newest = store.list()[0]!;
		store.save({ ...newest, cards: newest.cards.map((c) => ({ ...c, push: { status: "added", at: "" } }) as unknown as AnkiCard) });
		faux.setResponses([cards("Fresh?")]);
		await open();
		await settled();
		await wait(1700);
		assert.deepEqual(fronts(), ["Fresh?"]);
	});
});

describe("a draft with nothing running behind it", () => {
	const stuck = (updatedAt: string): AnkiDraft => ({ id: "anki_stuck", origin: ORIGIN, originKey: "session:chat_one", title: "Made-up lesson", status: "generating", activity: "Drafting cards", cards: [], sessionIds: [], createdAt: updatedAt, updatedAt });

	it("left by an earlier run of the app is interrupted at once", () => {
		store.save(stuck(new Date(Date.now() - process.uptime() * 1000 - 5000).toISOString()));
		assert.equal(service.get("anki_stuck")!.status, "error");
		assert.match(service.get("anki_stuck")!.error!, /restarted/);
	});

	it("touched since this app started may belong to another window's app: it is left to run, but Stop works", () => {
		store.save(stuck(new Date().toISOString()));
		assert.equal(service.get("anki_stuck")!.status, "generating");
		assert.equal(service.stop("anki_stuck"), true);
		assert.equal(service.get("anki_stuck")!.error, "Stopped.");
		assert.equal(service.stop("anki_stuck"), false);
	});
});
