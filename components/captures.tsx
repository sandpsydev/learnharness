"use client";

/**
 * The capture inbox's client side (Phase 8 Pocket mode): the shared hook, the
 * rows, the Mac home's "Study queue" panel and the capture box the
 * phone page uses. Text only, by design — there is no attach control anywhere
 * here (owner decision, patient privacy).
 */

import type { CaptureItem } from "@/src/core";
import { MAX_CAPTURE_CHARS } from "@/src/core";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckIcon, ChevronDownIcon, ChevronUpIcon, PlayIcon, Trash2Icon } from "lucide-react";
import { readDraft, saveDraft } from "@/components/draft-storage";
import { OPENING_PROMPT_FAILURE, stashOpeningPrompt } from "@/components/opening-prompt";
import { selectedModelUnavailable, useModelSetup } from "@/components/setup-cta";
import { TimeBudgetPicker, useTimeBudget, withTimeBudget } from "@/components/time-budget";

const REFRESH_MS = 15_000;

/** The reminder on every capture box (owner decision: patient privacy). */
export const NO_PATIENT_IDENTIFIERS = "No patient identifiers — no names, hospital numbers or dates of birth.";
/** The box's draft, and the id of its last save that has no answer yet. */
const DRAFT = "capture";
const UNANSWERED = "capture-save";

/** The id sent with a save. The same text gets the same id until a save of it
 *  is answered, also after a reload, so trying again cannot store it twice. */
function requestIdFor(text: string): string {
	try {
		const last = JSON.parse(readDraft(UNANSWERED) || "null") as { text?: unknown; id?: unknown } | null;
		if (last?.text === text && typeof last.id === "string") return last.id;
	} catch { /* damaged: use a new id */ }
	const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12).padEnd(10, "0")}`;
	saveDraft(UNANSWERED, JSON.stringify({ text, id }));
	return id;
}

const SETUP_FIRST = "Set up your models on the Mac first, then try again.";

export function useCaptures(initialConfigured = true) {
	const router = useRouter();
	const { catalog, configured, zeroKeys } = useModelSetup(initialConfigured);
	const [captures, setCaptures] = useState<CaptureItem[]>([]);
	const [error, setError] = useState<string | null>(null);
	const [busyId, setBusyId] = useState<string | null>(null);
	// A ref, not `busyId`: two taps in one tick both see the old state.
	const startingRef = useRef(false);
	// How long the learner has; remembered, and added to the opening message of
	// whatever session starts from here.
	const [budget, setBudget] = useTimeBudget();

	const refresh = useCallback(async () => {
		try {
			const res = await fetch("/api/captures?status=open", { cache: "no-store" });
			if (!res.ok) return;
			setCaptures(((await res.json()) as { captures: CaptureItem[] }).captures);
		} catch {
			/* offline or server restarting — the next refresh catches up */
		}
	}, []);

	useEffect(() => {
		void refresh();
		const timer = setInterval(() => void refresh(), REFRESH_MS);
		const onVisible = () => { if (document.visibilityState === "visible") void refresh(); };
		document.addEventListener("visibilitychange", onVisible);
		return () => {
			clearInterval(timer);
			document.removeEventListener("visibilitychange", onVisible);
		};
	}, [refresh]);

	const act = useCallback(async (id: string, run: () => Promise<Response>) => {
		setBusyId(id);
		setError(null);
		try {
			if (!(await run()).ok) throw new Error("failed");
			await refresh();
		} catch {
			setError("That didn't work. Try again.");
		} finally {
			setBusyId(null);
		}
	}, [refresh]);

	const add = useCallback(async (text: string): Promise<CaptureItem | null> => {
		setError(null);
		try {
			const res = await fetch("/api/captures", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ text, requestId: requestIdFor(text) }),
			});
			const body = (await res.json()) as { capture?: CaptureItem; error?: string };
			if (!res.ok || !body.capture) {
				setError(body.error ?? "Couldn't save that. Try again.");
				return null;
			}
			saveDraft(UNANSWERED, "");
			await refresh();
			return body.capture;
		} catch {
			setError("Couldn't save that. Try again.");
			return null;
		}
	}, [refresh]);

	const markDone = useCallback((id: string) =>
		act(id, () => fetch(`/api/captures/${id}`, {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ status: "done" }),
		})), [act]);

	const remove = useCallback((id: string) =>
		act(id, () => fetch(`/api/captures/${id}`, { method: "DELETE" })), [act]);

	/** Start a teaching session on a capture, then open it. */
	const start = useCallback(async (id: string) => {
		if (startingRef.current) return;
		if (catalog) {
			const strong = catalog.slots.strong?.model;
			if (!configured || zeroKeys || selectedModelUnavailable(catalog, strong ? `${strong.provider}:${strong.id}` : undefined)) {
				setError(SETUP_FIRST);
				return;
			}
		}
		startingRef.current = true;
		setBusyId(id);
		setError(null);
		try {
			const res = await fetch(`/api/captures/${id}/start`, { method: "POST" });
			const body = (await res.json()) as { id?: unknown; text?: unknown; started?: unknown };
			if (!res.ok || typeof body.id !== "string" || typeof body.text !== "string" || !/^[A-Za-z0-9_-]+$/.test(body.id)) {
				throw new Error("start failed");
			}
			// Already in use (started on another device): open it, never send the question again.
			if (body.started !== true && !stashOpeningPrompt(body.id, withTimeBudget(body.text, budget))) throw new Error("stash failed");
			router.push(`/chat/${body.id}`);
		} catch {
			setError(OPENING_PROMPT_FAILURE);
			setBusyId(null);
			startingRef.current = false;
			void refresh();
		}
	}, [catalog, configured, zeroKeys, router, budget, refresh]);

	return { captures, error, busyId, add, markDone, remove, start, refresh, budget, setBudget };
}

type CaptureActions = Pick<ReturnType<typeof useCaptures>, "markDone" | "remove" | "start" | "busyId" | "budget" | "setBudget">;

/** How long "Delete?" waits for its second tap. */
const CONFIRM_MS = 5_000;

const ROW_BUTTON =
	"flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-md border border-border bg-card px-3 font-ui text-xs text-foreground transition-colors hover:bg-accent disabled:opacity-40";

/** One capture: the text, then Start / Done / Delete. Tap targets are 44px so a
 *  thumb can hit them on the ward. Delete takes a second tap: it sits beside
 *  Done and cannot be undone. */
export function CaptureRow({ capture, actions }: { capture: CaptureItem; actions: CaptureActions }) {
	const busy = actions.busyId === capture.id;
	const [confirming, setConfirming] = useState(false);
	useEffect(() => {
		if (!confirming) return;
		const timer = setTimeout(() => setConfirming(false), CONFIRM_MS);
		return () => clearTimeout(timer);
	}, [confirming]);
	return (
		<li data-testid="capture-row" className="flex flex-col gap-2 rounded-lg border border-border bg-card/60 p-3">
			<p className="whitespace-pre-wrap break-words text-sm leading-snug">{capture.text}</p>
			{capture.chatId && (
				<p data-testid="capture-unsent" className="text-xs text-muted-foreground">Its session is open, but this question was not sent yet.</p>
			)}
			<div className="flex flex-wrap gap-2">
				<button type="button" disabled={busy} onClick={() => void actions.start(capture.id)} className={ROW_BUTTON} data-testid="capture-start">
					<PlayIcon aria-hidden="true" className="size-3.5" /> {capture.chatId ? "Continue session" : "Start session"}
				</button>
				<button type="button" disabled={busy} onClick={() => void actions.markDone(capture.id)} className={ROW_BUTTON} data-testid="capture-done">
					<CheckIcon aria-hidden="true" className="size-3.5" /> Done
				</button>
				<button type="button" disabled={busy} onClick={() => (confirming ? void actions.remove(capture.id) : setConfirming(true))} aria-label={confirming ? "Tap again to delete" : "Delete capture"} className={ROW_BUTTON} data-testid="capture-delete">
					<Trash2Icon aria-hidden="true" className="size-3.5" />{confirming && " Delete?"}
				</button>
			</div>
		</li>
	);
}

/** Open captures split into the loose ones (captured questions, newest first,
 *  exactly as before) and one group per named topic list. Group items keep the
 *  order they were sent in; groups are sorted by name. */
export function splitQueue(captures: readonly CaptureItem[]) {
	const loose = captures.filter((c) => !c.list);
	const byList = new Map<string, CaptureItem[]>();
	for (const c of captures) {
		if (c.list) byList.set(c.list, [...(byList.get(c.list) ?? []), c]);
	}
	const groups = [...byList.entries()]
		.map(([name, items]) => ({
			name,
			items: [...items].sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.createdAt.localeCompare(b.createdAt)),
		}))
		.sort((a, b) => a.name.localeCompare(b.name));
	return { loose, groups };
}

/** One topic list as a collapsible group: its name and open count, closed until
 *  tapped so a long list never buries the captured questions. An item's
 *  optional section shows as a small heading each time it changes. */
export function QueueGroup({ name, items, actions }: { name: string; items: readonly CaptureItem[]; actions: CaptureActions }) {
	const [open, setOpen] = useState(false);
	const ref = useRef<HTMLElement>(null);
	// Opening a group inside the docked panel would otherwise leave its items
	// below the panel's scroll edge; bring the header to the top of the view.
	useEffect(() => {
		if (open) ref.current?.scrollIntoView?.({ block: "start", behavior: "smooth" });
	}, [open]);
	return (
		<section ref={ref} data-testid="queue-group" aria-label={name} className="rounded-lg border border-border bg-card/40 p-1">
			<button
				type="button"
				onClick={() => setOpen((v) => !v)}
				aria-expanded={open}
				data-testid="queue-group-toggle"
				className="flex min-h-11 w-full items-center justify-between gap-2 px-2 py-1 text-left font-ui text-xs uppercase tracking-wider text-muted-foreground"
			>
				<span className="min-w-0 break-words">{name} · {items.length}</span>
				{open ? <ChevronDownIcon aria-hidden="true" className="size-4 shrink-0" /> : <ChevronUpIcon aria-hidden="true" className="size-4 shrink-0" />}
			</button>
			{open && (
				<ul className="mt-1 flex flex-col gap-2 p-1">
					{items.map((c, i) => (
						<Fragment key={c.id}>
							{c.section && c.section !== items[i - 1]?.section && (
								<li data-testid="queue-section" className="px-1 pt-1 font-ui text-[0.7rem] uppercase tracking-wider text-muted-foreground">{c.section}</li>
							)}
							<CaptureRow capture={c} actions={actions} />
						</Fragment>
					))}
				</ul>
			)}
		</section>
	);
}

/** The queue's contents: captured questions as plain rows, then each topic
 *  list as its own group. Shared by the Mac home and the phone pages. */
export function QueueContents({ captures, actions, className }: { captures: readonly CaptureItem[]; actions: CaptureActions; className?: string }) {
	const { loose, groups } = splitQueue(captures);
	return (
		<div className={className ?? "flex flex-col gap-2"}>
			{captures.length > 0 && <TimeBudgetPicker value={actions.budget} onChange={actions.setBudget} className="flex flex-wrap items-center gap-1.5" />}
			{loose.length > 0 && (
				<ul className="flex flex-col gap-2">
					{loose.map((c) => <CaptureRow key={c.id} capture={c} actions={actions} />)}
				</ul>
			)}
			{groups.map((g) => <QueueGroup key={g.name} name={g.name} items={g.items} actions={actions} />)}
		</div>
	);
}

/** The Mac home's "Study queue": the open captures and topic lists, docked above
 *  the new-session box. Renders nothing while there are none. */
export function StudyQueue() {
	const state = useCaptures();
	const [open, setOpen] = useState(true);
	if (state.captures.length === 0) return null;
	return (
		<section data-testid="tonights-questions" className="mb-2 rounded-xl border bg-card p-2 shadow-lg">
			<button
				type="button"
				onClick={() => setOpen((v) => !v)}
				aria-expanded={open}
				className="flex w-full items-center justify-between px-1.5 py-1 font-ui text-xs uppercase tracking-wider text-muted-foreground"
			>
				<span>Study queue · {state.captures.length}</span>
				{open ? <ChevronDownIcon aria-hidden="true" className="size-4" /> : <ChevronUpIcon aria-hidden="true" className="size-4" />}
			</button>
			{open && <QueueContents captures={state.captures} actions={state} className="mt-1 flex max-h-[max(16rem,40vh)] flex-col gap-2 overflow-y-auto" />}
			{state.error && <p role="alert" className="px-1.5 pt-1 text-sm text-destructive">{state.error}</p>}
		</section>
	);
}

/** The capture box: a text area, the privacy reminder, Save and Save & start.
 *  What is typed is kept on this device until it is saved.
 *  16px text (text-base) so iOS Safari doesn't zoom the page on focus. */
export function CaptureBox({ state, autoFocus = true }: { state: ReturnType<typeof useCaptures>; autoFocus?: boolean }) {
	const [text, setText] = useState("");
	const textRef = useRef("");
	const write = (value: string) => {
		textRef.current = value;
		setText(value);
		saveDraft(DRAFT, value);
	};
	// After mount, so the server's page and the first render agree.
	useEffect(() => {
		const kept = readDraft(DRAFT);
		if (!kept || textRef.current) return;
		textRef.current = kept;
		setText(kept);
	}, []);
	const [saving, setSaving] = useState(false);
	const areaRef = useRef<HTMLTextAreaElement>(null);
	const trimmed = text.trim();
	const over = trimmed.length - MAX_CAPTURE_CHARS;
	const blocked = !trimmed || saving || over > 0;

	const save = async (thenStart: boolean) => {
		if (blocked) return;
		const sent = text;
		setSaving(true);
		const capture = await state.add(trimmed);
		setSaving(false);
		if (!capture) return; // the draft stays; state.error says why
		// Only what was saved goes: more may have been typed meanwhile.
		const now = textRef.current;
		if (now.startsWith(sent)) write(now.slice(sent.length).trimStart());
		if (thenStart) await state.start(capture.id);
		else areaRef.current?.focus();
	};

	return (
		<form
			data-testid="capture-box"
			className="flex flex-col gap-2"
			onSubmit={(e) => {
				e.preventDefault();
				void save(false);
			}}
		>
			<textarea
				ref={areaRef}
				value={text}
				onChange={(e) => write(e.target.value)}
				rows={4}
				autoFocus={autoFocus}
				placeholder="A question or topic to look at later…"
				aria-label="Capture a question or topic"
				className="w-full resize-none rounded-xl border bg-card p-3 text-base leading-snug outline-none placeholder:text-muted-foreground focus:border-muted-foreground/50"
			/>
			{over > 0 && (
				<p role="alert" data-testid="capture-too-long" className="text-sm text-destructive">
					Too long to save by {over} {over === 1 ? "character" : "characters"}. The limit is {MAX_CAPTURE_CHARS}.
				</p>
			)}
			<p data-testid="capture-privacy" className="text-xs text-muted-foreground">{NO_PATIENT_IDENTIFIERS} Text only.</p>
			<TimeBudgetPicker value={state.budget} onChange={state.setBudget} className="flex flex-wrap items-center gap-1.5" />
			<div className="flex gap-2">
				<button
					type="submit"
					disabled={blocked}
					className="min-h-11 flex-1 rounded-lg bg-primary px-4 font-ui text-sm text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
				>
					Save to queue
				</button>
				<button
					type="button"
					disabled={blocked}
					onClick={() => void save(true)}
					className="min-h-11 flex-1 rounded-lg border border-border bg-card px-4 font-ui text-sm transition-colors hover:bg-accent disabled:opacity-40"
				>
					Save &amp; start now
				</button>
			</div>
		</form>
	);
}
