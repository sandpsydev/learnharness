import { scopeFromFields } from "@/src/core";
import { quizOverview } from "@/src/server";

/**
 * Lesson quiz overview: GET /api/quiz?chat=<id> | ?subject=<id> | ?topic=<id>.
 * Counts only (how many questions, how many come first, the last quiz).
 * Reads saved lessons; calls no model and writes no lesson.
 */
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
	const p = new URL(req.url).searchParams;
	const scope = scopeFromFields({ chat: p.get("chat") ?? undefined, subject: p.get("subject") ?? undefined, topic: p.get("topic") ?? undefined });
	if (!scope) return Response.json({ error: "Name exactly one of chat, subject or topic" }, { status: 400 });
	const overview = quizOverview(scope);
	if (!overview) return Response.json({ error: "Nothing to quiz here", code: "not_found" }, { status: 404 });
	return Response.json(overview);
}
