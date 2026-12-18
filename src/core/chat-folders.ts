/**
 * Chat folders and the done tick (medical fork, owner request 2026-12-18).
 *
 * Folders are for BROWSING ONLY: Subject, then Topic inside a subject, then
 * chats. Nothing in here is ever read by the teacher or any other model
 * call; the folder state lives in its own small file (store/chat-folders.ts),
 * never inside the chat records the agent replays.
 *
 * Pure core: no IO, browser-safe. The grouping, the name rules and the
 * done-tag reader are all here so the sidebar, the phone home and the tests
 * share one definition.
 */

/** A topic inside a subject (for example Uro inside Surgery). */
export interface ChatFolderTopic {
	id: string;
	name: string;
}

export interface ChatFolderSubject {
	id: string;
	name: string;
	topics: ChatFolderTopic[];
}

/** The folder tree, in the owner's creation order. */
export interface ChatFolderTree {
	subjects: ChatFolderSubject[];
}

/** Where one chat sits. No topic = directly under the subject. Absent = Unfiled. */
export interface ChatPlacement {
	subjectId: string;
	topicId?: string;
}

export const FOLDER_NAME_MAX = 60;

/** Trim and validate a folder name; null when it is empty or too long. */
export function cleanFolderName(raw: unknown): string | null {
	if (typeof raw !== "string") return null;
	const name = raw.replace(/\s+/g, " ").trim();
	if (name === "" || name.length > FOLDER_NAME_MAX) return null;
	return name;
}

export function sameFolderName(a: string, b: string): boolean {
	return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** The placement when it still points at a real subject (and topic), else
 *  null. A deleted or unknown folder therefore reads as Unfiled and a chat
 *  can never disappear. A topic id that does not belong to the subject is
 *  dropped, leaving the chat directly under the subject. */
export function resolvePlacement(
	placement: ChatPlacement | null | undefined,
	tree: ChatFolderTree,
): ChatPlacement | null {
	if (!placement) return null;
	const subject = tree.subjects.find((s) => s.id === placement.subjectId);
	if (!subject) return null;
	if (placement.topicId !== undefined && subject.topics.some((t) => t.id === placement.topicId)) {
		return { subjectId: subject.id, topicId: placement.topicId };
	}
	return { subjectId: subject.id };
}

/** "Surgery" or "Surgery › Uro" for a placement; null when Unfiled. */
export function placementLabel(placement: ChatPlacement | null | undefined, tree: ChatFolderTree): string | null {
	const p = resolvePlacement(placement, tree);
	if (!p) return null;
	const subject = tree.subjects.find((s) => s.id === p.subjectId)!;
	const topic = subject.topics.find((t) => t.id === p.topicId);
	return topic ? `${subject.name} › ${topic.name}` : subject.name;
}

// ─── Grouping ────────────────────────────────────────────────────────────────

/** The least a chat needs to be grouped. */
export interface GroupableChat {
	id: string;
	updatedAt: string;
	folder?: ChatPlacement | null;
}

export interface TopicGroup<T> {
	topic: ChatFolderTopic;
	chats: T[];
}

export interface SubjectGroup<T> {
	subject: ChatFolderSubject;
	/** Chats filed directly under the subject (no topic). */
	chats: T[];
	topics: TopicGroup<T>[];
	/** Every chat in the subject, topics included. */
	total: number;
}

export interface GroupedChats<T> {
	subjects: SubjectGroup<T>[];
	unfiled: T[];
}

const newestFirst = (a: GroupableChat, b: GroupableChat) => b.updatedAt.localeCompare(a.updatedAt);

/** Subject > Topic > chat. Subjects and topics keep the owner's order;
 *  chats inside every group are newest first. Every chat lands somewhere:
 *  a chat whose folder is missing falls into Unfiled. Empty subjects and
 *  topics are kept (so the owner can file into them). */
export function groupChats<T extends GroupableChat>(chats: readonly T[], tree: ChatFolderTree): GroupedChats<T> {
	const sorted = [...chats].sort(newestFirst);
	const subjects: SubjectGroup<T>[] = tree.subjects.map((subject) => ({
		subject,
		chats: [],
		topics: subject.topics.map((topic) => ({ topic, chats: [] })),
		total: 0,
	}));
	const unfiled: T[] = [];
	for (const chat of sorted) {
		const p = resolvePlacement(chat.folder, tree);
		if (!p) {
			unfiled.push(chat);
			continue;
		}
		const group = subjects.find((g) => g.subject.id === p.subjectId)!;
		group.total += 1;
		if (p.topicId === undefined) group.chats.push(chat);
		else group.topics.find((t) => t.topic.id === p.topicId)!.chats.push(chat);
	}
	return { subjects, unfiled };
}

// ─── The done tag the owner used to type into titles ─────────────────────────

/** A done tag at the start or the end of a title: "[done]" in any case, with
 *  the common typo of a curly closing bracket ("[Done}"). Spaces inside the
 *  brackets are tolerated. A tag in the middle of a title is left alone. */
const DONE_TAG = String.raw`\[\s*done\s*[\]}]`;
const LEADING_DONE_TAG = new RegExp(`^\\s*${DONE_TAG}\\s*`, "i");
const TRAILING_DONE_TAG = new RegExp(`\\s*${DONE_TAG}\\s*$`, "i");

export interface DoneTagReading {
	/** True when a done tag was found at the start or the end. */
	tagged: boolean;
	/** The title without the tag, spaces tidied. Equal to the input's
	 *  trimmed form when nothing was found. */
	title: string;
}

/** Read the done tag off a title. Pure; the conversion that applies it to
 *  chat files lives in the store. */
export function readDoneTag(title: string): DoneTagReading {
	let rest = title;
	let tagged = false;
	// Strip repeatedly so "[Done] [done] x" and tags at both ends all go.
	for (;;) {
		const next = rest.replace(LEADING_DONE_TAG, "").replace(TRAILING_DONE_TAG, "");
		if (next === rest) break;
		tagged = true;
		rest = next;
	}
	return { tagged, title: rest.replace(/\s+/g, " ").trim() };
}

// ─── The store seam ──────────────────────────────────────────────────────────

/** Everything the folder file holds, as the routes serve it. */
export interface ChatFolderSnapshot extends ChatFolderTree {
	/** chatId to its placement; absent = Unfiled. May name a folder that no
	 *  longer exists (read through resolvePlacement). */
	placements: Record<string, ChatPlacement>;
	/** Ids of the chats ticked done. */
	done: string[];
}

export type FolderFailure = "bad_name" | "duplicate_name" | "not_found";

/** A folder write either lands or says why not; the routes map the code to HTTP. */
export type FolderResult<T> = ({ ok: true } & T) | { ok: false; code: FolderFailure };

export function folderFailureStatus(code: FolderFailure): number {
	return code === "not_found" ? 404 : code === "duplicate_name" ? 409 : 400;
}
