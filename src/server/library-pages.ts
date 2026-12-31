/**
 * LIBRARY PAGE PICTURES (medical fork): the server side of "a page the teacher cites shows
 * its picture". A cited page is rendered from the library's own copy of the book's PDF (the
 * same renderer the figure finder and the review mode use), once, and kept beside the book
 * (`data/library/<bookId>/pages/<page>.png`, deleted with the book), so the next lesson that
 * cites the page is instant.
 *
 * `page` is the PDF page, the number the library's search labels, reader and citations all use.
 *
 * Renders run one at a time: a PDF is read whole into memory to draw one page, and a lesson
 * that cites six pages asks for six at once.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { getHeadless, type HeadlessApi } from "../agent/subagents/headless.ts";
import type { CiteBook } from "../core/page-cites.ts";
import type { LibraryStore } from "../core/ports.ts";
import { stores } from "./stores.ts";

/** Sharp enough to read a textbook page on a phone when opened full size, light enough to keep. */
export const LIBRARY_PAGE_DPI = 110;

const ID_RE = /^bk_[a-z0-9]+$/;

export type LibraryPageResult =
	| { ok: true; png: Uint8Array }
	| { ok: false; status: 404 | 500; error: string };

export interface LibraryPageDeps {
	store: Pick<LibraryStore, "getBook" | "listBooks" | "pdfPath">;
	/** Where the library keeps its books (the page cache lives inside each book's folder). */
	root: string;
	headless: () => HeadlessApi;
}

const defaultDeps = (): LibraryPageDeps => ({ store: stores.libraryStore, root: PATHS.library, headless: getHeadless });

/** What the chat needs of every book to recognise a cited page (no outline, no text). */
export function libraryCiteIndex(deps: Pick<LibraryPageDeps, "store"> = defaultDeps()): CiteBook[] {
	return deps.store
		.listBooks()
		.filter((b) => b.pageCount > 0)
		.map((b) => ({ id: b.id, title: b.title, kind: b.kind, pageCount: b.pageCount }));
}

/** One render at a time, process-wide (Next compiles each route as its own module instance). */
function queue(): { tail: Promise<unknown> } {
	const g = globalThis as typeof globalThis & { __lhLibraryPageQueue?: { tail: Promise<unknown> } };
	return (g.__lhLibraryPageQueue ??= { tail: Promise.resolve() });
}

export function inQueue<T>(job: () => Promise<T>): Promise<T> {
	const q = queue();
	const run = q.tail.then(job, job);
	q.tail = run.catch(() => undefined);
	return run;
}

function cachePath(root: string, id: string, page: number): string {
	return path.join(root, id, "pages", `${page}-${LIBRARY_PAGE_DPI}.png`);
}

/** The picture of one page of a library book, from the cache or rendered now. */
export async function libraryPageImage(bookId: string, page: number, deps: LibraryPageDeps = defaultDeps()): Promise<LibraryPageResult> {
	if (!ID_RE.test(bookId) || !Number.isInteger(page) || page < 1) return { ok: false, status: 404, error: "Not found" };
	const book = deps.store.getBook(bookId);
	if (!book || page > book.pageCount) return { ok: false, status: 404, error: "Not found" };
	const file = cachePath(deps.root, bookId, page);
	try {
		return { ok: true, png: new Uint8Array(fs.readFileSync(file)) };
	} catch {
		/* not cached yet */
	}
	return inQueue(async (): Promise<LibraryPageResult> => {
		// Another request may have rendered it while this one waited.
		try {
			return { ok: true, png: new Uint8Array(fs.readFileSync(file)) };
		} catch {
			/* still not */
		}
		try {
			const [rendered] = await deps.headless().renderPdfPages(deps.store.pdfPath(bookId), [page], { dpi: LIBRARY_PAGE_DPI });
			if (!rendered?.png?.byteLength) return { ok: false, status: 500, error: "The page could not be drawn." };
			const png = new Uint8Array(rendered.png);
			try {
				// Never recreate the folder of a book that was removed while its page was drawing.
				if (!fs.existsSync(path.join(deps.root, bookId))) return { ok: true, png };
				fs.mkdirSync(path.dirname(file), { recursive: true });
				// Write beside, then rename: a half-written file is never served.
				const temp = `${file}.${process.pid}.tmp`;
				fs.writeFileSync(temp, png);
				fs.renameSync(temp, file);
			} catch (err) {
				// A cache that cannot be written (the book was just removed, a read-only disk) must not hide the picture.
				console.warn("[library] couldn't keep the page picture:", err);
			}
			return { ok: true, png };
		} catch (err) {
			console.warn(`[library] couldn't draw ${bookId} p.${page}:`, err);
			return { ok: false, status: 500, error: "The page could not be drawn." };
		}
	});
}
