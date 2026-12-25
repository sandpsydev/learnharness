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

/** How a practice submission starts when an option was picked. */
export const CLAIM = "Claimed answer: ";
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
		if (current.includes(`\n${copy}\n`)) return current.replace(`\n${copy}\n`, () => "\n");
	}
	return current;
}

// ─── the boxes on screen ─────────────────────────────────────────────────────

const boxes = new Map<string, (n: Note) => void>();
/** Taken out while the box was covered: the page behind it may still hold a copy. */
const takenLater = new Map<string, string[]>();

/** A box is on screen under this key until the returned function is called. */
export function openBox(key: string, take: (n: Note) => void): () => void {
	boxes.set(key, take);
	const late = takenLater.get(key) ?? [];
	takenLater.delete(key);
	for (const text of late) take({ text, arrived: true });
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

function takeBack(key: string, text: string): void {
	const box = boxes.get(key);
	if (box) return box({ text, arrived: true });
	saveDraft(key, withoutSent(readDraft(key), text));
	takenLater.set(key, [...(takenLater.get(key) ?? []), text]);
}

// ─── sends without a confirmation ────────────────────────────────────────────

/** `seen`: how many messages said exactly this before the send. */
export interface Unconfirmed {
	id: string;
	box: string;
	text: string;
	seen: number;
	/** It went back to its box. Missing: the page went away while sending. */
	back?: boolean;
}

/** Sends this page is still waiting on. An entry that is not among them was left by a page that is gone. */
const underWay = new Set<string>();
/** What this page gave back. Another tab may settle the stored entry first, and this tab's box still needs it. */
const returned = new Map<string, Unconfirmed[]>();
/** The chats on screen: each can ask the server whether a returned message arrived after all. */
const openChats = new Map<string, () => void>();
/** After a failed send, how long until the chat is asked. */
const ASK_AFTER_MS = 1_500;

export function openChat(chatId: string, ask: () => void): () => void {
	openChats.set(chatId, ask);
	return () => {
		if (openChats.get(chatId) === ask) openChats.delete(chatId);
	};
}
const askSoon = (chatId: string) => void setTimeout(() => openChats.get(chatId)?.(), ASK_AFTER_MS);

const storeKey = (chatId: string) => `unconfirmed:${chatId}`;
/** Kept with the drafts, so a reload still knows which text may not have arrived. */
function stored(chatId: string): Unconfirmed[] {
	try {
		const list = JSON.parse(readDraft(storeKey(chatId)) || "[]") as Unconfirmed[];
		return Array.isArray(list) ? list.filter((u) => typeof u?.id === "string" && typeof u.box === "string" && typeof u.text === "string" && typeof u.seen === "number") : [];
	} catch {
		return [];
	}
}
const store = (chatId: string, list: readonly Unconfirmed[]) => saveDraft(storeKey(chatId), list.length > 0 ? JSON.stringify(list) : "");

/** The messages that went back to a box and have not shown up in the chat. */
export function unconfirmed(chatId: string): Unconfirmed[] {
	const mine = returned.get(chatId) ?? [];
	return [...stored(chatId).filter((u) => !underWay.has(u.id) && !mine.some((m) => m.id === u.id)), ...mine];
}

function forget(chatId: string, gone: (u: Unconfirmed) => boolean): void {
	store(chatId, stored(chatId).filter((u) => !gone(u)));
	returned.set(chatId, (returned.get(chatId) ?? []).filter((u) => !gone(u)));
}

/** The box was closed or replaced on purpose: what came back to it no longer waits. */
export function forgetBox(chatId: string, box: string): void {
	forget(chatId, (u) => u.box === box && u.back === true);
}

export function note(chatId: string, box: string, text: string, seen: number, back = false): Unconfirmed {
	const entry = { id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`, box, text, seen, back };
	store(chatId, [...stored(chatId), entry]);
	return entry;
}

function wentBack(chatId: string, entry: Unconfirmed): void {
	const now = { ...entry, back: true };
	store(chatId, stored(chatId).map((u) => (u.id === entry.id ? now : u)));
	returned.set(chatId, [...(returned.get(chatId) ?? []), now]);
	askSoon(chatId);
}

/**
 * Send what a box holds. It is noted on this device before it leaves, so a
 * page that dies half way still finds it; without a confirmation it goes back
 * to its box, wherever that is by then.
 */
export async function sendFrom(chatId: string, box: string, text: string, messages: readonly unknown[], attempt: () => Promise<boolean>): Promise<boolean> {
	const key = boxKey(chatId, box);
	// What came back to this box earlier is in this send, or the learner rewrote it.
	// A practice answer is always the whole box: nothing from before it is left.
	const held = box === COMPOSER ? readDraft(key) : "";
	forget(chatId, (u) => u.box === box && u.back === true && (text.includes(u.text) || !held.includes(u.text)));
	const entry = note(chatId, box, text, countSent(messages, box, text));
	saveDraft(key, withoutSent(held, text));
	underWay.add(entry.id);
	const delivered = await attempt().finally(() => underWay.delete(entry.id));
	if (delivered) {
		// Another tab may have put a copy in the shared draft: its note stays until the chat shows the message.
		forget(chatId, (u) => u.id === entry.id && !u.back);
		return true;
	}
	wentBack(chatId, entry);
	giveBack(key, text);
	return false;
}

/** On opening a chat: what an earlier page was sending when it went away goes back to its box. */
export function returnOrphans(chatId: string): void {
	for (const u of unconfirmed(chatId)) {
		if (!(returned.get(chatId) ?? []).some((m) => m.id === u.id)) wentBack(chatId, u);
		const key = boxKey(chatId, u.box);
		// A draft keeps the thinking but not the option picked with it, so an unchanged claim comes back whole.
		const draft = readDraft(key);
		const claim = u.text.startsWith(CLAIM) && (draft === "" ? !u.text.includes(THINKING_MARK) : withoutSent(draft, u.text) === "");
		if (u.back && !claim) continue;
		if (claim && !boxes.has(key)) saveDraft(key, "");
		giveBack(key, u.text);
	}
}

/** Take back the copies of messages the chat now shows. True when there were any. */
export function settleArrived(chatId: string, messages: readonly unknown[]): boolean {
	const arrived = unconfirmed(chatId).filter((u) => countSent(messages, u.box, u.text) > u.seen);
	if (arrived.length === 0) return false;
	forget(chatId, (u) => arrived.some((a) => a.id === u.id));
	for (const u of arrived) takeBack(boxKey(chatId, u.box), u.text);
	return true;
}

/** How many of the chat's learner messages say exactly this, typed in this
 *  box. A lost confirmation shows up later as one more of them. */
export function countSent(messages: readonly unknown[], box: string, text: string): number {
	return messages.filter((m) => {
		const { role, content, details } = m as { role?: string; content?: unknown; details?: { problemCallId?: unknown; text?: unknown } };
		return box === COMPOSER ? role === "user" && content === text : details?.problemCallId === box && details.text === text;
	}).length;
}
