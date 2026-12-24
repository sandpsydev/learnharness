"use client";

/**
 * A typed message whose delivery was not confirmed goes back into the
 * composer (a dropped connection must never cost the learner their words).
 * The session hook hands the text over here; the chat composer picks it up,
 * at once or when it next appears (a question may be in its place).
 */

import { useEffect, useSyncExternalStore } from "react";

interface Note {
	text: string;
	/** The message reached the server after all: the returned copy is not needed. */
	arrived: boolean;
}

let note: Note | null = null;
const listeners = new Set<() => void>();
function set(next: Note | null) {
	if (note === next) return;
	note = next;
	for (const notify of [...listeners]) notify();
}

export const unsentText = {
	get: () => note,
	giveBack: (text: string) => set({ text, arrived: false }),
	/** Before the composer picked it up there is nothing to take back out. */
	arrived: (text: string) => set(note?.text === text && !note.arrived ? null : { text, arrived: true }),
	clear: () => set(null),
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

/** How many of the chat's learner messages say exactly this. A lost
 *  acknowledgement shows up later as one more of them. */
export function countUserText(messages: readonly unknown[], text: string): number {
	return messages.filter((m) => {
		const { role, content } = m as { role?: string; content?: unknown };
		return role === "user" && content === text;
	}).length;
}

/** The composer's side. */
export function useUnsentText(value: string, onChange: (v: string) => void) {
	const waiting = useSyncExternalStore(unsentText.subscribe, unsentText.get, () => null);
	useEffect(() => {
		if (!waiting || unsentText.get() !== waiting) return;
		unsentText.clear();
		const next = applyNote(value, waiting);
		if (next !== value) onChange(next);
	}, [waiting, value, onChange]);
}
