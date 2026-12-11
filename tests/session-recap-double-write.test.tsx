/**
 * Session recap: a double click on "Write recap" sends one request and shows
 * no error. The second click used to reach the server, which answered
 * "This recap is already being written." and the panel showed it in red
 * although the first click's run was going fine.
 */
import React, { act } from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { useSessionRecap, type SessionRecapController } from "../components/session-recap.tsx";

(globalThis as Record<string, unknown>).React = React;
const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });

test("two write clicks in one tick post once and leave no error", async () => {
	const originalFetch = globalThis.fetch;
	const posts: string[] = [];
	const status = { vault: { configured: true }, busy: true, run: { chatId: "c1", running: true, startedAt: "t", phase: "writing" }, recap: null };
	globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
		if (init?.method === "POST") {
			posts.push(String(init.body));
			await new Promise((r) => setTimeout(r, 10));
			return Response.json({ status });
		}
		return Response.json({ status });
	}) as typeof fetch;
	let controller: SessionRecapController | undefined;
	function Probe() {
		controller = useSessionRecap("c1", false);
		return null;
	}
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	try {
		await act(async () => root.render(<Probe />));
		await act(async () => {
			void controller!.write();
			void controller!.write();
			await new Promise((r) => setTimeout(r, 40));
		});
		assert.equal(posts.length, 1, "one write request");
		assert.equal(controller!.error, null);
		await act(async () => {
			await controller!.write();
		});
		assert.equal(posts.length, 2, "a later click (after the first returned) is a real request again");
	} finally {
		await act(async () => root.unmount());
		host.remove();
		globalThis.fetch = originalFetch;
	}
});
