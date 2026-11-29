/**
 * Server-side turn liveness: which chats currently have a teacher turn in
 * flight. The missing half of "sessions keep running in the background" —
 * together with the write-ahead persist in chat-handler, a returning client
 * can tell "the teacher is mid-turn — don't resurrect, don't start anything"
 * apart from "the record IS current".
 *
 * Lives on globalThis, NOT a module-level Map: Next dev compiles each route
 * as its own entry, so a module-level singleton is a DIFFERENT instance in
 * the page render, GET /api/chats/[id], and POST /api/chat — the page would
 * read an empty registry while the chat route holds the live turn (the bug:
 * returning mid-turn showed the 409 banner instead of the busy state).
 * globalThis spans module instances within the process; it is the standard
 * Next.js singleton channel (same reason Prisma clients live there).
 *
 * ONE REPLY PER CHAT ACROSS SERVER PROCESSES (2026-11-29, the "flooded by two
 * replies" incident): the map above only sees its own process, but two server
 * processes can share one data folder (an old server that never exited still
 * holds the Expert AI extension port, so the extension's answers are delivered
 * by a process that cannot see the reply the other process is running). Each
 * running turn therefore also holds a small lease file, <data>/turns/<chat>.json
 * ({pid, startedAt}), created exclusively by beginTurn and removed by endTurn.
 * A lease counts as "a turn is running" while its pid is ANOTHER live process
 * and it is younger than the TTL below; leases of dead pids (a crash) are
 * ignored and cleaned up. A filesystem problem never blocks a turn (the
 * in-process map still guards that process). A recycled pid keeps a dead
 * process's lease alive until the TTL; that is the accepted worst case.
 *
 * Still ephemeral BY DESIGN: a process restart clears it, so there are no
 * stale flags to clean up — a crashed turn recovers via the write-ahead
 * record + mount continuation on the next visit. The TTL is a leak guard for
 * the pathological case where onFinish never fires (it runs even on aborts);
 * chat turns are minutes at most, so 30 minutes is far on the safe side.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { emit } from "../core/events.ts";
import { clearTurnFailure } from "./turn-runs.ts";

interface LhGlobal {
	__lhTurnRegistry?: Map<string, number>;
}

function registry(): Map<string, number> {
	const g = globalThis as typeof globalThis & LhGlobal;
	return (g.__lhTurnRegistry ??= new Map<string, number>());
}

const inFlight = registry();
const MAX_TURN_MS = 30 * 60_000;

const leaseDir = () => path.join(PATHS.data, "turns");
const leaseFile = (chatId: string) => path.join(leaseDir(), `${encodeURIComponent(chatId)}.json`);

function pidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === "EPERM";
	}
}

/** True when ANOTHER live process holds a fresh lease for this chat. Stale,
 *  dead-pid, own-pid-without-a-map-entry and unreadable leases are removed. */
function foreignLeaseHeld(chatId: string): boolean {
	const file = leaseFile(chatId);
	let held = false;
	try {
		const lease = JSON.parse(fs.readFileSync(file, "utf8")) as { pid?: unknown; startedAt?: unknown };
		held =
			typeof lease.pid === "number" &&
			typeof lease.startedAt === "number" &&
			lease.pid !== process.pid &&
			Date.now() - lease.startedAt <= MAX_TURN_MS &&
			pidAlive(lease.pid);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
		// Unreadable or half-written: treat as no lease, clean up below.
	}
	if (!held) removeLease(chatId);
	return held;
}

function removeLease(chatId: string): void {
	try {
		fs.unlinkSync(leaseFile(chatId));
	} catch {
		/* already gone, or the folder is not writable — nothing to undo */
	}
}

/** Take the lease exclusively. False only when another live process won it. */
function takeLease(chatId: string): boolean {
	const body = JSON.stringify({ pid: process.pid, startedAt: Date.now() });
	for (let attempt = 0; attempt < 2; attempt++) {
		try {
			fs.mkdirSync(leaseDir(), { recursive: true });
			fs.writeFileSync(leaseFile(chatId), body, { flag: "wx" });
			return true;
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "EEXIST") {
				console.warn(`[turn-liveness] could not write the turn lease for ${chatId}:`, (err as Error).message);
				return true; // fail open: the in-process map still guards this process
			}
			if (foreignLeaseHeld(chatId)) return false;
			// The file was stale (and is now removed): one more try.
		}
	}
	return true;
}

/**
 * Mark a turn as starting. Returns false if one is already running for the
 * chat — the caller rejects the request (only one turn may own a chat).
 * Announces "turn-started" AFTER the registry write: a listener that reads
 * isTurnRunning or fetches the record sees consistent truth. The rejected
 * double-begin (the 409 path) stays silent — no turn began.
 */
export function beginTurn(chatId: string): boolean {
	if (isTurnRunning(chatId)) return false;
	if (!takeLease(chatId)) return false;
	clearTurnFailure(chatId);
	inFlight.set(chatId, Date.now());
	emit("turn-started", { chatId });
	return true;
}

/**
 * Mark the chat's turn as finished after normal settlement, or after the
 * failure notice has been retained by settlement cleanup. A subsequent
 * fetch reads durable truth, never a promise that an unsaved reply landed.
 * Emits only when an entry was actually present: a
 * defensive no-op endTurn must not fire a spurious settle.
 */
export function endTurn(chatId: string): void {
	removeOwnLease(chatId);
	if (inFlight.delete(chatId)) emit("turn-settled", { chatId });
}

function removeOwnLease(chatId: string): void {
	try {
		const lease = JSON.parse(fs.readFileSync(leaseFile(chatId), "utf8")) as { pid?: unknown };
		if (lease.pid === process.pid) removeLease(chatId);
	} catch {
		/* no lease, or not readable: nothing of ours to remove */
	}
}

/** True while the chat's turn is in flight; lazily evicts stale entries.
 * The eviction path is DELIBERATELY event-free: it is a leak guard for a
 * turn whose onFinish never fired (itself pathological), it runs lazily
 * from a read, and emitting from a read is a side-effect smell. Silence
 * here is a choice, not an oversight. */
export function isTurnRunning(chatId: string): boolean {
	const since = inFlight.get(chatId);
	if (since === undefined) return foreignLeaseHeld(chatId);
	if (Date.now() - since > MAX_TURN_MS) {
		inFlight.delete(chatId);
		removeOwnLease(chatId);
		return foreignLeaseHeld(chatId);
	}
	return true;
}
