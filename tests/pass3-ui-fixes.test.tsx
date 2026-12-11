/**
 * Small UI fixes from the pass-2/3 bug hunts, each pinned here:
 *  - Esc closes the Organize panel (and claims the key from the graph's focus-mode Esc);
 *  - the graph chrome paints above the fact card, so Organize is never covered by it;
 *  - "Delete…" in the session menu is fenced off from "Make Anki cards…".
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { GraphOrganizerControl } from "../components/graph-organizer.tsx";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement,
	CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true });
(dom.window.Element.prototype as unknown as { scrollTo: () => void }).scrollTo = () => {}; // linkedom has none
const originalFetch = globalThis.fetch;
let root: Root | undefined, host: HTMLDivElement | undefined;
afterEach(async () => { await act(async () => root?.unmount()); host?.remove(); root = undefined; globalThis.fetch = originalFetch; });

const key = (k: string) => {
	const e = new dom.window.Event("keydown", { bubbles: true, cancelable: true }) as Event & { key: string; isComposing: boolean };
	e.key = k; e.isComposing = false;
	return e;
};

describe("Organize panel and Esc", () => {
	it("closes on Esc, keeps the key from window-level listeners, and ignores other keys", async () => {
		globalThis.fetch = (async () => Response.json({ history: [] })) as typeof fetch;
		host = document.createElement("div"); document.body.append(host); root = createRoot(host);
		await act(async () => root!.render(<GraphOrganizerControl onGraphChanged={() => {}} initiallyOpen />));
		assert.ok(document.querySelector('[data-testid="organizer-panel"]'), "open at the start");
		let reachedWindow = 0;
		const spy = () => { reachedWindow++; };
		window.addEventListener("keydown", spy);
		await act(async () => { document.dispatchEvent(key("a")); });
		assert.ok(document.querySelector('[data-testid="organizer-panel"]'), "another key leaves it open");
		await act(async () => { document.dispatchEvent(key("Escape")); });
		window.removeEventListener("keydown", spy);
		assert.equal(document.querySelector('[data-testid="organizer-panel"]'), null, "Esc closed the panel");
		assert.equal(reachedWindow, 1, "only the plain key reached the window; Esc was claimed");
	});
});

describe("stacking and fencing, pinned in the source", () => {
	const graphView = readFileSync(new URL("../components/graph-view.tsx", import.meta.url), "utf8");
	const sidebar = readFileSync(new URL("../components/sidebar.tsx", import.meta.url), "utf8");
	const z = (cls: string) => {
		const m = /z-\[?(\d+)\]?/.exec(cls);
		assert.ok(m, `no z-index in: ${cls}`);
		return Number(m![1]);
	};

	it("the graph chrome container paints above the fact card, below the outline sheet", () => {
		const chrome = /<div data-graph-occluder="" className="([^"]*lh-wco-floating[^"]*)"/.exec(graphView)?.[1];
		const card = /ref=\{cardRef\}[\s\S]*?className="([^"]*)"/.exec(graphView)?.[1];
		const outline = /className="([^"]*graph-outline[^"]*|[^"]*inset-x-2 bottom-2[^"]*)"/.exec(readFileSync(new URL("../components/graph-outline.tsx", import.meta.url), "utf8"))?.[1];
		assert.ok(chrome && card && outline);
		assert.ok(z(chrome!) > z(card!), "chrome above the card");
		assert.ok(z(chrome!) < z(outline!), "outline sheet stays above the chrome");
	});

	it("session menu: a fence sits between Make Anki cards… and Delete…", () => {
		const anki = sidebar.indexOf('data-testid="ctx-anki"');
		const fence = sidebar.indexOf('data-testid="ctx-delete-fence"');
		const del = sidebar.indexOf('data-testid="ctx-delete"');
		assert.ok(anki > 0 && fence > anki && del > fence, "order: anki, fence, delete");
	});
});
