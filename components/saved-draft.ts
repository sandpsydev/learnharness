"use client";

/**
 * Keeps one text box's unsent text on this device (draft-storage.ts) and puts
 * it back when the box next opens: after a reload, on coming back, or when a
 * question had taken its place. A message that failed to send comes back here
 * too (unsent-text.ts).
 */

import { useEffect, useRef } from "react";
import { readDraft, saveDraft } from "@/components/draft-storage";
import { openBox, withoutSent, withUnsent, type Note } from "@/components/unsent-text";

/** `key` is read in the browser only (never during the server render); null
 *  keeps nothing. `take` replaces what a returned message does to the box. */
export function useSavedDraft(key: () => string | null, value: string, change: (text: string) => void, take?: (n: Note) => void) {
	const keyRef = useRef<string | null>(null);
	const ref = useRef({ value, change, take });
	ref.current = { value, change, take };
	useEffect(() => {
		const set = (text: string) => {
			const { change } = ref.current;
			ref.current = { ...ref.current, value: text }; // the next render is not here yet
			change(text);
		};
		const k = (keyRef.current = key());
		if (!k) return;
		const kept = readDraft(k);
		const now = ref.current.value;
		// A box that opens with text keeps it, unless the draft holds that and more.
		if (kept && kept !== now && (!now.trim() || kept.includes(now))) set(kept);
		return openBox(k, (n) => {
			if (ref.current.take) ref.current.take(n);
			else set(n.arrived ? withoutSent(ref.current.value, n.text) : withUnsent(ref.current.value, n.text));
		});
		// Mount only: later values are the learner's own.
	}, []);
	useEffect(() => {
		// After a restore this pass still holds the value the box opened with.
		if (keyRef.current && value === ref.current.value) saveDraft(keyRef.current, value);
	}, [value]);
}
