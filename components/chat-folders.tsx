"use client";

/**
 * Browse-only chat folders (owner request 2026-12-18): Subject > Topic > chat
 * for the teaching list, a done tick on every row, and a hide-done toggle.
 * Shared by the desktop sidebar and the phone home. Nothing here reaches a
 * model: folders and ticks are for the owner's eyes only.
 *
 * Pure markup pieces plus a small API helper; the sidebar owns the list
 * fetch and the context menu, this file owns the folder drawing.
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { MenuShell } from "@/components/menu-shell";
import { ChevronDownIcon, ChevronRightIcon, CircleCheckIcon, CircleHelpIcon, CircleIcon, EllipsisIcon, PlusIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { groupChats, type ChatFolderTree, type ChatPlacement, type GroupableChat, type QuizScope } from "@/src/core";

// ─── Talking to the folder routes ────────────────────────────────────────────

/** One call per owner action; each resolves to an error sentence, or null
 *  when it worked. The caller refetches the list (the server also announces
 *  chats-changed, so other windows catch up). */
export interface FolderApi {
	createSubject(name: string): Promise<string | null>;
	createTopic(subjectId: string, name: string): Promise<string | null>;
	rename(id: string, name: string): Promise<string | null>;
	remove(id: string): Promise<string | null>;
	move(chatId: string, placement: ChatPlacement | null): Promise<string | null>;
	setDone(chatId: string, done: boolean): Promise<string | null>;
}

const ERROR_TEXT: Record<string, string> = {
	bad_name: "Use 1 to 60 characters.",
	duplicate_name: "That name is already used here.",
	not_found: "That folder no longer exists.",
};

async function call(url: string, method: string, body?: unknown): Promise<string | null> {
	try {
		const res = await fetch(url, {
			method,
			headers: { "Content-Type": "application/json" },
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});
		if (res.ok) return null;
		const code = ((await res.json().catch(() => ({}))) as { code?: string }).code;
		return (code && ERROR_TEXT[code]) || "That did not work. Try again.";
	} catch {
		return "Could not reach the app. Try again.";
	}
}

export const folderApi: FolderApi = {
	createSubject: (name) => call("/api/chat-folders", "POST", { name }),
	createTopic: (subjectId, name) => call("/api/chat-folders", "POST", { subjectId, name }),
	rename: (id, name) => call(`/api/chat-folders/${id}`, "PUT", { name }),
	remove: (id) => call(`/api/chat-folders/${id}`, "DELETE"),
	move: (chatId, placement) => call(`/api/chats/${chatId}/folder`, "PUT", placement ?? { subjectId: null }),
	setDone: (chatId, done) => call(`/api/chats/${chatId}/done`, "PUT", { done }),
};

/** The draft-chat link that files the new chat in a folder. */
export function newChatHref(placement: ChatPlacement | null): string {
	if (!placement) return "/chat/new";
	const q = new URLSearchParams({ subject: placement.subjectId });
	if (placement.topicId) q.set("topic", placement.topicId);
	return `/chat/new?${q.toString()}`;
}

// ─── Small persisted toggles ─────────────────────────────────────────────────

function useStoredSet(key: string): [ReadonlySet<string>, (id: string) => void] {
	const [set, setSet] = useState<ReadonlySet<string>>(new Set());
	useEffect(() => {
		try {
			const raw = JSON.parse(window.localStorage.getItem(key) ?? "[]") as unknown;
			if (Array.isArray(raw)) setSet(new Set(raw.filter((x): x is string => typeof x === "string")));
		} catch {
			/* a damaged value reads as nothing collapsed */
		}
	}, [key]);
	const toggle = useCallback(
		(id: string) =>
			setSet((prev) => {
				const next = new Set(prev);
				if (!next.delete(id)) next.add(id);
				window.localStorage.setItem(key, JSON.stringify([...next]));
				return next;
			}),
		[key],
	);
	return [set, toggle];
}

/** Which folders the owner has folded shut (persisted; default open). */
export const useCollapsedFolders = () => useStoredSet("lh:folders-collapsed");

const HIDE_DONE_KEY = "lh:hide-done-chats";
/** The "hide done chats" toggle (persisted; default shown, dimmed). */
export function useHideDone(): [boolean, () => void] {
	const [hide, setHide] = useState(false);
	useEffect(() => {
		setHide(window.localStorage.getItem(HIDE_DONE_KEY) === "1");
	}, []);
	const toggle = useCallback(
		() =>
			setHide((prev) => {
				window.localStorage.setItem(HIDE_DONE_KEY, prev ? "0" : "1");
				return !prev;
			}),
		[],
	);
	return [hide, toggle];
}

// ─── The done tick ───────────────────────────────────────────────────────────

/** A click marks a chat done or not done. Shown on hover (always on a phone,
 *  always when ticked) so idle rows stay quiet. */
export function DoneTick({ done, onToggle, className }: { done: boolean; onToggle: () => void; className?: string }) {
	return (
		<button
			type="button"
			data-testid="done-tick"
			aria-pressed={done}
			aria-label={done ? "Done. Click to mark not done" : "Mark done"}
			title={done ? "Done. Click to mark not done" : "Mark done"}
			onClick={(e) => {
				e.stopPropagation();
				onToggle();
			}}
			className={cn(
				"flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground/70 transition-opacity hover:text-foreground focus-visible:opacity-100",
				done ? "opacity-100" : "opacity-0 group-hover/row:opacity-100 max-sm:opacity-100",
				className,
			)}
		>
			{done ? <CircleCheckIcon className="size-4" /> : <CircleIcon className="size-4" />}
		</button>
	);
}

// ─── Inline name entry ───────────────────────────────────────────────────────

/** A one-line name field (new subject, new topic, rename). Enter or leaving
 *  the field commits, Esc discards, empty discards. A refusal (duplicate
 *  name) keeps the field open with the reason under it. */
export function FolderNameInput({
	initial = "",
	placeholder,
	label,
	onSubmit,
	onCancel,
	className,
}: {
	initial?: string;
	placeholder: string;
	label: string;
	/** Resolves to an error sentence, or null when it worked. */
	onSubmit: (name: string) => Promise<string | null>;
	onCancel: () => void;
	className?: string;
}) {
	const [draft, setDraft] = useState(initial);
	const [error, setError] = useState<string | null>(null);
	const ref = useRef<HTMLInputElement | null>(null);
	const busyRef = useRef(false);
	const doneRef = useRef(false);
	useEffect(() => {
		ref.current?.focus();
		ref.current?.select();
	}, []);
	const commit = async () => {
		if (busyRef.current || doneRef.current) return;
		const name = draft.trim();
		if (name === "" || name === initial) {
			doneRef.current = true;
			onCancel();
			return;
		}
		busyRef.current = true;
		const err = await onSubmit(name);
		busyRef.current = false;
		if (err) {
			setError(err);
			ref.current?.focus();
			return;
		}
		doneRef.current = true;
	};
	return (
		<div data-testid="folder-name-row" className={cn("mb-0.5 rounded-lg bg-accent px-3 py-1.5", className)}>
			<input
				ref={ref}
				value={draft}
				spellCheck={false}
				placeholder={placeholder}
				aria-label={label}
				data-testid="folder-name-input"
				maxLength={60}
				onChange={(e) => {
					setDraft(e.target.value);
					setError(null);
				}}
				onBlur={() => void commit()}
				onKeyDown={(e) => {
					if (e.key === "Enter") {
						e.preventDefault();
						void commit();
					}
					if (e.key === "Escape") {
						e.stopPropagation();
						doneRef.current = true;
						onCancel();
					}
				}}
				className="lh-input w-full min-w-0 truncate border-0 border-b border-border bg-transparent px-0 text-foreground outline-none"
			/>
			{error && (
				<p role="alert" className="pt-1 text-xs text-destructive">
					{error}
				</p>
			)}
		</div>
	);
}

// ─── The grouped list ────────────────────────────────────────────────────────

/** What the folder headers can do on the desktop. Absent on the phone, which
 *  only browses (collapse, new chat). */
export interface FolderManage {
	api: FolderApi;
	/** Refetch the list after a change. */
	onChanged: () => void;
}

function FolderHeader({
	name,
	count,
	level,
	collapsed,
	onToggle,
	onNewChat,
	onQuiz,
	onMenu,
}: {
	name: string;
	count: number;
	level: 0 | 1;
	collapsed: boolean;
	onToggle: () => void;
	onNewChat?: () => void;
	/** Open the lesson quiz for this folder. */
	onQuiz?: () => void;
	onMenu?: (e: React.MouseEvent<HTMLButtonElement>) => void;
}) {
	const Chevron = collapsed ? ChevronRightIcon : ChevronDownIcon;
	return (
		<div
			data-testid="folder-header"
			data-level={level}
			className="group/folder mb-0.5 flex items-center rounded-lg transition-colors hover:bg-accent/60"
		>
			<button
				type="button"
				onClick={onToggle}
				aria-expanded={!collapsed}
				data-testid="folder-toggle"
				className="flex min-h-7 min-w-0 flex-1 items-center gap-1 px-2 py-1 text-left max-sm:min-h-11"
			>
				<Chevron aria-hidden="true" className="size-3 shrink-0 text-muted-foreground/70" />
				<span
					className={cn(
						"truncate",
						level === 0 ? "text-xs font-medium uppercase tracking-wider text-foreground" : "text-xs text-foreground/90",
					)}
				>
					{name}
				</span>
				<span className="ml-auto pl-2 text-[10px] tabular-nums text-muted-foreground/70">{count}</span>
			</button>
			{onQuiz && (
				<button
					type="button"
					data-testid="folder-quiz"
					aria-label={`Quiz ${name}`}
					title={`Quiz ${name}`}
					onClick={onQuiz}
					className="flex size-6 shrink-0 items-center justify-center gap-1 rounded-md text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover/folder:opacity-100 max-sm:h-9 max-sm:w-auto max-sm:px-2 max-sm:opacity-100"
				>
					<CircleHelpIcon className="size-3.5" />
					<span className="hidden text-xs max-sm:inline">Quiz</span>
				</button>
			)}
			{onNewChat && (
				<button
					type="button"
					data-testid="folder-new-chat"
					aria-label={`New chat in ${name}`}
					title={`New chat in ${name}`}
					onClick={onNewChat}
					className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover/folder:opacity-100 max-sm:size-9 max-sm:opacity-100"
				>
					<PlusIcon className="size-3.5" />
				</button>
			)}
			{onMenu && (
				<button
					type="button"
					data-testid="folder-menu-button"
					aria-label={`Options for ${name}`}
					title={`Options for ${name}`}
					onClick={onMenu}
					className="mr-1 flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover/folder:opacity-100"
				>
					<EllipsisIcon className="size-3.5" />
				</button>
			)}
		</div>
	);
}

/** Subject > Topic > chat. `chats` are the rows to show (already filtered);
 *  every folder is kept so an empty one can still be filed into. */
export function GroupedSessions<T extends GroupableChat>({
	chats,
	tree,
	renderRow,
	collapsed,
	onToggleCollapsed,
	onNewChat,
	onQuiz,
	manage,
}: {
	chats: readonly T[];
	tree: ChatFolderTree;
	renderRow: (chat: T) => ReactNode;
	collapsed: ReadonlySet<string>;
	onToggleCollapsed: (folderId: string) => void;
	/** Start a new chat in this folder (null = Unfiled). */
	onNewChat: (placement: ChatPlacement | null) => void;
	/** Open the lesson quiz for a Subject or Topic folder. */
	onQuiz?: (scope: QuizScope) => void;
	manage?: FolderManage;
}) {
	const grouped = groupChats(chats, tree);
	// Folder options menu (desktop): which folder, anchored at its ⋯ button.
	const [menuFor, setMenuFor] = useState<{ id: string; level: 0 | 1; name: string; count: number } | null>(null);
	const [confirmDelete, setConfirmDelete] = useState(false);
	const [renamingId, setRenamingId] = useState<string | null>(null);
	const [addingTopicTo, setAddingTopicTo] = useState<string | null>(null);
	const anchorRef = useRef<HTMLElement | null>(null);

	useEffect(() => {
		if (menuFor === null) return;
		const onPointerDown = (e: PointerEvent) => {
			const target = e.target as Node;
			if (target instanceof Element && target.closest("[data-lh-menu]")) return;
			if (anchorRef.current?.contains(target)) return;
			setMenuFor(null);
			setConfirmDelete(false);
		};
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.stopPropagation();
				setMenuFor(null);
				setConfirmDelete(false);
			}
		};
		document.addEventListener("pointerdown", onPointerDown);
		document.addEventListener("keydown", onKeyDown, true);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown);
			document.removeEventListener("keydown", onKeyDown, true);
		};
	}, [menuFor]);

	const openMenu = (e: React.MouseEvent<HTMLButtonElement>, folder: NonNullable<typeof menuFor>) => {
		e.preventDefault();
		anchorRef.current = e.currentTarget;
		setConfirmDelete(false);
		setMenuFor((cur) => (cur?.id === folder.id ? null : folder));
	};
	const closeMenu = () => {
		setMenuFor(null);
		setConfirmDelete(false);
	};

	const header = (
		id: string,
		name: string,
		level: 0 | 1,
		count: number,
		placement: ChatPlacement,
	) =>
		renamingId === id && manage ? (
			<FolderNameInput
				key={`rename-${id}`}
				initial={name}
				placeholder="Folder name"
				label="Rename folder"
				onSubmit={async (next) => {
					const err = await manage.api.rename(id, next);
					if (!err) {
						setRenamingId(null);
						manage.onChanged();
					}
					return err;
				}}
				onCancel={() => setRenamingId(null)}
			/>
		) : (
			<FolderHeader
				key={`head-${id}`}
				name={name}
				count={count}
				level={level}
				collapsed={collapsed.has(id)}
				onToggle={() => onToggleCollapsed(id)}
				onNewChat={() => onNewChat(placement)}
				{...(onQuiz && count > 0 ? { onQuiz: () => onQuiz(level === 0 ? { subject: id } : { topic: id }) } : {})}
				{...(manage ? { onMenu: (e: React.MouseEvent<HTMLButtonElement>) => openMenu(e, { id, level, name, count }) } : {})}
			/>
		);

	return (
		<div data-testid="grouped-sessions">
			{grouped.subjects.map((g) => {
				const shut = collapsed.has(g.subject.id);
				return (
					<section key={g.subject.id} data-testid="subject-group" className="mb-1">
						{header(g.subject.id, g.subject.name, 0, g.total, { subjectId: g.subject.id })}
						{!shut && (
							<div className="ml-3 border-l border-border/50 pl-1">
								{g.chats.map((c) => renderRow(c))}
								{g.topics.map((t) => (
									<section key={t.topic.id} data-testid="topic-group">
										{header(t.topic.id, t.topic.name, 1, t.chats.length, { subjectId: g.subject.id, topicId: t.topic.id })}
										{!collapsed.has(t.topic.id) && (
											<div className="ml-3 border-l border-border/50 pl-1">{t.chats.map((c) => renderRow(c))}</div>
										)}
									</section>
								))}
								{addingTopicTo === g.subject.id && manage && (
									<FolderNameInput
										placeholder="New topic"
										label="New topic name"
										onSubmit={async (name) => {
											const err = await manage.api.createTopic(g.subject.id, name);
											if (!err) {
												setAddingTopicTo(null);
												manage.onChanged();
											}
											return err;
										}}
										onCancel={() => setAddingTopicTo(null)}
									/>
								)}
							</div>
						)}
					</section>
				);
			})}
			{grouped.unfiled.length > 0 && (
				<section data-testid="unfiled-group" className="mb-1">
					<FolderHeader
						name="Unfiled"
						count={grouped.unfiled.length}
						level={0}
						collapsed={collapsed.has("unfiled")}
						onToggle={() => onToggleCollapsed("unfiled")}
						onNewChat={() => onNewChat(null)}
					/>
					{!collapsed.has("unfiled") && <div className="ml-3 border-l border-border/50 pl-1">{grouped.unfiled.map((c) => renderRow(c))}</div>}
				</section>
			)}

			{menuFor !== null && manage && (
				<MenuShell
					anchorRef={anchorRef}
					testid="folder-menu"
					preferredSide="down"
					menuClass="flex w-56 flex-col gap-0.5 rounded-xl border bg-card p-2 text-xs shadow-xl"
				>
					{onQuiz && menuFor.count > 0 && (
						<button
							type="button"
							data-testid="folder-menu-quiz"
							onClick={() => {
								const { id, level } = menuFor;
								closeMenu();
								onQuiz(level === 0 ? { subject: id } : { topic: id });
							}}
							className="flex items-center rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent"
						>
							Quiz
						</button>
					)}
					{menuFor.level === 0 && (
						<button
							type="button"
							data-testid="folder-menu-new-topic"
							onClick={() => {
								setAddingTopicTo(menuFor.id);
								// A folded subject would hide the new field.
								if (collapsed.has(menuFor.id)) onToggleCollapsed(menuFor.id);
								closeMenu();
							}}
							className="flex items-center rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent"
						>
							New topic
						</button>
					)}
					<button
						type="button"
						data-testid="folder-menu-rename"
						onClick={() => {
							setRenamingId(menuFor.id);
							closeMenu();
						}}
						className="flex items-center rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent"
					>
						Rename
					</button>
					<div className="my-0.5 border-t border-border/60" aria-hidden="true" />
					{/* Two clicks, and the second says what happens: the folder goes,
					    its chats move to Unfiled, nothing is deleted. */}
					<button
						type="button"
						data-testid="folder-menu-delete"
						onClick={async () => {
							if (!confirmDelete) {
								setConfirmDelete(true);
								return;
							}
							const id = menuFor.id;
							closeMenu();
							const err = await manage.api.remove(id);
							if (!err) manage.onChanged();
						}}
						className="flex items-center rounded-lg px-2.5 py-1.5 text-left text-muted-foreground/80 transition-colors hover:bg-accent hover:text-foreground"
					>
						{confirmDelete
							? menuFor.count > 0
								? `Click again: ${menuFor.count} chat${menuFor.count === 1 ? " moves" : "s move"} to Unfiled`
								: "Click again to delete this folder"
							: "Delete folder…"}
					</button>
				</MenuShell>
			)}
		</div>
	);
}

// ─── Move a chat ─────────────────────────────────────────────────────────────

/** The destinations in the row's "Move to…" menu: Unfiled, then every subject
 *  with its topics indented. */
export function MoveTargets({
	tree,
	current,
	onPick,
}: {
	tree: ChatFolderTree;
	current: ChatPlacement | null | undefined;
	onPick: (placement: ChatPlacement | null) => void;
}) {
	const item = (key: string, label: string, placement: ChatPlacement | null, indent: boolean, here: boolean) => (
		<button
			key={key}
			type="button"
			data-testid="move-target"
			disabled={here}
			onClick={() => onPick(placement)}
			className={cn(
				"flex items-center rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-accent disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent",
				indent ? "pl-6 text-foreground/90" : "text-foreground",
			)}
		>
			<span className="truncate">{label}</span>
			{here && <span className="ml-auto pl-2 text-[10px] text-muted-foreground">here</span>}
		</button>
	);
	return (
		<>
			{tree.subjects.length === 0 && (
				<p className="px-2.5 py-1.5 text-muted-foreground">No subjects yet. Make one with the folder button above the list.</p>
			)}
			{tree.subjects.length > 0 && item("unfiled", "Unfiled", null, false, !current)}
			{tree.subjects.map((s) => (
				<div key={s.id} className="flex flex-col gap-0.5">
					{item(s.id, s.name, { subjectId: s.id }, false, current?.subjectId === s.id && !current.topicId)}
					{s.topics.map((t) =>
						item(t.id, t.name, { subjectId: s.id, topicId: t.id }, true, current?.topicId === t.id),
					)}
				</div>
			))}
		</>
	);
}
