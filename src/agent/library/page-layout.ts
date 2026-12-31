/**
 * READING A PAGE'S LAYOUT (medical fork): the free, deterministic first step of "show only the
 * figure or paragraph a cited page is about". One pdfjs pass over one page gives the text
 * lines with their boxes, where pictures are painted, and the bounds of drawn shapes (the
 * chart lines, table rules and fills a page is made of). No model, no network, no render.
 *
 * What comes out is the plain `PageLayout` of src/core/page-layout.ts; the arithmetic on it
 * lives in src/core/page-regions.ts.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import type { Box, LayoutLine, PageLayout } from "../../core/page-layout.ts";
import { standardFontsDir } from "../subagents/pdf-ops.ts";

type Matrix = [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** `m` applied first, then `ctm` (PDF's "concatenate": the new matrix goes on the left). */
function multiply(m: ReadonlyArray<number>, ctm: Matrix): Matrix {
	const [a, b, c, d, e, f] = m as [number, number, number, number, number, number];
	return [
		a * ctm[0] + b * ctm[2],
		a * ctm[1] + b * ctm[3],
		c * ctm[0] + d * ctm[2],
		c * ctm[1] + d * ctm[3],
		e * ctm[0] + f * ctm[2] + ctm[4],
		e * ctm[1] + f * ctm[3] + ctm[5],
	];
}

const apply = (m: Matrix, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

type Toplevel = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
type PdfDoc = Awaited<ReturnType<Toplevel["getDocument"]>["promise"]>;
type PdfPage = Awaited<ReturnType<PdfDoc["getPage"]>>;

/** One painted thing, in page (user-space) coordinates, before the flip to top-left. */
interface Painted {
	kind: "image" | "shape";
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

/** The corners of the unit square (an image) or of a path's own bounds, carried through the matrix. */
function boundsThrough(m: Matrix, x0: number, y0: number, x1: number, y1: number): Omit<Painted, "kind"> {
	const pts = [apply(m, x0, y0), apply(m, x1, y0), apply(m, x0, y1), apply(m, x1, y1)];
	const xs = pts.map((p) => p[0]);
	const ys = pts.map((p) => p[1]);
	return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

/** pdfjs hands the min/max of a path as a typed array or a plain object: read either. */
function minMaxOf(raw: unknown): [number, number, number, number] | null {
	if (!raw || typeof raw !== "object") return null;
	const r = raw as Record<number, number>;
	const v = [r[0], r[1], r[2], r[3]];
	return v.every((n) => typeof n === "number" && Number.isFinite(n)) ? (v as [number, number, number, number]) : null;
}

/** Everything painted on a page that is not text: raster images and the bounds of filled or stroked paths. */
async function paintedThings(page: PdfPage, pdfjs: Toplevel): Promise<Painted[]> {
	const { OPS } = pdfjs;
	const list = await page.getOperatorList();
	const out: Painted[] = [];
	let ctm: Matrix = IDENTITY;
	const stack: Matrix[] = [];
	const painting = new Set<number>([OPS.stroke, OPS.closeStroke, OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
	const images = new Set<number>([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintImageXObjectRepeat, ].filter((n): n is number => typeof n === "number"));
	for (let i = 0; i < list.fnArray.length; i++) {
		const fn = list.fnArray[i]!;
		const args = list.argsArray[i] as unknown[] | null;
		if (fn === OPS.save) stack.push(ctm);
		else if (fn === OPS.restore) ctm = stack.pop() ?? IDENTITY;
		else if (fn === OPS.transform && Array.isArray(args) && args.length >= 6) ctm = multiply(args as number[], ctm);
		else if (fn === OPS.paintFormXObjectBegin && Array.isArray(args)) {
			stack.push(ctm);
			if (Array.isArray(args[0]) || (args[0] && typeof args[0] === "object")) {
				const m = Array.from({ length: 6 }, (_, k) => Number((args[0] as Record<number, number>)[k]));
				if (m.every(Number.isFinite)) ctm = multiply(m, ctm);
			}
		} else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() ?? IDENTITY;
		else if (images.has(fn)) out.push({ kind: "image", ...boundsThrough(ctm, 0, 0, 1, 1) });
		else if (fn === OPS.constructPath && Array.isArray(args) && painting.has(args[0] as number)) {
			// pdfjs folds the painting operator into the path (args[0]); a path only used to clip (endPath) is not drawn.
			const mm = minMaxOf(args[2]);
			if (mm) out.push({ kind: "shape", ...boundsThrough(ctm, mm[0], mm[1], mm[2], mm[3]) });
		}
	}
	return out;
}

/** A font's own name ("ABCDEF+Helvetica-Bold") when pdfjs has loaded it, else "". */
function fontNameOf(page: PdfPage, loadedName: string): string {
	try {
		const font = page.commonObjs.get(loadedName) as { name?: string } | undefined;
		return typeof font?.name === "string" ? font.name : "";
	} catch {
		return "";
	}
}

const BOLD = /bold|black|heavy|semibold|demi|\bbd\b|-bd|extrabold/i;

interface Item {
	str: string;
	x0: number;
	x1: number;
	/** Baseline, top-left origin. */
	base: number;
	size: number;
	bold: boolean;
	rotated: boolean;
}

/** Join items into lines: same baseline, close together in x. Cells far apart stay separate lines. */
function linesOf(items: Item[]): LayoutLine[] {
	const horizontal = items.filter((i) => !i.rotated && i.size > 0).sort((a, b) => a.base - b.base || a.x0 - b.x0);
	const rows: Item[][] = [];
	for (const it of horizontal) {
		const row = rows.find((r) => Math.abs(r[0]!.base - it.base) <= Math.max(1, Math.min(r[0]!.size, it.size) * 0.35));
		if (row) row.push(it);
		else rows.push([it]);
	}
	const lines: LayoutLine[] = [];
	for (const row of rows) {
		row.sort((a, b) => a.x0 - b.x0);
		let cur: Item[] = [];
		const flush = () => {
			const text = cur.map((i) => i.str).join("").replace(/\s+/g, " ").trim();
			if (text) {
				const size = Math.max(...cur.filter((i) => i.str.trim()).map((i) => i.size), 0) || cur[0]!.size;
				const first = cur.find((i) => i.str.trim()) ?? cur[0]!;
				const base = cur.reduce((s, i) => s + i.base, 0) / cur.length;
				lines.push({
					text,
					x0: Math.min(...cur.map((i) => i.x0)),
					x1: Math.max(...cur.map((i) => i.x1)),
					y0: base - size * 0.88,
					y1: base + size * 0.27,
					size,
					bold: first.bold,
				});
			}
			cur = [];
		};
		for (const it of row) {
			const prev = cur[cur.length - 1];
			if (prev && it.x0 - prev.x1 > Math.max(prev.size, it.size) * 0.9) flush();
			cur.push(it);
		}
		flush();
	}
	for (const it of items.filter((i) => i.rotated && i.str.trim())) {
		lines.push({ text: it.str.trim(), x0: it.x0, x1: it.x1, y0: it.base - it.size, y1: it.base, size: it.size, bold: it.bold, rotated: true });
	}
	return lines.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
}

/** The layout of one page of an opened pdfjs document, or null for a page it cannot read. */
export async function readPageLayout(doc: PdfDoc, pageNo: number, pdfjs: Toplevel): Promise<PageLayout | null> {
	const page = await doc.getPage(pageNo);
	if (page.rotate % 360 !== 0) return null;
	const viewport = page.getViewport({ scale: 1 });
	const flipX = (x: number) => x - (viewport.viewBox[0] ?? 0);
	const flipY = (y: number) => viewport.height - (y - (viewport.viewBox[1] ?? 0));
	const painted = await paintedThings(page, pdfjs);
	const content = await page.getTextContent();
	const items: Item[] = [];
	for (const raw of content.items) {
		if (!("str" in raw) || typeof raw.str !== "string" || raw.str === "") continue;
		const [a, b, , d, e, f] = raw.transform as number[];
		const size = Math.hypot(a ?? 0, b ?? 0) || Math.abs(d ?? 0);
		const rotated = Math.abs(b ?? 0) > size * 0.3 || Math.abs(a ?? 0) < size * 0.7;
		const width = Number(raw.width) || 0;
		const x0 = flipX(e ?? 0);
		const base = flipY(f ?? 0);
		const bold = BOLD.test(fontNameOf(page, raw.fontName));
		if (rotated) {
			// A turned run spends its width along y: keep a box big enough to protect it.
			const extent = Math.abs(width);
			const goingUp = (b ?? 0) > 0;
			items.push({ str: raw.str, x0: x0 - size * 0.25, x1: x0 + size * 0.85, base: goingUp ? base : base + extent, size: extent || size, bold, rotated: true });
		} else items.push({ str: raw.str, x0, x1: x0 + width, base, size, bold, rotated: false });
	}
	const toBox = (p: Omit<Painted, "kind">): Box => ({ x0: flipX(p.x0), x1: flipX(p.x1), y0: flipY(p.y1), y1: flipY(p.y0) });
	const keep = (b: Box) => b.x1 > b.x0 - 0.01 && b.y1 > b.y0 - 0.01 && b.x1 > 0 && b.y1 > 0 && b.x0 < viewport.width && b.y0 < viewport.height;
	return {
		width: viewport.width,
		height: viewport.height,
		lines: linesOf(items),
		images: painted.filter((p) => p.kind === "image").map(toBox).filter(keep),
		shapes: painted.filter((p) => p.kind === "shape").map(toBox).filter(keep),
	};
}

/** Open a PDF once and read the layout of several of its pages (the file is read whole, so ask for all you need together). */
export async function readPageLayouts(pdfPath: string, pages: ReadonlyArray<number>): Promise<Map<number, PageLayout | null>> {
	const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
	const data = new Uint8Array(fs.readFileSync(path.resolve(pdfPath)));
	const task = pdfjs.getDocument({ data, standardFontDataUrl: standardFontsDir(), verbosity: 0 });
	const doc = await task.promise;
	const out = new Map<number, PageLayout | null>();
	try {
		for (const n of pages) {
			if (n < 1 || n > doc.numPages) {
				out.set(n, null);
				continue;
			}
			try {
				out.set(n, await readPageLayout(doc, n, pdfjs));
			} catch {
				out.set(n, null);
			}
		}
	} finally {
		await task.destroy().catch(() => {});
	}
	return out;
}
