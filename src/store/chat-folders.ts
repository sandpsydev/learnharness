/**
 * ChatFolderStore: the fs JSON adapter for the browse-only chat folders and
 * the done tick (one small file, data/chat-folders.json).
 *
 * WHY A FILE OF ITS OWN (not fields in each chat record): a chat file is
 * rewritten whole by every reply save, and two server processes can share a
 * data folder (see turn-liveness.ts). A folder move or a done tick that
 * rewrote the chat file could land between another process's read and write
 * of the same chat and silently drop a reply. Here the only file touched is
 * this one; a chat file is never opened by a folder or done change, so no
 * chat content can be lost and no running reply is ever waited on.
 *
 * Same idioms as the capture store: sync fs, tab-indented JSON, a temp file
 * plus rename so a crash never leaves half a file, and every change re-reads
 * the file first so a second process's change is kept. Older data folders
 * simply have no file: that reads as no folders and nothing done.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { emit } from "../core/events.ts";
import {
	cleanFolderName,
	resolvePlacement,
	sameFolderName,
	type ChatFolderSnapshot,
	type ChatFolderSubject,
	type ChatPlacement,
} from "../core/chat-folders.ts";
import type { ChatFolderStore } from "../core/ports.ts";
import { keepDamagedCopy, writeFileAtomic } from "./safe-file.ts";

/** Not in config.ts PATHS (same convention as data/captures and data/turns). */
const FOLDERS_FILE = () => path.join(PATHS.data, "chat-folders.json");

const FILE_VERSION = 1;

interface FolderFile {
	version: number;
	subjects: ChatFolderSubject[];
	placements: Record<string, ChatPlacement>;
	done: string[];
	doneTagsConverted?: boolean;
}

const empty = (): FolderFile => ({ version: FILE_VERSION, subjects: [], placements: {}, done: [] });

/** Read tolerantly: a missing or damaged file is "no folders yet", and every
 *  field is checked so a hand-edited file cannot crash the sidebar. */
function read(): FolderFile {
	let raw: unknown;
	try {
		raw = JSON.parse(fs.readFileSync(FOLDERS_FILE(), "utf-8"));
	} catch {
		return empty();
	}
	if (typeof raw !== "object" || raw === null) return empty();
	const r = raw as Partial<FolderFile>;
	const subjects: ChatFolderSubject[] = [];
	for (const s of Array.isArray(r.subjects) ? r.subjects : []) {
		if (typeof s?.id !== "string" || typeof s.name !== "string") continue;
		const topics = (Array.isArray(s.topics) ? s.topics : []).filter(
			(t) => typeof t?.id === "string" && typeof t.name === "string",
		);
		subjects.push({ id: s.id, name: s.name, topics: topics.map((t) => ({ id: t.id, name: t.name })) });
	}
	const placements: Record<string, ChatPlacement> = {};
	for (const [chatId, p] of Object.entries(r.placements && typeof r.placements === "object" ? r.placements : {})) {
		if (typeof p?.subjectId !== "string") continue;
		placements[chatId] = typeof p.topicId === "string" ? { subjectId: p.subjectId, topicId: p.topicId } : { subjectId: p.subjectId };
	}
	const done = Array.isArray(r.done) ? r.done.filter((id): id is string => typeof id === "string") : [];
	return {
		version: FILE_VERSION,
		subjects,
		placements,
		done: [...new Set(done)],
		...(r.doneTagsConverted === true ? { doneTagsConverted: true } : {}),
	};
}

function write(file: FolderFile): void {
	fs.mkdirSync(PATHS.data, { recursive: true });
	keepDamagedCopy(FOLDERS_FILE());
	writeFileAtomic(FOLDERS_FILE(), JSON.stringify(file, null, "\t"));
}

const newId = (prefix: "sub" | "top") => `${prefix}_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`;

/** The list changed shape: every open sidebar refetches. */
const announce = () => emit("chats-changed", {});

export const chatFolderStore: ChatFolderStore = {
	snapshot(): ChatFolderSnapshot {
		const { subjects, placements, done } = read();
		return { subjects, placements, done };
	},

	createSubject(name) {
		const clean = cleanFolderName(name);
		if (!clean) return { ok: false, code: "bad_name" };
		const file = read();
		if (file.subjects.some((s) => sameFolderName(s.name, clean))) return { ok: false, code: "duplicate_name" };
		const subject: ChatFolderSubject = { id: newId("sub"), name: clean, topics: [] };
		file.subjects.push(subject);
		write(file);
		announce();
		return { ok: true, subject };
	},

	createTopic(subjectId, name) {
		const clean = cleanFolderName(name);
		if (!clean) return { ok: false, code: "bad_name" };
		const file = read();
		const subject = file.subjects.find((s) => s.id === subjectId);
		if (!subject) return { ok: false, code: "not_found" };
		if (subject.topics.some((t) => sameFolderName(t.name, clean))) return { ok: false, code: "duplicate_name" };
		const topic = { id: newId("top"), name: clean };
		subject.topics.push(topic);
		write(file);
		announce();
		return { ok: true, topic, subjectId };
	},

	renameFolder(id, name) {
		const clean = cleanFolderName(name);
		if (!clean) return { ok: false, code: "bad_name" };
		const file = read();
		const subject = file.subjects.find((s) => s.id === id);
		if (subject) {
			if (file.subjects.some((s) => s.id !== id && sameFolderName(s.name, clean))) return { ok: false, code: "duplicate_name" };
			subject.name = clean;
		} else {
			const parent = file.subjects.find((s) => s.topics.some((t) => t.id === id));
			if (!parent) return { ok: false, code: "not_found" };
			if (parent.topics.some((t) => t.id !== id && sameFolderName(t.name, clean))) return { ok: false, code: "duplicate_name" };
			parent.topics.find((t) => t.id === id)!.name = clean;
		}
		write(file);
		announce();
		return { ok: true, id, name: clean };
	},

	deleteFolder(id) {
		const file = read();
		const subjectIndex = file.subjects.findIndex((s) => s.id === id);
		if (subjectIndex >= 0) {
			file.subjects.splice(subjectIndex, 1);
			// Its chats (loose or in its topics) go to Unfiled: drop their placements.
			for (const [chatId, p] of Object.entries(file.placements)) {
				if (p.subjectId === id) delete file.placements[chatId];
			}
		} else {
			const parent = file.subjects.find((s) => s.topics.some((t) => t.id === id));
			if (!parent) return false;
			parent.topics = parent.topics.filter((t) => t.id !== id);
			// A topic's chats become Unfiled (not "loose in the subject"): the
			// owner asked that nothing is silently re-filed.
			for (const [chatId, p] of Object.entries(file.placements)) {
				if (p.topicId === id) delete file.placements[chatId];
			}
		}
		write(file);
		announce();
		return true;
	},

	placeChat(chatId, placement) {
		const file = read();
		if (placement === null) {
			if (chatId in file.placements) {
				delete file.placements[chatId];
				write(file);
				announce();
			}
			return { ok: true, placement: null };
		}
		const subject = file.subjects.find((s) => s.id === placement.subjectId);
		if (!subject) return { ok: false, code: "not_found" };
		if (placement.topicId !== undefined && !subject.topics.some((t) => t.id === placement.topicId)) {
			return { ok: false, code: "not_found" };
		}
		const resolved = resolvePlacement(placement, file)!;
		file.placements[chatId] = resolved;
		write(file);
		announce();
		return { ok: true, placement: resolved };
	},

	setDone(chatId, done) {
		const file = read();
		const has = file.done.includes(chatId);
		if (done === has) return;
		file.done = done ? [...file.done, chatId] : file.done.filter((id) => id !== chatId);
		write(file);
		announce();
	},

	forgetChat(chatId) {
		const file = read();
		const hadPlacement = chatId in file.placements;
		const hadDone = file.done.includes(chatId);
		if (!hadPlacement && !hadDone) return;
		delete file.placements[chatId];
		file.done = file.done.filter((id) => id !== chatId);
		write(file);
	},

	doneTagsConverted: () => read().doneTagsConverted === true,

	markDoneTagsConverted() {
		const file = read();
		file.doneTagsConverted = true;
		write(file);
	},
};
