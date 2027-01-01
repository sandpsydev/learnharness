/**
 * POST /api/verify/control — what the learner may press for Expert AI from any
 * device: Resume / Try again, Skip this question, Clear old questions. It
 * answers the same way the rest of /api does: behind the desktop guard
 * (proxy.ts) in the desktop app, and on the tailnet only in phone mode. The
 * extension's own loopback API (src/server/verify-api.ts) is a separate
 * listener with its own pairing token and is unchanged by this route.
 *
 * Nothing here asks Expert AI, and nothing here deletes a question. Skip and
 * Clear old questions mark questions dismissed (they stay in the data folder);
 * Resume is kept until the extension confirms it at its next check.
 */

import { applyControl, expertAiStatus, notAskedSnapshot, queueSnapshot } from "@/src/server";

export const dynamic = "force-dynamic";

const STATUS = { not_found: 404, invalid: 400, conflict: 409 } as const;

export async function POST(request: Request) {
	if (!/^application\/json\b/i.test(request.headers.get("content-type") ?? "")) {
		return Response.json({ error: "Send JSON." }, { status: 415, headers: { "Cache-Control": "no-store" } });
	}
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ error: "The body is not valid JSON." }, { status: 400, headers: { "Cache-Control": "no-store" } });
	}
	const outcome = applyControl(body);
	if (!outcome.ok) return Response.json({ error: outcome.message }, { status: STATUS[outcome.code], headers: { "Cache-Control": "no-store" } });
	return Response.json(
		{ ok: true, ...outcome.value, queue: queueSnapshot(), status: expertAiStatus(), ...notAskedSnapshot() },
		{ headers: { "Cache-Control": "no-store" } },
	);
}
