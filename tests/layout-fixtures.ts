/**
 * Test pages for the page-crop code (medical fork): invented PDF pages built from the FORMAT, never
 * from a real book. Each page is a list of drawing steps in top-left points (the way a layout is
 * read): text lines in a regular or bold face, filled rectangles (table fills, boxes), and a
 * painted picture. The PDF is a hand-rolled minimal file like library-fixtures.ts's.
 */

export type Step =
	| { text: string; x: number; y: number; size?: number; bold?: boolean }
	| { rect: [number, number, number, number]; gray?: number; stroke?: boolean }
	| { image: [number, number, number, number] };

const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
const H = 792;

/** A minimal valid PDF, 612 x 792 pages, Helvetica and Helvetica-Bold, one 2x2 image to paint. */
export function makeLayoutPdf(pages: Step[][]): Buffer {
	const objs: string[] = [];
	const catalog = 1;
	const root = 2;
	const font = 3;
	const bold = 4;
	const image = 5;
	const first = 6;
	const pageObj = (i: number) => first + i * 2;
	const contentObj = (i: number) => first + i * 2 + 1;
	objs[catalog] = `<< /Type /Catalog /Pages ${root} 0 R >>`;
	objs[root] = `<< /Type /Pages /Kids [${pages.map((_, i) => `${pageObj(i)} 0 R`).join(" ")}] /Count ${pages.length} >>`;
	objs[font] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
	objs[bold] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>";
	objs[image] = "<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length 12 >>\nstream\nÿ\u0000\u0000\u0000ÿ\u0000\u0000\u0000ÿÿÿ\u0000\nendstream";
	pages.forEach((steps, i) => {
		objs[pageObj(i)] = `<< /Type /Page /Parent ${root} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R /F2 ${bold} 0 R >> /XObject << /Im0 ${image} 0 R >> >> /Contents ${contentObj(i)} 0 R >>`;
		const ops = steps.map((s) => {
			if ("text" in s) return `BT /${s.bold ? "F2" : "F1"} ${s.size ?? 9} Tf ${s.x} ${H - s.y} Td (${esc(s.text)}) Tj ET`;
			if ("rect" in s) {
				const [x, y, w, h] = s.rect;
				return s.stroke ? `0.2 G ${x} ${H - y - h} ${w} ${h} re S` : `${s.gray ?? 0.85} g ${x} ${H - y - h} ${w} ${h} re f 0 g`;
			}
			const [x, y, w, h] = s.image;
			return `q ${w} 0 0 ${h} ${x} ${H - y - h} cm /Im0 Do Q`;
		});
		const stream = ops.join("\n");
		objs[contentObj(i)] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
	});
	let out = "%PDF-1.4\n";
	const offsets: number[] = [];
	for (let n = 1; n < objs.length; n++) {
		offsets[n] = Buffer.byteLength(out, "latin1");
		out += `${n} 0 obj\n${objs[n]}\nendobj\n`;
	}
	const xref = Buffer.byteLength(out, "latin1");
	out += `xref\n0 ${objs.length}\n0000000000 65535 f \n${offsets.slice(1).map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
	return Buffer.from(out, "latin1");
}

/** Lines of invented running text, each `size * 1.2` below the last, in a column starting at (x, y). */
export function column(x: number, y: number, lines: string[], size = 9): Step[] {
	return lines.map((text, k) => ({ text, x, y: y + k * size * 1.2, size }));
}

/** A paragraph of invented text lines of the given words, wrapped to `perLine` words. */
export function wrapWords(words: string, perLine = 8): string[] {
	const w = words.split(/\s+/);
	const out: string[] = [];
	for (let i = 0; i < w.length; i += perLine) out.push(w.slice(i, i + perLine).join(" "));
	return out;
}
