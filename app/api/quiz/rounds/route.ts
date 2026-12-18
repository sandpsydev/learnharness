import { parseQuizSize, scopeFromFields } from "@/src/core";
import { startQuizRound } from "@/src/server";

/**
 * Start a lesson-quiz round: POST { chat | subject | topic, size: 10 | 20 | "all",
 * questionIds?: string[] }. With questionIds (Redo missed) the round is exactly
 * those questions. Missed or skipped questions come first. No model call.
 */
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
	const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body) return Response.json({ error: "JSON body required" }, { status: 400 });
	const scope = scopeFromFields(body);
	if (!scope) return Response.json({ error: "Name exactly one of chat, subject or topic" }, { status: 400 });
	const only = Array.isArray(body.questionIds) ? body.questionIds.filter((id): id is string => typeof id === "string") : undefined;
	const round = startQuizRound(scope, parseQuizSize(body.size), only);
	if (!round) return Response.json({ error: "Nothing to quiz here", code: "not_found" }, { status: 404 });
	return Response.json(round);
}
