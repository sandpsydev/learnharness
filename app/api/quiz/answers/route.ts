import { isQuizOutcome, scopeFromFields } from "@/src/core";
import { recordQuizAnswer } from "@/src/server";

/**
 * Remember one lesson-quiz answer: POST { chat | subject | topic, roundId,
 * questionId, chatId, outcome }. Written to the quiz's own file only; no
 * lesson is touched and nothing is sent to a model.
 */
export const dynamic = "force-dynamic";

/** Ids are what the app wrote (a chat id, a model's call id, a counter): printable, no spaces, bounded. */
const ID = /^[^\s\u0000-\u001f\u007f]{1,300}$/u;

export async function POST(req: Request) {
	const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body) return Response.json({ error: "JSON body required" }, { status: 400 });
	const scope = scopeFromFields(body);
	const { roundId, questionId, chatId, outcome } = body;
	if (
		!scope ||
		typeof roundId !== "string" || !ID.test(roundId) ||
		typeof questionId !== "string" || !ID.test(questionId) ||
		typeof chatId !== "string" || !ID.test(chatId) ||
		!questionId.startsWith(`${chatId}:`) ||
		!isQuizOutcome(outcome)
	) {
		return Response.json({ error: "Bad answer" }, { status: 400 });
	}
	recordQuizAnswer(scope, { roundId, questionId, chatId, outcome, ...(body.redo === true ? { redo: true } : {}) });
	return Response.json({ ok: true });
}
