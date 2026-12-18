import { NewSession } from "@/components/new-session";
import { readSettingsWithModelDefaults, stores } from "@/src/server";
import { placementLabel, resolvePlacement, slotsConfigured } from "@/src/core";

export const dynamic = "force-dynamic";

/**
 * The draft view behind "+ New session" (owner, 2026-09-13): NO session is
 * created until the first message is sent — the view is a sessionless empty
 * chat; on send it creates the chat (title = that message) and redirects to
 * the real page, whose initialPrompt path delivers the message as turn 1.
 * Static segment beats the dynamic [id] route — "new" is never a chat id.
 *
 * The draft's model control binds the STRONG SLOT (the new-session
 * default); the session the first send creates is stamped from it
 * server-side (per-session models, owner 2026-09-28).
 */
export default async function NewSessionPage({
	searchParams,
}: {
	searchParams: Promise<{ mode?: string; subject?: string; topic?: string }>;
}) {
	const { mode, subject, topic } = await searchParams;
	// "New chat" from a folder: ?subject=<id>&topic=<id>. An id that no longer
	// exists simply gives an unfiled draft (browse-only; the teacher never
	// sees where a chat is filed).
	const tree = stores.chatFolderStore.snapshot();
	const placement = resolvePlacement(subject ? { subjectId: subject, ...(topic ? { topicId: topic } : {}) } : null, tree);
	const label = placementLabel(placement, tree);
	return (
		<NewSession
			initialConfigured={slotsConfigured(readSettingsWithModelDefaults()?.models)}
			mode={mode === "practice" ? "practice" : mode === "miss" ? "miss" : "teach"}
			{...(placement && label ? { folder: { placement, label } } : {})}
		/>
	);
}
