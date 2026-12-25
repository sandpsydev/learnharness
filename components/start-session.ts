import { clearOpeningPrompt, OPENING_PROMPT_FAILURE, stashOpeningPrompt } from "./opening-prompt";

interface SessionCreation {
	title: string;
	kind?: "practice";
	/** Explain my miss: the server fixes the title and writes the miss
	 *  marker. The learner's pasted question is NEVER a title — it travels
	 *  only as `openingText`, the first message. */
	flow?: "miss";
	/** The first message when it must differ from the title (miss flow). */
	openingText?: string;
	graphContext?: { propositions: readonly { id: string; name: string; statement: string }[] };
	/** File the new chat in a folder (browse-only; never sent to the teacher). */
	folder?: { subjectId: string; topicId?: string };
}

/** Per source-composer instance. Retain a successful creation if storage
 * fails, so an unchanged retry does not create another empty session.
 * Changed text/context/settings is a different start, not a stale title.
 */
export class SessionStarter {
	private created?: { identity: string; id: string };

	async start(body: SessionCreation, fetchLike: typeof fetch, settingsIdentity?: string): Promise<string> {
		const identity = JSON.stringify([body, settingsIdentity]);
		if (this.created?.identity !== identity) {
			if (this.created) clearOpeningPrompt(this.created.id);
			this.created = undefined;
			const create = (over: Partial<SessionCreation>) => fetchLike("/api/chats", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ ...body, openingText: undefined, ...over }),
			});
			let res = await create({});
			// The folder was deleted since this page opened: start unfiled.
			if (res.status === 404 && body.folder) {
				const refusal = await res.json().catch(() => null) as { code?: unknown } | null;
				if (refusal?.code === "folder_not_found") res = await create({ folder: undefined });
			}
			if (!res.ok) throw new Error(OPENING_PROMPT_FAILURE);
			const result = await res.json() as { id?: unknown };
			if (typeof result.id !== "string" || !/^[A-Za-z0-9_-]+$/.test(result.id)) throw new Error(OPENING_PROMPT_FAILURE);
			this.created = { identity, id: result.id };
		}
		if (!stashOpeningPrompt(this.created.id, body.openingText ?? body.title)) throw new Error(OPENING_PROMPT_FAILURE);
		return `/chat/${this.created.id}`;
	}
}
