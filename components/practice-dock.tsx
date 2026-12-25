"use client";

import { useCallback, useRef, useState } from "react";
import { ChevronRightIcon } from "lucide-react";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { Button } from "@/components/ui/button";
import { joinDictation, useDictationTarget } from "@/components/dictation";
import { useEnterSubmits } from "@/components/enter-submits";
import { PathInput } from "@/components/path-input";
import { useSavedDraft } from "@/components/saved-draft";
import { boxKey, THINKING_MARK, withoutSent, withUnsent } from "@/components/unsent-text";
import { cn } from "@/lib/utils";
import { PracticeOptionList } from "@/components/practice-options";
import { practiceOptionsOf, type PracticeOptionLetter } from "@/src/core";

/**
 * The practice dock (practice sessions, owner design 2026-10-04): an
 * ACTIVE problem replaces the chat composer — the persistent bottom blob
 * morphs into the problem. The agent's statement above; the learner's
 * half below — "Your thinking", a labeled field with ONE Send button
 * (owner round 2, 2026-10-05): Enter sends, Shift+Enter makes a newline.
 * Free response keeps one thinking lane. For MCQs, selecting an option
 * then submitting labels the text as a claimed answer; thinking alone
 * remains available for hints. One problem may carry
 * many submissions; each starts a turn.
 *
 * Collapse (scroll-up → slim bar) is owned by the DockOverlay; this
 * component is content only; its state survives collapsing so a
 * half-written trace and option selection survive scrolling.
 *
 * The commitment (modelSolution, decisionPoints, …) rides the tool call's
 * arguments and is NOT rendered here — only the statement and options are the
 * learner's. Esc dismisses the problem (the layered-Esc chain; the
 * confirm dialog then the silent route) — claimed by the page, not here.
 */

export interface PracticeDockProps {
	/** The active problem's tool-call id (submissions target it). */
	problemCallId: string;
	/** The pose's visible arguments (the
	 *  mode badge would edge toward announcing the target; dropped). */
	input: { statement: string; options?: unknown };
	/** Collapse state, owned by the DockOverlay. */
	expanded: boolean;
	onExpand: () => void;
	/** POST {type:"thinking"}; selected options are labeled as claimed answers in text. */
	onSubmit: (text: string) => void;
	/** Escape in the thinking field stops dictation (threaded from the page). */
	onEscape?: () => void;
	/** Compaction is running for this chat (owner round 14): the thinking
	 *  POST would block on the server's compaction gate — disable submit
	 *  and say so in the hint row. The server registry is the real gate;
	 *  this is the affordance. */
	compactionRunning?: boolean;
}

export function PracticeDock({ problemCallId, input, expanded, onExpand, onSubmit, onEscape, compactionRunning = false }: PracticeDockProps) {
	const [thinking, setThinking] = useState("");
	const [selected, setSelected] = useState<PracticeOptionLetter | null>(null);
	const options = practiceOptionsOf(input.options);
	// Ref MIRRORS the field ("nothing gets lost", the question-dock
	// discipline): a submit resuming after `await finishDictation()` reads
	// the tail, never a stale closure.
	const thinkingRef = useRef("");
	const write = (v: string) => {
		thinkingRef.current = v;
		setThinking(v);
	};
	const [notSent, setNotSent] = useState(false);
	const claim = (letter: PracticeOptionLetter) => `Claimed answer: ${letter}. ${options?.[letter]}`;
	/** A submission as it was made: the option picked and the thinking typed. */
	const split = (sent: string) => {
		const at = sent.indexOf(THINKING_MARK);
		const answer = at < 0 ? sent : sent.slice(0, at);
		const picked = (Object.keys(options ?? {}) as PracticeOptionLetter[]).find((letter) => claim(letter) === answer) ?? null;
		return picked ? { picked, thinking: at < 0 ? "" : sent.slice(at + THINKING_MARK.length) } : { picked, thinking: sent };
	};
	// What is typed is kept on this device. A submission that did not go through
	// comes back with its option; one that turns out to have arrived goes again.
	useSavedDraft(
		() => boxKey("", problemCallId),
		thinking,
		(kept) => {
			const back = split(kept);
			write(back.thinking);
			if (back.picked) setSelected(back.picked);
		},
		(n) => {
			setNotSent(!n.arrived);
			const back = split(n.text);
			if (n.arrived) {
				write(withoutSent(thinkingRef.current, n.text));
				if (!thinkingRef.current) setSelected(null);
				return;
			}
			if (back.thinking) write(withUnsent(thinkingRef.current, back.thinking));
			setSelected((now) => now ?? back.picked);
		},
	);

	useDictationTarget(
		useCallback(
			(t: string) => {
				const v = joinDictation(thinkingRef.current, t);
				thinkingRef.current = v;
				setThinking(v);
			},
			[],
		),
		true,
	);

	const submit = () => {
		if (compactionRunning) return;
		const text = thinkingRef.current.trim();
		const answer = options && selected ? claim(selected) : null;
		if (!answer && text.length === 0) return;
		const sent = answer ? `${answer}${text ? `${THINKING_MARK}${text}` : ""}` : text;
		setNotSent(false);
		write("");
		setSelected(null);
		onSubmit(sent);
	};

	/* ENTER SUBMITS FROM ANYWHERE (owner round 6, 2026-10-05): dictation
	 * means the field is often never focused — the window-level Enter
	 * (typing surfaces and buttons excluded) submits the trace. Mounted
	 * while the dock is — collapsed bar included (the trace survives). */
	useEnterSubmits(submit);

	/* ── the collapsed bar ── */
	if (!expanded) {
		return (
			<button
				type="button"
				data-testid="practice-dock-bar"
				onClick={onExpand}
				className="flex w-full cursor-pointer items-center gap-2 px-4 py-3 text-left text-sm text-muted-foreground transition-colors hover:text-foreground"
			>
				<ChevronRightIcon className="size-4 shrink-0 rotate-90" />
				<span className="font-medium">Problem</span>
				<span className="min-w-0 flex-1 truncate">{input.statement}</span>
			</button>
		);
	}

	/* ── the expanded form ── */
	return (
		<div data-testid="practice-dock" data-problem={problemCallId}>
			{/* The agent's half: the 'Problem' eyebrow (mirroring the quiz
			    cards' label row — owner round, 2026-10-05) + the statement,
			    markdown + LaTeX rendered, capped by the measured column
			    (--dock-max-h; the old fixed 40vh cut long problems short). */}
			<div data-dock-scroll-area="" className="max-h-[var(--dock-max-h,40vh)] overflow-y-auto px-4 pt-3 pb-2">
				<div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Problem</div>
				<div className="lh-prose text-[15px]">
					<ToolContentResponse>{input.statement}</ToolContentResponse>
				</div>
				{options && <>
					<PracticeOptionList options={options} selected={selected}
						onSelect={(letter) => setSelected((previous) => previous === letter ? null : letter)} />
					<p className="mt-2 text-xs text-muted-foreground">Select an option, then submit. Click it again to clear and send thinking only.</p>
				</>}
			</div>

			{/* The learner's half: Enter SENDS (owner round 2, 2026-10-05);
			    Shift+Enter makes a newline — less to decide about. */}
			<div
				data-testid="practice-thinking-field"
				className="m-1.5 rounded-[10px] border border-border/70 bg-background/60 transition-colors focus-within:border-primary/50"
			>
				<div className="px-2.5 pt-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
					YOUR THINKING
				</div>
				<PathInput
					value={thinking}
					onValueChange={(value) => {
						thinkingRef.current = value;
						setThinking(value);
					}}
					onKeyDown={(e) => {
						// Esc ends dictation — stopPropagation claims it (the
						// keyboard machine) so the window chain doesn't also fire.
						if (e.key === "Escape" && onEscape) {
							e.preventDefault();
							e.stopPropagation();
							onEscape();
							return;
						}
						// Enter SENDS — the single lane (owner round 2, 2026-10-05);
						// Shift+Enter is the newline, ⌘/Ctrl+Enter the chord too.
						if (e.key === "Enter" && (!e.shiftKey || e.metaKey || e.ctrlKey)) {
							e.preventDefault();
							submit();
						}
					}}
					placeholder="Work here, think out loud."
					className={cn(
						"field-sizing-content lh-input max-h-64 min-h-16 w-full resize-none bg-transparent px-2.5 pb-2 outline-none placeholder:text-muted-foreground",
					)}
				/>
				{/* The submit row (owner round 4, 2026-10-05): IDENTICAL to the
				    question dock's — hint left, the SAME Button (h-9, px-3.5),
				    one p-1 row. Corner radii concentric: shell 16 − m-1.5 (6) =
				    field 10 − p-1 (4) = button 6. */}
				<div className="flex items-center justify-between gap-2 p-1">
					<span role={notSent ? "status" : undefined} aria-hidden={notSent ? undefined : true} data-testid="practice-hint" className="pl-1.5 text-xs text-muted-foreground">
						{notSent ? "Not sent. Wait for the reply to finish, or check your connection, then submit again." : compactionRunning ? "compacting session…" : "↵ submits · ⇧↵ newline"}
					</span>
					<Button
						type="button"
						data-testid="practice-send"
						disabled={((!options || !selected) && thinking.trim().length === 0) || compactionRunning}
						onClick={() => submit()}
						className="ml-auto h-9 rounded-[6px] px-3.5 text-sm font-medium"
					>
						{options && selected ? "Submit answer" : "Submit thinking"}
					</Button>
				</div>
			</div>
		</div>
	);
}
