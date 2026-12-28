/**
 * QuizResultStore: the fs JSON adapter for the lesson quiz (one small file,
 * data/lesson-quiz.json).
 *
 * WHY A FILE OF ITS OWN: a quiz never touches a lesson. A chat file is
 * rewritten whole by every reply save, and two server processes can share a
 * data folder (see turn-liveness.ts), so quiz results written into the chat
 * could drop a reply. Here the only file touched is this one.
 *
 * Safe across server processes: every change takes a short lock file, re-reads
 * the file inside the lock (so another process's answer is kept), writes a
 * temp file and renames it into place (so a crash never leaves half a file).
 * A lock left behind by a crashed process is broken after a few seconds.
 * Older data folders simply have no file: that reads as no quizzes yet.
 *
 * Size: only the newest rounds are kept, so the file stays small.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import type { LastQuiz, QuizHistoryEntry, QuizOutcome } from "../core/lesson-quiz.ts";
import { isQuizOutcome } from "../core/lesson-quiz.ts";
import type { QuizResultStore } from "../core/ports.ts";
import { keepDamagedCopy, writeFileAtomic } from "./safe-file.ts";

/** Not in config.ts PATHS (same convention as data/chat-folders.json). */
const QUIZ_FILE = () => path.join(PATHS.data, "lesson-quiz.json");
const LOCK_FILE = () => `${QUIZ_FILE()}.lock`;

const FILE_VERSION = 1;
/** Rounds kept (newest first); older ones fall off. */
export const MAX_ROUNDS = 200;
const LOCK_STALE_MS = 5_000;
const LOCK_WAIT_MS = 4_000;

interface StoredAnswer {
	questionId: string;
	chatId: string;
	outcome: QuizOutcome;
	at: string;
}

interface StoredRound {
	id: string;
	scope: string;
	startedAt: string;
	/** A "Redo missed" round: it updates what is remembered about each
	 *  question, but is not counted as the lesson's last quiz. */
	redo?: boolean;
	answers: StoredAnswer[];
}

interface QuizFile {
	version: number;
	/** Oldest first. */
	rounds: StoredRound[];
}

const empty = (): QuizFile => ({ version: FILE_VERSION, rounds: [] });

/** Read tolerantly: a missing or damaged file is "no quizzes yet", and every
 *  field is checked so a hand-edited file cannot crash the app. */
function read(): QuizFile {
	let raw: unknown;
	try {
		raw = JSON.parse(fs.readFileSync(QUIZ_FILE(), "utf-8"));
	} catch {
		return empty();
	}
	if (typeof raw !== "object" || raw === null) return empty();
	const rounds: StoredRound[] = [];
	for (const r of Array.isArray((raw as QuizFile).rounds) ? (raw as QuizFile).rounds : []) {
		if (typeof r?.id !== "string" || typeof r.scope !== "string") continue;
		const answers: StoredAnswer[] = [];
		for (const a of Array.isArray(r.answers) ? r.answers : []) {
			if (typeof a?.questionId !== "string" || typeof a.chatId !== "string" || !isQuizOutcome(a.outcome) || typeof a.at !== "string") continue;
			answers.push({ questionId: a.questionId, chatId: a.chatId, outcome: a.outcome, at: a.at });
		}
		rounds.push({ id: r.id, scope: r.scope, startedAt: typeof r.startedAt === "string" ? r.startedAt : "", ...(r.redo === true ? { redo: true } : {}), answers });
	}
	return { version: FILE_VERSION, rounds };
}

function write(file: QuizFile): void {
	fs.mkdirSync(PATHS.data, { recursive: true });
	keepDamagedCopy(QUIZ_FILE());
	writeFileAtomic(QUIZ_FILE(), JSON.stringify(file, null, "\t"));
}

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Run `change` holding the lock, over a fresh read, and write what it returns. */
function update(change: (file: QuizFile) => QuizFile | null): void {
	fs.mkdirSync(PATHS.data, { recursive: true });
	const started = Date.now();
	let held = false;
	while (!held) {
		try {
			fs.closeSync(fs.openSync(LOCK_FILE(), "wx"));
			held = true;
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
			try {
				if (Date.now() - fs.statSync(LOCK_FILE()).mtimeMs > LOCK_STALE_MS) fs.rmSync(LOCK_FILE(), { force: true });
			} catch {
				/* it was released between the two calls: try again */
			}
			// Waited long enough: go ahead without it rather than lose an answer.
			// The atomic rename still keeps the file whole.
			if (Date.now() - started > LOCK_WAIT_MS) break;
			sleep(10);
		}
	}
	try {
		const next = change(read());
		if (next) write(next);
	} finally {
		if (held) fs.rmSync(LOCK_FILE(), { force: true });
	}
}

export const quizResultStore: QuizResultStore = {
	history() {
		const out: Record<string, QuizHistoryEntry> = {};
		for (const round of read().rounds) {
			for (const a of round.answers) {
				const seen = out[a.questionId];
				if (!seen || a.at >= seen.at) out[a.questionId] = { outcome: a.outcome, at: a.at };
			}
		}
		return out;
	},

	lastQuizByChat() {
		const newest: Record<string, { at: string; right: number; total: number }> = {};
		for (const round of read().rounds) {
			if (round.redo) continue;
			const byChat = new Map<string, { at: string; right: number; total: number }>();
			for (const a of round.answers) {
				const tally = byChat.get(a.chatId) ?? { at: "", right: 0, total: 0 };
				tally.total += 1;
				if (a.outcome === "right") tally.right += 1;
				if (a.at > tally.at) tally.at = a.at;
				byChat.set(a.chatId, tally);
			}
			for (const [chatId, tally] of byChat) {
				const seen = newest[chatId];
				if (!seen || tally.at >= seen.at) newest[chatId] = tally;
			}
		}
		const out: Record<string, LastQuiz> = {};
		for (const [chatId, t] of Object.entries(newest)) out[chatId] = { right: t.right, total: t.total, at: t.at };
		return out;
	},

	record({ roundId, scope, questionId, chatId, outcome, redo }) {
		const at = new Date().toISOString();
		update((file) => {
			let round = file.rounds.find((r) => r.id === roundId);
			if (!round) {
				round = { id: roundId, scope, startedAt: at, ...(redo ? { redo: true } : {}), answers: [] };
				file.rounds.push(round);
			}
			round.answers = round.answers.filter((a) => a.questionId !== questionId);
			round.answers.push({ questionId, chatId, outcome, at });
			if (file.rounds.length > MAX_ROUNDS) file.rounds = file.rounds.slice(-MAX_ROUNDS);
			return file;
		});
	},

	forgetChat(chatId) {
		update((file) => {
			let changed = false;
			for (const round of file.rounds) {
				const kept = round.answers.filter((a) => a.chatId !== chatId);
				if (kept.length !== round.answers.length) {
					round.answers = kept;
					changed = true;
				}
			}
			if (!changed) return null;
			file.rounds = file.rounds.filter((r) => r.answers.length > 0);
			return file;
		});
	},
};
