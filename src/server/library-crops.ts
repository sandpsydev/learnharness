/**
 * LIBRARY CROPS (medical fork): the server side of "a blue mention in a lesson opens just the
 * figure, table or passage". When the learner opens such a link (and not before: nothing is
 * drawn or paid for until a click) this works out, for each page the mention names, the box
 * to show, draws only that box at a readable resolution, and keeps it beside the book
 * (`data/library/<bookId>/crops/`, `layout/`, deleted with the book) so the next click is instant.
 *
 * Finding the box, in this order:
 *  1. the page's own layout (text positions, picture and drawing bounds): a named figure or
 *     table by its caption, otherwise the block whose words the lesson sentence uses. Free.
 *  2. only when that is not sure: one look by the vision slot's model, once per page and
 *     sentence, its answer kept. The model's rough box is snapped outward to whole lines,
 *     pictures and captions.
 *  3. otherwise no box: the page then says so in one line and shows the full page.
 *
 * A figure or table named with a book but no page is found by its own number in the book's
 * text. Lecture slides are never cropped (a slide is the figure).
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { readPageLayouts } from "../agent/library/page-layout.ts";
import { lookAtPage, type PageLookResult } from "../agent/library/page-look.ts";
import { cropBox } from "../agent/image-processing/crop.ts";
import type { PiEngine } from "../agent/models.ts";
import { getHeadless, type HeadlessApi } from "../agent/subagents/headless.ts";
import type { LibraryBook, LibraryChunk } from "../core/contracts/library.ts";
import type { LibraryStore } from "../core/ports.ts";
import { analysePage, captionLabelOfLine, finishBox, labelsIn, locateRegions, looksCutOrTiny, sameItemId, snapFractionBox, type ItemLabel, type PageModel, type PageRegion } from "../core/page-regions.ts";
import type { Box, PageLayout } from "../core/page-layout.ts";
import { libraryVisionEngine } from "./library.ts";
import { inQueue } from "./library-pages.ts";
import { stores } from "./stores.ts";

/** A crop is drawn so it is at least this wide in pixels where the page allows (readable at 390 px on a 3x phone). */
export const CROP_TARGET_PX = 1150;
export const CROP_MIN_DPI = 150;
export const CROP_MAX_DPI = 300;
/** How far from the cited page a named figure may sit ("near p.1983"). */
export const NEAR_PAGES = 3;

export interface CropDeps {
	store: Pick<LibraryStore, "getBook" | "pdfPath" | "readChunks" | "fingerprint">;
	root: string;
	headless: () => HeadlessApi;
	/** Is the vision slot ready for a model look? */
	lookReady: () => boolean;
	/** The model look. */
	look: (png: Uint8Array, claim: string) => Promise<PageLookResult> | null;
}

const defaultDeps = (): CropDeps => ({
	store: stores.libraryStore,
	root: PATHS.library,
	headless: getHeadless,
	lookReady: () => libraryVisionEngine() !== null,
	look: (png, claim) => {
		const engine: PiEngine | null = libraryVisionEngine();
		return engine ? lookAtPage({ engine, png, claim }) : null;
	},
});

export interface CropRequest {
	bookId: string;
	pages: number[];
	labels: ItemLabel[];
	claim: string;
}

export interface CropItem {
	page: number;
	/** "crop": only the box; "page": the full page, because nothing could be found with confidence. */
	mode: "crop" | "page";
	kind: "figure" | "table" | "text" | "slide" | "page";
	title: string;
	how: "label" | "text" | "model" | "none";
	/** Where the crop picture is, when there is one. */
	hash?: string;
	/** Plain-words note for this item (why the full page is shown, a figure that was not found). */
	note?: string;
}

export type CropAnswer =
	| { ok: true; book: { id: string; title: string; kind: LibraryBook["kind"] }; items: CropItem[]; note?: string }
	| { ok: false; status: 400 | 404 | 500; error: string };

const KINDS = new Set(["figure", "table", "box"]);

/** The figures and tables a link names ("figure:210.4,table:27.2"); anything that is not a plain number is dropped. */
export function parseCropLabels(raw: string | null): ItemLabel[] {
	const out: ItemLabel[] = [];
	for (const part of (raw ?? "").split(",").slice(0, 4)) {
		const [kind, id] = part.split(":");
		if (kind && id && KINDS.has(kind) && /^[a-z]?\d{1,4}(?:\.\d{1,4}){0,3}[a-z]?$/i.test(id)) out.push({ kind: kind as ItemLabel["kind"], id: id.toLowerCase() });
	}
	return out;
}

const ID_RE = /^bk_[a-z0-9]+$/;
const sha = (s: string, n = 12) => createHash("sha1").update(s).digest("hex").slice(0, n);

// ─── finding a numbered figure or table in a book ────────────────────────────

const indexCache = new Map<string, { print: string; byLabel: Map<string, number[]> }>();

/** Pages whose text has a line that starts like the caption of each figure or table, by "kind:id". */
function captionIndex(deps: CropDeps, bookId: string): Map<string, number[]> {
	const print = deps.store.fingerprint(bookId);
	const hit = indexCache.get(bookId);
	if (hit && hit.print === print) return hit.byLabel;
	const byLabel = new Map<string, number[]>();
	let chunks: LibraryChunk[] = [];
	try {
		chunks = deps.store.readChunks(bookId);
	} catch {
		/* no text: nothing to find by */
	}
	for (const c of chunks) {
		for (const line of c.text.split("\n")) {
			const label = captionLabelOfLine(line.trim());
			if (!label) continue;
			const key = `${label.kind}:${label.id.replace(/[a-z]$/, "")}`;
			const pages = byLabel.get(key) ?? [];
			if (!pages.includes(c.page)) pages.push(c.page);
			byLabel.set(key, pages);
		}
	}
	indexCache.set(bookId, { print, byLabel });
	return byLabel;
}

/** Candidate pages for a numbered item, nearest to `hint` first (page order without one). */
export function pagesOfLabel(deps: CropDeps, bookId: string, label: ItemLabel, hint?: number): number[] {
	const pages = captionIndex(deps, bookId).get(`${label.kind}:${label.id.replace(/[a-z]$/, "")}`) ?? [];
	return hint === undefined ? [...pages].sort((a, b) => a - b) : [...pages].sort((a, b) => Math.abs(a - hint) - Math.abs(b - hint) || a - b);
}

// ─── layout, cached ──────────────────────────────────────────────────────────

const dir = (deps: CropDeps, bookId: string, sub: string) => path.join(deps.root, bookId, sub);

function readJson<T>(file: string): T | null {
	try {
		return JSON.parse(fs.readFileSync(file, "utf8")) as T;
	} catch {
		return null;
	}
}

function keep(deps: CropDeps, bookId: string, file: string, data: string | Uint8Array): void {
	try {
		// Never recreate the folder of a book removed while this was being worked out.
		if (!fs.existsSync(path.join(deps.root, bookId))) return;
		fs.mkdirSync(path.dirname(file), { recursive: true });
		const temp = `${file}.${process.pid}.tmp`;
		fs.writeFileSync(temp, data);
		fs.renameSync(temp, file);
	} catch (err) {
		console.warn("[library] couldn't keep a crop file:", err);
	}
}

/** The model of a page, from the kept layout or read now. Null for a page that cannot be read. */
async function modelOf(deps: CropDeps, bookId: string, pages: number[]): Promise<Map<number, PageModel | null>> {
	const out = new Map<number, PageModel | null>();
	const missing: number[] = [];
	for (const p of pages) {
		const kept = readJson<PageLayout>(path.join(dir(deps, bookId, "layout"), `${p}.json`));
		if (kept) out.set(p, analysePage(kept));
		else missing.push(p);
	}
	if (missing.length) {
		const read = await readPageLayouts(deps.store.pdfPath(bookId), missing);
		for (const p of missing) {
			const layout = read.get(p) ?? null;
			if (layout) keep(deps, bookId, path.join(dir(deps, bookId, "layout"), `${p}.json`), JSON.stringify(layout));
			out.set(p, layout ? analysePage(layout) : null);
		}
	}
	return out;
}

// ─── one page ────────────────────────────────────────────────────────────────

interface Decision {
	mode: "crop" | "page";
	regions: Array<{ box: Box; kind: PageRegion["kind"]; title: string; how: PageRegion["how"] }>;
	/** The model was asked (kept so it is not asked again). */
	looked?: boolean;
}

async function decide(deps: CropDeps, bookId: string, page: number, model: PageModel | null, claim: string, labels: ItemLabel[]): Promise<Decision> {
	const key = sha(`${claim}|${labels.map((l) => `${l.kind}${l.id}`).join(",")}`);
	const file = path.join(dir(deps, bookId, "crops"), `${page}-${key}.json`);
	const kept = readJson<Decision>(file);
	if (kept) return kept;
	let decision: Decision = { mode: "page", regions: [] };
	let final = true;
	if (model) {
		const found = locateRegions(model, { text: claim, labels });
		const finished = found.regions.map((r) => ({ box: finishBox(model, r.box), kind: r.kind, title: r.title, how: r.how }));
		if (found.sure && finished.length > 0 && !finished.some((r) => looksCutOrTiny(model, r.box, r.kind))) decision = { mode: "crop", regions: finished };
		else if (deps.lookReady()) {
			const looked = await modelLook(deps, bookId, page, model, claim);
			// A failed look is not kept: the next click may succeed. A look that found nothing is.
			if (looked === null) final = false;
			else if (looked.length) decision = { mode: "crop", looked: true, regions: looked };
			else decision = { mode: "page", looked: true, regions: [] };
		} else final = false;
	}
	if (final) keep(deps, bookId, file, JSON.stringify(decision));
	return decision;
}

/** The model's boxes, [] when it found nothing, null when the call failed. */
async function modelLook(deps: CropDeps, bookId: string, page: number, model: PageModel, claim: string): Promise<Decision["regions"] | null> {
	let png: Uint8Array | null = null;
	try {
		const [r] = await deps.headless().renderPdfPages(deps.store.pdfPath(bookId), [page], { dpi: 110 });
		png = r?.png ? new Uint8Array(r.png) : null;
	} catch {
		return null;
	}
	if (!png) return null;
	let answer: PageLookResult | null = null;
	try {
		const pending = deps.look(png, claim);
		answer = pending ? await pending : null;
	} catch (err) {
		console.warn("[library] the page look failed:", err instanceof Error ? err.message : err);
		return null;
	}
	if (!answer) return null;
	if (!answer.found) return [];
	const out: Decision["regions"] = [];
	for (const it of answer.items) {
		const snapped = snapFractionBox(model, it, it.kind);
		if (snapped) out.push({ box: finishBox(model, snapped), kind: it.kind, title: "", how: "model" });
	}
	return out;
}

// ─── drawing a crop ──────────────────────────────────────────────────────────

const boxHash = (page: number, b: Box) => sha(`${page}|${[b.x0, b.y0, b.x1, b.y1].map((n) => Math.round(n)).join(",")}`);

/** The dpi that makes a box `CROP_TARGET_PX` wide, within bounds. */
export function cropDpi(boxWidthPts: number): number {
	return Math.min(CROP_MAX_DPI, Math.max(CROP_MIN_DPI, Math.round((CROP_TARGET_PX / Math.max(boxWidthPts, 50)) * 72)));
}

/** Draw one box of a page at a readable resolution, keep it, and return its name. Null when it cannot be drawn. */
async function drawCrop(deps: CropDeps, bookId: string, page: number, layout: PageLayout, box: Box): Promise<string | null> {
	const hash = boxHash(page, box);
	const file = path.join(dir(deps, bookId, "crops"), `${page}-${hash}.png`);
	if (fs.existsSync(file)) return hash;
	try {
		const [r] = await deps.headless().renderPdfPages(deps.store.pdfPath(bookId), [page], { dpi: cropDpi(box.x1 - box.x0) });
		if (!r?.png?.byteLength) return null;
		const png = await cropBox(new Uint8Array(r.png), { left: box.x0 / layout.width, top: box.y0 / layout.height, right: box.x1 / layout.width, bottom: box.y1 / layout.height });
		if (!png) return null;
		keep(deps, bookId, file, png);
		return hash;
	} catch (err) {
		console.warn(`[library] couldn't draw a crop of ${bookId} p.${page}:`, err);
		return null;
	}
}

/** The kept crop picture, by the name a crop item carries. */
export function readCropImage(bookId: string, page: number, hash: string, deps: Pick<CropDeps, "root"> = defaultDeps()): Uint8Array | null {
	if (!ID_RE.test(bookId) || !Number.isInteger(page) || page < 1 || !/^[0-9a-f]{12}$/.test(hash)) return null;
	try {
		return new Uint8Array(fs.readFileSync(path.join(deps.root, bookId, "crops", `${page}-${hash}.png`)));
	} catch {
		return null;
	}
}

// ─── the answer ──────────────────────────────────────────────────────────────

const nameOfLabel = (l: ItemLabel) => `${l.kind === "table" ? "Table" : l.kind === "box" ? "Box" : "Fig."} ${l.id}`;

/** What to show for a mention: one item per page it names, found when asked. */
export async function cropAnswer(req: CropRequest, deps: CropDeps = defaultDeps()): Promise<CropAnswer> {
	if (!ID_RE.test(req.bookId)) return { ok: false, status: 404, error: "Not found" };
	const book = deps.store.getBook(req.bookId);
	if (!book) return { ok: false, status: 404, error: "Not found" };
	const info = { id: book.id, title: book.title, kind: book.kind };
	const pages = req.pages.filter((p) => Number.isInteger(p) && p >= 1 && p <= book.pageCount).slice(0, 3);
	if (pages.length === 0 && req.labels.length === 0) return { ok: false, status: 400, error: "No page or figure named." };
	if (book.kind === "slidescribe") return { ok: true, book: info, items: pages.map((page) => ({ page, mode: "page" as const, kind: "slide" as const, title: "", how: "none" as const })) };
	return inQueue(async (): Promise<CropAnswer> => {
		try {
			// 1. Which page each named figure or table sits on (the cited page, or near it, or anywhere in the book by its number).
			const targets = new Map<number, { labels: ItemLabel[] }>();
			for (const p of pages) targets.set(p, { labels: [] });
			const notes: string[] = [];
			const hintPage = pages[0];
			const toCheck = [...new Set([...pages, ...pages.flatMap((p) => Array.from({ length: NEAR_PAGES * 2 + 1 }, (_, i) => p - NEAR_PAGES + i))])].filter((p) => p >= 1 && p <= book.pageCount);
			const near = req.labels.length && pages.length ? await modelOf(deps, req.bookId, toCheck) : new Map<number, PageModel | null>();
			for (const label of req.labels) {
				const has = (p: number) => near.get(p)?.objects.some((o) => o.label && o.label.kind === label.kind && sameItemId(o.label.id, label.id));
				let at = pages.find(has) ?? toCheck.filter((p) => !pages.includes(p)).sort((a, b) => Math.abs(a - (hintPage ?? a)) - Math.abs(b - (hintPage ?? b))).find(has);
				if (at === undefined) {
					const candidates = pagesOfLabel(deps, req.bookId, label, hintPage).slice(0, 6);
					const models = await modelOf(deps, req.bookId, candidates);
					at = candidates.find((p) => models.get(p)?.objects.some((o) => o.label && o.label.kind === label.kind && sameItemId(o.label.id, label.id)));
				}
				if (at === undefined) {
					notes.push(`Couldn't find ${nameOfLabel(label)} in this book's text.`);
					continue;
				}
				const t = targets.get(at) ?? { labels: [] };
				t.labels.push(label);
				targets.set(at, t);
			}
			// A cited page that does not carry the named figure or table is dropped when every one was found elsewhere
			// ("Fig. 3.1 (p.110)": the picture sits on p.111, so p.110's paragraphs are noise).
			if (req.labels.length > 0 && notes.length === 0) for (const [page, t] of [...targets]) if (t.labels.length === 0) targets.delete(page);
			// 2. A box for each page.
			const items: CropItem[] = [];
			const models = await modelOf(deps, req.bookId, [...targets.keys()]);
			for (const [page, t] of targets) {
				const model = models.get(page) ?? null;
				const decision = await decide(deps, req.bookId, page, model, req.claim, t.labels);
				const seen = new Set<string>();
				let drawn = 0;
				if (decision.mode === "crop" && model) {
					for (const r of decision.regions) {
						const hash = await drawCrop(deps, req.bookId, page, model.layout, r.box);
						if (!hash || seen.has(hash)) continue;
						seen.add(hash);
						drawn++;
						items.push({ page, mode: "crop", kind: r.kind, title: r.title, how: r.how, hash });
					}
				}
				if (drawn === 0) items.push({ page, mode: "page", kind: "page", title: "", how: "none", note: "I couldn't tell with confidence which part of the page this is about, so here is the whole page." });
			}
			return { ok: true, book: info, items, ...(notes.length ? { note: notes.join(" ") } : {}) };
		} catch (err) {
			console.warn("[library] crop failed:", err);
			return { ok: false, status: 500, error: "The page could not be worked out." };
		}
	});
}

/**
 * One crop picture of a library page for a sentence, for callers that want the bytes (the figure
 * finder's cards): the same box, drawn the same way, kept in the same place. Null when no box
 * could be found with confidence (the caller then keeps what it had).
 */
export async function cropPagePicture(bookId: string, page: number, claim: string, deps: CropDeps = defaultDeps()): Promise<Uint8Array | null> {
	if (!ID_RE.test(bookId)) return null;
	const book = deps.store.getBook(bookId);
	if (!book || book.kind === "slidescribe" || !Number.isInteger(page) || page < 1 || page > book.pageCount) return null;
	return inQueue(async () => {
		try {
			const models = await modelOf(deps, bookId, [page]);
			const model = models.get(page) ?? null;
			const decision = await decide(deps, bookId, page, model, claim.slice(0, 500), labelsIn(claim));
			if (decision.mode !== "crop" || !model) return null;
			const region = decision.regions[0];
			const hash = region ? await drawCrop(deps, bookId, page, model.layout, region.box) : null;
			return hash ? readCropImage(bookId, page, hash, deps) : null;
		} catch {
			return null;
		}
	});
}
