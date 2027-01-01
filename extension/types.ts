/// <reference types="chrome" />
import type { VerifyReference, VerifyStatus } from "../src/core/contracts/verify";

export interface Config { appUrl: string; expertUrl: string; token: string; automatic?: boolean }
export interface QueueItem {
  id: string; chatId: string; chatTitle: string; prompt: string;
  status: VerifyStatus; createdAt: string;
}
export interface Answer { text: string; references: VerifyReference[]; sourceUrl?: string }
export interface Highlight { text: string; url: string; title?: string }
export interface ActiveQuestion {
  item: QueueItem; tabId?: number; requestId: string;
  automatic?: boolean; startedAt?: number;
  /** First, specific reason the attempt stopped being clean. Kept so later generic notices cannot hide it. */
  cause?: string;
  /**
   * Set on attempts made by a version that records a durable "Send is about to be pressed"
   * marker before clicking. Only such an attempt can be proved never sent; one saved by an
   * older version cannot, and keeps the uncertain pause.
   */
  sendTracked?: boolean;
  phase: "starting" | "asked" | "uncertain" | "manual";
}
/** Why an automatic attempt did not go through. The first group stops new questions (a person is
 *  needed, or the page has failed too often to keep trying at the usual pace); the rest are temporary. */
export type StopKind = "signed-out" | "access" | "popup" | "layout" | "hidden" | "unreachable";
export type ProblemKind = StopKind | "slow" | "tab" | "app" | "page-step" | "no-answer" | "uncertain" | "prompt";
/** The kinds a page can report that stop new questions at once. (`layout` and `unreachable` are
 *  only ever concluded from repeated failures, never reported by a page.) */
export const STOP_KINDS: readonly string[] = ["signed-out", "access", "popup", "layout", "hidden"];

/** Everything the unattended mode remembers between checks. Kept in durable storage so a
 *  browser restart does not forget which questions were set aside or that it is stopped. */
export interface Health {
  /** Only a person can fix this. It is rechecked quietly and occasionally. */
  stop?: { kind: StopKind; reason: string; action: string; /** What the page actually showed. */ detail?: string; since: number; checks: number; nextCheckAt: number };
  /** A temporary problem: tried again after a growing wait. */
  retry?: { reason: string; attempts: number; nextAt: number };
  /** Attempts per question that failed without sending anything. */
  tries?: Record<string, number>;
  /**
   * A question that used up its tries. It is passed over while the next question has one go. If
   * that fails too, the fault is the page or the network and nothing is set aside. If it goes
   * out, this one gets a last go (`last`) and is set aside only if it fails again.
   */
  suspect?: { id: string; kind: ProblemKind; reason: string; last?: boolean };
  /** Questions set aside for the learner. Never asked again, even if the app cannot be told yet. */
  aside?: Record<string, { kind: "uncertain" | "failed" | "no-answer" | "prompt"; reason: string; at: number; told?: boolean }>;
  /** The earliest time the next question may start (the gap after the last one). */
  nextAskAt?: number;
  day?: { date: string; count: number };
  lastAnswerAt?: number;
  /** Command ids already carried out, so a press is never applied twice. */
  handled?: string[];
}
/** A press the learner made in the app. */
export interface Command { id: string; type: "resume" | "skip"; itemId?: string }
export interface SessionState {
  active?: ActiveQuestion; notice?: string;
  managedTabId?: number; managedWindowId?: number; automaticPaused?: string;
  recovery?: { kind: "answer"; answer: Answer } | { kind: "highlight"; highlight: Highlight };
}
export type Request =
  | { type: "state" } | { type: "queue" } | { type: "config" }
  | { type: "save-config"; config: Config } | { type: "ping" } | { type: "resume" }
  | { type: "ask"; id?: string } | { type: "manual"; id: string }
  | { type: "release" } | { type: "copy"; text: string }
  | { type: "answer"; answer: Answer; next: boolean; requestId?: string }
  | { type: "begin"; requestId: string }
  | { type: "sending"; requestId: string }
  | { type: "focus-fill"; requestId: string } | { type: "restore-focus"; requestId: string }
  | { type: "auto-ready"; requestId: string }
  | { type: "highlight"; highlight: Highlight };
export type Reply<T = unknown> = { ok: true; data: T } | { ok: false; error: string };
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong. Try the manual fallback.";
}
