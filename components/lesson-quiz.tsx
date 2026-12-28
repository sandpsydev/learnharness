"use client";

/**
 * The lesson quiz screen (owner request 2026-12-19): open a lesson, or a
 * Topic or Subject folder, and be asked the questions its lessons already
 * stored. Instant and free: nothing here calls a model, and nothing is sent
 * to the teacher. Grading happens in this file (src/core/lesson-quiz.ts).
 *
 * Works the same on the desktop and the phone (one column, large touch
 * targets). The views are pure functions of their props so they can be
 * rendered in tests; QuizScreen holds the state and the few fetches.
 */

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { CheckIcon, ChevronLeftIcon, XIcon } from "lucide-react";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { addUnsaved, keepRound, keptRound, refusedCount, sendUnsaved, unsavedCount } from "@/components/quiz-progress";
import { cn } from "@/lib/utils";
import {
	QUIZ_SIZES,
	formatLastQuiz,
	gradeAnswer,
	scopeKey,
	type QuizGrade,
	type QuizOverview,
	type QuizRoundPayload,
	type QuizScope,
	type QuizSize,
	type RoundQuestion,
} from "@/src/core";

const BUTTON =
	"flex min-h-11 items-center justify-center gap-2 rounded-lg border border-border bg-card px-4 font-ui text-sm transition-colors hover:bg-accent disabled:cursor-default disabled:opacity-50 disabled:hover:bg-card";
const PRIMARY = "border-primary bg-primary text-primary-foreground hover:bg-primary/90 disabled:hover:bg-primary";

const sizeLabel = (size: QuizSize) => (size === "all" ? "All" : String(size));

// ─── Before a round ──────────────────────────────────────────────────────────

export function QuizSetupView({
	overview,
	onStart,
	now,
}: {
	overview: QuizOverview;
	onStart: (size: QuizSize) => void;
	now?: Date;
}) {
	const { questions, toReview, lessons } = overview;
	return (
		<section data-testid="quiz-setup" className="flex flex-col gap-4">
			<div className="flex flex-col gap-1">
				<h1 className="font-prose text-lg" data-testid="quiz-label">{overview.label}</h1>
				<p className="text-sm text-muted-foreground">
					{questions === 0
						? lessons === 0
							? "There are no lessons here yet."
							: "These lessons have no answered check or pre-test questions yet."
						: `${questions} question${questions === 1 ? "" : "s"} from ${lessons} lesson${lessons === 1 ? "" : "s"}.`}
				</p>
				{questions > 0 && toReview > 0 && (
					<p data-testid="quiz-review-note" className="text-sm text-muted-foreground">
						{toReview} missed or skipped last time {toReview === 1 ? "comes" : "come"} first.
					</p>
				)}
				{overview.lastQuiz && (
					<p data-testid="quiz-last" className="text-xs text-muted-foreground">
						{formatLastQuiz(overview.lastQuiz, now)}
					</p>
				)}
			</div>
			{questions > 0 && (
				<div className="flex flex-col gap-2">
					<h2 className="font-ui text-xs uppercase tracking-wider text-muted-foreground">How many questions</h2>
					<div className="flex gap-2">
						{QUIZ_SIZES.map((size) => (
							<button
								key={size}
								type="button"
								data-testid={`quiz-size-${size}`}
								onClick={() => onStart(size)}
								className={cn(BUTTON, "flex-1")}
							>
								{sizeLabel(size)}
								{size === "all" ? ` (${questions})` : ""}
							</button>
						))}
					</div>
				</div>
			)}
		</section>
	);
}

// ─── One question ────────────────────────────────────────────────────────────

/** What the owner did on this question. `picked` = null is "I don't know". */
export interface QuizAnswerState {
	picked: number[] | null;
	grade: QuizGrade;
}

/** One option row. Plain and large; the lettered kind wears its letter. */
function OptionRow({
	label,
	letter,
	multi,
	selected,
	state,
	disabled,
	onClick,
}: {
	label: string;
	letter?: string;
	multi: boolean;
	selected: boolean;
	/** After answering: how this option should read. */
	state?: "right" | "missed" | "wrong" | "plain";
	disabled: boolean;
	onClick: () => void;
}) {
	return (
		<button
			type="button"
			role={multi ? "checkbox" : "radio"}
			aria-checked={selected}
			data-testid="quiz-option"
			data-state={state}
			disabled={disabled}
			onClick={onClick}
			className={cn(
				"flex min-h-12 items-start gap-3 rounded-lg border px-3 py-3 text-left text-sm outline-none transition-colors",
				(state === "right" || state === "missed") && "border-emerald-500 bg-emerald-500/10",
				state === "wrong" && "border-destructive/70 bg-destructive/10",
				!state && (selected ? "border-primary bg-accent" : "hover:bg-accent/50"),
				state === "plain" && "opacity-70",
			)}
		>
			<span
				className={cn(
					"mt-0.5 flex size-5 shrink-0 items-center justify-center border text-xs",
					letter ? "rounded-full font-mono" : multi ? "rounded-sm" : "rounded-full",
					selected ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/40",
				)}
			>
				{letter ?? (selected ? (multi ? "✓" : <span className="size-1.5 rounded-full bg-current" />) : null)}
			</span>
			<span className="min-w-0 flex-1">
				<ToolContentResponse>{label}</ToolContentResponse>
			</span>
			{(state === "right" || state === "missed") && (
				<span className="mt-0.5 flex shrink-0 items-center gap-1 text-xs text-emerald-500">
					{state === "missed" && "Right answer"}
					<CheckIcon aria-label="Correct answer" className="size-4" />
				</span>
			)}
			{state === "wrong" && <XIcon aria-label="Your answer, wrong" className="mt-0.5 size-4 shrink-0 text-destructive" />}
		</button>
	);
}

const LETTERS = ["A", "B", "C", "D", "E"];

export function QuizQuestionView({
	question,
	index,
	total,
	answer,
	onAnswer,
	onNext,
	last,
}: {
	question: RoundQuestion;
	/** 0-based position in the round. */
	index: number;
	total: number;
	/** Set once the owner has answered; the question then shows the verdict. */
	answer: QuizAnswerState | null;
	onAnswer: (picked: number[] | null) => void;
	onNext: () => void;
	last: boolean;
}) {
	const [shown, setShown] = useState(false);
	const [picked, setPicked] = useState<number[]>([]);
	const answered = answer !== null;
	const showing = shown || answered;
	const toggle = (i: number) =>
		setPicked((prev) => (question.multi ? (prev.includes(i) ? prev.filter((p) => p !== i) : [...prev, i]) : [i]));
	const chosen = answer?.picked ?? [];
	return (
		<section data-testid="quiz-question" data-answered={answered ? "true" : undefined} className="flex flex-col gap-4">
			<div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 font-ui text-xs uppercase tracking-wider text-muted-foreground">
				<span data-testid="quiz-progress">Question {index + 1} of {total}</span>
				<span>
					{question.type === "predict" ? "Pre-test" : "Check"}
					{question.multi && " · select all that apply"}
				</span>
			</div>
			{question.chatTitle && <p className="truncate text-xs text-muted-foreground">{question.chatTitle}</p>}
			{question.review && !answered && (
				<p data-testid="quiz-review-flag" className="text-xs text-muted-foreground">You missed or skipped this one before.</p>
			)}
			<div className="font-medium">
				<ToolContentResponse>{question.question}</ToolContentResponse>
			</div>
			{question.context && (
				<div className="text-sm text-muted-foreground">
					<ToolContentResponse>{question.context}</ToolContentResponse>
				</div>
			)}

			{!showing ? (
				<div className="flex flex-col gap-2">
					<p className="text-sm text-muted-foreground">Try to recall the answer first.</p>
					<button type="button" data-testid="quiz-show-options" onClick={() => setShown(true)} className={cn(BUTTON, PRIMARY)}>
						Show options
					</button>
					<button type="button" data-testid="quiz-dont-know" onClick={() => onAnswer(null)} className={cn(BUTTON, "border-dashed text-muted-foreground")}>
						I don&apos;t know
					</button>
				</div>
			) : (
				<div className="flex flex-col gap-2" role={question.multi ? "group" : "radiogroup"}>
					{question.options.map((label, i) => {
						const isRight = question.correct.includes(i);
						const isPicked = answered ? chosen.includes(i) : picked.includes(i);
						const state = !answered
							? undefined
							: isRight
								? isPicked ? "right" : "missed"
								: isPicked ? "wrong" : "plain";
						return (
							<OptionRow
								key={`${i}-${label}`}
								label={label}
								{...(question.lettered ? { letter: LETTERS[i] ?? String(i + 1) } : {})}
								multi={question.multi}
								selected={isPicked}
								state={state}
								disabled={answered}
								onClick={() => toggle(i)}
							/>
						);
					})}
					{!answered && (
						<div className="flex flex-col gap-2 pt-1">
							<button
								type="button"
								data-testid="quiz-submit"
								disabled={picked.length === 0}
								onClick={() => onAnswer(picked)}
								className={cn(BUTTON, PRIMARY)}
							>
								Check answer
							</button>
							<button type="button" data-testid="quiz-dont-know" onClick={() => onAnswer(null)} className={cn(BUTTON, "border-dashed text-muted-foreground")}>
								I don&apos;t know
							</button>
						</div>
					)}
				</div>
			)}

			{answer && (
				<div data-testid="quiz-verdict" data-outcome={answer.grade.outcome} className="flex flex-col gap-3 rounded-xl border bg-card p-4">
					<p className="font-ui text-sm font-medium">
						{answer.grade.outcome === "right" ? "Right." : answer.grade.outcome === "unknown" ? "You did not know this one." : "Not quite."}
					</p>
					{answer.picked === null && (
						<p className="text-sm text-muted-foreground">
							The answer: {question.correct.map((i) => question.options[i]).join("; ")}
						</p>
					)}
					<div data-testid="quiz-explanation" className="text-sm">
						<ToolContentResponse>{question.explanation}</ToolContentResponse>
					</div>
					<button type="button" data-testid="quiz-next" onClick={onNext} className={cn(BUTTON, PRIMARY)}>
						{last ? "See results" : "Next question"}
					</button>
				</div>
			)}
		</section>
	);
}

// ─── The end ─────────────────────────────────────────────────────────────────

export function QuizEndView({
	questions,
	answers,
	onRedo,
	onAgain,
	onDone,
	redoError,
	backHref,
}: {
	questions: readonly RoundQuestion[];
	/** Question id to what happened. */
	answers: Readonly<Record<string, QuizAnswerState>>;
	onRedo: (missed: readonly RoundQuestion[]) => void;
	onAgain: () => void;
	onDone?: () => void;
	/** Why Redo missed could not start; the results stay on screen. */
	redoError?: string | null;
	backHref: string;
}) {
	const right = questions.filter((q) => answers[q.id]?.grade.outcome === "right").length;
	const missed = questions.filter((q) => answers[q.id]?.grade.outcome !== "right");
	return (
		<section data-testid="quiz-end" className="flex flex-col gap-4">
			<div className="flex flex-col gap-1">
				<h1 data-testid="quiz-score" className="font-prose text-2xl">{right}/{questions.length}</h1>
				<p className="text-sm text-muted-foreground">
					{missed.length === 0 ? "Everything right." : `${missed.length} to look at again.`}
				</p>
			</div>
			{missed.length > 0 && (
				<>
					<button type="button" data-testid="quiz-redo" onClick={() => onRedo(missed)} className={cn(BUTTON, PRIMARY)}>
						Redo missed ({missed.length})
					</button>
					{redoError && <p role="alert" data-testid="quiz-redo-error" className="text-sm text-destructive">{redoError}</p>}
					<ul data-testid="quiz-missed" className="flex flex-col gap-3">
						{missed.map((q) => {
							const a = answers[q.id];
							return (
								<li key={q.id} data-testid="quiz-missed-item" className="flex flex-col gap-2 rounded-xl border bg-card p-4 text-sm">
									<div className="font-medium"><ToolContentResponse>{q.question}</ToolContentResponse></div>
									<p className="text-muted-foreground">
										{a?.picked === null || a === undefined
											? "You did not know this one."
											: `You chose: ${a.picked.map((i) => q.options[i]).join("; ")}`}
									</p>
									<p>
										<span className="text-muted-foreground">Right answer: </span>
										{q.correct.map((i) => q.options[i]).join("; ")}
									</p>
									<div><ToolContentResponse>{q.explanation}</ToolContentResponse></div>
									{q.chatTitle && <p className="truncate text-xs text-muted-foreground">{q.chatTitle}</p>}
								</li>
							);
						})}
					</ul>
				</>
			)}
			<div className="flex gap-2">
				<button type="button" data-testid="quiz-again" onClick={onAgain} className={cn(BUTTON, "flex-1")}>
					New round
				</button>
				<Link href={backHref} onClick={onDone} data-testid="quiz-done" className={cn(BUTTON, "flex-1")}>
					Done
				</Link>
			</div>
		</section>
	);
}

// ─── The screen ──────────────────────────────────────────────────────────────

type Stage =
	| { name: "loading" }
	| { name: "missing" }
	| { name: "failed" }
	| { name: "setup"; overview: QuizOverview }
	| { name: "round"; round: QuizRoundPayload; position: number; redo: boolean }
	| { name: "end"; round: QuizRoundPayload };

const REDO_FAILED = "The redo could not start. Your results are still here. Try again.";
const REDO_GONE = "These questions are no longer there, so they cannot be asked again.";
/** How often answers that could not be saved are tried again. */
const RESEND_MS = 15_000;

function scopeBody(scope: QuizScope): Record<string, string> {
	return scope as Record<string, string>;
}

/** One mount per lesson or folder, so switching never carries a round over. */
export function QuizScreen({ scope }: { scope: QuizScope }) {
	return <QuizRun key={scopeKey(scope)} scope={scope} />;
}

function QuizRun({ scope }: { scope: QuizScope }) {
	const [stage, setStage] = useState<Stage>({ name: "loading" });
	const [answers, setAnswers] = useState<Record<string, QuizAnswerState>>({});
	const [busy, setBusy] = useState(false);
	const [redoError, setRedoError] = useState<string | null>(null);
	/** This round was picked up again after a reload or a visit elsewhere. */
	const [resumed, setResumed] = useState(false);
	const [unsaved, setUnsaved] = useState(0);
	const [refused, setRefused] = useState(0);
	const refusedBefore = useRef(refusedCount());
	const topRef = useRef<HTMLDivElement | null>(null);
	const key = scopeKey(scope);

	const loadOverview = useCallback(() => {
		const [kind, id] = key.split(/:(.*)/s);
		fetch(`/api/quiz?${kind}=${encodeURIComponent(id!)}`, { cache: "no-store" })
			.then(async (res) => {
				if (res.status === 404) return setStage({ name: "missing" });
				if (!res.ok) return setStage({ name: "failed" });
				setStage({ name: "setup", overview: (await res.json()) as QuizOverview });
			})
			.catch(() => setStage({ name: "failed" }));
	}, [key]);

	/** Send every answer that is still waiting; the screen says how many are left. */
	const resend = useCallback(async () => {
		await sendUnsaved();
		setRefused(refusedCount() - refusedBefore.current);
		setUnsaved(unsavedCount());
	}, []);

	useEffect(() => {
		const kept = keptRound(key);
		if (kept) {
			setAnswers(kept.answers);
			setStage(kept.stage);
			setResumed(kept.stage.name === "round");
			void resend();
			return;
		}
		setStage({ name: "loading" });
		// First, so the counts and "missed first" know about them.
		void resend().then(loadOverview);
	}, [key, loadOverview, resend]);

	useEffect(() => {
		if (stage.name === "round" || stage.name === "end") keepRound(key, { stage, answers });
	}, [key, stage, answers]);

	useEffect(() => {
		if (unsaved === 0) return;
		const again = () => void resend();
		const timer = setInterval(again, RESEND_MS);
		window.addEventListener("online", again);
		return () => {
			clearInterval(timer);
			window.removeEventListener("online", again);
		};
	}, [unsaved, resend]);

	/** Leave this round for good: the set-up screen, or away. */
	const forget = useCallback(() => {
		keepRound(key, null);
		setResumed(false);
		setRedoError(null);
	}, [key]);
	const again = useCallback(() => {
		forget();
		void resend().then(loadOverview);
	}, [forget, resend, loadOverview]);

	// Each new question starts at the top of the screen (a phone keeps the old scroll otherwise).
	const position = stage.name === "round" ? stage.position : stage.name === "end" ? -1 : -2;
	useEffect(() => {
		topRef.current?.scrollIntoView?.({ block: "start" });
	}, [position]);

	const startRound = useCallback(
		async (size: QuizSize, only?: readonly string[]) => {
			setBusy(true);
			setRedoError(null);
			// A failed Redo stays on the results; a failed first start says so on its own screen.
			const failed = (gone: boolean) => (only ? setRedoError(gone ? REDO_GONE : REDO_FAILED) : setStage({ name: "failed" }));
			try {
				const res = await fetch("/api/quiz/rounds", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ ...scopeBody(scope), size, ...(only ? { questionIds: only } : {}) }),
				});
				if (!res.ok) return failed(res.status === 404);
				const round = (await res.json()) as QuizRoundPayload;
				if (round.questions.length === 0) return failed(true);
				setAnswers({});
				setResumed(false);
				setStage({ name: "round", round, position: 0, redo: only !== undefined });
			} catch {
				failed(false);
			} finally {
				setBusy(false);
			}
		},
		[scope],
	);

	const onAnswer = useCallback(
		(q: RoundQuestion, roundId: string, redo: boolean, picked: number[] | null) => {
			const grade = gradeAnswer(q, picked);
			setAnswers((prev) => ({ ...prev, [q.id]: { picked, grade } }));
			// Remember it for next time. A failed save never interrupts the quiz:
			// the answer waits on this device and is sent again.
			addUnsaved({ ...scopeBody(scope), roundId, questionId: q.id, chatId: q.chatId, outcome: grade.outcome, ...(redo ? { redo: true } : {}) });
			void resend();
		},
		[scope, resend],
	);

	const backHref = "/";
	return (
		<div className="min-h-dvh">
			<div ref={topRef} />
			<header className="flex items-center gap-1 px-3 pb-1 pt-3">
				<Link href={backHref} aria-label="Back" data-testid="quiz-back" className="flex size-11 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
					<ChevronLeftIcon aria-hidden="true" className="size-5" />
				</Link>
				<h2 className="font-ui text-sm uppercase tracking-wider text-muted-foreground">Quiz</h2>
			</header>
			<main className="mx-auto flex w-full max-w-[34rem] flex-col gap-5 px-4 pb-28 pt-2">
				{stage.name === "loading" && <p className="text-sm text-muted-foreground">Loading…</p>}
				{stage.name === "missing" && <p data-testid="quiz-missing" className="text-sm text-muted-foreground">This lesson or folder no longer exists.</p>}
				{stage.name === "failed" && (
					<div className="flex flex-col gap-2">
						<p role="alert" className="text-sm text-destructive">The quiz could not start. Try again.</p>
						<button type="button" onClick={loadOverview} className={BUTTON}>Try again</button>
					</div>
				)}
				{stage.name === "setup" && <QuizSetupView overview={stage.overview} onStart={(size) => void startRound(size)} />}
				{busy && <p className="text-sm text-muted-foreground">Starting…</p>}
				{stage.name === "round" && resumed && (
					<div data-testid="quiz-resumed" className="flex items-center justify-between gap-3 text-sm text-muted-foreground">
						<span>Picked up where you left off.</span>
						<button type="button" data-testid="quiz-start-over" onClick={again} className="min-h-11 shrink-0 px-2 underline underline-offset-2">Start over</button>
					</div>
				)}
				{(unsaved > 0 || refused > 0) && (
					<p role="status" data-testid="quiz-unsaved" className="text-sm text-muted-foreground">
						{unsaved > 0 && `${unsaved} ${unsaved === 1 ? "answer is" : "answers are"} not saved yet. They will be sent when the connection is back. `}
						{refused > 0 && `${refused} ${refused === 1 ? "answer" : "answers"} could not be saved.`}
					</p>
				)}
				{stage.name === "round" && (() => {
					const { round, position: at, redo } = stage;
					const q = round.questions[at]!;
					return (
						<QuizQuestionView
							key={q.id}
							question={q}
							index={at}
							total={round.questions.length}
							answer={answers[q.id] ?? null}
							last={at === round.questions.length - 1}
							onAnswer={(picked) => onAnswer(q, round.roundId, redo, picked)}
							onNext={() =>
								setStage(at + 1 >= round.questions.length ? { name: "end", round } : { name: "round", round, position: at + 1, redo })
							}
						/>
					);
				})()}
				{stage.name === "end" && (
					<QuizEndView
						questions={stage.round.questions}
						answers={answers}
						backHref={backHref}
						onRedo={(missed) => void startRound("all", missed.map((m) => m.id))}
						redoError={redoError}
						onDone={forget}
						onAgain={again}
					/>
				)}
			</main>
		</div>
	);
}
