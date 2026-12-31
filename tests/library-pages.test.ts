/**
 * The picture of a cited library page, end to end in an isolated data dir: the light book list,
 * the page route (real renderer on an invented two-volume book), the keep-once cache, the
 * page-to-picture mapping across the whole book including the volume boundary, and the
 * ways a request can be refused. Invented pages only; no real book text.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import { makePdf } from "./library-fixtures.ts";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-library-pages-"));
process.env.LH_DATA_DIR = dataDir;

const { stores, libraryCiteIndex, libraryPageImage, LIBRARY_PAGE_DPI } = await import("../src/server/index.ts");
const indexRoute = await import("../app/api/library/pages/route.ts");
const pageRoute = await import("../app/api/library/pages/[id]/[page]/route.ts");

/** An invented two-volume book: 40 pages, the second volume starting at page 21, each page saying its own number. */
const PAGES = 40;
const VOLUME_TWO = 21;
const pdf = makePdf(
	Array.from({ length: PAGES }, (_, i) => ({ lines: [`Invented volume ${i + 1 >= VOLUME_TWO ? 2 : 1}, PDF page ${i + 1}`, "x".repeat((i % 7) * 9 + 3)] })),
	[
		{ title: "Volume 1", page: 1 },
		{ title: "Volume 2", page: VOLUME_TWO },
	],
);

let bookId = "";
const get = (id: string, page: string) => pageRoute.GET(new Request(`http://localhost/api/library/pages/${id}/${page}`), { params: Promise.resolve({ id, page }) });
const isPng = (bytes: Uint8Array) => bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;

describe("library page pictures", () => {
	after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
	before(() => {
		const book = stores.libraryStore.createBook(
			{ kind: "pdf", title: "Invented two-volume book", fileName: "invented.pdf", pageCount: PAGES, mode: "text", toc: [], visionPages: [] },
			{ pdf: new Uint8Array(pdf) },
		);
		bookId = book.id;
	});

	it("GET /api/library/pages lists id, title, kind and page count, and nothing else", async () => {
		const body = await (await indexRoute.GET()).json();
		assert.deepEqual(body.books, [{ id: bookId, title: "Invented two-volume book", kind: "pdf", pageCount: PAGES }]);
		assert.deepEqual(libraryCiteIndex(), body.books);
	});

	it("serves a PNG of the page, and keeps it so the next ask does not draw again", async () => {
		const res = await get(bookId, "7");
		assert.equal(res.status, 200);
		assert.equal(res.headers.get("Content-Type"), "image/png");
		assert.match(res.headers.get("Cache-Control") ?? "", /immutable/);
		const bytes = new Uint8Array(await res.arrayBuffer());
		assert.ok(isPng(bytes) && bytes.byteLength > 500);
		const kept = path.join(dataDir, "library", bookId, "pages", `7-${LIBRARY_PAGE_DPI}.png`);
		assert.ok(fs.existsSync(kept), "kept beside the book");
		// The second ask is answered from the kept file: change the kept bytes and see them come back.
		fs.writeFileSync(kept, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
		const again = new Uint8Array(await (await get(bookId, "7")).arrayBuffer());
		assert.deepEqual([...again], [0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
	});

	it("page N of the picture is page N of the PDF, first page, last page and either side of the volume boundary", async () => {
		const asked: number[] = [];
		// A stand-in drawing: its own cache folder, so the real-renderer test below starts clean.
		const root = path.join(dataDir, "stand-in-cache");
		fs.mkdirSync(path.join(root, bookId), { recursive: true });
		const deps = {
			store: stores.libraryStore,
			root,
			headless: () => ({
				available: () => true,
				unavailableReason: () => null,
				renderSvg: async () => Buffer.alloc(0),
				renderPdfPages: async (_file: string, pages: number[]) => {
					asked.push(...pages);
					return pages.map((page) => ({ page, png: Buffer.from([0x89, 0x50, 0x4e, 0x47, page]) }));
				},
			}),
		};
		for (const page of [1, 2, VOLUME_TWO - 1, VOLUME_TWO, VOLUME_TWO + 1, PAGES - 1, PAGES]) {
			const result = await libraryPageImage(bookId, page, deps);
			assert.ok(result.ok, `page ${page}`);
			assert.equal(result.png[4], page, `the picture drawn for p.${page} is page ${page}`);
		}
		assert.deepEqual(asked, [1, 2, 20, 21, 22, 39, 40]);
	});

	it("really draws different pages differently (real renderer)", async () => {
		const sizes = new Set<string>();
		for (const page of [1, 20, 21, 40]) {
			const res = await get(bookId, String(page));
			assert.equal(res.status, 200, `p.${page}`);
			const bytes = new Uint8Array(await res.arrayBuffer());
			assert.ok(isPng(bytes) && bytes.byteLength > 500, `p.${page} is a real picture`);
			sizes.add(Buffer.from(bytes).toString("base64"));
		}
		assert.equal(sizes.size, 4, "four pages, four different pictures");
	});

	it("refuses anything that is not a page of a book in the library", async () => {
		for (const [id, page] of [
			[bookId, "0"],
			[bookId, String(PAGES + 1)],
			[bookId, "-3"],
			[bookId, "1.5"],
			[bookId, "abc"],
			[bookId, "99999999"],
			["bk_doesnotexist", "1"],
			["../../etc", "1"],
			["bk_a/../b", "1"],
		] as const) {
			const res = await get(id, page);
			assert.equal(res.status, 404, `${id} / ${page}`);
		}
	});

	it("a page that will not draw is a 500 with a plain message, not a broken image", async () => {
		const res = await libraryPageImage(bookId, 5, {
			store: stores.libraryStore,
			root: path.join(dataDir, "no-cache-here"),
			headless: () => ({
				available: () => true,
				unavailableReason: () => null,
				renderSvg: async () => Buffer.alloc(0),
				renderPdfPages: async () => {
					throw new Error("boom");
				},
			}),
		});
		assert.deepEqual(res, { ok: false, status: 500, error: "The page could not be drawn." });
	});

	it("removing the book removes its kept pictures with it", async () => {
		const gone = stores.libraryStore.createBook(
			{ kind: "pdf", title: "Short lived", fileName: "short.pdf", pageCount: 2, mode: "text", toc: [], visionPages: [] },
			{ pdf: new Uint8Array(makePdf([{ lines: ["one"] }, { lines: ["two"] }])) },
		);
		assert.equal((await get(gone.id, "2")).status, 200);
		assert.ok(fs.existsSync(path.join(dataDir, "library", gone.id, "pages")));
		stores.libraryStore.deleteBook(gone.id);
		assert.ok(!fs.existsSync(path.join(dataDir, "library", gone.id)));
		assert.equal((await get(gone.id, "2")).status, 404);
	});
});
