/**
 * What the quiz screen keeps on this device: the round in progress (this tab
 * only, so a reload comes back to the same question) and the answers the app
 * has not confirmed yet (until they are saved). Storage may be full or blocked:
 * then the round is not kept, and unsaved answers live only as long as the page.
 */
import type { QuizAnswerState } from "@/components/lesson-quiz";
import { gradeAnswer, type QuizRoundPayload, type RoundQuestion } from "@/src/core";

export type KeptStage =
	| { name: "round"; round: QuizRoundPayload; position: number; redo: boolean }
	| { name: "end"; round: QuizRoundPayload };
export interface KeptRound {
	stage: KeptStage;
	answers: Record<string, QuizAnswerState>;
}

const ROUND = "lh:quiz:round:";
const UNSAVED = "lh:quiz:unsaved";
/** A round left longer than this is not picked up again. */
const KEEP_MS = 12 * 60 * 60 * 1000;

function storage(kind: "localStorage" | "sessionStorage"): Storage | null {
	try {
		return typeof window === "undefined" ? null : (window[kind] ?? null);
	} catch {
		return null;
	}
}

const isIndexes = (v: unknown, count: number): v is number[] =>
	Array.isArray(v) && v.every((i) => Number.isInteger(i) && i >= 0 && i < count);
const isQuestion = (q: Partial<RoundQuestion> | null): q is RoundQuestion =>
	typeof q?.id === "string" && typeof q.chatId === "string" && typeof q.question === "string" && typeof q.explanation === "string" &&
	Array.isArray(q.options) && q.options.every((o) => typeof o === "string") && isIndexes(q.correct, q.options.length);

export function keepRound(key: string, kept: KeptRound | null): void {
	try {
		const store = storage("sessionStorage");
		if (kept) store?.setItem(ROUND + key, JSON.stringify({ ...kept, at: Date.now() }));
		else store?.removeItem(ROUND + key);
	} catch {
		/* full or blocked: the round goes on, it just is not kept */
	}
}

/** The kept round, or null when there is none, it is old, or it is damaged. */
export function keptRound(key: string): KeptRound | null {
	try {
		const raw = JSON.parse(storage("sessionStorage")?.getItem(ROUND + key) ?? "null") as (KeptRound & { at?: unknown }) | null;
		if (!raw || typeof raw.at !== "number" || Date.now() - raw.at > KEEP_MS) return null;
		const { stage } = raw;
		const questions = stage.round.questions;
		if (typeof stage.round.roundId !== "string" || questions.length === 0 || !questions.every(isQuestion)) return null;
		if (stage.name !== "end" && !(stage.name === "round" && Number.isInteger(stage.position) && questions[stage.position])) return null;
		const answers: KeptRound["answers"] = {};
		for (const q of questions) {
			const picked = raw.answers[q.id]?.picked;
			if (picked === null || isIndexes(picked, q.options.length)) answers[q.id] = { picked, grade: gradeAnswer(q, picked) };
		}
		return { stage, answers };
	} catch {
		return null;
	}
}

// ─── Answers waiting to be saved ─────────────────────────────────────────────

/** One request body for POST /api/quiz/answers. */
export type UnsavedAnswer = Record<string, unknown> & { roundId: string; questionId: string };

/** Used when storage is unavailable, so an answer still waits while the page is open. */
let memory: UnsavedAnswer[] = [];

function readUnsaved(): UnsavedAnswer[] {
	try {
		const store = storage("localStorage");
		if (!store) return memory;
		const raw = JSON.parse(store.getItem(UNSAVED) ?? "[]") as unknown;
		return [...(Array.isArray(raw) ? (raw as UnsavedAnswer[]).filter((a) => typeof a?.roundId === "string" && typeof a.questionId === "string") : []), ...memory];
	} catch {
		return memory;
	}
}

function writeUnsaved(list: UnsavedAnswer[]): void {
	try {
		const store = storage("localStorage");
		if (!store) throw new Error("no storage");
		if (list.length > 0) store.setItem(UNSAVED, JSON.stringify(list));
		else store.removeItem(UNSAVED);
		memory = [];
	} catch {
		memory = list;
	}
}

const same = (a: UnsavedAnswer, b: UnsavedAnswer) => a.roundId === b.roundId && a.questionId === b.questionId;

export function addUnsaved(answer: UnsavedAnswer): void {
	writeUnsaved([...readUnsaved().filter((a) => !same(a, answer)), answer]);
}

export const unsavedCount = (): number => readUnsaved().length;

let sending: Promise<void> | null = null;
let refused = 0;
/** How many answers the app has turned down since the page was loaded. */
export const refusedCount = (): number => refused;

/**
 * Send what is waiting, oldest first, so a newer answer to the same question
 * always lands last. Stops at the first one that gets no answer or a server
 * error, and keeps it. One the app refuses outright is dropped, since trying
 * again cannot help, and counted so the screen can say so.
 */
export function sendUnsaved(): Promise<void> {
	sending ??= (async () => {
		for (let next = readUnsaved()[0]; next; next = readUnsaved()[0]) {
			const answer = next;
			try {
				const res = await fetch("/api/quiz/answers", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(answer) });
				if (!res.ok && res.status !== 400) break;
				if (!res.ok) refused += 1;
			} catch {
				break;
			}
			writeUnsaved(readUnsaved().filter((a) => !same(a, answer)));
		}
	})().finally(() => { sending = null; });
	return sending;
}
