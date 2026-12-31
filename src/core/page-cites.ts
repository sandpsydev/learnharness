/**
 * CITED PAGES (medical fork): the pure rules that turn a page the teacher cites as
 * plain text ("Nelson 22nd p.1982", "*Schwartz* 2019, p.597", "Acute abdomen, slide 7")
 * into the picture of that page of the learner's library book.
 *
 * The teacher is told to cite what it reads as `book p.N`, and the library's N is
 * always the PDF page (the same number the search labels, the reader and the page
 * renderer use). So there is no printed-number layer to map: p.1982 is the 1982nd page
 * of the book's PDF. What this module does is (1) find the citations in a run of text,
 * (2) work out which library book the words before the page number name, and (3) say,
 * for each cited page, either "show this page" or, in a plain line, why it cannot be shown.
 *
 * Nothing here reads a prompt, a file or the network. Node-free (no React, no fs), so the
 * chat, the tests and the route share it.
 */
import type { LibraryBookKind } from "./contracts/library.ts";
import { bookWordsOf, type FigureCardRef } from "./figure-refs.ts";
import { citationFor } from "./library.ts";

/** What the matcher needs to know of a library book. */
export interface CiteBook {
	id: string;
	title: string;
	kind: LibraryBookKind;
	pageCount: number;
}

/** One cited page of a book that is in the library: show its picture. */
export interface CitedPageShown {
	kind: "page";
	/** `<bookId>:<page>`: one key per picture, whatever number of times the page is cited. */
	key: string;
	book: CiteBook;
	page: number;
	/** The library's own label for the page ("<title> p.N", "<lecture>, slide N"). */
	label: string;
}

/** One cited page that cannot be shown, with the plain line that says so. */
export interface CitedPageMissing {
	kind: "missing";
	key: string;
	reason: "no-book" | "ambiguous" | "no-page";
	/** The book as the teacher named it ("Nelson 22nd"). */
	name: string;
	page: number;
	line: string;
}

export type CitedPage = CitedPageShown | CitedPageMissing;

export interface CitedPageResult {
	/** Distinct cited pages in order of first mention, at most MAX_PAGE_PICTURES pictures. */
	items: CitedPage[];
	/** Cited pages that were left out only because the cap was reached. */
	more: number;
}

/** A message that cites more distinct pages than this shows the first ones and says how many more. */
export const MAX_PAGE_PICTURES = 6;
/** A range ("pp. 595-597") up to this many pages shows every page; a longer one shows its first page. */
export const MAX_RANGE_PAGES = 3;

// ─── reading the text ────────────────────────────────────────────────────────

/** A page marker and the pages it names. */
interface Marker {
	start: number;
	end: number;
	pages: number[];
}

/**
 * "p.1982", "p. 1982", "pp.288-290", "pp. 595, 596", "page 12", "slide 7".
 * The dot is required after p/pp so a stray "p" or a unit never matches.
 */
const MARKER = /(?<![A-Za-z])(?:(pp)\.|(p)\.|(pages)\s|(page)\s|(slides)\s|(slide)\s)\s*(\d{1,5})(?!\d)(?:\s*[-–—]\s*(\d{1,5})(?!\d))?((?:\s*(?:,|and|&)\s*\d{1,5}(?!\d))*)/gi;

function pagesOfMarker(m: RegExpExecArray): number[] {
	const plural = Boolean(m[1] || m[3] || m[5]);
	const first = Number(m[7]);
	const out = [first];
	if (m[8]) {
		const last = Number(m[8]);
		if (last > first && last - first + 1 <= MAX_RANGE_PAGES) for (let n = first + 1; n <= last; n++) out.push(n);
	}
	if (plural && m[9]) for (const n of m[9].matchAll(/\d{1,5}/g)) out.push(Number(n[0]));
	return [...new Set(out)].slice(0, MAX_RANGE_PAGES);
}

/** Code is never a citation: blank out fenced blocks and inline code, keeping every offset. */
function withoutCode(text: string): string {
	const blank = (s: string) => s.replace(/[^\n]/g, " ");
	return text.replace(/```[\s\S]*?(?:```|$)/g, blank).replace(/`[^`\n]*`/g, blank);
}

/** Every page marker in the text. */
export function findPageMarkers(text: string): Marker[] {
	const out: Marker[] = [];
	const clean = withoutCode(text);
	for (const m of clean.matchAll(MARKER)) {
		const exec = m as RegExpExecArray;
		out.push({ start: exec.index!, end: exec.index! + exec[0].length, pages: pagesOfMarker(exec) });
	}
	return out;
}

/** The words just before a marker that can name a book: back to the start of the clause, at most this far. */
const LOOKBACK = 70;

/** Words whose dot does not end a sentence. */
const ABBREVIATIONS = new Set(["ed", "eds", "edn", "vol", "no", "al", "fig", "figs", "ch", "sec", "cf", "ref", "dr", "mr", "mrs", "prof", "st"]);

/** The clause before a marker: after the last ";", bracket, line break, sentence end or earlier marker. */
function clauseBefore(text: string, at: number, floor: number): string {
	let seg = text.slice(Math.max(floor, at - LOOKBACK), at);
	const cut = Math.max(seg.lastIndexOf(";"), seg.lastIndexOf("("), seg.lastIndexOf(")"), seg.lastIndexOf("["), seg.lastIndexOf("]"), seg.lastIndexOf("\n"), seg.lastIndexOf("—"), seg.lastIndexOf("–"));
	if (cut >= 0) seg = seg.slice(cut + 1);
	// A sentence end, but not the dot of "ed.", "vol." or "Dr." — those stay inside the name.
	const sentence = [...seg.matchAll(/(?:([A-Za-z]*)[.]|[!?:])\s+/g)].filter((m) => !m[1] || !ABBREVIATIONS.has(m[1].toLowerCase())).at(-1);
	if (sentence) seg = seg.slice(sentence.index! + sentence[0].length);
	return seg;
}

// ─── naming the book ─────────────────────────────────────────────────────────

/** Words that appear in many titles or sentences and so never name a book on their own. */
const WEAK_WORDS = new Set(["full", "text", "review", "manual", "guide", "guidebook", "student", "students", "chapter", "section", "table", "figure", "page", "pages", "volume", "see", "also", "ref", "refs"]);

/** Capitalised words that start a sentence or label something else, never a book's name. */
const NOT_A_NAME = new Set([
	"see", "table", "fig", "figs", "figure", "figures", "chapter", "ch", "section", "sec", "box", "page", "pages", "slide", "slides", "panel", "plate", "video", "supplement", "appendix",
	"case", "patient", "step", "day", "week", "in", "on", "at", "the", "an", "and", "or", "of", "for", "from", "to", "with", "per", "via", "also", "cf", "ref", "refs", "reference",
	"references", "library", "book", "books", "text", "above", "below", "here", "there", "this", "that", "these", "those", "note", "notes", "item", "items", "line", "lines",
]);

/** A trailing edition or year on a name: "22nd", "22nd ed.", "(22nd edition)", "2019", "ed. 22", "22". */
const EDITION_TAIL = /[\s,(]*(?:\d{1,2}(?:st|nd|rd|th)(?:\s+ed(?:ition|n)?\.?)?|ed(?:ition|n)?\.?\s*\d{1,2}|(?:19|20)\d\d[a-z]?|\d{1,2})[\s,)]*$/i;

/** A word's comparison form: lower case, a plural/possessive "s" dropped ("Harrison's", "Harrisons" → "harrison"). */
const stem = (w: string): string => (w.length > 4 ? w.replace(/s$/, "") : w);

/** Lower-case words of a spoken name or a title (3+ letters), generic and weak words left out, in comparison form. */
function nameWords(text: string): Set<string> {
	const out = new Set<string>();
	for (const w of bookWordsOf(text)) if (!WEAK_WORDS.has(w)) out.add(stem(w));
	return out;
}

/** What a clause says about the book: how it names it, the edition it gives, and the words to match. */
interface Naming {
	/** The name as the teacher wrote it, edition included ("Nelson 22nd"), "" when the clause names nothing. */
	spoken: string;
	/** The name without its edition or year ("Nelson"), the words an unknown book is reported by. */
	bare: string;
	/** Comparison words of the name (`bare`), or of the whole clause when no capitalised name stands in it. */
	words: Set<string>;
	/** Comparison words of the whole clause: the second try when the name alone matches no book. */
	clauseWords: Set<string>;
	/** The clause as plain text, for a line that has no better name to give. */
	raw: string;
	/** The edition or year numbers the clause states ("22", "2019"), for telling two editions apart. */
	numbers: string[];
}

const cleanTokens = (clause: string): string[] =>
	clause
		.replace(/[*_`~]/g, " ")
		.split(/[\s]+/)
		.map((t) => t.replace(/^[(\[“"'‘]+|[)\]”"',:;]+$/g, ""))
		.filter(Boolean);

function namingOf(clause: string): Naming {
	const numbers = [...clause.matchAll(/(?<!\d)(\d{1,2})(?:st|nd|rd|th)\b|(?<!\d)((?:19|20)\d\d)(?!\d)|\bed(?:ition|n)?\.?\s*(\d{1,2})\b/gi)].map((m) => m[1] ?? m[2] ?? m[3]!);
	const clauseWords = nameWords(clause);
	const flat = clause.replace(/[*_`~]/g, "").replace(/\s+/g, " ").trim().replace(/[,:]$/, "");
	// The trailing run of name-like words, with its edition/year tail taken off.
	const noTail = flat.replace(EDITION_TAIL, "").trim();
	const tokens = cleanTokens(noTail);
	const run: string[] = [];
	for (let i = tokens.length - 1; i >= 0 && run.length < 5; i--) {
		const t = tokens[i]!;
		if (/^(?:and|of|&|de|van|von|der|la|le)$/i.test(t) && run.length > 0) {
			run.unshift(t);
			continue;
		}
		if (!/^[A-Z][A-Za-z'’.&-]+$/.test(t) && !/^[A-Z]{2,}$/.test(t)) break;
		if (NOT_A_NAME.has(t.toLowerCase())) break;
		run.unshift(t);
	}
	while (run.length > 0 && /^(?:and|of|&|de|van|von|der|la|le)$/i.test(run[0]!)) run.shift();
	const bare = run.join(" ");
	const tail = flat.slice(noTail.length).trim().replace(/^[\s,]+/, "");
	return { spoken: bare ? `${bare}${tail ? ` ${tail}` : ""}`.trim() : "", bare, words: bare ? nameWords(bare) : clauseWords, clauseWords, raw: flat, numbers };
}

type BookMatch = { book: CiteBook } | { ambiguous: true } | null;

/** The library book a clause names, or null (no book matches) / ambiguous (more than one does, equally). */
function matchBook(naming: Naming, books: ReadonlyArray<CiteBook>): BookMatch {
	const byName = matchWords(naming.words, naming.numbers, books);
	if (byName || naming.words === naming.clauseWords) return byName;
	return matchWords(naming.clauseWords, naming.numbers, books);
}

function matchWords(words: ReadonlySet<string>, numbers: ReadonlyArray<string>, books: ReadonlyArray<CiteBook>): BookMatch {
	if (words.size === 0) return null;
	const scored: Array<{ book: CiteBook; score: number }> = [];
	for (const book of books) {
		const titleWords = nameWords(book.title);
		if (titleWords.size === 0) continue;
		let hits = 0;
		for (const w of words) if (titleWords.has(w)) hits++;
		// A plain book is named by one of its words ("Nelson"); a lecture, whose title is a phrase, needs two.
		const needed = book.kind === "slidescribe" ? Math.min(2, titleWords.size) : 1;
		if (hits < needed) continue;
		// Two editions of one book: the edition the clause states breaks the tie.
		let score = hits;
		for (const n of numbers) if (new RegExp(`(?<!\\d)${n}(?!\\d)`).test(book.title)) score += 0.5;
		scored.push({ book, score });
	}
	if (scored.length === 0) return null;
	const best = Math.max(...scored.map((s) => s.score));
	const top = scored.filter((s) => s.score === best);
	return top.length === 1 ? { book: top[0]!.book } : { ambiguous: true };
}

// ─── resolving a message ─────────────────────────────────────────────────────

const plural = (n: number, one: string, many: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** The pages a figure card of this chat already shows (the figure links cover those mentions). */
function coveredByCard(book: CiteBook, page: number, cards: ReadonlyArray<FigureCardRef>): boolean {
	if (cards.length === 0) return false;
	const titleWords = bookWordsOf(book.title);
	return cards.some((c) => c.page === page && c.bookWords.size > 0 && [...c.bookWords].some((w) => titleWords.has(w)));
}

export interface ResolveOptions {
	/** The figure cards of this chat: a page one of them already shows is not shown twice. */
	cards?: ReadonlyArray<FigureCardRef>;
}

/**
 * The pages a run of text cites, resolved against the library.
 *
 * With no book in the library nothing is reported: the teacher is not told about a library
 * then, so a "p.4" it writes is general reading, not a page of the learner's own book.
 */
export function resolveCitedPages(text: string, books: ReadonlyArray<CiteBook>, options: ResolveOptions = {}): CitedPageResult {
	if (books.length === 0 || !text) return { items: [], more: 0 };
	const cards = options.cards ?? [];
	const seen = new Set<string>();
	const items: CitedPage[] = [];
	let more = 0;
	let floor = 0;
	let previous: { naming: Naming; match: BookMatch; end: number } | null = null;
	for (const marker of findPageMarkers(text)) {
		let naming = namingOf(clauseBefore(text, marker.start, floor));
		let match: BookMatch;
		if (!naming.bare && naming.clauseWords.size === 0 && previous && /^[\s,;]*(?:and|&|or)?\s*$/i.test(text.slice(previous.end, marker.start))) {
			// "Nelson p.291 and p.293": the second page belongs to the book the first one named.
			naming = previous.naming;
			match = previous.match;
		} else {
			if (!naming.bare && naming.clauseWords.size === 0) continue;
			match = matchBook(naming, books);
			if (!match && !naming.bare) continue;
		}
		previous = { naming, match, end: marker.end };
		floor = marker.end;
		for (const page of marker.pages) {
			let entry: CitedPage;
			const name = naming.spoken || naming.raw;
			if (match && "book" in match) {
				const { book } = match;
				if (page < 1 || page > book.pageCount) {
					entry = {
						kind: "missing",
						key: `${book.id}:${page}`,
						reason: "no-page",
						name,
						page,
						line: `Couldn't show ${name} p.${page}: your library copy of “${book.title}” has ${plural(book.pageCount, "page", "pages")}.`,
					};
				} else {
					if (coveredByCard(book, page, cards)) continue;
					entry = { kind: "page", key: `${book.id}:${page}`, book, page, label: citationFor(book, page) };
				}
			} else if (match) {
				entry = { kind: "missing", key: `ambiguous:${naming.bare.toLowerCase()}:${page}`, reason: "ambiguous", name, page, line: `Couldn't show ${name} p.${page}: more than one book in your library matches that name.` };
			} else {
				entry = { kind: "missing", key: `none:${naming.bare.toLowerCase()}:${page}`, reason: "no-book", name, page, line: `Couldn't show ${name} p.${page}: that book isn't in your library.` };
			}
			if (seen.has(entry.key)) continue;
			seen.add(entry.key);
			if (entry.kind === "page" && items.filter((i) => i.kind === "page").length >= MAX_PAGE_PICTURES) {
				more++;
				continue;
			}
			items.push(entry);
		}
	}
	return { items, more };
}

/** The route a cited page's picture is served from (a library page rendered on demand, then kept). */
export const citedPageImagePath = (bookId: string, page: number): string => `/api/library/pages/${bookId}/${page}`;
