/**
 * A typed message whose delivery was not confirmed goes back to the box it
 * came from (a dropped connection must never cost the learner their words):
 * into the box if it is on screen, else into its saved draft, where the box
 * finds it when it next opens. If only the confirmation was lost, the message
 * shows up in the chat's record later, and the returned copy is taken out.
 */

import { readDraft, saveDraft } from "@/components/draft-storage";

export interface Note {
	text: string;
	/** The message reached the server after all: the returned copy is not needed. */
	arrived: boolean;
}

/** The box a typed message came from: the chat composer, or a practice
 *  problem's thinking field (by its call id). */
export const COMPOSER = "composer";
export const boxKey = (chatId: string, box: string): string => (box === COMPOSER ? `chat:${chatId}` : `practice:${box}`);

/** Between a practice submission's claimed answer and the thinking typed with it. */
export const THINKING_MARK = "\n\nYour thinking:\n";

/** A box after an unsent message returns: ahead of anything typed since. */
export function withUnsent(current: string, unsent: string): string {
	if (!current.trim() || current === unsent) return unsent;
	return `${unsent}\n${current}`;
}

/** A box after its returned message turned out to have arrived: what the learner added stays. */
export function withoutSent(current: string, sent: string): string {
	const at = sent.indexOf(THINKING_MARK);
	for (const copy of at < 0 ? [sent] : [sent, sent.slice(at + THINKING_MARK.length)]) {
		if (current === copy) return "";
		if (current.startsWith(`${copy}\n`)) return current.slice(copy.length + 1);
		if (current.endsWith(`\n${copy}`)) return current.slice(0, -copy.length - 1);
	}
	return current;
}

// ─── the boxes on screen ─────────────────────────────────────────────────────

const boxes = new Map<string, (n: Note) => void>();

/** A box is on screen under this key until the returned function is called. */
export function openBox(key: string, take: (n: Note) => void): () => void {
	boxes.set(key, take);
	return () => {
		if (boxes.get(key) === take) boxes.delete(key);
	};
}

export function giveBack(key: string, text: string): void {
	const box = boxes.get(key);
	if (box) return box({ text, arrived: false });
	const kept = readDraft(key);
	saveDraft(key, kept && kept !== text ? `${kept}\n${text}` : text);
}

export function takeBack(key: string, text: string): void {
	const box = boxes.get(key);
	if (box) return box({ text, arrived: true });
	saveDraft(key, withoutSent(readDraft(key), text));
}

// ─── sends without a confirmation ────────────────────────────────────────────

/** `seen`: how many messages said exactly this before the send. */
export interface Unconfirmed {
	box: string;
	text: string;
	seen: number;
}

/** Kept with the drafts, so a reload still knows which text may have arrived. */
export function unconfirmed(chatId: string): Unconfirmed[] {
	try {
		const list = JSON.parse(readDraft(`unconfirmed:${chatId}`) || "[]") as Unconfirmed[];
		return Array.isArray(list) ? list.filter((u) => typeof u?.box === "string" && typeof u.text === "string" && typeof u.seen === "number") : [];
	} catch {
		return [];
	}
}

export function setUnconfirmed(chatId: string, list: readonly Unconfirmed[]): void {
	saveDraft(`unconfirmed:${chatId}`, list.length > 0 ? JSON.stringify(list) : "");
}

/** How many of the chat's learner messages say exactly this, typed in this
 *  box. A lost confirmation shows up later as one more of them. */
export function countSent(messages: readonly unknown[], box: string, text: string): number {
	return messages.filter((m) => {
		const { role, content, details } = m as { role?: string; content?: unknown; details?: { problemCallId?: unknown; text?: unknown } };
		return box === COMPOSER ? role === "user" && content === text : details?.problemCallId === box && details.text === text;
	}).length;
}

export const hasArrived = (messages: readonly unknown[], u: Unconfirmed): boolean => countSent(messages, u.box, u.text) > u.seen;
