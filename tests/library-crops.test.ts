/**
 * Library crops (medical fork), end to end in an isolated data dir: what a mention of a page, figure or
 * table opens. Invented pages only (tests/layout-fixtures.ts). Covers the box drawn at a readable size,
 * the keep-once cache (layout, decision, picture), a numbered figure found by its own number or near the
 * cited page, the model look (once, kept, never when the page can answer, not kept when it fails), the
 * scanned page, and the routes.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import { column, makeLayoutPdf, wrapWords, type Step } from "./layout-fixtures.ts";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-library-crops-"));
process.env.LH_DATA_DIR = dataDir;

const { stores, cropAnswer, readCropImage, cropPagePicture, cropDpi, parseCropLabels } = await import("../src/server/index.ts");
const { realHeadless } = await import("../src/agent/subagents/headless.ts");
const { parseLookAnswer } = await import("../src/agent/library/page-look.ts");
const cropRoute = await import("../app/api/library/crop/route.ts");
const imageRoute = await import("../app/api/library/crop/[id]/[page]/[hash]/route.ts");

const L = 54;
const filler = (n: number, seed: string) => wrapWords(Array.from({ length: n * 5 }, (_, i) => `${seed}${i % 17}`).join(" "), 5);
const page1: Step[] = [
	{ image: [L, 70, 236, 170] },
	{ text: "Fig. 3.2 Glimmerton curve of wexford cell growth by week", x: L, y: 252, size: 8, bold: true },
	{ text: "with the plateau marked and the tarn controls shown", x: L, y: 261.6, size: 8 },
	...column(L, 290, filler(10, "alpha")),
	...column(318, 70, filler(18, "beta")),
];
const page2: Step[] = [{ image: [0, 0, 612, 792] }]; // scanned
const page3: Step[] = [...column(L, 70, filler(20, "gamma")), ...column(318, 70, filler(20, "delta"))];
const pdf = makeLayoutPdf([page1, page2, page3]);

let bookId = "";
let renders = 0;
const spy = { ...realHeadless, renderPdfPages: (...a: Parameters<typeof realHeadless.renderPdfPages>) => (renders++, realHeadless.renderPdfPages(...a)) };
let looks = 0;
let lookAnswer: () => Promise<unknown> = async () => ({ found: false, items: [] });
const deps = () => ({
	store: stores.libraryStore,
	root: path.join(dataDir, "library"),
	headless: () => spy,
	lookReady: () => true,
	look: () => (looks++, lookAnswer() as never),
});
const pngWidth = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset).getUint32(16);

describe("library crops", () => {
	after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
	before(() => {
		const book = stores.libraryStore.createBook({ kind: "pdf", title: "Invented crop book", fileName: "c.pdf", pageCount: 3, mode: "text", toc: [], visionPages: [] }, { pdf: new Uint8Array(pdf) });
		bookId = book.id;
		stores.libraryStore.writeChunks(bookId, [{ index: 0, page: 1, text: "Fig. 3.2 Glimmerton curve of wexford cell growth by week\nwith the plateau marked" }]);
	});

	it("a named figure: only the box, drawn big enough to read, never the whole page", async () => {
		const ans = await cropAnswer({ bookId, pages: [1], labels: [{ kind: "figure", id: "3.2" }], claim: "The glimmerton curve rises." }, deps());
		assert.ok(ans.ok);
		const [item] = ans.items;
		assert.equal(item!.mode, "crop");
		assert.equal(item!.kind, "figure");
		assert.equal(item!.how, "label");
		const png = readCropImage(bookId, 1, item!.hash!)!;
		const width = pngWidth(png);
		assert.ok(width >= 1000 && width < 1500, `width ${width}`);
	});
	it("a second click is instant: nothing is drawn again", async () => {
		const before = renders;
		const ans = await cropAnswer({ bookId, pages: [1], labels: [{ kind: "figure", id: "3.2" }], claim: "The glimmerton curve rises." }, deps());
		assert.ok(ans.ok && ans.items[0]!.mode === "crop");
		assert.equal(renders, before);
	});
	it("a figure with no page is found by its own number in the book", async () => {
		const ans = await cropAnswer({ bookId, pages: [], labels: [{ kind: "figure", id: "3.2" }], claim: "" }, deps());
		assert.ok(ans.ok);
		assert.deepEqual(ans.items.map((i) => [i.page, i.mode]), [[1, "crop"]]);
	});
	it("'near p.2': the figure sits on a neighbouring page and is found there by its number", async () => {
		const ans = await cropAnswer({ bookId, pages: [2], labels: [{ kind: "figure", id: "3.2" }], claim: "" }, deps());
		assert.ok(ans.ok);
		assert.ok(ans.items.some((i) => i.page === 1 && i.mode === "crop" && i.how === "label"));
	});
	it("a figure that is not in the book is said so in one line", async () => {
		const ans = await cropAnswer({ bookId, pages: [], labels: [{ kind: "figure", id: "99.9" }], claim: "" }, deps());
		assert.ok(ans.ok);
		assert.equal(ans.items.length, 0);
		assert.match(ans.note ?? "", /Couldn't find Fig\. 99\.9/);
	});
	it("a paragraph chosen by the sentence's words is boxed without any model look", async () => {
		const before = looks;
		const ans = await cropAnswer({ bookId, pages: [3], labels: [], claim: "gamma0 gamma1 gamma2 gamma3 gamma4 gamma5 gamma6 gamma7 gamma8 gamma9" }, deps());
		assert.ok(ans.ok);
		assert.equal(ans.items[0]!.mode, "crop");
		assert.equal(looks, before);
	});
	it("a scanned page asks the model once, snaps its rough box, and keeps the answer", async () => {
		looks = 0;
		lookAnswer = async () => ({ found: true, items: [{ kind: "text", left: 0.1, top: 0.2, right: 0.6, bottom: 0.4 }] });
		const claim = "Something about the scanned page";
		const first = await cropAnswer({ bookId, pages: [2], labels: [], claim }, deps());
		assert.ok(first.ok && first.items[0]!.mode === "crop" && first.items[0]!.how === "model");
		const again = await cropAnswer({ bookId, pages: [2], labels: [], claim }, deps());
		assert.ok(again.ok && again.items[0]!.hash === (first.ok ? first.items[0]!.hash : ""));
		assert.equal(looks, 1, "one look per page and sentence, then kept");
	});
	it("when the model finds nothing the page says so and shows the full page (kept, not asked again)", async () => {
		looks = 0;
		lookAnswer = async () => ({ found: false, items: [] });
		const claim = "A different sentence about the scanned page";
		for (let i = 0; i < 2; i++) {
			const ans = await cropAnswer({ bookId, pages: [2], labels: [], claim }, deps());
			assert.ok(ans.ok);
			assert.equal(ans.items[0]!.mode, "page");
			assert.match(ans.items[0]!.note ?? "", /whole page/);
		}
		assert.equal(looks, 1);
	});
	it("a model call that fails is not kept: the next click may succeed", async () => {
		looks = 0;
		lookAnswer = async () => {
			throw new Error("offline");
		};
		const claim = "Yet another sentence about the scanned page";
		const quiet = console.warn;
		console.warn = () => undefined;
		try {
			for (let i = 0; i < 2; i++) assert.equal(((await cropAnswer({ bookId, pages: [2], labels: [], claim }, deps())) as { items: Array<{ mode: string }> }).items[0]!.mode, "page");
		} finally {
			console.warn = quiet;
		}
		assert.equal(looks, 2);
	});
	it("with no vision model set up the page falls back to the full page and spends nothing", async () => {
		looks = 0;
		const ans = await cropAnswer({ bookId, pages: [2], labels: [], claim: "Unlooked sentence" }, { ...deps(), lookReady: () => false });
		assert.ok(ans.ok && ans.items[0]!.mode === "page");
		assert.equal(looks, 0);
	});
	it("figure cards get the same box (one code path)", async () => {
		const png = await cropPagePicture(bookId, 1, "Fig. 3.2 glimmerton curve of wexford cell growth", deps());
		assert.ok(png && pngWidth(png) >= 1000);
		assert.equal(await cropPagePicture(bookId, 1, "", { ...deps(), lookReady: () => false }).then((b) => (b === null ? "none" : "some")), "none");
	});
	it("the dpi makes a narrow box wide enough for a phone, within bounds", () => {
		assert.equal(cropDpi(250), 300);
		assert.equal(cropDpi(300), 276);
		assert.equal(cropDpi(560), 150);
		assert.equal(cropDpi(5000), 150);
	});
	it("routes: JSON for a mention, the picture by name, and refusals", async () => {
		const q = new URLSearchParams({ b: bookId, p: "1", f: "figure:3.2", q: "x" });
		const res = await cropRoute.GET(new Request(`http://localhost/api/library/crop?${q}`));
		assert.equal(res.status, 200);
		const body = (await res.json()) as { items: Array<{ hash: string; page: number }> };
		const item = body.items[0]!;
		const img = await imageRoute.GET(new Request("http://localhost/x"), { params: Promise.resolve({ id: bookId, page: String(item.page), hash: item.hash }) });
		assert.equal(img.status, 200);
		assert.equal(img.headers.get("Content-Type"), "image/png");
		assert.match(img.headers.get("Cache-Control") ?? "", /immutable/);
		assert.equal((await cropRoute.GET(new Request("http://localhost/api/library/crop?b=bk_nope&p=1"))).status, 404);
		assert.equal((await cropRoute.GET(new Request(`http://localhost/api/library/crop?b=${bookId}`))).status, 400);
		for (const bad of ["../x", "zz", "0123456789ab/../.."]) {
			const r = await imageRoute.GET(new Request("http://localhost/x"), { params: Promise.resolve({ id: bookId, page: "1", hash: bad }) });
			assert.equal(r.status, 404);
		}
		assert.deepEqual(parseCropLabels("figure:210.4,table:27.2,bogus:1,figure:../x"), [{ kind: "figure", id: "210.4" }, { kind: "table", id: "27.2" }]);
	});
});

describe("the model's answer", () => {
	it("is read strictly: a clear box or nothing", () => {
		assert.deepEqual(parseLookAnswer('{"found": true, "items": [{"kind": "figure", "box": [100, 200, 600, 500]}]}'), { found: true, items: [{ kind: "figure", left: 0.1, top: 0.2, right: 0.6, bottom: 0.5 }] });
		assert.equal(parseLookAnswer("Sure! here you go").found, false);
		assert.equal(parseLookAnswer('{"found": false}').found, false);
		assert.equal(parseLookAnswer('{"found": true, "items": [{"kind":"text","box":[1,2,3]}]}').found, false);
		assert.equal(parseLookAnswer('{"found": true, "items": [{"kind":"text","box":[100,100,110,101]}]}').found, false);
		assert.equal(parseLookAnswer('```json\n{"found": true, "items": [{"kind":"table","box":[0,0,1000,1000]}]}\n```').items[0]!.kind, "table");
	});
});
