/**
 * The recap that writes itself when a lesson is ticked done (owner, 2026-12-20).
 * The writer is a fake that waits on a gate, so every rule can be watched
 * without a model: it runs only when there is something to write, one at a
 * time with the rest waiting their turn, an un-tick leaves the line, a lesson
 * ticked twice is not queued twice, the Settings switch turns it off, and a
 * lesson that cannot be written says why instead of failing silently. Nothing
 * here calls a model.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { PiEngine } from "../src/agent/models.ts";
import type { RecapWriterInput, RecapWriterResult } from "../src/agent/subagents/recapwriter.ts";
import type { ChatRecord, ObsidianStatus } from "../src/core/contracts.ts";
import { validateRecap } from "../src/core/session-recap.ts";
import { createRecapService, type RecapShared } from "../src/server/recap.ts";
import { createRecapStore } from "../src/store/recaps.ts";
import { sessionMessages, user } from "./recap-fixtures.ts";

const ENGINE = { model: { provider: "openai-codex", id: "fake" }, streamFn: () => undefined } as unknown as PiEngine;

let dir: string;
let setups = 0;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-recap-auto-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

interface Options {
	/** The Settings switch: absent = the default. */
	recapOnDone?: boolean;
	vault?: boolean;
	engine?: boolean;
	keyMissing?: boolean;
}

/** One lesson per id; each has taught something unless `empty`. */
function setup(opts: Options = {}) {
	const chats = new Map<string, ChatRecord>();
	const addChat = (id: string, over: Partial<ChatRecord> & { empty?: boolean } = {}): ChatRecord => {
		const { empty, ...rest } = over;
		const chat: ChatRecord = {
			id,
			title: `Lesson ${id}`,
			createdAt: "2026-12-10T09:00:00.000Z",
			updatedAt: "2026-12-10T10:00:00.000Z",
			messages: empty ? [user("m1", "Hello")] : sessionMessages(),
			...rest,
		};
		chats.set(id, chat);
		return chat;
	};
	const recapStore = createRecapStore(path.join(dir, `recaps-${++setups}`));
	const shared: RecapShared = { run: null, controller: null };
	// Each writer call waits for its own gate, so a test decides when a recap finishes.
	const calls: string[] = [];
	const gates: Array<{ chatId: string; release: () => void; fail: (e: Error) => void }> = [];
	let announced = 0;
	const logs: string[] = [];
	let settings = { recapOnDone: opts.recapOnDone, vault: opts.vault !== false };
	const service = createRecapService({
		getChat: (id) => chats.get(id) ?? null,
		recapStore,
		readSettings: () => ({ version: 1, obsidian: { ...(settings.vault ? { vaultPath: dir } : {}), ...(settings.recapOnDone === undefined ? {} : { recapOnDone: settings.recapOnDone }) } }),
		engine: () => (opts.engine === false ? undefined : ENGINE),
		providerKeyMissing: () => opts.keyMissing === true,
		readFigure: () => null,
		syncNow: () => ({ state: "idle" }) as unknown as ObsidianStatus,
		recapPath: (id) => `Session recaps/${id}.md`,
		now: () => new Date("2026-12-20T08:00:00.000Z"),
		announce: () => void announced++,
		log: (line) => void logs.push(line),
		runRecapWriter: async (input: RecapWriterInput): Promise<RecapWriterResult> => {
			const chatId = [...chats.values()].find((c) => c.title === input.title)!.id;
			calls.push(chatId);
			await new Promise<void>((resolve, reject) => gates.push({ chatId, release: resolve, fail: reject }));
			const checked = validateRecap(
				{
					summary: "Loop diuretics.",
					topics: [{ title: "Loop diuretics", points: [{ text: "They block NKCC2.", turns: [2] }], tables: [], figures: [] }],
					misses: [],
					selfTest: [],
				},
				input.transcript,
			);
			assert.ok(checked.ok, checked.ok ? "" : checked.problems.join());
			return { draft: checked.recap, usage: { calls: 1, inputTokens: 1, outputTokens: 1 } };
		},
		shared,
	});
	/** Let the current writer call finish, and give the service a moment to settle or start its next one. */
	const finishOne = async () => {
		gates.shift()!.release();
		await new Promise((r) => setTimeout(r, 25));
	};
	return {
		service,
		recapStore,
		shared,
		calls,
		gates,
		logs,
		addChat,
		chats,
		announced: () => announced,
		setSettings: (over: Partial<typeof settings>) => void (settings = { ...settings, ...over }),
		finishOne,
		/** Let a started run reach its writer call. */
		started: () => new Promise((r) => setTimeout(r, 10)),
	};
}

describe("a lesson ticked done writes its recap", () => {
	it("runs the same recap the button does, marked as started by the tick, and the lesson row says it is being written", async () => {
		const t = setup();
		t.addChat("a");
		t.service.requestOnDone("a");
		await t.started();
		assert.deepEqual(t.calls, ["a"]);
		const running = t.service.status("a");
		assert.equal(running.run?.running, true);
		assert.equal(running.run?.auto, true);
		assert.deepEqual(t.service.listNote("a"), { state: "writing", text: "Writing the recap…" });
		await t.finishOne();
		const done = t.service.status("a");
		assert.equal(done.run?.error, undefined);
		assert.equal(done.recap?.notePath, "Session recaps/a.md");
		assert.equal(done.recap?.topics, 1);
		assert.equal(t.service.listNote("a"), null, "nothing to say once it is written");
		assert.ok(t.announced() >= 2, "open lists are told when the line starts and when it ends");
	});

	it("writes nothing when the recap is already up to date, and refreshes one that has gained messages", async () => {
		const t = setup();
		t.addChat("a");
		t.service.requestOnDone("a");
		await t.started();
		await t.finishOne();
		assert.equal(t.calls.length, 1);

		const modelRequests = () => t.logs.filter((l) => l.includes("writing the recap, a model request")).length;
		assert.equal(modelRequests(), 1);
		t.service.requestOnDone("a");
		await t.started();
		assert.equal(t.calls.length, 1, "up to date: no model call");
		assert.equal(modelRequests(), 1, "and the server log shows none");
		assert.ok(t.logs.some((l) => l.includes("the recap is already up to date, no model request")));
		assert.equal(t.service.status("a").run?.running, false);
		assert.equal(t.gates.length, 0);

		t.chats.set("a", { ...t.chats.get("a")!, messages: [...t.chats.get("a")!.messages, user("m9", "One more thing."), ...sessionMessages().slice(1, 2)] });
		assert.equal(t.service.status("a").recap?.newMessages, 2);
		t.service.requestOnDone("a");
		await t.started();
		assert.equal(t.calls.length, 2, "gained messages: it refreshes, as a button press would");
		await t.finishOne();
		assert.equal(t.service.status("a").recap?.newMessages, 0);
	});

	it("does nothing when the Settings switch is off, and starts again as soon as it is turned back on", async () => {
		const t = setup({ recapOnDone: false });
		t.addChat("a");
		t.service.requestOnDone("a");
		await t.started();
		assert.equal(t.calls.length, 0);
		assert.equal(t.service.listNote("a"), null);
		assert.equal(t.service.status("a").run, null);
		// The button still works.
		assert.ok(t.service.write("a").ok);
		await t.started();
		assert.equal(t.calls.length, 1);
		assert.equal(t.service.status("a").run?.auto, undefined, "a button run is not marked as started by the tick");
		await t.finishOne();
	});

	it("is on when set to on, and when the switch was never set", async () => {
		for (const recapOnDone of [true, undefined]) {
			const t = setup(recapOnDone === undefined ? {} : { recapOnDone });
			t.addChat("a");
			t.service.requestOnDone("a");
			await t.started();
			assert.equal(t.calls.length, 1);
			await t.finishOne();
		}
	});

	it("skips practice sessions, a lesson that has taught nothing yet, and a lesson that does not exist, all quietly", async () => {
		const t = setup({ vault: false });
		t.addChat("practice", { kind: "practice" });
		t.addChat("blank", { empty: true });
		for (const id of ["practice", "blank", "ghost"]) t.service.requestOnDone(id);
		await t.started();
		assert.equal(t.calls.length, 0);
		for (const id of ["practice", "blank", "ghost"]) {
			assert.equal(t.service.listNote(id), null, `${id}: no note, even with no vault folder set`);
			assert.equal(t.service.status(id).note, undefined);
		}
	});

	it("never throws, whatever the service is asked", () => {
		const t = setup();
		assert.doesNotThrow(() => t.service.requestOnDone(""));
		assert.doesNotThrow(() => t.service.requestOnDone("ghost"));
		assert.doesNotThrow(() => t.service.cancelWaiting("ghost"));
	});
});

describe("one recap at a time, the rest wait their turn", () => {
	it("a lesson ticked while another recap runs waits, then starts by itself, in the order ticked", async () => {
		const t = setup();
		for (const id of ["a", "b", "c"]) t.addChat(id);
		t.service.requestOnDone("a");
		t.service.requestOnDone("b");
		t.service.requestOnDone("c");
		await t.started();
		assert.deepEqual(t.calls, ["a"], "one writer call at a time");
		assert.deepEqual(t.service.listNote("b"), { state: "waiting", text: "Recap waiting for another one to finish" });
		assert.equal(t.service.status("b").queued, true);
		assert.equal(t.service.status("b").busy, true);
		assert.equal(t.service.status("c").queued, true);
		// The button is not what waiting lessons use: it is refused while a recap runs, as before.
		const manual = t.service.write("b");
		assert.equal(manual.ok, false);

		await t.finishOne();
		assert.deepEqual(t.calls, ["a", "b"]);
		assert.equal(t.service.listNote("b")?.state, "writing");
		assert.equal(t.service.listNote("c")?.state, "waiting");
		await t.finishOne();
		assert.deepEqual(t.calls, ["a", "b", "c"]);
		await t.finishOne();
		for (const id of ["a", "b", "c"]) {
			assert.equal(t.service.status(id).recap?.topics, 1, `${id} has its recap`);
			assert.equal(t.service.listNote(id), null);
		}
		assert.equal(t.shared.queue?.length, 0);
	});

	it("ticking the same lesson twice, or while it is writing, does not queue it twice", async () => {
		const t = setup();
		t.addChat("a");
		t.addChat("b");
		t.service.requestOnDone("a");
		await t.started();
		t.service.requestOnDone("a");
		assert.equal(t.service.status("a").queued, undefined, "already running: not queued behind itself");
		t.service.requestOnDone("b");
		t.service.requestOnDone("b");
		t.service.requestOnDone("b");
		assert.deepEqual(t.shared.queue, ["b"]);
		await t.finishOne();
		await t.finishOne();
		assert.deepEqual(t.calls, ["a", "b"], "each lesson was written once");
	});

	it("un-ticking a waiting lesson takes it out of the line; a recap already running is left to finish", async () => {
		const t = setup();
		for (const id of ["a", "b", "c"]) t.addChat(id);
		t.service.requestOnDone("a");
		t.service.requestOnDone("b");
		t.service.requestOnDone("c");
		await t.started();
		t.service.cancelWaiting("b");
		assert.equal(t.service.listNote("b"), null);
		assert.deepEqual(t.shared.queue, ["c"]);
		t.service.cancelWaiting("a");
		assert.equal(t.service.status("a").run?.running, true, "the running recap is not stopped by an un-tick");
		assert.equal(t.shared.controller?.signal.aborted, false);
		await t.finishOne();
		await t.finishOne();
		assert.deepEqual(t.calls, ["a", "c"], "b never ran");
		assert.equal(t.service.status("b").recap, null);
	});

	it("Stop still stops the running recap, and the next waiting lesson then goes ahead", async () => {
		const t = setup();
		t.addChat("a");
		t.addChat("b");
		t.service.requestOnDone("a");
		t.service.requestOnDone("b");
		await t.started();
		t.service.stop("a");
		assert.equal(t.shared.controller?.signal.aborted, true);
		t.gates.shift()!.fail(Object.assign(new Error("aborted"), { name: "AbortError" }));
		await t.started();
		assert.equal(t.service.status("a").note, "Stopped. Nothing was saved.");
		assert.deepEqual(t.calls, ["a", "b"]);
		await t.finishOne();
		assert.equal(t.service.status("b").recap?.topics, 1);
	});

	it("a lesson whose recap came up to date while it waited, or whose switch went off, is dropped without a model call", async () => {
		const t = setup();
		t.addChat("a");
		t.addChat("b");
		t.addChat("c");
		t.service.requestOnDone("a");
		t.service.requestOnDone("b");
		t.service.requestOnDone("c");
		await t.started();
		// The switch goes off while b and c wait: they are not written.
		t.setSettings({ recapOnDone: false });
		await t.finishOne();
		assert.deepEqual(t.calls, ["a"]);
		assert.equal(t.shared.queue?.length, 0);
		assert.equal(t.service.listNote("b"), null);
	});
});

describe("when it cannot run, the lesson says why and the button is the retry", () => {
	it("no vault folder set: a note on that lesson, nothing queued, and the button's retry clears it", async () => {
		const t = setup({ vault: false });
		t.addChat("a");
		t.service.requestOnDone("a");
		await t.started();
		assert.equal(t.calls.length, 0);
		const note = t.service.status("a").note;
		assert.match(note ?? "", /Set your Obsidian vault folder in Settings → Obsidian first/);
		assert.deepEqual(t.service.listNote("a"), { state: "problem", text: `Recap not written: ${note}` });

		t.setSettings({ vault: true });
		assert.ok(t.service.write("a").ok);
		await t.started();
		assert.equal(t.service.status("a").note, undefined, "a new write clears the note");
		await t.finishOne();
		assert.equal(t.service.listNote("a"), null);
	});

	it("no model set, or no key for it: a plain note, not a thrown error", async () => {
		const noModel = setup({ engine: false });
		noModel.addChat("a");
		noModel.service.requestOnDone("a");
		assert.match(noModel.service.status("a").note ?? "", /No model is set for writing recaps/);
		const noKey = setup({ keyMissing: true });
		noKey.addChat("a");
		noKey.service.requestOnDone("a");
		assert.match(noKey.service.status("a").note ?? "", /no key or sign-in/);
		assert.equal(noModel.calls.length + noKey.calls.length, 0);
	});

	it("a session too long to recap in one go gets its note", async () => {
		const t = setup();
		const teacherTurn = sessionMessages()[1]!;
		const long = Array.from({ length: 400 }, (_, i) => ({ ...teacherTurn, id: `t${i}`, content: [{ type: "text", text: `Point ${i}. ${"x".repeat(2_500)}` }] }) as never);
		t.addChat("a", { messages: [user("m1", "Teach me."), ...long] });
		t.service.requestOnDone("a");
		assert.match(t.service.status("a").note ?? "", /too long to recap/);
		assert.equal(t.calls.length, 0);
	});

	it("a model error leaves a note that survives the next lesson's run, and dismissing clears it", async () => {
		const t = setup();
		t.addChat("a");
		t.addChat("b");
		t.service.requestOnDone("a");
		t.service.requestOnDone("b");
		await t.started();
		t.gates.shift()!.fail(new Error("the provider said no"));
		await t.started();
		// b is now the run on record, so a's own result is gone, but its note is not.
		assert.equal(t.service.status("a").run, null);
		assert.equal(t.service.status("a").note, "Couldn't write the recap: the provider said no");
		assert.equal(t.service.listNote("a")?.state, "problem");
		await t.finishOne();
		assert.equal(t.service.listNote("a")?.state, "problem", "still there after b finishes");
		assert.equal(t.service.status("a").recap, null, "visibly without a recap");
		assert.equal(t.service.clearResult("a").note, undefined);
		assert.equal(t.service.listNote("a"), null);
	});

	it("a waiting lesson that cannot run at its turn gets a note, and the lesson behind it still goes ahead", async () => {
		const t = setup();
		for (const id of ["a", "b", "c"]) t.addChat(id);
		t.service.requestOnDone("a");
		t.service.requestOnDone("b");
		t.service.requestOnDone("c");
		await t.started();
		t.setSettings({ vault: false });
		await t.finishOne();
		assert.deepEqual(t.calls, ["a"], "no vault now: b and c cannot start");
		assert.match(t.service.status("b").note ?? "", /vault folder/);
		assert.match(t.service.status("c").note ?? "", /vault folder/);
		assert.equal(t.shared.queue?.length, 0);
	});

	it("a button run that fails leaves no note: the panel's own error is its message", async () => {
		const t = setup();
		t.addChat("a");
		assert.ok(t.service.write("a").ok);
		await t.started();
		t.gates.shift()!.fail(new Error("boom"));
		await t.service.idle();
		assert.equal(t.service.status("a").run?.error, "Couldn't write the recap: boom");
		assert.equal(t.service.status("a").note, undefined);
	});

	it("ticking again once the lesson is fine clears a stale note, and ticking an up-to-date lesson costs nothing", async () => {
		const t = setup({ vault: false });
		t.addChat("a");
		t.service.requestOnDone("a");
		assert.ok(t.service.status("a").note);
		t.setSettings({ vault: true });
		t.service.requestOnDone("a");
		assert.equal(t.service.status("a").note, undefined);
		await t.started();
		await t.finishOne();
		const before = t.calls.length;
		t.service.requestOnDone("a");
		await t.started();
		assert.equal(t.calls.length, before);
	});
});
