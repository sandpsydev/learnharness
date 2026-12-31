/**
 * Page regions (medical fork): from the layout of a page and the sentence that cites it, the box worth
 * showing. Invented two-column pages built as real PDFs (tests/layout-fixtures.ts), read by the real
 * layout reader, so the whole free path runs: figure in one column, a full-width table, a figure at the
 * bottom with its caption above, two figures, a text-only page, a scanned page with no text layer.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { readPageLayouts } from "../src/agent/library/page-layout.ts";
import { analysePage, finishBox, labelsIn, locateRegions, snapFractionBox, type PageModel } from "../src/core/page-regions.ts";
import { column, makeLayoutPdf, wrapWords, type Step } from "./layout-fixtures.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-regions-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const L = 54; // left column
const R = 318; // right column
const filler = (n: number, seed: string) => wrapWords(Array.from({ length: n * 5 }, (_, i) => `${seed}${i % 17}`).join(" "), 5);

// 1. A figure in the left column with its caption below, body text around it in both columns.
const FIG_PARAGRAPH = "The wexford ratio of glimmerton cells rises sharply after the third week and plateaus by the ninth week in healthy tarn subjects";
const page1: Step[] = [
	{ image: [L, 70, 236, 170] },
	{ text: "Fig. 3.2 Glimmerton curve of wexford cell growth by week", x: L, y: 252, size: 8, bold: true },
	{ text: "with the plateau marked and the tarn controls shown", x: L, y: 261.6, size: 8 },
	...column(L, 290, wrapWords(FIG_PARAGRAPH, 4)),
	...column(L, 340, filler(10, "alpha")),
	...column(R, 70, filler(18, "beta")),
	...column(R, 300, wrapWords("Zorbel nodes drain into the quillfeather basin and swell when mantle fluid backs up behind a blocked duct in older adults", 4)),
	...column(R, 360, filler(8, "gamma")),
];

// 2. A full-width table: title bar, shaded body, small-print rows, a footnote, then text.
const page2: Step[] = [
	{ text: "Table 4.1 Invented causes of quillfeather swelling", x: L, y: 80, size: 9, bold: true },
	{ rect: [L, 90, 504, 120], gray: 0.88 },
	...[0, 1, 2, 3, 4].flatMap((k) => [
		{ text: `Cause number ${k}`, x: L + 6, y: 105 + k * 20, size: 7 },
		{ text: `Finding ${k}`, x: 220, y: 105 + k * 20, size: 7 },
		{ text: `Action ${k}`, x: 400, y: 105 + k * 20, size: 7 },
	]),
	{ text: "* Footnote words about the invented table sources", x: L, y: 222, size: 7 },
	...column(L, 260, filler(14, "delta")),
	...column(R, 260, filler(14, "epsilon")),
];

// 3. A figure at the bottom of the page with its caption ABOVE it.
const page3: Step[] = [
	...column(L, 70, filler(30, "zeta")),
	...column(R, 70, filler(30, "eta")),
	{ text: "Figure 7.4 Tidewater flow chart of the mantle duct", x: L, y: 520, size: 8, bold: true },
	{ text: "read from left to right", x: L, y: 529.6, size: 8 },
	{ image: [L, 540, 236, 200] },
];

// 4. Two figures stacked in the left column.
const page4: Step[] = [
	{ image: [L, 70, 236, 120] },
	{ text: "Fig. 5.1 First invented specimen of the quillfeather", x: L, y: 198, size: 8, bold: true },
	{ image: [L, 240, 236, 120] },
	{ text: "Fig. 5.2 Second invented specimen of the zorbel node", x: L, y: 368, size: 8, bold: true },
	...column(L, 400, filler(12, "theta")),
	...column(R, 70, filler(30, "iota")),
];

// 5. Text only: a heading and paragraphs in two columns.
const RIGHT_PARA = "Tarn syndrome presents with periodic mantle swelling worst in the evening and relieved by elevation of the affected limb";
const page5: Step[] = [
	{ text: "Quillfeather syndrome", x: R, y: 70, size: 11, bold: true },
	...column(R, 90, wrapWords(RIGHT_PARA, 4)),
	...column(R, 150, filler(6, "kappa")),
	...column(L, 70, filler(20, "lambda")),
];

// 6. Scanned: one picture, no text layer.
const page6: Step[] = [{ image: [0, 0, 612, 792] }];

const pdf = path.join(dir, "invented.pdf");
fs.writeFileSync(pdf, makeLayoutPdf([page1, page2, page3, page4, page5, page6]));
const layouts = await readPageLayouts(pdf, [1, 2, 3, 4, 5, 6]);
const model = (n: number): PageModel => analysePage(layouts.get(n)!);

/** The box holds every given item, and none of the given forbidden ones. */
const holds = (box: { x0: number; y0: number; x1: number; y1: number }, items: Array<[number, number, number, number]>) =>
	items.every(([x0, y0, x1, y1]) => box.x0 <= x0 + 0.5 && box.y0 <= y0 + 0.5 && box.x1 >= x1 - 0.5 && box.y1 >= y1 - 0.5);

describe("what a sentence names", () => {
	it("reads figure and table numbers in the forms books use", () => {
		assert.deepEqual(labelsIn("See Fig. 210.2 and Table 27-3, then Tables 4.1 and 4.2, Box 3."), [
			{ kind: "figure", id: "210.2" },
			{ kind: "table", id: "27.3" },
			{ kind: "table", id: "4.1" },
			{ kind: "table", id: "4.2" },
			{ kind: "box", id: "3" },
		]);
		assert.deepEqual(labelsIn("Figure 17-21 and Fig. 17.25B"), [
			{ kind: "figure", id: "17.21" },
			{ kind: "figure", id: "17.25b" },
		]);
	});
});

describe("the layout reader", () => {
	it("reads lines with their boxes, a painted picture and a drawn rectangle", () => {
		const l1 = layouts.get(1)!;
		assert.ok(l1.lines.some((l) => l.text.startsWith("Fig. 3.2") && l.bold));
		assert.equal(l1.images.length, 1);
		assert.ok(Math.abs(l1.images[0]!.x0 - L) < 1 && Math.abs(l1.images[0]!.y0 - 70) < 1 && Math.abs(l1.images[0]!.y1 - 240) < 1);
		assert.ok(layouts.get(2)!.shapes.some((b) => Math.abs(b.x1 - b.x0 - 504) < 1));
	});
	it("finds two columns", () => {
		const m = model(1);
		assert.equal(m.columns.length, 2);
		assert.ok(m.columns[0]!.x1 < R && m.columns[1]!.x0 > 290);
	});
});

describe("a figure in one column", () => {
	it("named by its number: the picture and its two-line caption, never the other column or the text below", () => {
		const m = model(1);
		const found = locateRegions(m, { text: "x", labels: [{ kind: "figure", id: "3.2" }] });
		assert.equal(found.regions.length, 1);
		const box = finishBox(m, found.regions[0]!.box);
		assert.ok(holds(box, [[L, 70, 290, 240], [L, 252, 290, 264]]), JSON.stringify(box));
		assert.ok(box.x1 < R, "stays in its own column");
		assert.ok(box.y1 < 285, "stops before the paragraph below it");
		assert.equal(found.regions[0]!.kind, "figure");
	});
	it("named only by what the sentence says about it", () => {
		const m = model(1);
		const found = locateRegions(m, { text: "The glimmerton curve of wexford cell growth plateaus with the tarn controls shown", labels: [] });
		assert.equal(found.regions[0]!.kind, "figure");
		assert.ok(found.sure);
		assert.ok(finishBox(m, found.regions[0]!.box).x1 < R);
	});
	it("a point in the running text: just that paragraph, in its own column", () => {
		const m = model(1);
		const found = locateRegions(m, { text: "Glimmerton cells rise sharply after the third week and plateau by the ninth week in healthy tarn subjects", labels: [] });
		assert.equal(found.regions[0]!.kind, "text");
		const box = finishBox(m, found.regions[0]!.box);
		assert.ok(box.x1 < R && box.y0 > 270, JSON.stringify(box));
		assert.ok(holds(box, [[L, 282, 200, 322]]), JSON.stringify(box));
		assert.ok(found.sure, JSON.stringify(found));
	});
	it("a sentence about the other column's paragraph gives that column only", () => {
		const m = model(1);
		const found = locateRegions(m, { text: "Zorbel nodes swell when mantle fluid backs up behind a blocked duct in older adults", labels: [] });
		const box = finishBox(m, found.regions[0]!.box);
		assert.ok(box.x0 > 300, JSON.stringify(box));
	});
});

describe("a full-width table", () => {
	it("takes its title, shaded body, every row and the footnote, across both columns", () => {
		const m = model(2);
		const found = locateRegions(m, { text: "x", labels: [{ kind: "table", id: "4.1" }] });
		const box = finishBox(m, found.regions[0]!.box);
		assert.equal(found.regions[0]!.kind, "table");
		assert.ok(holds(box, [[L, 72, 558, 225]]), JSON.stringify(box));
		assert.ok(box.y1 < 250, "stops before the text below");
		assert.ok(found.sure);
	});
});

describe("a figure at the bottom with its caption above", () => {
	it("takes the caption and the picture under it", () => {
		const m = model(3);
		const found = locateRegions(m, { text: "x", labels: [{ kind: "figure", id: "7.4" }] });
		const box = finishBox(m, found.regions[0]!.box);
		assert.ok(holds(box, [[L, 512, 290, 740]]), JSON.stringify(box));
		assert.ok(box.y0 > 480, "not the text above");
		assert.ok(box.x1 < R);
	});
});

describe("two figures on one page", () => {
	it("each is its own box", () => {
		const m = model(4);
		const second = finishBox(m, locateRegions(m, { text: "x", labels: [{ kind: "figure", id: "5.2" }] }).regions[0]!.box);
		const first = finishBox(m, locateRegions(m, { text: "x", labels: [{ kind: "figure", id: "5.1" }] }).regions[0]!.box);
		assert.ok(holds(second, [[L, 240, 290, 372]]) && second.y0 > 200, JSON.stringify(second));
		assert.ok(holds(first, [[L, 70, 290, 202]]) && first.y1 < 235, JSON.stringify(first));
	});
	it("a sentence naming both gets both, in order", () => {
		const m = model(4);
		const found = locateRegions(m, { text: "x", labels: [{ kind: "figure", id: "5.1" }, { kind: "figure", id: "5.2" }] });
		assert.equal(found.regions.length, 2);
		assert.ok(found.regions[0]!.box.y0 < found.regions[1]!.box.y0);
	});
});

describe("a text-only page", () => {
	it("gives the paragraph with its heading, in the column it is in", () => {
		const m = model(5);
		const found = locateRegions(m, { text: "Tarn syndrome shows periodic mantle swelling worst in the evening, relieved by elevating the limb", labels: [] });
		const box = finishBox(m, found.regions[0]!.box);
		assert.equal(found.regions[0]!.kind, "text");
		assert.ok(holds(box, [[R, 58, 480, 130]]), JSON.stringify(box));
		assert.ok(box.x0 > 300);
		assert.equal(found.regions[0]!.title, "Quillfeather syndrome");
	});
	it("a sentence that shares almost nothing with the page gives no region (a link, never the whole page)", () => {
		const m = model(5);
		const found = locateRegions(m, { text: "Completely unrelated discussion of renal tubular acidosis and its management", labels: [] });
		assert.deepEqual(found.regions, []);
		assert.equal(found.sure, false);
	});
});

describe("a scanned page", () => {
	it("has no text layer: nothing can be found without a model look", () => {
		const m = model(6);
		assert.equal(m.scanned, true);
		const found = locateRegions(m, { text: "anything about the page", labels: [{ kind: "figure", id: "1.1" }] });
		assert.deepEqual(found.regions, []);
		assert.equal(found.sure, false);
	});
	it("a model's rough box on it gets a generous margin; on a page with text it snaps outward to whole lines and pictures", () => {
		const scanned = snapFractionBox(model(6), { left: 0.1, top: 0.2, right: 0.6, bottom: 0.5 })!;
		assert.ok(scanned.x0 < 612 * 0.1 && scanned.y1 > 792 * 0.5);
		const m = model(1);
		// A box that clips the figure's top-right corner and caption: snapped to hold both whole.
		const snapped = snapFractionBox(m, { left: 0.08, top: 0.1, right: 0.45, bottom: 0.33 })!;
		assert.ok(holds(snapped, [[L, 70, 290, 240], [L, 252, 290, 264]]), JSON.stringify(snapped));
	});
	it("a loose box around a captioned figure becomes that figure alone, never the other column's text", () => {
		const m = model(1);
		const wide = snapFractionBox(m, { left: 0.05, top: 0.08, right: 0.95, bottom: 0.36 }, "figure")!;
		assert.ok(holds(wide, [[L, 70, 290, 264]]) && wide.x1 < R, JSON.stringify(wide));
	});
});
