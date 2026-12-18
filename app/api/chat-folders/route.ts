import { folderFailureStatus } from "@/src/core";
import { stores } from "@/src/server";

/**
 * Browse-only chat folders: Subject > Topic. These routes (with
 * PUT/DELETE /api/chat-folders/[id], PUT /api/chats/[id]/folder and
 * PUT /api/chats/[id]/done) are the ones the sidebar uses. Nothing here is
 * ever sent to a model.
 */

/** The tree plus where each chat sits and which are done. */
export async function GET() {
	return Response.json(stores.chatFolderStore.snapshot());
}

/** Create a subject: { name }. Create a topic inside one: { subjectId, name }. */
export async function POST(req: Request) {
	const body = (await req.json().catch(() => null)) as { name?: unknown; subjectId?: unknown } | null;
	if (!body) return Response.json({ error: "JSON body required" }, { status: 400 });
	const name = body.name as string;
	const result =
		body.subjectId === undefined
			? stores.chatFolderStore.createSubject(name)
			: typeof body.subjectId === "string"
				? stores.chatFolderStore.createTopic(body.subjectId, name)
				: null;
	if (!result) return Response.json({ error: "subjectId must be a string", code: "bad_name" }, { status: 400 });
	if (!result.ok) return Response.json({ error: result.code, code: result.code }, { status: folderFailureStatus(result.code) });
	return Response.json("subject" in result ? { subject: result.subject } : { topic: result.topic, subjectId: result.subjectId }, { status: 201 });
}
