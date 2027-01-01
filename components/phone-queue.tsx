"use client";

/**
 * The Expert AI queue, on the phone and at any width. It says in plain words what
 * automatic asking is doing (working, last answer, or stopped and what to do),
 * lists what is waiting, what was set aside for the learner and what expired, and
 * has the three presses the learner may need from any device: Try again, Skip this
 * question and Clear old questions. The extension picks each one up at its next
 * check (about a minute). There is still nothing here that asks, answers or
 * types into Expert AI: that stays in the Chrome extension on the Mac.
 */

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { PhonePage } from "@/components/phone";
import { timeAgo } from "@/components/sidebar";
import type { ExpertAiControl, ExpertAiStatus } from "@/src/core";
import { cn } from "@/lib/utils";

/** The shape GET /api/verify/queue returns (mirrors the server's QueueEntry). */
export interface QueueRow {
	id: string;
	chatId: string;
	chatTitle: string;
	prompt: string;
	status: "queued" | "asked";
	createdAt: string;
}

/** A question that is not going out: set aside for the learner, or expired. */
export interface NotAskedRow {
	id: string;
	chatId: string;
	chatTitle: string;
	prompt: string;
	createdAt: string;
	note: string;
	at?: string;
}

const REFRESH_MS = 30_000;

const BUTTON = "min-h-11 rounded-md border border-border bg-card px-3 text-sm font-medium transition-colors hover:bg-accent disabled:opacity-50";

function when(iso: string, now?: Date): string {
	return `${new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} (${timeAgo(iso, now)})`;
}

export function ExpertAiStatusView({ status, now, busy, onControl }: { status: ExpertAiStatus; now?: Date; busy?: boolean; onControl?: (control: ExpertAiControl) => void }) {
	const tone = status.state === "stopped" || status.state === "silent" ? "border-destructive/50" : "border-border";
	return (
		<section data-testid="expert-ai-status" data-state={status.state} aria-label="What automatic asking is doing" className={cn("flex flex-col gap-2 rounded-lg border bg-card/60 p-3", tone)}>
			<p data-testid="status-headline" className="text-sm font-medium">{status.headline}</p>
			{status.action && <p data-testid="status-action" className="break-words text-sm text-muted-foreground">{status.action}</p>}
			{status.detail && (
				<details data-testid="status-detail" className="text-xs text-muted-foreground">
					<summary className="min-h-11 cursor-pointer content-center">What the extension saw</summary>
					<p className="break-words">{status.detail}</p>
				</details>
			)}
			<dl className="flex flex-col gap-0.5 text-xs text-muted-foreground">
				<div data-testid="status-last-answer" className="flex gap-1">
					<dt>Last answer:</dt>
					<dd>{status.lastAnswerAt ? when(status.lastAnswerAt, now) : "none yet"}</dd>
				</div>
				{status.nextAt && (
					<div data-testid="status-next" className="flex gap-1">
						<dt>{status.state === "stopped" ? "Next quiet check:" : "Next try:"}</dt>
						<dd>{new Date(status.nextAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}</dd>
					</div>
				)}
				{status.askedToday !== undefined && status.dailyCap !== undefined && (
					<div data-testid="status-today" className="flex gap-1">
						<dt>Asked today:</dt>
						<dd>{status.askedToday} of at most {status.dailyCap}</dd>
					</div>
				)}
			</dl>
			{status.canResume && onControl && (
				<div className="flex flex-col gap-1">
					<button type="button" data-testid="control-resume" disabled={busy || status.resumePending} onClick={() => onControl({ action: "resume" })} className={cn(BUTTON, "self-start")}>
						{status.state === "stopped" ? "Try again now" : "Try again"}
					</button>
					{status.resumePending && <p data-testid="resume-pending" className="text-xs text-muted-foreground">Asked. The extension picks it up at its next check, within about a minute.</p>}
				</div>
			)}
		</section>
	);
}

function Row({ row, now, state, note, onSkip, busy }: { row: QueueRow | NotAskedRow; now?: Date; state?: string; note?: string; onSkip?: () => void; busy?: boolean }) {
	return (
		<li data-testid="queue-row" className="flex flex-col gap-1.5 rounded-lg border border-border bg-card/60 p-3">
			<p className="whitespace-pre-wrap break-words text-sm leading-snug">{row.prompt}</p>
			<p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
				{state && <span data-testid="queue-status">{state}</span>}
				{state && <span aria-hidden="true">·</span>}
				<span>{timeAgo(row.createdAt, now)}</span>
			</p>
			{note && <p data-testid="queue-note-row" className="break-words text-xs text-muted-foreground">{note}</p>}
			<div className="flex flex-wrap items-center gap-x-4">
				{row.chatTitle && (
					<Link href={`/chat/${row.chatId}`} className="min-h-11 content-center text-xs text-muted-foreground underline underline-offset-2">
						From: {row.chatTitle}
					</Link>
				)}
				{onSkip && (
					<button type="button" data-testid="control-skip" disabled={busy} onClick={onSkip} className="min-h-11 text-xs text-muted-foreground underline underline-offset-2 disabled:opacity-50">
						Skip this question
					</button>
				)}
			</div>
		</li>
	);
}

export function QueueView({
	queue,
	now,
	status = null,
	aside = [],
	expired = [],
	busy = false,
	error = null,
	onControl,
}: {
	queue: readonly QueueRow[] | null;
	now?: Date;
	status?: ExpertAiStatus | null;
	aside?: readonly NotAskedRow[];
	expired?: readonly NotAskedRow[];
	busy?: boolean;
	error?: string | null;
	onControl?: (control: ExpertAiControl) => void;
}) {
	return (
		<PhonePage title="Expert AI queue">
			{status && <ExpertAiStatusView status={status} now={now} busy={busy} onControl={onControl} />}
			{error && <p role="alert" data-testid="control-error" className="text-sm text-destructive">{error}</p>}
			<p data-testid="queue-note" className="text-sm text-muted-foreground">
				Questions go out by themselves, one at a time, from the Chrome extension on the Mac. Here you can see them and steer them. Nothing is typed into Expert AI from this page.
			</p>
			{queue === null ? (
				<p className="text-sm text-muted-foreground">Loading…</p>
			) : queue.length === 0 ? (
				<p data-testid="queue-empty" className="text-sm text-muted-foreground">Nothing waiting.</p>
			) : (
				<ul data-testid="queue-list" className="flex flex-col gap-2">
					{queue.map((q) => (
						<Row
							key={q.id}
							row={q}
							now={now}
							busy={busy}
							state={q.status === "asked" ? "Asked, waiting for the answer" : "Waiting to be asked"}
							onSkip={onControl ? () => onControl({ action: "skip", id: q.id }) : undefined}
						/>
					))}
				</ul>
			)}
			{aside.length > 0 && (
				<section aria-label="Set aside for you" data-testid="aside-section" className="flex flex-col gap-2">
					<h2 className="font-ui text-xs uppercase tracking-wider text-muted-foreground">Set aside for you · {aside.length}</h2>
					<ul className="flex flex-col gap-2">
						{aside.map((q) => (
							<Row key={q.id} row={q} now={now} busy={busy} state="Set aside" note={q.note} onSkip={onControl ? () => onControl({ action: "skip", id: q.id }) : undefined} />
						))}
					</ul>
				</section>
			)}
			{expired.length > 0 && (
				<details data-testid="expired-section" className="flex flex-col gap-2">
					<summary className="min-h-11 cursor-pointer content-center font-ui text-xs uppercase tracking-wider text-muted-foreground">Too old to ask · {expired.length}</summary>
					<div className="mt-2 flex flex-col gap-2">
						{onControl && (
							<button type="button" data-testid="control-clear-old" disabled={busy} onClick={() => onControl({ action: "clear-old" })} className={cn(BUTTON, "self-start")}>
								Clear old questions
							</button>
						)}
						<ul className="flex flex-col gap-2">
							{expired.map((q) => (
								<Row key={q.id} row={q} now={now} state="Expired" note={q.note} />
							))}
						</ul>
					</div>
				</details>
			)}
		</PhonePage>
	);
}

interface QueueBody {
	queue: QueueRow[];
	status?: ExpertAiStatus | null;
	aside?: NotAskedRow[];
	expired?: NotAskedRow[];
}

export function PhoneQueue() {
	const [body, setBody] = useState<QueueBody | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const live = useRef(true);
	const load = useCallback(
		() =>
			fetch("/api/verify/queue", { cache: "no-store" })
				.then((r) => (r.ok ? (r.json() as Promise<QueueBody>) : null))
				.then((next) => { if (live.current && next) setBody(next); })
				.catch(() => { /* offline or restarting: the next refresh catches up */ }),
		[],
	);
	useEffect(() => {
		live.current = true;
		void load();
		const timer = setInterval(() => void load(), REFRESH_MS);
		const onVisible = () => { if (document.visibilityState === "visible") void load(); };
		document.addEventListener("visibilitychange", onVisible);
		return () => {
			live.current = false;
			clearInterval(timer);
			document.removeEventListener("visibilitychange", onVisible);
		};
	}, [load]);
	const control = useCallback(
		async (action: ExpertAiControl) => {
			setBusy(true);
			setError(null);
			try {
				const response = await fetch("/api/verify/control", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(action), cache: "no-store" });
				if (!response.ok) setError(((await response.json().catch(() => null)) as { error?: string } | null)?.error ?? "That did not work. Try again.");
				await load();
			} catch {
				setError("Could not reach the app. Try again.");
			} finally {
				setBusy(false);
			}
		},
		[load],
	);
	return <QueueView queue={body?.queue ?? null} status={body?.status ?? null} aside={body?.aside} expired={body?.expired} busy={busy} error={error} onControl={(action) => void control(action)} />;
}
