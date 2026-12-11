/**
 * Quick practice: two clicks on "Start a round" inside one tick make ONE
 * session. The button's `busy` state only turns true on the next render, so
 * both clicks used to pass the guard and each created its own practice session
 * (and its own AI turn).
 */
import React, { act } from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { QuickPractice } from "../components/phone-practice.tsx";

(globalThis as Record<string, unknown>).React = React;
const dom = parseHTML("<html><body></body></html>");
const store = new Map<string, string>();
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	CustomEvent: dom.window.CustomEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
	sessionStorage: { setItem: (k: string, v: string) => void store.set(k, v), getItem: (k: string) => store.get(k) ?? null, removeItem: (k: string) => void store.delete(k) },
});

const proposition = (id: string) => ({ id, name: id, statement: `${id} statement`, systems: ["gi"] });

test("two clicks in one tick start one quick-practice session", async () => {
	const originalFetch = globalThis.fetch;
	let created = 0;
	const pushed: string[] = [];
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		if (url === "/api/graph") return Response.json({ propositions: [proposition("a"), proposition("b"), proposition("c")] });
		if (url === "/api/chats" && init?.method === "POST") {
			created++;
			return Response.json({ id: `chat_${created}` });
		}
		// the model catalog and anything else the page reads: not part of this test
		return new Response("{}", { status: 404 });
	}) as typeof fetch;
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	const router = { push: (href: string) => void pushed.push(href), replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
	try {
		await act(async () => root.render(<AppRouterContext.Provider value={router as never}><QuickPractice initialConfigured /></AppRouterContext.Provider>));
		await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
		const start = host.querySelector('[data-testid="practice-start"]') as HTMLButtonElement;
		assert.ok(start, "the start button renders");
		assert.equal(start.disabled, false, "start is enabled once the notes load");
		await act(async () => {
			start.click();
			start.click();
			await new Promise((r) => setTimeout(r, 20));
		});
		assert.equal(created, 1, "one session was created");
		assert.deepEqual(pushed, ["/chat/chat_1"]);
	} finally {
		await act(async () => root.unmount());
		host.remove();
		globalThis.fetch = originalFetch;
	}
});
