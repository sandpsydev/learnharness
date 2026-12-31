/**
 * MENTION LINKS (medical fork): the markdown plugin that turns every mention of a page,
 * figure or table of a library book in the teacher's text (src/core/page-cites.ts finds
 * them) into a link element the chat renders as a blue link to the crop page.
 *
 * It works one block of text at a time (a paragraph, a bullet, a heading, a table cell), on the
 * block's plain words with emphasis flattened, so "*Schwartz* 2019, p.597" and "Nelson Fig.
 * 379.1 (p.2970)" are both seen whole. Code, math, existing links and the figure-card links of
 * src/core/figure-refs.ts are never touched. A mention that straddles something that cannot be
 * wrapped (a code span in the middle) is left as plain text.
 *
 * Node-free (no React, no fs), so the chat, the tests and the survey share it.
 */
import { findLibraryMentions, mentionHref, type CiteBook, type LibraryMention } from "./page-cites.ts";

/** The tag a mention is rendered as (a custom element the chat maps to a real link). */
export const LIBRARY_REF_TAG = "lh-libref";

interface MdNode {
	type: string;
	value?: string;
	children?: MdNode[];
	data?: Record<string, unknown>;
}

/** Blocks whose inline children make one run of text. */
const BLOCKS = new Set(["paragraph", "heading", "tableCell"]);
/** Never entered: code, math, links, raw html. */
const SKIP = new Set(["code", "inlineCode", "math", "inlineMath", "link", "linkReference", "definition", "html", "image", "imageReference"]);
/** Stands for something that is not words, so offsets stay honest and no mention reaches across it. */
const HOLE = "\uFFFC";
const WRAPPERS = new Set(["emphasis", "strong", "delete"]);

/** A node's words, or null when it holds anything that cannot sit inside a link. */
function plainOf(node: MdNode): string | null {
	if (node.type === "text") return node.value ?? "";
	if (WRAPPERS.has(node.type) && !node.data?.hName) {
		let out = "";
		for (const c of node.children ?? []) {
			const t = plainOf(c);
			if (t === null) return null;
			out += t;
		}
		return out;
	}
	return null;
}

interface Segment {
	node: MdNode;
	text: string;
	/** Can sit inside a link. */
	plain: boolean;
}

const segmentsOf = (children: MdNode[]): Segment[] =>
	children.map((node) => {
		const text = plainOf(node);
		return text === null ? { node, text: HOLE, plain: false } : { node, text, plain: true };
	});

const cutText = (value: string): MdNode => ({ type: "text", value });

/** Wrap [start, end) of the segments' words as one link, or null when it cannot be done cleanly. */
function wrapSpan(segs: Segment[], start: number, end: number, mention: LibraryMention): MdNode[] | null {
	const before: MdNode[] = [];
	const inner: MdNode[] = [];
	const after: MdNode[] = [];
	let at = 0;
	for (const seg of segs) {
		const s = at;
		const e = at + seg.text.length;
		at = e;
		if (e <= start) before.push(seg.node);
		else if (s >= end) after.push(seg.node);
		else {
			if (!seg.plain) return null;
			if (s >= start && e <= end) inner.push(seg.node);
			else {
				// Partly covered: only plain text can be split.
				if (seg.node.type !== "text") return null;
				const value = seg.node.value ?? "";
				const a = Math.max(start, s) - s;
				const b = Math.min(end, e) - s;
				if (a > 0) before.push(cutText(value.slice(0, a)));
				inner.push(cutText(value.slice(a, b)));
				if (b < value.length) after.push(cutText(value.slice(b)));
			}
		}
	}
	if (inner.length === 0) return null;
	const link: MdNode = {
		type: "emphasis",
		children: inner,
		data: { hName: LIBRARY_REF_TAG, hProperties: { dataHref: mentionHref(mention), dataTitle: mention.pages.length ? `${mention.book.title}, p.${mention.pages.join(", ")}` : mention.book.title } },
	};
	return [...before, link, ...after];
}

function processBlock(node: MdNode, books: ReadonlyArray<CiteBook>): void {
	const children = node.children ?? [];
	let segs = segmentsOf(children);
	const flat = segs.map((s) => s.text).join("");
	const mentions = findLibraryMentions(flat, books);
	// Last first: the earlier offsets stay valid while later links are made.
	for (const m of mentions.reverse()) {
		const claim = m.claim.replace(new RegExp(HOLE, "g"), " ").replace(/\s+/g, " ").trim();
		const next = wrapSpan(segs, m.start, m.end, { ...m, claim });
		if (!next) continue;
		node.children = next;
		segs = segmentsOf(next);
	}
}

function walk(node: MdNode, books: ReadonlyArray<CiteBook>): void {
	if (!node.children || SKIP.has(node.type)) return;
	if (BLOCKS.has(node.type)) {
		processBlock(node, books);
		return;
	}
	for (const child of node.children) walk(child, books);
}

/** The remark plugin: wraps every mention of a library book's page, figure or table in a link element. */
export function remarkLibraryMentions(options: { books: ReadonlyArray<CiteBook>; toJSON?: () => string }) {
	return (tree: MdNode) => {
		if (options.books.length > 0) walk(tree, options.books);
	};
}

/** A key that changes only when the set of books does (keeps memoized text from re-parsing every token). */
export const libraryBooksKey = (books: ReadonlyArray<CiteBook>): string => books.map((b) => `${b.id}:${b.title}:${b.pageCount}`).join("|");
