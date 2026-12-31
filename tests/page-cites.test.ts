/**
 * Library mentions (medical fork): the pure rules that find "Nelson 22nd p.1982", "Nelson Fig. 379.1
 * (p.2970)", "See Nelson Fig. 210.4" in the teacher's text and name the library book each means.
 * Invented books only.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { claimAround, findLibraryMentions, findPageMarkers, mentionHref, type CiteBook } from "../src/core/index.ts";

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

/** "bookId:pages|labels" for each mention, in order. */
const shown = (text: string, books = LIB) =>
	findLibraryMentions(text, books).map((m) => `${m.book.id}:${m.pages.join(",")}|${m.labels.map((l) => `${l.kind[0]}${l.id}`).join(",")}`);
const linked = (text: string) => findLibraryMentions(text, LIB).map((m) => text.slice(m.start, m.end));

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

describe("a page mention names a library book", () => {
	it("Zorbel 22nd p.1982 → the book titled in lower case, page 1982 (the page is the PDF page)", () => {
		assert.deepEqual(shown("It can pass for a surgical abdomen (Zorbel 22nd p.1982)."), ["bk_aaa:1982|"]);
	});
	it("takes the library's own label too, as the teacher copies it", () => {
		assert.deepEqual(shown("see zorbel text book 22 full p.1985."), ["bk_aaa:1985|"]);
	});
	it("handles emphasis, years, possessives and plurals in the name", () => {
		assert.deepEqual(shown("*Wexford* 2019, p.597 and Quillfeather's 21st p.2856."), ["bk_ccc:597|", "bk_bbb:2856|"]);
		assert.deepEqual(shown("Quillfeathers p.10"), ["bk_bbb:10|"]);
		assert.deepEqual(shown("Mantle & Pryce p.412"), ["bk_ddd:412|"]);
	});
	it("two cites in one bracket each name their own book", () => {
		assert.deepEqual(shown("(Quillfeather 21st p.2856; Zorbel 22nd p.1982)."), ["bk_bbb:2856|", "bk_aaa:1982|"]);
	});
	it("a second page after 'and' belongs to the book just named", () => {
		assert.deepEqual(shown("Zorbel p.291 and p.293, then Wexford pp.5, 6"), ["bk_aaa:291,293|", "bk_ccc:5,6|"]);
	});
	it("a page with no name belongs to the book the paragraph named last", () => {
		assert.deepEqual(shown("Zorbel says growth runs in channels (p.291). It also says more (p.293)."), ["bk_aaa:291|", "bk_aaa:293|"]);
	});
	it("the edition tells two editions of one book apart; with no edition it is ambiguous and stays plain", () => {
		assert.deepEqual(shown("Tidewater 20th p.100"), ["bk_eee:100|"]);
		assert.deepEqual(shown("Tidewater 19th ed. p.100"), ["bk_fff:100|"]);
		assert.deepEqual(shown("Tidewater p.100"), []);
	});
	it("a lecture is named by its title and cited by slide", () => {
		assert.deepEqual(shown("Acute abdomen lecture, slide 7"), ["bk_ggg:7|"]);
	});
	it("a name before the clause (an earlier book, an earlier sentence) is not mistaken for the book", () => {
		assert.deepEqual(shown("Wexford says little. Zorbel p.12"), ["bk_aaa:12|"]);
		assert.deepEqual(shown("As Quillfeather and others note, see Zorbel p.12"), ["bk_aaa:12|"]);
	});
	it("a number with a dash between digits does not cut the name off", () => {
		assert.deepEqual(shown("Wexford puts the rate at about 15–35% (p.1671)."), ["bk_ccc:1671|"]);
	});
});

describe("figures and tables named with a book", () => {
	it("book, figure, then the page in brackets: one mention, one link, name included (the owner's screenshot)", () => {
		const text = "Zorbel Fig. 379.1 (p.2970) shows the look";
		assert.deepEqual(shown(text), ["bk_aaa:2970|f379.1"]);
		assert.deepEqual(linked(text), ["Zorbel Fig. 379.1 (p.2970)"]);
	});
	it("the whole bracket form with 'near': the figure may sit on a neighbouring page", () => {
		const text = "(Zorbel Fig. 210.4, near p.1983)";
		assert.deepEqual(shown(text), ["bk_aaa:1983|f210.4"]);
		assert.deepEqual(linked(text), ["Zorbel Fig. 210.4, near p.1983"]);
	});
	it("a figure with a book and no page links, to be looked up by its own number", () => {
		const text = "See Zorbel Fig. 210.4.";
		assert.deepEqual(shown(text), ["bk_aaa:|f210.4"]);
		assert.deepEqual(linked(text), ["Zorbel Fig. 210.4"]);
	});
	it("a table alone, several in one mention, and 17-21 style numbers", () => {
		assert.deepEqual(shown("Zorbel Table 27.2 lists the causes"), ["bk_aaa:|t27.2"]);
		assert.deepEqual(shown("Wexford Tables 27.2 and 27.3 (p.292)"), ["bk_ccc:292|t27.2,t27.3"]);
		assert.deepEqual(shown("*Wexford* 2019, p.597, Fig. 17-21, panel C"), ["bk_ccc:597|f17.21"]);
		assert.deepEqual(linked("*Wexford* 2019, p.597, Fig. 17-21, panel C"), ["Wexford* 2019, p.597, Fig. 17-21, panel C"]);
	});
	it("the bracket may open right at the mention: Zorbel (Fig. 3, p.4)", () => {
		assert.deepEqual(shown("Zorbel (Fig. 3.1, p.4) shows it"), ["bk_aaa:4|f3.1"]);
	});
	it("book named earlier in the same sentence or bullet carries a bare figure or table", () => {
		assert.deepEqual(shown("In Zorbel the curve is Fig. 4.1 and the criteria Table 4.2."), ["bk_aaa:|f4.1", "bk_aaa:|t4.2"]);
		assert.deepEqual(shown("Zorbel p.12 is clear. Then Fig. 5 elsewhere."), ["bk_aaa:12|"]);
	});
	it("a figure or table with no book named, or in a book that is not in the library, stays plain text", () => {
		assert.deepEqual(shown("See Table 2 p.4, Figure 3 p.5, in chapter 12 p.6, on p.7, patient A p.8"), []);
		assert.deepEqual(shown("Glimmerton 2019, Fig. 4 and p.4 is the source."), []);
		assert.deepEqual(shown("Figure 3 shows the curve."), []);
	});
	it("an empty library links nothing", () => {
		assert.deepEqual(findLibraryMentions("Zorbel 22nd p.1982 and Fig. 3", []), []);
	});
	it("a page past the end of the book is not a mention", () => {
		assert.deepEqual(shown("Zorbel 22nd p.9999"), []);
		assert.deepEqual(shown("Zorbel p.0"), []);
	});
});

describe("the sentence that makes the point", () => {
	it("is the sentence holding the mention, markdown and the citation taken out", () => {
		const text = "Growth runs in channels. Crossing lines early is common and often normal (Zorbel p.291). Later it matters.";
		const m = findLibraryMentions(text, LIB)[0]!;
		assert.equal(m.claim, "Crossing lines early is common and often normal.");
	});
	it("takes the sentence before too when the cited one is short", () => {
		const text = "Short with a good BMI means hormonal and short with a falling BMI means nutritional. See Zorbel p.292.";
		assert.match(findLibraryMentions(text, LIB)[0]!.claim, /^Short with a good BMI means hormonal/);
	});
	it("does not break on Fig. or p. inside the sentence", () => {
		const claim = claimAround("The curve in Fig. 27.3 shows height by age (Zorbel p.292). Next.", 41, 58);
		assert.match(claim, /^The curve in Fig\. 27\.3 shows height by age/);
	});
});

describe("the link a mention opens", () => {
	it("is a plain URL of the crop page naming the book, pages, figures and the sentence", () => {
		const m = findLibraryMentions("Zorbel Fig. 210.4 (p.1983) shows the aneurysm wall.", LIB)[0]!;
		const url = new URL(mentionHref(m), "http://x");
		assert.equal(url.pathname, "/cite");
		assert.equal(url.searchParams.get("b"), "bk_aaa");
		assert.equal(url.searchParams.get("p"), "1983");
		assert.equal(url.searchParams.get("f"), "figure:210.4");
		assert.match(url.searchParams.get("q") ?? "", /shows the aneurysm wall/);
	});
});
