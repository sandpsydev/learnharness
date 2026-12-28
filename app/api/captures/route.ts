/**
 * The capture inbox (Phase 8 Pocket mode): short text notes to teach from later.
 * GET  /api/captures?status=open|done — newest first; no status = all.
 * POST /api/captures {text, requestId?} — save one. TEXT ONLY (owner decision:
 *   no photos or files, for patient privacy): the body must be JSON with a
 *   `text` field; anything else but the id is refused (see core/captures.ts).
 *   The phone makes `requestId`, one per save: sending the same one again
 *   (its first answer got lost) returns the stored capture, not a second copy.
 */
import { parseCaptureBody } from "@/src/core";
import { stores } from "@/src/server";
import { settleCapture } from "./session";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
	const status = new URL(req.url).searchParams.get("status");
	if (status !== null && status !== "open" && status !== "done") {
		return Response.json({ error: 'status must be "open" or "done"' }, { status: 400 });
	}
	const captures = stores.captureStore.list().map(settleCapture).filter((c) => !status || c.status === status);
	return Response.json({ captures }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
	if (!req.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
		return Response.json({ error: "Captures are text only — send JSON." }, { status: 415 });
	}
	const parsed = parseCaptureBody(await req.json().catch(() => null));
	if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
	const { text, requestId } = parsed;
	if (requestId) {
		const stored = stores.captureStore.list().find((c) => c.requestId === requestId && c.status === "open");
		if (stored) return Response.json({ capture: stored });
	}
	const capture = stores.captureStore.add(text);
	const mark = { status: "open" as const, requestId };
	return Response.json({ capture: (requestId && stores.captureStore.update(capture.id, mark)) || capture }, { status: 201 });
}
