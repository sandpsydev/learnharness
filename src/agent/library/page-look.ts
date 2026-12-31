/**
 * THE MODEL LOOK (medical fork): when a page's own text and drawing cannot say which part of
 * the page a lesson sentence relies on (src/core/page-regions.ts), the vision slot's model is
 * shown the page once and asked where it is. One call per page and sentence, no tool loop, the
 * answer kept beside the page so it is never paid for twice. The model only gives a rough box;
 * the code snaps it outward to whole lines, pictures and captions, so a loose box never cuts
 * anything.
 */
import { randomUUID } from "node:crypto";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai";
import type { PiEngine } from "../models.ts";

const INSTRUCTIONS = `You find the part of one textbook page that a lesson sentence relies on.

You are given the page as a picture and one sentence from a lesson that cites it. Say where on the page the figure, the table or the passage is that the sentence is about:
- a figure: the whole picture with every label and its caption;
- a table: its title, every row and its footnotes;
- a passage: the whole paragraph (or the few paragraphs) that state the point, with its heading.
If the page is in two columns, the box holds only the column the item is in, unless the item itself runs across both: never add text from the other column or neighbouring paragraphs that are not the point.

Answer with JSON only, no other words:
{"found": true, "items": [{"kind": "figure" | "table" | "text", "box": [left, top, right, bottom]}]}
The box numbers are whole numbers from 0 to 1000: 0 is the left or top edge of the page, 1000 the right or bottom edge. At most two items, the most relevant first. Never cut through a line, a label or a caption, but do not add anything beyond the item and its heading or caption.
If the page does not hold what the sentence is about, answer {"found": false}.`;

export interface PageLookResult {
	found: boolean;
	items: Array<{ kind: "figure" | "table" | "text"; left: number; top: number; right: number; bottom: number }>;
}

/** Read the model's answer; anything that is not a clear box is "nothing found". */
export function parseLookAnswer(text: string): PageLookResult {
	const none: PageLookResult = { found: false, items: [] };
	const json = /\{[\s\S]*\}/.exec(text)?.[0];
	if (!json) return none;
	let raw: unknown;
	try {
		raw = JSON.parse(json);
	} catch {
		return none;
	}
	const obj = raw as { found?: unknown; items?: unknown };
	if (obj.found !== true || !Array.isArray(obj.items)) return none;
	const items: PageLookResult["items"] = [];
	for (const it of obj.items.slice(0, 2)) {
		const o = it as { kind?: unknown; box?: unknown };
		if (!Array.isArray(o.box) || o.box.length !== 4 || !o.box.every((n) => typeof n === "number" && Number.isFinite(n))) continue;
		const [l, t, r, b] = (o.box as number[]).map((n) => Math.min(1000, Math.max(0, n)) / 1000) as [number, number, number, number];
		if (r - l < 0.04 || b - t < 0.02) continue;
		items.push({ kind: o.kind === "figure" || o.kind === "table" ? o.kind : "text", left: l, top: t, right: r, bottom: b });
	}
	return { found: items.length > 0, items };
}

/** Show the page to the model once and read where the cited part is. Throws on a failed call. */
export async function lookAtPage(opts: { engine: PiEngine; png: Uint8Array; claim: string; signal?: AbortSignal }): Promise<PageLookResult> {
	const messages: Message[] = [
		{
			role: "user",
			content: [
				{ type: "text", text: `The lesson sentence:\n${opts.claim.slice(0, 500)}` },
				{ type: "image", data: Buffer.from(opts.png).toString("base64"), mimeType: "image/png" },
			],
			timestamp: Date.now(),
		},
	];
	const stream = opts.engine.streamFn(opts.engine.model, normalizeContext({ systemPrompt: INSTRUCTIONS, messages, tools: [] }), {
		sessionId: randomUUID(),
		reasoning: undefined,
		signal: opts.signal,
	} as never);
	let message: AssistantMessage | null = null;
	for await (const event of stream) {
		if (event.type === "done") {
			message = event.message;
			break;
		}
		if (event.type === "error") throw new Error(event.error.errorMessage ?? "the vision model call failed");
	}
	if (!message) throw new Error("the vision model stream ended without a result");
	const text = message.content
		.filter((c): c is { type: "text"; text: string } => c.type === "text")
		.map((c) => c.text)
		.join("");
	return parseLookAnswer(text);
}
