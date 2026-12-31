/**
 * Cited pages (medical fork): the pure rules that find "Nelson 22nd p.1982" in the teacher's
 * text, name the library book it means and say what to show. Invented books only.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cardRefOf, findPageMarkers, MAX_PAGE_PICTURES, resolveCitedPages, type CiteBook } from "../src/core/index.ts";

const book = (id: string, title: string, pageCount: number, kind: CiteBook["kind"] = "pdf"): CiteBook => ({ id, title, kind, pageCount });
const LIB: CiteBook[] = [
	book("bk_aaa", "zorbel text book 22 full", 5905),
	book("bk_bbb", "Quillfeather Principles of Internal Medicine 21st Edition", 4132),
	book("bk_ccc", "2019_Wexford_s_Principles_of_Surgery", 2319),
	book("bk_ddd", "Mantle & Pryce Basic Pathology 11th Edition [example.com]", 936),
	book("bk_eee", "Tidewater Textbook of Surgery 20th", 2197),
	book("bk_fff", "Tidewater Textbook of Surgery 19th", 2100),
	book("bk_ggg", "Acute abdomen lecture", 40, "slidescribe"),
];

const shown = (text: string, books = LIB) => resolveCitedPages(text, books).items.map((i) => (i.kind === "page" ? `${i.book.id}:${i.page}` : `${i.reason}:${i.page}`));

describe("page markers", () => {
	it("finds p., pp., page and slide forms and their numbers", () => {
		const text = "A (p.12) B pp. 30-32 C page 7 D slide 9 E p. 1982, F pp.5, 6 and 8";
		assert.deepEqual(findPageMarkers(text).map((m) => m.pages), [[12], [30, 31, 32], [7], [9], [1982], [5, 6, 8]]);
	});
	it("keeps a long range to its first page and ignores things that are not pages", () => {
		assert.deepEqual(findPageMarkers("pp. 100-200").map((m) => m.pages), [[100]]);
		assert.deepEqual(findPageMarkers("5 mp. 30, ppm 4, p value p=0.3, pH 7").map((m) => m.pages), []);
	});
	it("ignores code", () => {
		assert.equal(findPageMarkers("`Zorbel p.3` and\n```\nZorbel p.4\n```\n").length, 0);
	});
});

describe("resolving a citation to a library book", () => {
	it("Zorbel 22nd p.1982 → the book titled in lower case, page 1982 (the page is the PDF page)", () => {
		assert.deepEqual(shown("It can pass for a surgical abdomen (Zorbel 22nd p.1982)."), ["bk_aaa:1982"]);
	});
	it("takes the library's own label too, as the teacher copies it", () => {
		assert.deepEqual(shown("see zorbel text book 22 full p.1985."), ["bk_aaa:1985"]);
	});
	it("handles emphasis, years, possessives and plurals in the name", () => {
		assert.deepEqual(shown("*Wexford* 2019, p.597 and Quillfeather's 21st p.2856."), ["bk_ccc:597", "bk_bbb:2856"]);
		assert.deepEqual(shown("Quillfeathers p.10"), ["bk_bbb:10"]);
		assert.deepEqual(shown("Mantle & Pryce p.412"), ["bk_ddd:412"]);
	});
	it("two cites in one bracket each name their own book", () => {
		assert.deepEqual(shown("(Quillfeather 21st p.2856; Zorbel 22nd p.1982)."), ["bk_bbb:2856", "bk_aaa:1982"]);
	});
	it("a second page after 'and' belongs to the book just named", () => {
		assert.deepEqual(shown("Zorbel p.291 and p.293, then Wexford pp.5, 6"), ["bk_aaa:291", "bk_aaa:293", "bk_ccc:5", "bk_ccc:6"]);
	});
	it("a repeated page is shown once, in order of first mention", () => {
		assert.deepEqual(shown("Zorbel p.2973. Again Zorbel p.1982 and Zorbel p.2973."), ["bk_aaa:2973", "bk_aaa:1982"]);
	});
	it("the edition tells two editions of one book apart; with no edition it is ambiguous", () => {
		assert.deepEqual(shown("Tidewater 20th p.100"), ["bk_eee:100"]);
		assert.deepEqual(shown("Tidewater 19th ed. p.100"), ["bk_fff:100"]);
		assert.deepEqual(shown("Tidewater p.100"), ["ambiguous:100"]);
	});
	it("a lecture is named by its title and cited by slide", () => {
		assert.deepEqual(shown("Acute abdomen lecture, slide 7"), ["bk_ggg:7"]);
		assert.equal((resolveCitedPages("(Acute abdomen lecture, slide 7)", LIB).items[0] as { label: string }).label, "Acute abdomen lecture, slide 7");
	});
	it("a name before the clause (an earlier book, an earlier sentence) is not mistaken for the book", () => {
		assert.deepEqual(shown("Wexford says little. Zorbel p.12"), ["bk_aaa:12"]);
		assert.deepEqual(shown("As Quillfeather and others note, see Zorbel p.12"), ["bk_aaa:12"]);
	});
});

describe("what cannot be shown says so in one plain line", () => {
	it("a book that is not in the library", () => {
		const r = resolveCitedPages("Glimmerton 2019, p.4 is the source.", LIB);
		assert.equal(r.items.length, 1);
		const item = r.items[0] as { kind: string; reason: string; line: string };
		assert.equal(item.kind, "missing");
		assert.equal(item.reason, "no-book");
		assert.equal(item.line, "Couldn't show Glimmerton 2019 p.4: that book isn't in your library.");
	});
	it("a page past the end of a book that is in the library", () => {
		const item = resolveCitedPages("Zorbel 22nd p.9999", LIB).items[0] as { kind: string; reason: string; line: string };
		assert.equal(item.reason, "no-page");
		assert.equal(item.line, "Couldn't show Zorbel 22nd p.9999: your library copy of “zorbel text book 22 full” has 5,905 pages.");
		assert.equal(resolveCitedPages("Zorbel p.0", LIB).items[0]!.kind, "missing");
	});
	it("an empty library reports nothing (the teacher is not told about a library then)", () => {
		assert.deepEqual(resolveCitedPages("Zorbel 22nd p.1982", []), { items: [], more: 0 });
	});
	it("words that merely sit before a number are not books", () => {
		assert.deepEqual(shown("See Table 2 p.4, Figure 3 p.5, in chapter 12 p.6, on p.7, patient A p.8"), []);
	});
});

describe("a long message", () => {
	it(`shows at most ${MAX_PAGE_PICTURES} pictures and counts the rest`, () => {
		const text = Array.from({ length: 9 }, (_, i) => `Zorbel p.${100 + i}`).join(". ");
		const r = resolveCitedPages(text, LIB);
		assert.equal(r.items.length, MAX_PAGE_PICTURES);
		assert.equal(r.more, 3);
	});
});

describe("a page a figure card of the chat already shows", () => {
	it("is left to the figure link (never shown twice)", () => {
		const card = cardRefOf(
			{
				concept: "x",
				outcome: "image",
				caption: "c",
				keyFeature: "",
				notShown: "",
				links: [],
				brief: "b",
				image: { file: `${"a".repeat(24)}.png`, mime: "image/png", tier: "slides", source: "Your library", title: "zorbel text book 22 full p.1985", credit: "c", licence: "l" },
			} as never,
			"m1",
		);
		assert.ok(card);
		const pages = resolveCitedPages("Zorbel p.1985 and Zorbel p.1982", LIB, { cards: [card] }).items.map((i) => (i as { page: number }).page);
		assert.deepEqual(pages, [1982]);
	});
});
