/**
 * Cited pages in the chat (medical fork) — static markup of what a lesson message shows under
 * its text: a picture per cited library page, one plain line per page that cannot be shown,
 * and nothing at all for a message that cites nothing. Invented books only.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React; // tsx classic-JSX shim (see render-cards.test.tsx)

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CitedPages, CitedPagesList } from "../components/cited-pages.tsx";
import { resolveCitedPages, type CiteBook } from "../src/core/index.ts";

const LIB: CiteBook[] = [{ id: "bk_zorbel1", title: "zorbel text book 22 full", kind: "pdf", pageCount: 5905 }];
const html = (text: string) => renderToStaticMarkup(<CitedPagesList result={resolveCitedPages(text, LIB)} />);

describe("cited pages under a lesson message", () => {
	it("a cited page shows its picture, labelled with the library's own name for it", () => {
		const out = html("It can pass for a surgical abdomen (Zorbel 22nd p.1982).");
		assert.match(out, /data-testid="cited-page-image"/);
		assert.match(out, /src="\/api\/library\/pages\/bk_zorbel1\/1982"/);
		assert.match(out, /zorbel text book 22 full p\.1982 · From your library/);
		assert.doesNotMatch(out, /cited-page-missing/);
	});
	it("the same page cited three times is one picture", () => {
		const out = html("Zorbel 22nd p.1982. Again (Zorbel 22nd p.1982), and once more Zorbel 22nd p.1982.");
		assert.equal(out.match(/data-testid="cited-page-image"/g)?.length, 1);
	});
	it("a book that is not in the library gets one plain line naming the book and page, and no image", () => {
		const out = html("This is in Glimmerton 2019, p.4.");
		assert.match(out, /Couldn&#x27;t show Glimmerton 2019 p\.4: that book isn&#x27;t in your library\./);
		assert.doesNotMatch(out, /<img/);
	});
	it("a page past the end of the book gets a plain line, and no image", () => {
		const out = html("Zorbel 22nd p.9999");
		assert.match(out, /p\.9999: your library copy of “zorbel text book 22 full” has 5,905 pages\./);
		assert.doesNotMatch(out, /<img/);
	});
	it("a message that cites nothing shows nothing", () => {
		assert.equal(html("Nothing to cite here, just teaching."), "");
	});
	it("holds back while the text is still arriving, and for a text that cannot cite a page", () => {
		assert.equal(renderToStaticMarkup(<CitedPages text="Zorbel 22nd p.19" streaming />), "");
		assert.equal(renderToStaticMarkup(<CitedPages text="No page here" />), "");
	});
	it("says how many more cited pages are left out when a message cites a lot", () => {
		const text = Array.from({ length: 8 }, (_, i) => `Zorbel p.${100 + i}`).join(". ");
		const out = html(text);
		assert.equal(out.match(/data-testid="cited-page-image"/g)?.length, 6);
		assert.match(out, /2 more cited pages are not shown here\./);
	});
});
