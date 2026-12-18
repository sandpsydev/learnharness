import { folderFailureStatus } from "@/src/core";
import { getChat, placementFromBody, stores } from "@/src/server";

/**
 * Move a chat to a subject or topic: { subjectId, topicId? }. { subjectId: null }
 * (or an empty body object) files it as Unfiled. Only the folder file changes;
 * the chat record is never opened, so this cannot race a running reply.
 */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	if (!getChat(id)) return Response.json({ error: "Not found" }, { status: 404 });
	const body = (await req.json().catch(() => null)) as { subjectId?: unknown; topicId?: unknown } | null;
	if (!body || typeof body !== "object") return Response.json({ error: "JSON body required" }, { status: 400 });
	if (body.subjectId !== undefined && body.subjectId !== null && typeof body.subjectId !== "string") {
		return Response.json({ error: "subjectId must be a string or null" }, { status: 400 });
	}
	const placement = placementFromBody(body); // null = Unfiled
	const result = stores.chatFolderStore.placeChat(id, placement);
	if (!result.ok) return Response.json({ error: result.code, code: result.code }, { status: folderFailureStatus(result.code) });
	return Response.json({ folder: result.placement });
}
