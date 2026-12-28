/**
 * The text-only rule for the capture inbox, as one pure function the API
 * route and the tests share. A capture body is exactly `{ text: string }`,
 * plus an optional `requestId` the phone makes for each save. Anything else —
 * an unknown field such as `image`, `file` or `attachments`, a non-string text —
 * is refused, so an attachment cannot slip in sideways.
 */

import { MAX_BULK_ITEMS, MAX_CAPTURE_CHARS, MAX_LIST_LABEL_CHARS } from "./contracts/captures.ts";

export type CaptureTextResult = { ok: true; text: string; requestId?: string } | { ok: false; error: string };

const REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/;

export function parseCaptureBody(body: unknown): CaptureTextResult {
	if (typeof body !== "object" || body === null || Array.isArray(body)) {
		return { ok: false, error: "Send a JSON object like {\"text\": \"…\"}." };
	}
	const extra = Object.keys(body).filter((k) => k !== "text" && k !== "requestId");
	if (extra.length > 0) {
		return { ok: false, error: "Captures are text only — photos and files are not accepted." };
	}
	const { text, requestId } = body as { text?: unknown; requestId?: unknown };
	if (requestId !== undefined && (typeof requestId !== "string" || !REQUEST_ID.test(requestId))) {
		return { ok: false, error: "That request id is not valid." };
	}
	if (typeof text !== "string") return { ok: false, error: "Captures need a text field." };
	const trimmed = text.trim();
	if (!trimmed) return { ok: false, error: "Type a question or topic first." };
	if (trimmed.length > MAX_CAPTURE_CHARS) {
		return { ok: false, error: `Keep a capture under ${MAX_CAPTURE_CHARS} characters.` };
	}
	return { ok: true, text: trimmed, ...(requestId !== undefined ? { requestId } : {}) };
}

export type BulkCaptureResult =
	| { ok: true; list: string; entries: { text: string; section?: string }[] }
	| { ok: false; error: string };

/**
 * The bulk body: `{ list: "Name", items: ["text", { text, section? }, ...] }`.
 * Same text-only rule as one capture: every item is a string or an object with
 * only `text` and an optional `section`; any other field is refused.
 */
export function parseBulkCaptureBody(body: unknown): BulkCaptureResult {
	if (typeof body !== "object" || body === null || Array.isArray(body)) {
		return { ok: false, error: 'Send a JSON object like {"list": "…", "items": ["…"]}.' };
	}
	if (Object.keys(body).some((k) => k !== "list" && k !== "items")) {
		return { ok: false, error: "A list is text only: send just `list` and `items`." };
	}
	const { list, items } = body as { list?: unknown; items?: unknown };
	if (typeof list !== "string" || !list.trim()) return { ok: false, error: "Give the list a name." };
	const name = list.trim();
	if (name.length > MAX_LIST_LABEL_CHARS) return { ok: false, error: `Keep a list name under ${MAX_LIST_LABEL_CHARS} characters.` };
	if (!Array.isArray(items) || items.length === 0) return { ok: false, error: "Send at least one item." };
	if (items.length > MAX_BULK_ITEMS) return { ok: false, error: `Send at most ${MAX_BULK_ITEMS} items at a time.` };
	const entries: { text: string; section?: string }[] = [];
	for (const [i, item] of items.entries()) {
		const where = `Item ${i + 1}`;
		let rawText: unknown = item;
		let rawSection: unknown;
		if (typeof item === "object" && item !== null && !Array.isArray(item)) {
			if (Object.keys(item).some((k) => k !== "text" && k !== "section")) {
				return { ok: false, error: `${where}: text only — photos and files are not accepted.` };
			}
			rawText = (item as { text?: unknown }).text;
			rawSection = (item as { section?: unknown }).section;
		}
		const parsed = parseCaptureBody({ text: rawText });
		if (!parsed.ok) return { ok: false, error: `${where}: ${parsed.error}` };
		let section: string | undefined;
		if (rawSection !== undefined) {
			if (typeof rawSection !== "string") return { ok: false, error: `${where}: section must be text.` };
			section = rawSection.trim() || undefined;
			if (section && section.length > MAX_LIST_LABEL_CHARS) return { ok: false, error: `${where}: keep a section under ${MAX_LIST_LABEL_CHARS} characters.` };
		}
		entries.push(section ? { text: parsed.text, section } : { text: parsed.text });
	}
	return { ok: true, list: name, entries };
}
