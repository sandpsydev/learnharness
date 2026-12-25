"use client";

/**
 * A typed message whose delivery was not confirmed goes back into the
 * composer (a dropped connection must never cost the learner their words).
 * The session hook hands the text over here; the chat composer picks it up,
 * at once or when it next appears (a question may be in its place).
 */

import { useEffect, useSyncExternalStore } from "react";

export interface Note {
	text: string;
	/** The message reached the server after all: the returned copy is not needed. */
	arrived: boolean;
}

/** The box a typed message came from: the chat composer, or a practice
 *  problem's thinking field (by its call id). */
export const COMPOSER = "composer";

const notes = new Map<string, Note>();
const listeners = new Set<() => void>();
function set(box: string, next: Note | null) {
	if (next) notes.set(box, next);
	else if (!notes.delete(box)) return;
	for (const notify of [...listeners]) notify();
}

export const unsentText = {
	get: (box: string) => notes.get(box) ?? null,
	giveBack: (box: string, text: string) => set(box, { text, arrived: false }),
	/** Before the box picked it up there is nothing to take back out. */
	arrived(box: string, text: string) {
		const waiting = notes.get(box);
		set(box, waiting?.text === text && !waiting.arrived ? null : { text, arrived: true });
	},
	clear: (box: string) => set(box, null),
	subscribe(notify: () => void) {
		listeners.add(notify);
		return () => void listeners.delete(notify);
	},
};

/** The composer after an unsent message returns: ahead of anything typed since. */
export function withUnsent(current: string, unsent: string): string {
	if (!current.trim() || current === unsent) return unsent;
	return `${unsent}\n${current}`;
}

/** What the composer should hold once it has read the note. */
export function applyNote(current: string, n: Note): string {
	if (!n.arrived) return withUnsent(current, n.text);
	return current === n.text ? "" : current;
}

/** How many of the chat's learner messages say exactly this, typed in this
 *  box. A lost acknowledgement shows up later as one more of them. */
export function countSent(messages: readonly unknown[], box: string, text: string): number {
	return messages.filter((m) => {
		const { role, content, details } = m as { role?: string; content?: unknown; details?: { problemCallId?: unknown; text?: unknown } };
		return box === COMPOSER ? role === "user" && content === text : details?.problemCallId === box && details.text === text;
	}).length;
}

/** The box's side: `take` gets each note once. */
export function useUnsentNote(box: string, take: (n: Note) => void) {
	const waiting = useSyncExternalStore(unsentText.subscribe, () => unsentText.get(box), () => null);
	useEffect(() => {
		if (!waiting || unsentText.get(box) !== waiting) return;
		unsentText.clear(box);
		take(waiting);
	});
}
