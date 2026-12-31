/**
 * Library mentions in the rendered lesson text (medical fork): every mention of a page, figure
 * or table of a library book becomes a real blue link to the crop page, in place in the sentence;
 * nothing else changes. Invented books only.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React; // tsx classic-JSX shim (see render-cards.test.tsx)

import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MessageResponse } from "../components/ai-elements/message.tsx";
import { resetLibraryMentionsCache, seedLibraryBooks } from "../components/library-mentions.tsx";
import { remarkLibraryMentions, type CiteBook } from "../src/core/index.ts";

const LIB: CiteBook[] = [
	{ id: "bk_aaa", title: "zorbel text book 22 full", kind: "pdf", pageCount: 5905 },
	{ id: "bk_ccc", title: "2019_Wexford_s_Principles_of_Surgery", kind: "pdf", pageCount: 2319 },
];

const html = (text: string) => renderToStaticMarkup(<MessageResponse>{text}</MessageResponse>);
const links = (markup: string) => [...markup.matchAll(/<a [^>]*href="(\/cite\?[^"]+)"[^>]*>(.*?)<\/a>/g)].map((m) => ({ href: m[1]!.replace(/&amp;/g, "&"), text: m[2]!.replace(/<[^>]+>/g, "") }));

describe("mentions in the rendered text", () => {
	beforeEach(() => resetLibraryMentionsCache());

	it("a mention is a real link that opens in a new tab, in place in the sentence", () => {
		seedLibraryBooks(LIB);
		const markup = html("Zorbel Fig. 379.1 (p.2970) shows the look of it.");
		assert.match(markup, /<a [^>]*target="_blank"[^>]*rel="noopener noreferrer"/);
		const [l] = links(markup);
		assert.equal(l!.text, "Zorbel Fig. 379.1 (p.2970)");
		const url = new URL(l!.href, "http://x");
		assert.equal(url.pathname, "/cite");
		assert.equal(url.searchParams.get("b"), "bk_aaa");
		assert.equal(url.searchParams.get("p"), "2970");
		assert.equal(url.searchParams.get("f"), "figure:379.1");
		assert.match(markup, /shows the look of it\./);
	});
	it("the book name in its own emphasis is part of the link", () => {
		seedLibraryBooks(LIB);
		const [l] = links(html("As *Wexford* 2019, p.597 says."));
		assert.equal(l!.text, "Wexford 2019, p.597");
	});
	it("the owner's forms: a bracket with 'near', and a figure with no page", () => {
		seedLibraryBooks(LIB);
		const found = links(html("(Zorbel Fig. 210.4, near p.1983) and, later, See Zorbel Fig. 210.4."));
		assert.deepEqual(found.map((l) => l.text), ["Zorbel Fig. 210.4, near p.1983", "Zorbel Fig. 210.4"]);
	});
	it("a bullet and a table cell link too, one claim each", () => {
		seedLibraryBooks(LIB);
		const found = links(html("- Short stature has causes (Zorbel p.292)\n- Another point (Wexford p.12)\n\n| a | b |\n|---|---|\n| cause | Zorbel Table 27.2 |\n"));
		assert.deepEqual(found.map((l) => l.text), ["Zorbel p.292", "Wexford p.12", "Zorbel Table 27.2"]);
		assert.match(new URL(found[0]!.href, "http://x").searchParams.get("q") ?? "", /Short stature has causes/);
		assert.doesNotMatch(new URL(found[1]!.href, "http://x").searchParams.get("q") ?? "", /Short stature/);
	});
	it("code, existing links and unknown books stay as they were", () => {
		seedLibraryBooks(LIB);
		const markup = html("`Zorbel p.3` and [Zorbel p.4](https://example.com) and Glimmerton 2019, p.5 and Zorbel p.6");
		assert.deepEqual(links(markup).map((l) => l.text), ["Zorbel p.6"]);
		assert.match(markup, /Glimmerton 2019, p\.5/);
	});
	it("an empty library links nothing, and text that cannot mention one asks the library nothing", () => {
		seedLibraryBooks([]);
		assert.deepEqual(links(html("Zorbel p.3")), []);
		assert.equal(links(html("no citation here")).length, 0);
	});
	it("links are distinguishable from text in light and dark through the one stylesheet class", () => {
		seedLibraryBooks(LIB);
		assert.match(html("Zorbel p.6"), /class="lh-library-ref"/);
	});
});

describe("the plugin on its own", () => {
	it("leaves a tree with no books alone", () => {
		const tree = { type: "root", children: [{ type: "paragraph", children: [{ type: "text", value: "Zorbel p.6" }] }] };
		remarkLibraryMentions({ books: [] })(tree);
		assert.equal(tree.children[0]!.children.length, 1);
	});
});
