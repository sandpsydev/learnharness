/**
 * PAGE REGIONS (medical fork): given the layout of one library page (src/core/page-layout.ts)
 * and the sentence of a lesson that cites it, find the box worth showing: the figure or table
 * with its caption, or the paragraph (with its heading) that supports the sentence. This is
 * the free, deterministic part of "show only what the teacher is talking about"; a model look
 * (src/agent/library/page-look.ts) is asked only when this cannot be sure.
 *
 * The rules that never bend:
 *  - A region is a real box (left, right, top, bottom). A two-column page is never cut as a
 *    full-width band, so the neighbouring column is not shown.
 *  - Nothing is cut in half: a figure takes its labels and caption, a table its title, rows
 *    and footnote, a paragraph its heading. When unsure the box takes slightly more.
 *  - No confident region means no region (the caller shows a link), never the whole page.
 *
 * Pure arithmetic on numbers: no fs, no pdf library, no model. Invented pages test it.
 */
import { tokenize } from "./library.ts";
import { boxHeight, boxWidth, overlapX, overlapY, unionOf, type Box, type LayoutLine, type PageLayout } from "./page-layout.ts";

export type RegionKind = "figure" | "table" | "text";

/** A region of a page worth showing. Coordinates are page points, top-left origin. */
export interface PageRegion {
	box: Box;
	kind: RegionKind;
	/** What it is, in a few words ("Fig. 27.3", "Table 64.2", "Abnormal Growth"). */
	title: string;
	/** How the region was found. */
	how: "label" | "text" | "model";
}

export interface ItemLabel {
	kind: "figure" | "table" | "box";
	/** Normalised number: "27.3" for "Fig. 27.3", "27-3" and "27.3". */
	id: string;
}

// ─── what a sentence asks for ────────────────────────────────────────────────

const LABEL_WORDS = "fig(?:ure)?s?|tables?|box(?:es)?";
const NUMBER = String.raw`[A-Z]?\d+(?:\s?[.\-–]\s?\d+)*[A-Za-z]?`;
const LABEL_RE = new RegExp(String.raw`\b(${LABEL_WORDS})\b\.?\s*(${NUMBER}(?:\s*(?:,|and|&|–|-|to)\s*${NUMBER})*)`, "gi");

const kindOfWord = (w: string): ItemLabel["kind"] => (/^tab/i.test(w) ? "table" : /^box/i.test(w) ? "box" : "figure");
const normaliseId = (s: string): string => s.toLowerCase().replace(/\s+/g, "").replace(/[–\-]/g, ".").replace(/^([a-z]?)0+(?=\d)/, "$1");

/** Where a sentence names figures or tables: each marker's span and the items it names. */
export function findLabelMarkers(text: string): Array<{ start: number; end: number; labels: ItemLabel[] }> {
	const out: Array<{ start: number; end: number; labels: ItemLabel[] }> = [];
	for (const m of text.matchAll(new RegExp(LABEL_RE.source, "gi"))) {
		const kind = kindOfWord(m[1]!);
		const labels: ItemLabel[] = [];
		// "Tables 27.2 and 27.3" names two; a bare "27-3" is one number with a dash, not a range.
		for (const part of m[2]!.split(/\s*(?:,|and|&)\s*/i).filter(Boolean)) {
			const id = normaliseId(part);
			if (id && !labels.some((o) => o.id === id)) labels.push({ kind, id });
		}
		if (labels.length) out.push({ start: m.index!, end: m.index! + m[0].length, labels });
	}
	return out;
}

/** The figures and tables a sentence names: "Fig. 210.2", "Tables 27.2 and 27.3", "Box 3". */
export function labelsIn(text: string): ItemLabel[] {
	const out: ItemLabel[] = [];
	for (const m of findLabelMarkers(text)) for (const l of m.labels) if (!out.some((o) => o.kind === l.kind && o.id === l.id)) out.push(l);
	return out;
}

// ─── the page model ──────────────────────────────────────────────────────────

export interface PageBlock {
	kind: "para" | "heading";
	box: Box;
	lines: LayoutLine[];
	text: string;
	col: number;
}

export interface PageObject {
	kind: "figure" | "table" | "box";
	label: ItemLabel | null;
	title: string;
	/** Everything that belongs to it: picture or rows, labels, caption, footnote. */
	box: Box;
	/** True when the extent was worked out with some doubt (a table without rules or fill). */
	doubtful: boolean;
	text: string;
	lines: LayoutLine[];
}

export interface PageModel {
	layout: PageLayout;
	/** Running text size in points. */
	body: number;
	/** The text columns, left to right (one for a single-column page). */
	columns: Array<{ x0: number; x1: number }>;
	/** Text lines of the page, page furniture (running heads, folios) left out. */
	lines: LayoutLine[];
	blocks: PageBlock[];
	objects: PageObject[];
	/** Clusters of pictures and drawn shapes (figures, charts, fills). */
	graphics: Box[];
	/** Rectangles that hold text (a shaded box, a panel). */
	containers: Box[];
	/** There is no readable text layer: a scanned page. */
	scanned: boolean;
}

const mid = (b: Box) => ({ x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 });
const area = (b: Box) => Math.max(0, boxWidth(b)) * Math.max(0, boxHeight(b));
const intersects = (a: Box, b: Box) => overlapX(a, b) > 0 && overlapY(a, b) > 0;
const interArea = (a: Box, b: Box) => overlapX(a, b) * overlapY(a, b);
const grow = (b: Box, by: number): Box => ({ x0: b.x0 - by, y0: b.y0 - by, x1: b.x1 + by, y1: b.y1 + by });
const contains = (outer: Box, inner: Box, slack = 0) => inner.x0 >= outer.x0 - slack && inner.x1 <= outer.x1 + slack && inner.y0 >= outer.y0 - slack && inner.y1 <= outer.y1 + slack;
const insideFraction = (inner: Box, outer: Box) => (area(inner) > 0 ? interArea(inner, outer) / area(inner) : 0);

/** The most common line size, by characters. */
function bodySizeOf(lines: LayoutLine[]): number {
	const by = new Map<number, number>();
	for (const l of lines) if (!l.rotated) by.set(Math.round(l.size * 2) / 2, (by.get(Math.round(l.size * 2) / 2) ?? 0) + l.text.length);
	let best = 9;
	let n = -1;
	for (const [size, count] of by) if (count > n) [best, n] = [size, count];
	return best;
}

/** Running heads and folios: short lines in the top or bottom margin band. */
function isFurniture(l: LayoutLine, h: number): boolean {
	if (l.rotated) return false;
	if (!(l.y1 < h * 0.06 || l.y0 > h * 0.958) || l.text.length >= 90) return false;
	// A long lowercase sentence fragment hugging the margin is the first or last line of a column, not a running head.
	const letters = l.text.replace(/[^A-Za-z]/g, "");
	const upper = letters.replace(/[^A-Z]/g, "").length;
	const sentence = l.text.length >= 40 && letters.length >= 30 && upper / letters.length < 0.12 && !/^\s*\d+\s|\s\d+\s*$/.test(l.text);
	return !sentence;
}

/** Union boxes that touch (within `gap` points) into clusters. */
function cluster(boxes: Box[], gap: number): Box[] {
	const parent = boxes.map((_, i) => i);
	const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
	const cell = 48;
	const grid = new Map<string, number[]>();
	const keys = (b: Box) => {
		const ks: string[] = [];
		for (let gx = Math.floor((b.x0 - gap) / cell); gx <= Math.floor((b.x1 + gap) / cell); gx++) for (let gy = Math.floor((b.y0 - gap) / cell); gy <= Math.floor((b.y1 + gap) / cell); gy++) ks.push(`${gx},${gy}`);
		return ks;
	};
	boxes.forEach((b, i) => {
		const g = grow(b, gap / 2);
		const seen = new Set<number>();
		for (const k of keys(b)) {
			for (const j of grid.get(k) ?? []) {
				if (seen.has(j)) continue;
				seen.add(j);
				if (intersects(g, grow(boxes[j]!, gap / 2))) parent[find(i)] = find(j);
			}
			(grid.get(k) ?? grid.set(k, []).get(k)!).push(i);
		}
	});
	const groups = new Map<number, Box[]>();
	boxes.forEach((b, i) => (groups.get(find(i)) ?? groups.set(find(i), []).get(find(i))!).push(b));
	return [...groups.values()].map((g) => unionOf(g)!);
}

/** Gaps in the running text that split the page into columns. */
function columnsOf(lines: LayoutLine[], body: number, graphics: Box[], width: number, panelOf: (g: Box) => boolean): Array<{ x0: number; x1: number }> {
	const text = lines.filter((l) => !l.rotated && Math.abs(l.size - body) <= 1.5 && l.text.length > 12 && !graphics.some((g) => !panelOf(g) && insideFraction(l, g) > 0.6));
	if (text.length < 8) return [{ x0: 0, x1: width }];
	const x0 = Math.min(...text.map((l) => l.x0));
	const x1 = Math.max(...text.map((l) => l.x1));
	const narrow = text.filter((l) => boxWidth(l) < (x1 - x0) * 0.58);
	if (narrow.length < 8) return [{ x0, x1 }];
	const step = 2;
	const cover: number[] = [];
	for (let x = x0; x <= x1; x += step) cover.push(narrow.filter((l) => l.x0 <= x && l.x1 >= x).length);
	const slack = Math.max(1, Math.floor(narrow.length * 0.03));
	const cuts: Array<{ from: number; to: number }> = [];
	let run: number | null = null;
	for (let i = 0; i <= cover.length; i++) {
		const empty = i < cover.length && cover[i]! <= slack;
		if (empty && run === null) run = i;
		if (!empty && run !== null) {
			const from = x0 + run * step;
			const to = x0 + (i - 1) * step;
			if (to - from >= 8 && from > x0 + (x1 - x0) * 0.15 && to < x1 - (x1 - x0) * 0.15) cuts.push({ from, to });
			run = null;
		}
	}
	// A real gutter has a fair share of the lines on each side.
	const real = cuts.filter((c) => narrow.filter((l) => l.x1 <= c.from + 2).length >= 6 && narrow.filter((l) => l.x0 >= c.to - 2).length >= 6);
	const columns: Array<{ x0: number; x1: number }> = [];
	let left = x0;
	for (const c of real) {
		columns.push({ x0: left, x1: c.from });
		left = c.to;
	}
	columns.push({ x0: left, x1 });
	return columns;
}

const CAPTION_RE = new RegExp(String.raw`^\s*(${LABEL_WORDS}|algorithm|chart|plate|diagram)\b\.?\s*(${NUMBER})(?![\d])`, "i");

interface Caption {
	line: LayoutLine;
	label: ItemLabel | null;
	kind: PageObject["kind"];
	words: string;
}

function captionOf(l: LayoutLine, body: number): Caption | null {
	if (l.rotated) return null;
	const m = CAPTION_RE.exec(l.text);
	if (!m) return null;
	const styled = l.bold || l.size < body - 0.4 || l.size > body + 0.8 || /^(?:FIG|TABLE|BOX|CHART|PLATE|ALGORITHM|DIAGRAM)/.test(l.text);
	if (!styled) return null;
	const word = m[1]!.toLowerCase();
	const kind: PageObject["kind"] = /^tab/.test(word) ? "table" : /^box/.test(word) ? "box" : "figure";
	return { line: l, label: kind === "box" || kind === "table" || /^fig/.test(word) ? { kind: kindOfWord(word), id: normaliseId(m[2]!) } : null, kind, words: l.text };
}

/** The figure or table a line of page text is the caption of ("Fig. 27.3 Height-for-age…"), or null. Used to find a numbered item in a whole book. */
export function captionLabelOfLine(text: string): ItemLabel | null {
	const m = CAPTION_RE.exec(text);
	if (!m) return null;
	const word = m[1]!.toLowerCase();
	return word.startsWith("alg") || word.startsWith("cha") || word.startsWith("pla") || word.startsWith("dia") ? null : { kind: kindOfWord(word), id: normaliseId(m[2]!) };
}

/** True when two numbers name one item ("17.25a" and "17.25"). */
export const sameItemId = (a: string, b: string): boolean => a === b || a.replace(/[a-z]$/, "") === b.replace(/[a-z]$/, "");

const sentenceEnd = /[.!?:;)\]]["”’)]*$/;
const bulletStart = /^\s*(?:[•▪■●○◦·–—-]|\(?\d{1,2}[.)]|\(?[a-zA-Z][.)])\s/;

/** Does `b` look like text of the running paragraph flow (not a label, cell or caption)? */
const isBodyLine = (l: LayoutLine, body: number) => !l.rotated && l.size >= body - 0.5 && l.text.length > 25;

function textOf(lines: LayoutLine[]): string {
	return lines.reduce((s, l) => (s ? (s.endsWith("-") ? s.slice(0, -1) : `${s} `) : "") + l.text, "");
}

/** Read a page layout into columns, blocks, figures and tables. */
export function analysePage(layout: PageLayout): PageModel {
	const { width, height } = layout;
	const real = layout.lines.filter((l) => l.text.trim().length > 0);
	// Rotated text right on the page edge is a chapter or part tab, not a label of anything.
	const lines = real.filter((l) => !isFurniture(l, height) && !(l.rotated && (l.x1 < width * 0.09 || l.x0 > width * 0.91)));
	const body = bodySizeOf(lines);
	const textChars = lines.reduce((s, l) => s + l.text.length, 0);

	// Graphics: pictures plus drawn shapes, minus page-wide backgrounds, margin furniture and hairlines.
	const pageArea = width * height;
	const furnitureBand = (b: Box) => b.y1 < height * 0.056 || b.y0 > height * 0.962;
	// A shaded or ruled box that holds running text (a "Morphology" panel beside a figure) is a panel, not part of any picture.
	const holdsText = (b: Box) => boxWidth(b) >= 100 && boxHeight(b) >= 28 && lines.filter((l) => !l.rotated && Math.abs(l.size - body) <= 1.2 && l.text.length > 20 && insideFraction(l, b) > 0.8).length >= 5;
	const solid = [...layout.images, ...layout.shapes].filter((b) => {
		if (furnitureBand(b)) return false;
		if (!layout.images.includes(b) && holdsText(b)) return false;
		// A chapter or part tab on the page edge is margin furniture, not a picture.
		if (boxWidth(b) < 45 && (b.x1 < width * 0.1 || b.x0 > width * 0.9)) return false;
		if (area(b) > pageArea * 0.8 || (boxWidth(b) > width * 0.9 && boxHeight(b) > height * 0.9)) return false;
		return Math.min(boxWidth(b), boxHeight(b)) >= 1.2 || Math.max(boxWidth(b), boxHeight(b)) < 6 ? true : false;
	});
	const graphics = cluster(solid, 6).filter((c) => boxWidth(c) >= 24 && boxHeight(c) >= 24);
	const containers = layout.shapes.filter((b) => boxWidth(b) >= 100 && boxHeight(b) >= 28 && area(b) < pageArea * 0.6 && !furnitureBand(b));
	// A shaded or boxed panel that is mostly running text ("Morphology" boxes beside a figure) is not part of a picture.
	const textPanel = (g: Box): boolean =>
		lines.filter((l) => !l.rotated && Math.abs(l.size - body) <= 1 && l.text.length > 20 && insideFraction(l, g) > 0.8).length >= 5;
	const columns = columnsOf(lines, body, graphics, width, textPanel);

	const colOf = (b: Box): number => {
		const c = mid(b).x;
		const spans = columns.slice(1).some((col, i) => b.x0 < columns[i]!.x1 - 3 && b.x1 > col.x0 + 3);
		if (spans) return -1;
		let best = 0;
		let bestD = Infinity;
		columns.forEach((col, i) => {
			const d = c < col.x0 ? col.x0 - c : c > col.x1 ? c - col.x1 : 0;
			if (d < bestD) [best, bestD] = [i, d];
		});
		return best;
	};
	const extentOf = (b: Box): { x0: number; x1: number } => {
		const c = colOf(b);
		if (c < 0) return { x0: columns[0]!.x0, x1: columns[columns.length - 1]!.x1 };
		return { x0: Math.min(columns[c]!.x0, b.x0), x1: Math.max(columns[c]!.x1, b.x1) };
	};

	// ── captions and the objects they belong to ──
	const captions = lines.map((l) => captionOf(l, body)).filter((c): c is Caption => c !== null);
	const taken = new Set<LayoutLine>();
	const objects: PageObject[] = [];
	for (const cap of captions) {
		if (taken.has(cap.line)) continue;
		const full = colOf(cap.line) < 0 || boxWidth(cap.line) > (columns[columns.length - 1]!.x1 - columns[0]!.x0) * 0.62;
		const ext = full ? { x0: columns[0]!.x0, x1: columns[columns.length - 1]!.x1 } : extentOf(cap.line);
		// The caption's own continuation lines: left-aligned under it, tight, about its size.
		const capLines = [cap.line];
		for (const l of lines) {
			const last = capLines[capLines.length - 1]!;
			if (l.y0 < last.y0 + 1 || taken.has(l) || l.rotated || captionOf(l, body)) continue;
			if (l.y0 - last.y1 > Math.max(2.2, 0.45 * last.size) || l.y0 - last.y1 < -3) continue;
			if (Math.abs(l.x0 - cap.line.x0) > 8 || l.x0 > ext.x1 || l.x1 < ext.x0) continue;
			// Same size, or a smaller second line in the same weight (a large bold caption head over small bold lines).
			const smaller = capLines.length >= 1 && cap.line.bold && l.size < cap.line.size && l.size >= cap.line.size * 0.6 && l.size <= last.size + 1.3;
			if ((Math.abs(l.size - cap.line.size) > 1.3 && !smaller) || (l.bold && !last.bold)) continue;
			if (capLines.length >= 12) break;
			capLines.push(l);
		}
		const capBox = unionOf(capLines)!;
		let box = capBox;
		let doubtful = false;
		const fromCaption = (g: Box) => (g.y1 <= capBox.y0 + 14 ? Math.max(0, capBox.y0 - g.y1) : g.y0 >= capBox.y1 - 14 ? Math.max(0, g.y0 - capBox.y1) : Infinity);
		if (cap.kind === "table") {
			// A table sits under its title. A shaded or ruled box wins; else the small-print rows.
			const under = (c: Box) => c.y0 >= capBox.y0 - 8 && c.y0 <= capBox.y1 + 24 && overlapX(c, ext) > Math.min(boxWidth(ext), boxWidth(c)) * 0.5 && c.y1 > capBox.y1 + 6;
			// A table's body is not a photograph: a cluster that is mostly one picture is left to the figures.
			const flat = graphics.filter((g) => !layout.images.some((im) => interArea(im, g) > area(g) * 0.3));
			const holder = [...containers, ...flat].filter(under).sort((a, b) => area(b) - area(a))[0];
			if (holder) box = unionOf([capBox, holder])!;
			else {
				const rows = tableRows(lines, capBox, ext, body, taken, columns);
				box = unionOf([capBox, ...rows.lines])!;
				doubtful = rows.doubtful;
			}
			const foot = footnotesBelow(lines, box, ext, body);
			if (foot.length) box = unionOf([box, ...foot])!;
		} else {
			// A figure: the nearest picture or drawing in the caption's extent, above or below, with what touches it.
			const near = graphics
				.filter((g) => !textPanel(g) && overlapX(g, ext) > Math.min(boxWidth(g), boxWidth(ext)) * 0.35 && fromCaption(g) < 60)
				.sort((a, b) => fromCaption(a) - fromCaption(b));
			const first = near[0];
			if (!first) doubtful = true;
			else {
				const below = mid(first).y > mid(capBox).y;
				let obj = first;
				const textBetween = (a: Box, b: Box) => {
					const top = Math.min(a.y1, b.y1);
					const bot = Math.max(a.y0, b.y0);
					return bot > top && lines.some((l) => (isBodyLine(l, body) || captionOf(l, body)) && l.y0 >= top - 1 && l.y1 <= bot + 1 && overlapX(l, ext) > 0 && !graphics.some((g) => insideFraction(l, g) > 0.5));
				};
				for (let round = 0; round < 8; round++) {
					const more = graphics.filter((g) => !contains(obj, g, 1) && !textPanel(g) && (below ? g.y0 >= capBox.y1 - 14 : g.y1 <= capBox.y0 + 14) && overlapX(g, ext) > 0 && (overlapY(grow(g, 10), obj) > 0 || (Math.abs(g.y0 - obj.y1) < 70 && !textBetween(obj, g)) || (Math.abs(g.y1 - obj.y0) < 70 && !textBetween(obj, g))) && fromCaption(g) < 700);
					if (more.length === 0) break;
					obj = unionOf([obj, ...more])!;
				}
				// A wide figure whose caption sits in one column (a chart at the left, its values, the caption at the right):
				// when it already straddles the gutter, take the pictures beside it in the same rows, up to the next running text.
				if (columns.filter((c) => Math.min(c.x1, obj.x1) - Math.max(c.x0, obj.x0) > 15).length > 1) {
					for (let round = 0; round < 3; round++) {
						const side = graphics.filter((g) => !contains(obj, g, 1) && !textPanel(g) && overlapY(g, obj) >= boxHeight(g) * 0.6 && (g.x1 <= obj.x0 ? obj.x0 - g.x1 : g.x0 - obj.x1) < 150 && g.y0 >= obj.y0 - 20 && g.y1 <= Math.max(obj.y1, capBox.y1) + 20);
						const ok = side.filter((g) => {
							const gap: Box = g.x1 <= obj.x0 ? { x0: g.x1, x1: obj.x0, y0: Math.min(g.y0, obj.y0), y1: Math.max(g.y1, obj.y1) } : { x0: obj.x1, x1: g.x0, y0: Math.min(g.y0, obj.y0), y1: Math.max(g.y1, obj.y1) };
							return !lines.some((l) => isBodyLine(l, body) && l.text.length > 30 && insideFraction(l, gap) > 0.5);
						});
						if (ok.length === 0) break;
						obj = unionOf([obj, ...ok])!;
					}
				}
				box = unionOf([capBox, obj, ...labelsAround(lines, obj, body, taken)])!;
			}
		}
		for (const l of lines) if (insideFraction(l, grow(box, 1)) > 0.55) taken.add(l);
		objects.push({
			kind: cap.kind,
			label: cap.label,
			title: capTitle(cap),
			box,
			doubtful,
			text: textOf(lines.filter((l) => insideFraction(l, grow(box, 1)) > 0.55)),
			lines: lines.filter((l) => insideFraction(l, grow(box, 1)) > 0.55),
		});
	}
	// A picture with no caption of its own (a plate, a slide) is still a figure: lines inside it are its labels.
	for (const g of graphics) {
		if (objects.some((o) => overlapY(o.box, g) > 0 && overlapX(o.box, g) > boxWidth(g) * 0.5)) continue;
		if (boxWidth(g) < 60 || boxHeight(g) < 50) continue;
		const labels = labelsAround(lines, g, body, taken);
		const box = unionOf([g, ...labels])!;
		const inside = lines.filter((l) => !taken.has(l) && insideFraction(l, grow(box, 1)) > 0.55);
		for (const l of inside) taken.add(l);
		objects.push({ kind: "figure", label: null, title: "", box, doubtful: false, text: textOf(inside), lines: inside });
	}

	// ── paragraphs from the remaining text ──
	const free = lines.filter((l) => !taken.has(l) && !l.rotated);
	const blocks: PageBlock[] = [];
	const groups = new Map<number, LayoutLine[]>();
	for (const l of free) (groups.get(colOf(l)) ?? groups.set(colOf(l), []).get(colOf(l))!).push(l);
	for (const [col, group] of groups) {
		group.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
		const ext = col < 0 ? { x0: columns[0]!.x0, x1: columns[columns.length - 1]!.x1 } : columns[col]!;
		let cur: LayoutLine[] = [];
		const flush = () => {
			if (cur.length === 0) return;
			const box = unionOf(cur)!;
			const head = cur.length <= 3 && cur.every((l) => l.bold || l.size >= body + 0.8 || (l.text === l.text.toUpperCase() && /[A-Z]{3}/.test(l.text))) && textOf(cur).length <= 110;
			blocks.push({ kind: head ? "heading" : "para", box, lines: cur, text: textOf(cur), col });
			cur = [];
		};
		for (const l of group) {
			const prev = cur[cur.length - 1];
			if (prev) {
				const gap = l.y0 - prev.y1;
				const indent = l.x0 - ext.x0 > Math.max(5, 0.7 * l.size);
				const prevShort = prev.x1 < ext.x1 - 2.2 * prev.size;
				const apart = gap > 0.55 * l.size || gap < -prev.size * 0.8 || Math.abs(l.size - prev.size) > 0.8 || l.bold !== prev.bold || bulletStart.test(l.text) || (indent && (sentenceEnd.test(prev.text) || prevShort)) || (prevShort && sentenceEnd.test(prev.text)) || l.x0 - prev.x1 > 0;
				if (apart) flush();
			}
			cur.push(l);
		}
		flush();
	}
	blocks.sort((a, b) => a.box.y0 - b.box.y0 || a.box.x0 - b.box.x0);

	return { layout, body, columns, lines, blocks, objects, graphics, containers, scanned: textChars < 40, };
}

function capTitle(c: Caption): string {
	const m = CAPTION_RE.exec(c.words);
	return m ? c.words.slice(0, m[0].length).replace(/\s+/g, " ").trim() : c.words.slice(0, 40);
}

/** Lines that are labels of a picture: inside it, or hugging it in a small or short run, never a body paragraph. */
function labelsAround(lines: LayoutLine[], obj: Box, body: number, taken: Set<LayoutLine>): LayoutLine[] {
	let box = obj;
	const picked = new Set<LayoutLine>();
	for (let round = 0; round < 3; round++) {
		const reach = grow(box, round === 0 ? 3 : 10);
		let added = false;
		for (const l of lines) {
			if (picked.has(l) || taken.has(l) || !intersects(l, reach)) continue;
			const inside = insideFraction(l, grow(box, 2)) > 0.5;
			// A label hugging the picture: turned, small print, or a few plain words that stay within its width.
			const hugging = overlapX(l, grow(obj, 12)) >= boxWidth(l) * 0.9 && (l.rotated || l.size < body - 0.4 || (l.text.length <= 26 && !l.bold && !isBodyLine(l, body)));
			if (inside || hugging) {
				picked.add(l);
				box = unionOf([box, l])!;
				added = true;
			}
		}
		if (!added) break;
	}
	return [...picked];
}

/** Rows of a table that has neither a shaded box nor rules: the small-print lines under its title. */
function tableRows(lines: LayoutLine[], cap: Box, ext: { x0: number; x1: number }, body: number, taken: Set<LayoutLine>, columns: Array<{ x0: number; x1: number }>): { lines: LayoutLine[]; doubtful: boolean } {
	const out: LayoutLine[] = [];
	let last = cap;
	const under = lines.filter((l) => l.y0 >= cap.y1 - 1 && !taken.has(l) && overlapX(l, ext) > 0.5 * boxWidth(l) && !captionOf(l, body)).sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
	let small = 0;
	for (const l of under) {
		if (l.y0 - last.y1 > Math.max(14, 1.9 * l.size)) break;
		if (isBodyLine(l, body) && l.size >= body - 0.1 && boxWidth(l) > 0.75 * (ext.x1 - ext.x0) && !l.bold && l.text.length > 50) break;
		out.push(l);
		if (l.size < body - 0.4) small++;
		if (l.y1 > last.y1) last = l;
	}
	return { lines: out, doubtful: out.length === 0 || small < out.length * 0.5 || columns.length === 0 };
}

const FOOT = /^(?:\*|†|‡|§|¶|a\b|b\b|abbreviations?|from\b|data from|source|modified from|adapted from|reproduced|reprinted|used with|courtesy|note)/i;

/** Footnote or source lines right under a table. */
function footnotesBelow(lines: LayoutLine[], box: Box, ext: { x0: number; x1: number }, body: number): LayoutLine[] {
	const out: LayoutLine[] = [];
	let last = box;
	for (const l of lines.filter((x) => x.y0 >= box.y1 - 1 && overlapX(x, ext) > 0.5 * boxWidth(x)).sort((a, b) => a.y0 - b.y0)) {
		if (l.y0 - last.y1 > Math.max(10, 1.2 * l.size) || l.size > body - 0.3 && out.length === 0 && !FOOT.test(l.text)) break;
		if (l.size > body + 0.3) break;
		if (out.length === 0 && !(FOOT.test(l.text) || l.size < body - 0.4)) break;
		out.push(l);
		last = l;
		if (out.length >= 6) break;
	}
	return out;
}

// ─── finding the region for a sentence ───────────────────────────────────────

export interface Claim {
	/** The sentence (or bullet) of the lesson that cites the page, markdown and the citation removed. */
	text: string;
	/** Figures and tables the sentence names. */
	labels: ItemLabel[];
}

const FIGURE_WORDS = /\b(?:fig(?:ure)?s?|image|picture|photo(?:graph)?|chart|graph|curve|diagram|algorithm|flow ?chart|map|plot|illustration|x-?ray|scan|film|histolog\w*|ecg|radiograph)\b/i;
const TABLE_WORDS = /\b(?:tables?|criteria|classification|grading|staging|scale|score|stages?|list)\b/i;

export interface Located {
	regions: PageRegion[];
	/** True when the regions can be shown as they are; false when a model look should confirm or find one. */
	sure: boolean;
	/** The candidates the page offers, for a model that must choose. */
	why: string;
}

const MIN_WEIGHT_TOKENS = 3;

function termsOf(text: string): string[] {
	return [...new Set(tokenize(text).filter((t) => t.length >= 3 || /\d/.test(t)))];
}

const sameId = sameItemId;

/** The region for a claim, from the page's own structure and words. */
export function locateRegions(model: PageModel, claim: Claim, forceId?: number): Located {
	if (model.scanned) return { regions: [], sure: false, why: "scanned" };
	const regions: PageRegion[] = [];

	// 1. A figure or table the sentence names, found by its caption.
	for (const label of claim.labels) {
		const obj = model.objects.find((o) => o.label && o.label.kind === label.kind && sameId(o.label.id, label.id)) ?? model.objects.find((o) => o.label && (label.kind === "box" || o.label.kind === "box") && sameId(o.label.id, label.id) && o.kind === "box");
		if (obj) regions.push({ box: obj.box, kind: obj.kind === "table" ? "table" : "figure", title: obj.title, how: "label" });
	}
	if (regions.length > 0) {
		const doubt = model.objects.some((o) => o.doubtful && regions.some((r) => r.box === o.box));
		return { regions: regions.slice(0, 2), sure: !doubt, why: "named" };
	}

	// 2. Otherwise the block of the page whose words the sentence uses.
	type Candidate = { id: number; kind: RegionKind; box: Box; title: string; terms: Set<string>; source: PageBlock | PageObject };
	const candidates: Candidate[] = [];
	model.blocks.forEach((b, i) => candidates.push({ id: i, kind: "text", box: b.box, title: b.kind === "heading" ? b.text : "", terms: new Set(termsOf(b.text)), source: b }));
	model.objects.forEach((o, i) => candidates.push({ id: 1000 + i, kind: o.kind === "table" ? "table" : "figure", box: o.box, title: o.title, terms: new Set(termsOf(o.text)), source: o }));
	const wanted = termsOf(claim.text);
	if (wanted.length === 0 || candidates.length === 0) return { regions: [], sure: false, why: "no words" };
	const df = new Map<string, number>();
	for (const c of candidates) for (const t of c.terms) df.set(t, (df.get(t) ?? 0) + 1);
	const present = wanted.filter((t) => df.has(t));
	const weight = (t: string) => Math.log(1 + candidates.length / ((df.get(t) ?? 0) + 0.5)) * (/\d/.test(t) ? 1.6 : 1);
	const total = present.reduce((s, t) => s + weight(t), 0);
	if (present.length < MIN_WEIGHT_TOKENS || total <= 0) return { regions: [], sure: false, why: "few shared words" };
	const wantsFigure = FIGURE_WORDS.test(claim.text);
	const wantsTable = TABLE_WORDS.test(claim.text);
	const scored = candidates
		.map((c) => {
			let hit = 0;
			let n = 0;
			for (const t of present) if (c.terms.has(t)) [hit, n] = [hit + weight(t), n + 1];
			const bonus = c.kind === "figure" && wantsFigure ? 1.12 : c.kind === "table" && (wantsTable || wantsFigure) ? 1.08 : 1;
			return { c, cov: Math.min(1, (hit / total) * bonus), n };
		})
		.sort((a, b) => b.cov - a.cov);
	const best = forceId === undefined ? scored[0]! : (scored.find((s) => s.c.id === forceId) ?? scored[0]!);
	const second = scored.find((s) => s !== best);
	if (best.n < MIN_WEIGHT_TOKENS || best.cov < 0.34) return { regions: [], sure: false, why: "weak match" };

	const bestText = scored.find((s) => s.c.kind === "text");
	// A figure or table picked only by its caption words must clearly beat the best paragraph, unless the sentence asks for a figure.
	const objectWins = best.c.kind !== "text" && (wantsFigure || wantsTable || !bestText || best.cov >= bestText.cov * 1.3);
	if (best.c.kind !== "text" && !objectWins && bestText) return locateRegions(model, { ...claim, text: claim.text }, bestText.c.id);
	if (best.c.kind !== "text") {
		const obj = best.c.source as PageObject;
		const clear = best.cov >= 0.5 && (!second || best.cov >= second.cov * 1.2);
		return { regions: [{ box: obj.box, kind: best.c.kind, title: obj.title, how: "text" }], sure: clear && !obj.doubtful, why: "caption words" };
	}

	// A paragraph: with the heading above it, its neighbours when they carry the point too, and the box it sits in.
	const block = best.c.source as PageBlock;
	const sameCol = model.blocks.filter((b) => b.col === block.col).sort((a, b) => a.box.y0 - b.box.y0);
	const at = sameCol.indexOf(block);
	const picked = [block];
	const score = (b: PageBlock) => scored.find((s) => s.c.source === b)?.cov ?? 0;
	for (let i = at - 1; i >= 0; i--) {
		const b = sameCol[i]!;
		const near = picked[0]!.box.y0 - b.box.y1 < model.body * 1.3;
		if (!near) break;
		if (b.kind === "heading" || score(b) >= best.cov * 0.5) picked.unshift(b);
		else break;
		if (b.kind === "heading") break;
	}
	for (let i = at + 1; i < sameCol.length; i++) {
		const b = sameCol[i]!;
		const near = b.box.y0 - picked[picked.length - 1]!.box.y1 < model.body * 1.3;
		if (!near || b.kind === "heading" || score(b) < best.cov * 0.5) break;
		picked.push(b);
	}
	let box = unionOf(picked.map((b) => b.box))!;
	// A column's own extent only counts when the page really has columns; a single wide "column" (text on one side of a figure) adds nothing.
	const col = block.col >= 0 && model.columns[block.col]!.x1 - model.columns[block.col]!.x0 < model.layout.width * 0.62 ? model.columns[block.col]! : null;
	if (col) box = { ...box, x0: Math.min(box.x0, col.x0), x1: Math.max(box.x1, col.x1) };
	const holder = model.containers.filter((c) => contains(grow(c, 3), box) && area(c) < area(box) * 1.9 + 4000 && boxWidth(c) < boxWidth(box) * 1.5 + 30 && boxHeight(c) < boxHeight(box) * 2 + 40).sort((a, b) => area(a) - area(b))[0];
	if (holder) box = unionOf([box, holder])!;
	const head = picked.find((b) => b.kind === "heading");
	const crowded = second !== undefined && second.cov > best.cov * 0.88 && !picked.some((b) => b === (second.c.source as PageBlock)) && second.c.kind === "text";
	const sure = best.cov >= 0.52 && !crowded && boxHeight(box) < model.layout.height * 0.6;
	return { regions: [{ box, kind: "text", title: head?.text ?? "", how: "text" }], sure, why: "paragraph words" };
}

// ─── finishing a box ─────────────────────────────────────────────────────────

/**
 * The final box: whole lines and pictures that the box only partly covers are taken in, and a
 * little air is added on every side, but never so far that the neighbour's text comes in.
 */
export function finishBox(model: PageModel, raw: Box): Box {
	const { width, height } = model.layout;
	let box = { x0: Math.max(0, raw.x0), y0: Math.max(0, raw.y0), x1: Math.min(width, raw.x1), y1: Math.min(height, raw.y1) };
	const parts: Array<{ b: Box; min: number }> = [
		...model.lines.map((b) => ({ b: b as Box, min: 0.2 })),
		...model.graphics.map((b) => ({ b, min: 0.12 })),
		...model.objects.map((o) => ({ b: o.box, min: 0.25 })),
	];
	const start = area(box);
	for (let i = 0; i < 4; i++) {
		let changed = false;
		for (const p of parts) {
			const f = insideFraction(p.b, box);
			if (f > p.min && f < 0.999) {
				const next = unionOf([box, p.b])!;
				if (area(next) <= start * 1.7 + 6000) {
					box = next;
					changed = true;
				}
			}
		}
		if (!changed) break;
	}
	// Air: up to 5 points, at most half the gap to anything that is not inside the box and shares its rows or columns.
	const others = parts.map((p) => p.b).filter((b) => insideFraction(b, box) < 0.5);
	const room = (side: "x0" | "y0" | "x1" | "y1"): number => {
		let r = 5;
		for (const o of others) {
			if (side === "y0" && overlapX(o, box) > 0 && o.y0 < box.y0 && o.y1 <= box.y0 + 3) r = Math.min(r, (box.y0 - o.y1) / 2);
			if (side === "y1" && overlapX(o, box) > 0 && o.y1 > box.y1 && o.y0 >= box.y1 - 3) r = Math.min(r, (o.y0 - box.y1) / 2);
			if (side === "x0" && overlapY(o, box) > 0 && o.x0 < box.x0 && o.x1 <= box.x0 + 3) r = Math.min(r, (box.x0 - o.x1) / 2);
			if (side === "x1" && overlapY(o, box) > 0 && o.x1 > box.x1 && o.x0 >= box.x1 - 3) r = Math.min(r, (o.x0 - box.x1) / 2);
		}
		return Math.max(0, r);
	};
	return { x0: Math.max(0, box.x0 - room("x0")), y0: Math.max(0, box.y0 - room("y0")), x1: Math.min(width, box.x1 + room("x1")), y1: Math.min(height, box.y1 + room("y1")) };
}

/**
 * Does the finished box slice through a picture or a line of text (a sign the region is wrong or
 * unfinished), or hold less than two lines of words (a stray fragment)? Then the free pass is not sure.
 */
export function looksCutOrTiny(model: PageModel, box: Box, kind: RegionKind): boolean {
	for (const g of model.graphics) {
		const f = insideFraction(g, box);
		const atEdge = g.x0 > model.layout.width * 0.9 || g.x1 < model.layout.width * 0.1; // a chapter tab or a margin bar
		if (f > 0.1 && f < 0.96 && area(g) > 2500 && !atEdge) return true;
	}
	let inside = 0;
	for (const l of model.lines) {
		const f = insideFraction(l, box);
		if (f > 0.1 && f < 0.9) return true;
		if (f >= 0.9) inside++;
	}
	return kind === "text" && inside < 2;
}

/** A model's rough box (0..1 of the page) snapped outward to whole lines, pictures and captioned objects. */
export function snapFractionBox(model: PageModel, f: { left: number; top: number; right: number; bottom: number }, kind?: RegionKind): Box | null {
	const { width, height } = model.layout;
	const rough: Box = { x0: Math.min(f.left, f.right) * width, x1: Math.max(f.left, f.right) * width, y0: Math.min(f.top, f.bottom) * height, y1: Math.max(f.top, f.bottom) * height };
	if (!(boxWidth(rough) > 12 && boxHeight(rough) > 12)) return null;
	// A figure or table the model points at, when the page's own captioned object is mostly inside its box: that object, not the loose box.
	if (kind === "figure" || kind === "table") {
		const mine = model.objects
			.filter((o) => (kind === "table" ? o.kind === "table" : o.kind !== "table") && insideFraction(o.box, rough) >= 0.6 && area(o.box) >= area(rough) * 0.2)
			.sort((a, b) => insideFraction(b.box, rough) - insideFraction(a.box, rough) || area(b.box) - area(a.box))[0];
		if (mine) return mine.box;
	}
	const grabbed: Box[] = [rough];
	for (const o of model.objects) if (insideFraction(o.box, rough) >= 0.3 || interArea(o.box, rough) / Math.min(area(o.box), area(rough)) >= 0.5) grabbed.push(o.box);
	for (const g of model.graphics) if (insideFraction(g, rough) >= 0.35) grabbed.push(g);
	for (const l of model.lines) if (insideFraction(l, rough) >= 0.35) grabbed.push(l);
	const snapped = unionOf(grabbed)!;
	if (model.lines.length === 0 && model.graphics.length === 0) {
		// A scanned page: no lines to snap to, so give the model's own box a generous margin.
		return { x0: Math.max(0, rough.x0 - width * 0.03), x1: Math.min(width, rough.x1 + width * 0.03), y0: Math.max(0, rough.y0 - height * 0.025), y1: Math.min(height, rough.y1 + height * 0.025) };
	}
	return snapped;
}
