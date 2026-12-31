/**
 * PAGE LAYOUT (medical fork): the plain shapes the page-crop code works on. A library page
 * is read once from its PDF (src/agent/library/page-layout.ts) into text lines with their
 * boxes plus the boxes of the pictures and drawn shapes on it; everything after that
 * (src/core/page-regions.ts) is pure arithmetic on these numbers, so it is free, instant
 * and testable with invented pages.
 *
 * Coordinates are PDF points (1/72 inch) measured from the TOP-LEFT of the page, y growing
 * downwards, the way a picture of the page is read.
 */

export interface Box {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

export interface LayoutLine extends Box {
	text: string;
	/** Font size in points. */
	size: number;
	/** The line starts in a bold face (a caption label, a heading). */
	bold: boolean;
	/** Text turned off the horizontal (an axis label); never part of running text. */
	rotated?: boolean;
}

export interface PageLayout {
	width: number;
	height: number;
	lines: LayoutLine[];
	/** Where pictures (raster images) are painted. */
	images: Box[];
	/** Bounds of drawn shapes: lines, rectangles, curves (charts, rules, table fills). */
	shapes: Box[];
}

export const boxWidth = (b: { x0: number; x1: number }): number => b.x1 - b.x0;
export const boxHeight = (b: { y0: number; y1: number }): number => b.y1 - b.y0;

export function unionOf(boxes: ReadonlyArray<Box>): Box | null {
	if (boxes.length === 0) return null;
	let x0 = Infinity;
	let y0 = Infinity;
	let x1 = -Infinity;
	let y1 = -Infinity;
	for (const b of boxes) {
		if (b.x0 < x0) x0 = b.x0;
		if (b.y0 < y0) y0 = b.y0;
		if (b.x1 > x1) x1 = b.x1;
		if (b.y1 > y1) y1 = b.y1;
	}
	return { x0, y0, x1, y1 };
}

/** The overlap of two boxes along x, in points (0 when they do not touch). */
export const overlapX = (a: { x0: number; x1: number }, b: { x0: number; x1: number }): number => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
export const overlapY = (a: { y0: number; y1: number }, b: { y0: number; y1: number }): number => Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
