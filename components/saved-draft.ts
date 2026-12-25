"use client";

/**
 * Keeps one text box's unsent text on this device (draft-storage.ts) and puts
 * it back when the box next opens empty: after a reload, or on coming back.
 */

import { useEffect, useRef } from "react";
import { readDraft, saveDraft } from "@/components/draft-storage";

/** `key` is read in the browser only (never during the server render); null keeps nothing. */
export function useSavedDraft(key: () => string | null, value: string, restore: (text: string) => void) {
	const keyRef = useRef<string | null>(null);
	const restoringRef = useRef(false);
	useEffect(() => {
		keyRef.current = key();
		const kept = keyRef.current && !value ? readDraft(keyRef.current) : "";
		if (!kept) return;
		restoringRef.current = true;
		restore(kept);
		// Mount only: later values are the learner's own.
	}, []);
	useEffect(() => {
		if (restoringRef.current) {
			restoringRef.current = false; // this pass still holds the empty value the box opened with
			return;
		}
		if (keyRef.current) saveDraft(keyRef.current, value);
	}, [value]);
}
