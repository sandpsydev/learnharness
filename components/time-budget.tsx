"use client";

/**
 * The lesson time budget: how long the learner has for this sitting. It is
 * only ever told to the teacher, as one plain sentence added to the opening
 * message; the plan is where it is honoured (teacher/10-planning.md).
 * Nothing here times a lesson or stops one. The last choice is remembered on
 * this device.
 */

import { useCallback, useEffect, useState } from "react";

/** Minutes the learner can pick, or null for "no limit". */
export const TIME_BUDGET_CHOICES: readonly (number | null)[] = [45, 60, 90, 120, null];
export type TimeBudget = number | null;

export const TIME_BUDGET_KEY = "lh.timeBudget";

const NO_LIMIT = "none";

export function timeBudgetLabel(minutes: TimeBudget): string {
	return minutes === null ? "No limit" : `${minutes} min`;
}

function safeStorage(): Storage | undefined {
	try {
		return globalThis.localStorage;
	} catch {
		return undefined;
	}
}

/** Read the remembered choice. Anything unknown (or no storage) is "no limit",
 *  which sends nothing: the lesson plans exactly as it did before this existed. */
export function readTimeBudget(storage: Pick<Storage, "getItem"> | undefined = safeStorage()): TimeBudget {
	try {
		const raw = storage?.getItem(TIME_BUDGET_KEY);
		if (!raw || raw === NO_LIMIT) return null;
		const minutes = Number(raw);
		return TIME_BUDGET_CHOICES.includes(minutes) ? minutes : null;
	} catch {
		return null;
	}
}

export function saveTimeBudget(minutes: TimeBudget, storage: Pick<Storage, "setItem"> | undefined = safeStorage()): void {
	try {
		storage?.setItem(TIME_BUDGET_KEY, minutes === null ? NO_LIMIT : String(minutes));
	} catch {
		/* a full or blocked store only means the choice is not remembered */
	}
}

/** The one sentence the teacher gets. "No limit" adds nothing. */
export function budgetSentence(minutes: TimeBudget): string {
	return minutes === null ? "" : `I have about ${minutes} minutes for this lesson.`;
}

/** The opening message with the budget on its own last line. */
export function withTimeBudget(text: string, minutes: TimeBudget): string {
	const sentence = budgetSentence(minutes);
	return sentence ? `${text}\n\n${sentence}` : text;
}

/** The remembered choice as state. It starts at "no limit" so the server and
 *  first client render agree, then picks up the stored value. */
export function useTimeBudget(): [TimeBudget, (minutes: TimeBudget) => void] {
	const [budget, setBudget] = useState<TimeBudget>(null);
	useEffect(() => setBudget(readTimeBudget()), []);
	const choose = useCallback((minutes: TimeBudget) => {
		setBudget(minutes);
		saveTimeBudget(minutes);
	}, []);
	return [budget, choose];
}

/** "How long do you have?" as a row of choices. 44px targets on a phone. */
export function TimeBudgetPicker({ value, onChange, className }: { value: TimeBudget; onChange: (minutes: TimeBudget) => void; className?: string }) {
	return (
		<div role="radiogroup" aria-label="How long do you have?" data-testid="time-budget" className={className ?? "pointer-events-auto flex flex-wrap items-center gap-1.5"}>
			<span className="font-ui text-xs text-muted-foreground">Time for this lesson</span>
			{TIME_BUDGET_CHOICES.map((minutes) => {
				const selected = minutes === value;
				return (
					<button
						key={minutes ?? NO_LIMIT}
						type="button"
						role="radio"
						aria-checked={selected}
						data-testid={`time-budget-${minutes ?? NO_LIMIT}`}
						onClick={() => onChange(minutes)}
						className={`min-h-9 rounded-md border px-2.5 font-ui text-xs transition-colors max-sm:min-h-11 ${
							selected ? "border-foreground/60 bg-accent text-foreground" : "border-border bg-card text-muted-foreground hover:bg-accent"
						}`}
					>
						{timeBudgetLabel(minutes)}
					</button>
				);
			})}
		</div>
	);
}
