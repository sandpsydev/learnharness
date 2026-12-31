/**
 * LIBRARY MENTIONS (medical fork): the pure rules that find, in the teacher's text, every
 * mention of a page, figure or table of a library book ("Nelson 22nd p.1982", "*Schwartz* 2019,
 * p.597", "Nelson Fig. 379.1 (p.2970)", "(Nelson Fig. 210.4, near p.1983)", "See Nelson Fig.
 * 210.4", "Table 27.2 and 27.3 of Nelson", "Acute abdomen, slide 7") so each can be a blue link
 * that opens the cropped figure, table or passage.
 *
 * The teacher is told to cite what it reads as `book p.N`, and the library's N is always the PDF
 * page (the same number the search labels, the reader and the page renderer use). A figure or
 * table named with a book but no page is looked up by its own number when the link is opened.
 *
 * What this module does: (1) find the mentions in a run of text, (2) work out which library book
 * the words before (or earlier in the same sentence) name, and (3) take out the sentence that
 * makes the point, which is what the crop is chosen by. A mention that cannot be tied to one
 * library book is left as plain text.
 *
 * Nothing here reads a prompt, a file or the network. Node-free (no React, no fs), so the
 * chat, the tests and the routes share it.
 */
import type { LibraryBookKind } from "./contracts/library.ts";
import { bookWordsOf } from "./figure-refs.ts";
import { citationFor } from "./library.ts";
import { findLabelMarkers, type ItemLabel } from "./page-regions.ts";

/** What the matcher needs to know of a library book. */
export interface CiteBook {
	id: string;
	title: string;
	kind: LibraryBookKind;
	pageCount: number;
}

/** A range ("pp. 595-597") up to this many pages names every page; a longer one names its first page. */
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
	// "Nelson (Fig. 3, p.4)": the bracket opens right at the mention, so the name is before it.
	const open = /[(\[]\s*$/.exec(text.slice(Math.max(floor, at - 4), at));
	if (open) at -= open[0].length;
	let seg = text.slice(Math.max(floor, at - LOOKBACK), at).replace(/(\d)[–—](\d)/g, "$1-$2");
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
	"references", "as", "by", "per", "according", "like", "than", "but", "so", "if", "when", "while", "after", "before", "because", "since", "both", "all", "now", "then", "again", "next", "first", "second", "third", "see", "library", "book", "books", "text", "above", "below", "here", "there", "this", "that", "these", "those", "note", "notes", "item", "items", "line", "lines",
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

// ─── mentions ────────────────────────────────────────────────────────────────

/** One mention in a run of text: where it is and what it names. */
export interface LibraryMention {
	/** Span of the link text in the run: the book name when it stands right before, through the last marker. */
	start: number;
	end: number;
	book: CiteBook;
	/** The pages the mention names (empty when only a figure or table is named). */
	pages: number[];
	/** Figures and tables it names. */
	labels: ItemLabel[];
	/** The sentence (or bullet) that makes the point, citation and markdown taken out: what the crop is chosen by. */
	claim: string;
}

/** Only separators between two markers of one mention ("Fig. 379.1 (p.2970)", "Fig. 210.4, near p.1983", "p.597, Fig. 17-21 and panel C"). */
const JOINER = /^[\s,;:·()\[\]–—-]*(?:(?:and|or|near|on|at|in|around|about|see|also|from|of|panel\s+[A-Ha-h]|&)\b[\s,;:·()\[\]–—-]*)*$/i;
/** A bare "panel C" after a figure is part of the mention. */
const PANEL = /^\s*,?\s*panels?\s+[A-Ha-h](?![A-Za-z])/i;

interface RawMarker {
	start: number;
	end: number;
	pages: number[];
	labels: ItemLabel[];
}

function markersIn(text: string): RawMarker[] {
	const out: RawMarker[] = [...findPageMarkers(text).map((m) => ({ ...m, labels: [] as ItemLabel[] })), ...findLabelMarkers(withoutCode(text)).map((m) => ({ ...m, pages: [] as number[] }))];
	return out.sort((a, b) => a.start - b.start || b.end - a.end).filter((m, i, all) => !all.slice(0, i).some((o) => m.start < o.end && o.start < m.end));
}

/** Sentence end: a stop or ?!, then space and a capital, a digit or an opening mark, not after "Fig." and the like. */
function sentenceBounds(text: string, at: number, to: number): { from: number; to: number } {
	let from = 0;
	for (const m of text.slice(0, at).matchAll(/([A-Za-z]*)[.!?](?:["”’)\]]*)\s+(?=[A-Z0-9(“"*_])|\n+/g)) {
		if (m[1] && ABBREVIATIONS.has(m[1].toLowerCase())) continue;
		if (/^\d+$/.test(m[1] ?? "") && m[0].startsWith(`${m[1]}.`)) continue;
		from = m.index! + m[0].length;
	}
	let end = text.length;
	for (const m of text.slice(to).matchAll(/([A-Za-z]*)[.!?](?:["”’)\]]*)(?:\s+(?=[A-Z0-9(“"*_])|$)|\n+/g)) {
		if (m[1] && ABBREVIATIONS.has(m[1].toLowerCase())) continue;
		if (/^(?:p|pp)$/i.test(m[1] ?? "")) continue;
		end = to + m.index! + m[0].length;
		break;
	}
	return { from, to: end };
}

const CLAIM_MAX = 420;

/** The sentence that holds a mention, markdown and the mention's own words taken out, with the sentence before when it is short. */
export function claimAround(text: string, start: number, end: number, markers: ReadonlyArray<{ start: number; end: number }> = []): string {
	let { from, to } = sentenceBounds(text, start, end);
	const clean = (a: number, b: number): string => {
		let out = "";
		let at = a;
		for (const m of markers.filter((m) => m.start < b && m.end > a).sort((x, y) => x.start - y.start)) {
			out += text.slice(at, Math.max(at, m.start));
			at = Math.max(at, m.end);
		}
		out += text.slice(at, b);
		return out
			.replace(/[*_`~#>|]/g, " ")
			.replace(/[(\[]\s*[,;:.]*\s*[)\]]/g, " ")
			.replace(/\s+([.,;:!?])/g, "$1")
			.replace(/\s+/g, " ")
			.trim();
	};
	let claim = clean(from, to);
	if (claim.split(/\s+/).length < 7 && from > 0) {
		const before = sentenceBounds(text, Math.max(0, from - 1), Math.max(0, from - 1));
		claim = `${clean(before.from, from)} ${claim}`.trim();
	}
	return claim.length > CLAIM_MAX ? claim.slice(0, CLAIM_MAX) : claim;
}

/**
 * The mentions of library books in a run of text (one paragraph or bullet), in order.
 *
 * A marker run ("Fig. 379.1 (p.2970)") takes its book from the words just before it, back to
 * the start of the clause. With none, it takes the book named earlier in the same sentence or
 * bullet ("Nelson p.291 and p.293", "Nelson: Fig. 3, then Table 2"). With no book in the
 * library, or a name that fits none or several, nothing is reported.
 */
export function findLibraryMentions(text: string, books: ReadonlyArray<CiteBook>): LibraryMention[] {
	if (books.length === 0 || !text) return [];
	const markers = markersIn(text);
	if (markers.length === 0) return [];
	const runs: RawMarker[][] = [];
	for (const m of markers) {
		const last = runs[runs.length - 1];
		const prev = last?.[last.length - 1];
		const gap = prev ? text.slice(prev.end, m.start) : "";
		if (prev && gap.length <= 24 && (JOINER.test(gap) || gap.trim() === "")) last!.push(m);
		else runs.push([m]);
	}
	const out: LibraryMention[] = [];
	let floor = 0;
	let earlier: { book: CiteBook; end: number } | null = null;
	for (const run of runs) {
		let start = run[0]!.start;
		let end = run[run.length - 1]!.end;
		const panel = PANEL.exec(text.slice(end));
		if (panel) end += panel[0].length;
		// "(p.2970)": a bracket opened inside the mention is closed with it.
		const span = text.slice(start, end);
		if ((span.match(/\(/g)?.length ?? 0) > (span.match(/\)/g)?.length ?? 0) && text[end] === ")") end++;
		const clauseFloor = floor;
		const naming = namingOf(clauseBefore(text, start, clauseFloor));
		let book: CiteBook | null = null;
		if (naming.bare || naming.clauseWords.size > 0) {
			const match = matchBook(naming, books);
			if (match && "book" in match) book = match.book;
			// A name that fits several books, or none, is not guessed at; neither is a name-less clause that merely mentions something.
			if (!book && naming.bare) {
				floor = end;
				continue;
			}
		}
		// A page with no name ("... (p.737)") belongs to the book the paragraph named last; a bare figure or table only within its sentence.
		const sameSentence = !/[.!?]["”’)\]]*\s/.test(text.slice(earlier?.end ?? 0, start));
		if (!book && earlier && (sameSentence || run.some((m) => m.pages.length > 0))) book = earlier.book;
		floor = end;
		if (!book) continue;
		earlier = { book, end };
		// The link takes in the book's name when it stands right before the marker ("Nelson Fig. 379.1").
		if (naming.bare) {
			const before = text.slice(Math.max(clauseFloor, start - 90), start);
			const at = before.toLowerCase().lastIndexOf(naming.bare.toLowerCase());
			if (at >= 0 && /^[\s,(*_]*(?:\d{1,2}(?:st|nd|rd|th)(?:\s+ed(?:ition|n)?\.?)?|(?:19|20)\d\d[a-z]?)?[\s,(]*$/i.test(before.slice(at + naming.bare.length))) start = Math.max(0, start - before.length) + at;
		}
		const pages = [...new Set(run.flatMap((m) => m.pages))].filter((n) => n >= 1 && n <= book!.pageCount);
		const labels = run.flatMap((m) => m.labels).filter((l, i, all) => all.findIndex((o) => o.kind === l.kind && o.id === l.id) === i);
		if (run.some((m) => m.pages.length > 0) && pages.length === 0 && labels.length === 0) continue;
		out.push({ start, end, book, pages, labels, claim: claimAround(text, run[0]!.start, run[run.length - 1]!.end, [...markers, { start, end }]) });
	}
	return out;
}

/** The link a mention opens: a page of its own that works the crop out when it is opened. */
export function mentionHref(m: Pick<LibraryMention, "book" | "pages" | "labels" | "claim">): string {
	const q = new URLSearchParams({ b: m.book.id });
	if (m.pages.length) q.set("p", m.pages.join(","));
	if (m.labels.length) q.set("f", m.labels.map((l) => `${l.kind}:${l.id}`).join(","));
	if (m.claim) q.set("q", m.claim);
	return `/cite?${q.toString()}`;
}

/** The library's own label for a mention ("<title> p.N", "<lecture>, slide N") for plain lines and titles. */
export const mentionTitle = (m: Pick<LibraryMention, "book" | "pages" | "labels">): string =>
	m.pages.length ? citationFor(m.book, m.pages[0]!) : m.book.title;
