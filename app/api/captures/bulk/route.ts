/**
 * Add a whole topic list to the study queue in one request.
 * POST /api/captures/bulk {list, items} — `list` is the group's name on the
 *   home page; `items` is an array of strings or {text, section?} objects
 *   (section is an optional short heading inside the list). Order is kept.
 *   Same text-only rule as a single capture. Text already in that list is
 *   skipped, so sending the same list twice adds nothing new.
 *   Returns 201 {list, added, skipped, captures}.
 */
import { parseBulkCaptureBody } from "@/src/core";
import { stores } from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
	if (!req.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
		return Response.json({ error: "Captures are text only — send JSON." }, { status: 415 });
	}
	const parsed = parseBulkCaptureBody(await req.json().catch(() => null));
	if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
	const { added, skipped } = stores.captureStore.addMany(parsed.list, parsed.entries);
	return Response.json({ list: parsed.list, added: added.length, skipped, captures: added }, { status: 201 });
}
