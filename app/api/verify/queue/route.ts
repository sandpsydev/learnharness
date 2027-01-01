/**
 * GET /api/verify/queue — the Expert AI questions that are waiting, what
 * automatic asking is doing in plain words, and the questions that were set
 * aside or expired. Read only on purpose: this file exports no way to ask,
 * answer or dismiss anything. What the learner may press (Try again, Skip,
 * Clear old questions) is in ../control/route.ts. Like every /api route it
 * sits behind the desktop guard (proxy.ts).
 */

import { expertAiStatus, expertAiStopped, notAskedSnapshot, queueSnapshot } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET() {
	const queue = queueSnapshot();
	return Response.json(
		{ queue, status: expertAiStatus(), stopped: expertAiStopped(), ...notAskedSnapshot() },
		{ headers: { "Cache-Control": "no-store" } },
	);
}
