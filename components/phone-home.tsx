"use client";

/**
 * The phone's home screen (Pocket mode, Phase 8): what you can do from a
 * ward-sized screen. Capture a question, see the study queue, start a
 * teaching session or Explain my miss, and carry on with a session you had
 * open. The graph, settings, the Anki review panel and PDF / SlideScribe
 * import stay on the Mac, so nothing here links to them.
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { CircleHelpIcon, ClipboardXIcon, DumbbellIcon, EyeIcon, EyeOffIcon, PlusIcon } from "lucide-react";
import { DoneTick, GroupedSessions, folderApi, newChatHref, useCollapsedFolders, useHideDone } from "@/components/chat-folders";
import { CaptureBox, QueueContents, useCaptures } from "@/components/captures";
import { ExpertAiStoppedNotice } from "@/components/expert-ai-stopped";
import { LhMark } from "@/components/lh-mark";
import { RecapNoteLine } from "@/components/recap-note-line";
import { sessionMeta } from "@/components/sidebar";
import { cn } from "@/lib/utils";
import { formatLastQuiz, quizHref, type ChatFolderTree, type ChatListItem, type ChatPlacement, type QuizScope } from "@/src/core";

/** Sessions shown before "Show all". */
export const RECENT_SESSIONS = 6;
const REFRESH_MS = 30_000;
/** While a recap is being written or waiting, the list is looked at more often so its line comes and goes promptly. */
const RECAP_REFRESH_MS = 3_000;
/** After a done tick the recap is asked for just after the answer; look again once it has had time to start. */
const AFTER_TICK_MS = 600;

const BIG_BUTTON =
	"flex min-h-12 flex-1 items-center justify-center gap-2 rounded-lg border border-border bg-card px-4 font-ui text-sm transition-colors hover:bg-accent";

/** Newest activity first. */
export function recentFirst(chats: readonly ChatListItem[]): ChatListItem[] {
	return [...chats].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function PhoneSessionRow({ chat, onToggleDone }: { chat: ChatListItem; onToggleDone?: () => void }) {
	const teach = (chat.kind ?? "teach") === "teach";
	return (
		<li className="group/row relative">
			<Link
				href={`/chat/${chat.id}`}
				data-testid="phone-session-row"
				data-done={chat.done ? "true" : undefined}
				className={cn(
					"flex min-h-14 items-center gap-2 rounded-lg px-3 py-2 transition-colors hover:bg-accent",
					onToggleDone && "pr-11",
					chat.done && "opacity-50",
				)}
			>
				<span className="min-w-0 flex-1">
					<span className="block truncate font-prose text-(length:--lh-prose-size)">{chat.title}</span>
					<span className="block text-xs text-muted-foreground">{sessionMeta(chat)}</span>
					{chat.lastQuiz && (
						<span data-testid="last-quiz" className="block text-xs text-muted-foreground/70">{formatLastQuiz(chat.lastQuiz)}</span>
					)}
					<RecapNoteLine note={chat.recapNote} />
				</span>
				{teach && (
					// A sibling link, not inside the row link: a row tap opens the lesson, this opens its quiz.
					<span aria-hidden="true" className="w-12 shrink-0" />
				)}
				{(chat.kind ?? "teach") === "practice" && (
					<DumbbellIcon className="size-3.5 shrink-0 text-muted-foreground/70" aria-label="Practice session" />
				)}
			</Link>
			{teach && (
				<Link
					href={quizHref({ chat: chat.id })}
					data-testid="row-quiz"
					aria-label={`Quiz ${chat.title}`}
					className="absolute right-11 top-1/2 flex h-9 -translate-y-1/2 items-center gap-1 rounded-md px-2 font-ui text-xs text-muted-foreground transition-colors hover:text-foreground"
				>
					<CircleHelpIcon aria-hidden="true" className="size-4" />
					Quiz
				</Link>
			)}
			{onToggleDone && (
				<DoneTick done={chat.done === true} onToggle={onToggleDone} className="absolute right-2 top-1/2 size-9 -translate-y-1/2" />
			)}
		</li>
	);
}

/** The screen as a pure function of its state (the render-test seam). */
export function PhoneHomeView({
	captures,
	sessions,
	folders,
	onNewChat,
	onQuiz,
	onToggleDone,
}: {
	captures: ReturnType<typeof useCaptures>;
	/** null while loading. */
	sessions: readonly ChatListItem[] | null;
	/** The Subject > Topic tree. With no subjects the screen is exactly the
	 *  flat list it always was. */
	folders?: ChatFolderTree;
	/** Start a new chat in a folder (null = unfiled). */
	onNewChat?: (placement: ChatPlacement | null) => void;
	/** Open the lesson quiz for a Subject or Topic folder. */
	onQuiz?: (scope: QuizScope) => void;
	onToggleDone?: (chat: ChatListItem) => void;
}) {
	const [showAll, setShowAll] = useState(false);
	const [hideDone, toggleHideDone] = useHideDone();
	const [collapsed, toggleCollapsed] = useCollapsedFolders();
	const hasFolders = (folders?.subjects.length ?? 0) > 0;
	const visible = sessions ? (hideDone ? sessions.filter((c) => !c.done) : sessions) : null;
	// With folders, "Continue" is just the few most recent; Browse holds the rest.
	const shown = visible ? (showAll && !hasFolders ? visible : visible.slice(0, RECENT_SESSIONS)) : null;
	const tick = (c: ChatListItem) => (onToggleDone ? () => onToggleDone(c) : undefined);
	return (
		<div className="min-h-dvh">
			<header className="flex items-center gap-2 px-4 pb-1 pt-4">
				<LhMark className="size-6" />
				<h1 className="font-ui text-sm uppercase tracking-wider text-muted-foreground">LearnHarness</h1>
			</header>
			<main className="mx-auto flex w-full max-w-[34rem] flex-col gap-6 px-4 pb-28 pt-3">
				<section aria-label="Capture" className="flex flex-col gap-2">
					<CaptureBox state={captures} autoFocus={false} />
					{captures.error && <p role="alert" className="text-sm text-destructive">{captures.error}</p>}
				</section>

				<ExpertAiStoppedNotice />

				{captures.captures.length > 0 && (
					<section aria-label="Study queue" data-testid="tonights-questions" className="flex flex-col gap-2">
						<h2 className="font-ui text-xs uppercase tracking-wider text-muted-foreground">
							Study queue · {captures.captures.length}
						</h2>
						<QueueContents captures={captures.captures} actions={captures} />
					</section>
				)}

				<section aria-label="Start a session" className="flex flex-col gap-2">
					<h2 className="font-ui text-xs uppercase tracking-wider text-muted-foreground">Start a session</h2>
					<div className="flex flex-col gap-2">
						<Link href="/chat/new" data-testid="phone-new-teaching" className={BIG_BUTTON}>
							<PlusIcon aria-hidden="true" className="size-4" /> New teaching session
						</Link>
						<Link href="/chat/new?mode=miss" data-testid="phone-explain-miss" className={BIG_BUTTON}>
							<ClipboardXIcon aria-hidden="true" className="size-4" /> Explain my miss
						</Link>
					</div>
				</section>

				<section aria-label="Continue" className="flex flex-col gap-1">
					<h2 className="font-ui text-xs uppercase tracking-wider text-muted-foreground">Continue</h2>
					{shown === null ? (
						<p className="text-sm text-muted-foreground">Loading…</p>
					) : shown.length === 0 ? (
						<p className="text-sm text-muted-foreground">{sessions && sessions.length > 0 ? "Every session is done." : "No sessions yet."}</p>
					) : (
						<ul data-testid="phone-sessions" className="-mx-1 flex flex-col">
							{shown.map((c) => <PhoneSessionRow key={c.id} chat={c} onToggleDone={tick(c)} />)}
						</ul>
					)}
					{visible && !hasFolders && visible.length > RECENT_SESSIONS && (
						<button
							type="button"
							onClick={() => setShowAll((v) => !v)}
							className={cn("min-h-11 self-start px-1 font-ui text-xs uppercase tracking-wider text-muted-foreground")}
						>
							{showAll ? "Show fewer" : `Show all ${visible.length}`}
						</button>
					)}
				</section>

				{hasFolders && folders && visible && (
					<section aria-label="Browse by subject" data-testid="phone-browse" className="flex flex-col gap-1">
						<div className="flex items-center justify-between">
							<h2 className="font-ui text-xs uppercase tracking-wider text-muted-foreground">Browse by subject</h2>
							<button
								type="button"
								data-testid="hide-done"
								aria-pressed={hideDone}
								onClick={toggleHideDone}
								className="flex min-h-11 items-center gap-1.5 px-1 font-ui text-xs uppercase tracking-wider text-muted-foreground"
							>
								{hideDone ? <EyeOffIcon className="size-4" /> : <EyeIcon className="size-4" />}
								{hideDone ? "Done hidden" : "Hide done"}
							</button>
						</div>
						<GroupedSessions
							chats={visible.filter((c) => (c.kind ?? "teach") === "teach")}
							tree={folders}
							renderRow={(c) => (
								<ul key={c.id} className="flex flex-col">
									<PhoneSessionRow chat={c} onToggleDone={tick(c)} />
								</ul>
							)}
							collapsed={collapsed}
							onToggleCollapsed={toggleCollapsed}
							onNewChat={(p) => onNewChat?.(p)}
							{...(onQuiz ? { onQuiz } : {})}
						/>
					</section>
				)}
			</main>
		</div>
	);
}

export function PhoneHome({ initialConfigured }: { initialConfigured: boolean }) {
	const captures = useCaptures(initialConfigured);
	const router = useRouter();
	const [sessions, setSessions] = useState<ChatListItem[] | null>(null);
	const [folders, setFolders] = useState<ChatFolderTree>({ subjects: [] });
	const [reload, setReload] = useState(0);
	// A recap in progress (writing or waiting) is shown as a line on its row, so poll faster while there is one.
	const recapBusy = sessions?.some((c) => c.recapNote?.state === "writing" || c.recapNote?.state === "waiting") === true;

	useEffect(() => {
		let live = true;
		const load = () =>
			fetch("/api/chats", { cache: "no-store" })
				.then((r) => (r.ok ? (r.json() as Promise<{ chats: ChatListItem[]; folders?: ChatFolderTree }>) : null))
				.then((body) => {
					if (!live || !body) return;
					setSessions(recentFirst(body.chats));
					setFolders(body.folders ?? { subjects: [] });
				})
				.catch(() => { /* offline or restarting: the next refresh catches up */ });
		void load();
		const timer = setInterval(() => void load(), recapBusy ? RECAP_REFRESH_MS : REFRESH_MS);
		const onVisible = () => { if (document.visibilityState === "visible") void load(); };
		document.addEventListener("visibilitychange", onVisible);
		return () => {
			live = false;
			clearInterval(timer);
			document.removeEventListener("visibilitychange", onVisible);
		};
	}, [reload, recapBusy]);

	// The done tick: show it at once, then ask the server; a refusal refetches. A tick that went through also
	// refetches a moment later, so the "writing the recap" line appears without waiting for the next poll.
	const onToggleDone = useCallback(async (chat: ChatListItem) => {
		const next = !chat.done;
		setSessions((prev) => (prev ? prev.map((c) => (c.id === chat.id ? { ...c, done: next || undefined } : c)) : prev));
		if (await folderApi.setDone(chat.id, next)) setReload((n) => n + 1);
		else setTimeout(() => setReload((n) => n + 1), AFTER_TICK_MS);
	}, []);

	return (
		<PhoneHomeView
			captures={captures}
			sessions={sessions}
			folders={folders}
			onNewChat={(placement) => router.push(newChatHref(placement))}
			onQuiz={(scope) => router.push(quizHref(scope))}
			onToggleDone={onToggleDone}
		/>
	);
}
