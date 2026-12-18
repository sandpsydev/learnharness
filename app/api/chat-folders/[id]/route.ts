import { folderFailureStatus } from "@/src/core";
import { stores } from "@/src/server";

/** Rename a subject or topic: { name }. */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const body = (await req.json().catch(() => null)) as { name?: unknown } | null;
	const result = stores.chatFolderStore.renameFolder(id, body?.name as string);
	if (!result.ok) return Response.json({ error: result.code, code: result.code }, { status: folderFailureStatus(result.code) });
	return Response.json({ id: result.id, name: result.name });
}

/** Delete a subject (with its topics) or a topic. Its chats move to Unfiled;
 *  no chat is deleted or changed. */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	if (!stores.chatFolderStore.deleteFolder(id)) {
		return Response.json({ error: "not_found", code: "not_found" }, { status: 404 });
	}
	return Response.json({ ok: true });
}
