/**
 * One teacher reply per chat, across server processes.
 *
 * The incident (2026-11-29, vascular surgery lesson): a background result (an
 * Expert AI answer) started a SECOND teacher reply while the first was still
 * running. The guard was an in-memory map, and the result was delivered by a
 * different server process than the one running the reply: an old server that
 * never exited still owned the extension port. Fixtures only: fake turn runner,
 * a stand-in "other process" (a live child pid holding the lease file), no model.
 *
 * Pinned here:
 *  - a live reply in ANOTHER process counts as running (isTurnRunning, beginTurn);
 *  - a result that arrives meanwhile is held, then woken once after that reply ends;
 *  - leases of dead pids, of old age, or unreadable never block anything;
 *  - Ctrl+C / SIGTERM closes the extension listener and the process exits.
 */

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { after, describe, it } from "node:test";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-one-run-"));
process.env.LH_DATA_DIR = TMP_DATA;
process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";

const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { beginTurn, endTurn, isTurnRunning } = await import("../src/server/turn-liveness.ts");
const { deliverJobResult, setTurnRunner } = await import("../src/server/jobs.ts");
const { buildSubagentSteer } = await import("../src/core/contracts.ts");

const children: ChildProcess[] = [];
after(() => {
	for (const child of children) if (child.exitCode === null) child.kill("SIGKILL");
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

/** A live process that is not us: it stands in for the other server. */
function otherProcess(): ChildProcess {
	const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
	children.push(child);
	return child;
}
async function stop(child: ChildProcess): Promise<void> {
	const closed = new Promise<void>((resolve) => child.once("exit", () => resolve()));
	child.kill("SIGKILL");
	await closed;
}
const leasePath = (chatId: string) => path.join(TMP_DATA, "turns", `${encodeURIComponent(chatId)}.json`);
function writeLease(chatId: string, lease: { pid: number; startedAt: number }): void {
	fs.mkdirSync(path.dirname(leasePath(chatId)), { recursive: true });
	fs.writeFileSync(leasePath(chatId), JSON.stringify(lease));
}
async function until(cond: () => boolean, what: string, ms = 8000): Promise<void> {
	const start = Date.now();
	while (!cond()) {
		if (Date.now() - start > ms) assert.fail(`timeout waiting for ${what}`);
		await sleep(25);
	}
}

describe("a reply running in another server process counts as running", () => {
	it("blocks isTurnRunning and beginTurn while that process lives, and not after it dies", async () => {
		const other = otherProcess();
		writeLease("chat_other_live", { pid: other.pid!, startedAt: Date.now() });
		assert.equal(isTurnRunning("chat_other_live"), true);
		assert.equal(beginTurn("chat_other_live"), false, "no second reply for a chat another process is answering");
		assert.equal(fs.existsSync(leasePath("chat_other_live")), true, "the live lease is left alone");
		await stop(other);
		assert.equal(isTurnRunning("chat_other_live"), false, "a dead process's lease is ignored");
		assert.equal(beginTurn("chat_other_live"), true);
		endTurn("chat_other_live");
	});

	it("our own turn writes a lease and endTurn removes it", () => {
		assert.equal(beginTurn("chat_own_lease"), true);
		assert.equal(JSON.parse(fs.readFileSync(leasePath("chat_own_lease"), "utf8")).pid, process.pid);
		endTurn("chat_own_lease");
		assert.equal(fs.existsSync(leasePath("chat_own_lease")), false);
	});

	it("old, unreadable, or own-pid-without-a-turn leases never block", () => {
		writeLease("chat_old_lease", { pid: process.ppid, startedAt: Date.now() - 31 * 60_000 });
		assert.equal(isTurnRunning("chat_old_lease"), false, "older than the 30 minute limit");
		fs.mkdirSync(path.dirname(leasePath("chat_junk")), { recursive: true });
		fs.writeFileSync(leasePath("chat_junk"), "{not json");
		assert.equal(beginTurn("chat_junk"), true, "a corrupt lease is replaced");
		endTurn("chat_junk");
		writeLease("chat_own_stale", { pid: process.pid, startedAt: Date.now() });
		assert.equal(isTurnRunning("chat_own_stale"), false, "our pid with no turn of ours is a leftover");
	});
});

describe("a result delivered by a process that does not own the reply", () => {
	it("is held while the other process's reply runs, then woken exactly once", { timeout: 20000 }, async () => {
		const chat = chatStore.createChat("one reply: other process");
		const other = otherProcess();
		writeLease(chat.id, { pid: other.pid!, startedAt: Date.now() });

		// Not a research kind: a research or Expert AI result is teacher-only and
		// never wakes an idle chat (#54), so it could never reach the wake this
		// test proves. A PDF reading wakes the teacher like any other result.
		const job = jobStore.createJob({ kind: "pdf", chatId: chat.id, toolCallId: "pdf_fixture" });
		const result = { brief: "Fixture answer.", sources: [] };
		jobStore.updateJob(job.id, { status: "done", result, delivery: { kind: "result", status: "pending" } });
		const steer = buildSubagentSteer(job, result);

		let wakes = 0;
		setTurnRunner(async (chatId, input) => {
			wakes++;
			assert.equal(input.type, "steers");
			assert.equal(isTurnRunning(chatId), false, "a wake never starts while another reply runs");
			if (input.type === "steers") chatStore.saveMessages(chatId, [...chatStore.getChat(chatId)!.messages, ...input.steers]);
			return 200;
		});

		const delivered = deliverJobResult(steer);
		await sleep(2500); // well past the 750 ms grace the old code woke after
		assert.equal(wakes, 0, "the result waits for the running reply");

		await stop(other); // the other process's reply ends
		await delivered;
		assert.equal(wakes, 1, "woken once after the reply ended");
		const copies = chatStore.getChat(chat.id)!.messages.filter((m) => (m as { id?: string }).id === steer.id);
		assert.equal(copies.length, 1, "saved once");
	});
});

describe("shutdown", () => {
	const CHILD = path.join(import.meta.dirname, "fixtures", "shutdown-child.mts");
	const ROOT = path.join(import.meta.dirname, "..");

	async function start(env: Record<string, string>) {
		const child = spawn(process.execPath, ["--import", "tsx", CHILD], { cwd: ROOT, env: { ...process.env, LH_DATA_DIR: TMP_DATA, NODE_ENV: "production", ...env }, stdio: ["ignore", "pipe", "inherit"] });
		children.push(child);
		const ports = await new Promise<{ verify: number; main: number }>((resolve, reject) => {
			let out = "";
			child.stdout!.on("data", (chunk: Buffer) => {
				out += chunk.toString();
				const m = /ready (\d+) (\d+)/.exec(out);
				if (m) resolve({ verify: Number(m[1]), main: Number(m[2]) });
			});
			child.once("exit", () => reject(new Error("child exited before it was ready")));
		});
		const sockets = await Promise.all([ports.verify, ports.main].map((port) => new Promise<net.Socket>((resolve, reject) => {
			const s = net.connect(port, "127.0.0.1", () => resolve(s));
			s.once("error", reject);
		})));
		return { child, ports, sockets };
	}
	const exited = (child: ChildProcess, ms: number) => Promise.race([
		new Promise<boolean>((resolve) => child.once("exit", () => resolve(true))),
		sleep(ms).then(() => child.exitCode !== null),
	]);

	it("without the handlers, a kept-alive connection keeps the old server alive (the bug)", { timeout: 20000 }, async () => {
		const { child, sockets } = await start({ NO_SHUTDOWN: "1" });
		child.kill("SIGTERM");
		assert.equal(await exited(child, 2500), false, "the process lingers");
		sockets.forEach((s) => s.destroy());
		await stop(child);
	});

	it("SIGTERM closes the extension listener and the process exits", { timeout: 20000 }, async () => {
		const { child, ports, sockets } = await start({});
		child.kill("SIGTERM");
		assert.equal(await exited(child, 8000), true, "the process exits");
		assert.equal(child.exitCode, 0);
		sockets.forEach((s) => s.destroy());
		const reopened = await new Promise<boolean>((resolve) => {
			const s = net.connect(ports.verify, "127.0.0.1", () => { s.destroy(); resolve(true); });
			s.once("error", () => resolve(false));
		});
		assert.equal(reopened, false, "the extension port is free again");
	});
});
