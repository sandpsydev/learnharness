import { getChat, stores } from "@/src/server";

/** Tick a chat done or not done: { done: boolean }. Only the folder file
 *  changes; the chat record is never opened. */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	if (!getChat(id)) return Response.json({ error: "Not found" }, { status: 404 });
	const body = (await req.json().catch(() => null)) as { done?: unknown } | null;
	if (typeof body?.done !== "boolean") return Response.json({ error: "done must be true or false" }, { status: 400 });
	stores.chatFolderStore.setDone(id, body.done);
	return Response.json({ done: body.done });
}
