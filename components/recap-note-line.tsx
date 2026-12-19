import type { RecapListNote } from "@/src/core";
import { cn } from "@/lib/utils";

/**
 * The small line under a lesson's title in the session list (owner,
 * 2026-12-20): after the done tick, the recap is being written, is waiting for
 * another one to finish, or could not be written and why. Plain words, never a
 * blocker; the lesson's Recap button is the retry.
 */
export function RecapNoteLine({ note }: { note: RecapListNote | undefined }) {
	if (!note) return null;
	return (
		<span
			data-testid="recap-note"
			data-state={note.state}
			className={cn("block text-xs", note.state === "problem" ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground/70")}
		>
			{note.text}
		</span>
	);
}
