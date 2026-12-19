import { getChat, recapService, stores } from "@/src/server";

/** Tick a chat done or not done: { done: boolean }. Only the folder file
 *  changes; the chat record is never opened. The tick itself is instant and
 *  never refused because of the recap: ticking done asks the recap service to
 *  write the lesson's session recap (it decides whether there is anything to
 *  write and keeps its own line, one at a time), and un-ticking takes a
 *  waiting lesson out of that line. The recap work starts after the answer
 *  has gone, and nothing it does can change the answer. */
export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	if (!getChat(id)) return Response.json({ error: "Not found" }, { status: 404 });
	const body = (await req.json().catch(() => null)) as { done?: unknown } | null;
	if (typeof body?.done !== "boolean") return Response.json({ error: "done must be true or false" }, { status: 400 });
	stores.chatFolderStore.setDone(id, body.done);
	const done = body.done;
	setTimeout(() => {
		try {
			if (done) recapService.requestOnDone(id);
			else recapService.cancelWaiting(id);
		} catch (err) {
			console.error("[recap] the done tick's recap step failed:", err);
		}
	}, 0);
	return Response.json({ done });
}
