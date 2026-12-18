import { readDoneTag, resolvePlacement, type ChatFolderTree, type ChatPlacement } from "../core/chat-folders.ts";
import type { ChatListItem } from "../core/contracts.ts";
import { stores } from "./stores.ts";
import { isTurnRunning } from "./turn-liveness.ts";

/**
 * Server side of the browse-only chat folders (store/chat-folders.ts says why
 * they live in a file of their own). Nothing here is ever handed to a model.
 */

/** The one-time conversion of a "[Done]" tag typed into a title into the real
 *  done tick (owner, 2026-12-18). For each chat whose title starts or ends
 *  with the tag: tick it done FIRST, then strip the tag from the title (the
 *  original is kept in the chat file). A crash between the two leaves a tick
 *  and a tagged title, and the next pass finishes the job, so it is safe to
 *  re-run. A chat whose reply is running (here or in another server process)
 *  is skipped and the pass stays open, so no running reply is ever raced; it
 *  is marked finished only once nothing was skipped. After that, a tag typed
 *  later is just text. Returns how many chats it converted. */
export function convertDoneTagsOnce(): number {
	const folders = stores.chatFolderStore;
	if (folders.doneTagsConverted()) return 0;
	let converted = 0;
	let skipped = 0;
	for (const chat of stores.chatStore.listChats()) {
		if (!readDoneTag(chat.title).tagged) continue;
		if (isTurnRunning(chat.id)) {
			skipped += 1;
			continue;
		}
		folders.setDone(chat.id, true);
		if (stores.chatStore.stripDoneTag(chat.id)) converted += 1;
	}
	if (skipped === 0) folders.markDoneTagsConverted();
	return converted;
}

/** What GET /api/chats serves besides the chats: the tree. */
export function folderTree(): ChatFolderTree {
	const { subjects } = stores.chatFolderStore.snapshot();
	return { subjects };
}

/** Attach each chat's (valid) folder and done tick. Reads the file once. */
export function withFolderState<T extends { id: string }>(chats: readonly T[]): { chats: (T & Pick<ChatListItem, "folder" | "done">)[]; folders: ChatFolderTree } {
	const { subjects, placements, done } = stores.chatFolderStore.snapshot();
	const tree = { subjects };
	const doneSet = new Set(done);
	return {
		folders: tree,
		chats: chats.map((c) => {
			const folder = resolvePlacement(placements[c.id], tree);
			return { ...c, ...(folder ? { folder } : {}), ...(doneSet.has(c.id) ? { done: true } : {}) };
		}),
	};
}

/** The placement a request body asks for, or null for Unfiled / nothing
 *  usable. Shape only; the store checks that the folder exists. */
export function placementFromBody(body: unknown): ChatPlacement | null {
	if (typeof body !== "object" || body === null) return null;
	const { subjectId, topicId } = body as { subjectId?: unknown; topicId?: unknown };
	if (typeof subjectId !== "string" || subjectId === "") return null;
	return typeof topicId === "string" && topicId !== "" ? { subjectId, topicId } : { subjectId };
}
