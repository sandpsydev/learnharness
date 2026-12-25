/** Deleting a lesson stops the recap being written for it, and only that one. Isolated data dir, no model. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, it } from "node:test";
import type { RecapShared } from "../src/server/recap.ts";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-delete-recap-"));
process.env.LH_DATA_DIR = dataDir;
const shared: RecapShared = { run: null, controller: null };
(globalThis as { __lhRecapShared?: RecapShared }).__lhRecapShared = shared;
const { createChat, deleteChatSession } = await import("../src/server/chats.ts");
const { beginTurn, endTurn } = await import("../src/server/turn-liveness.ts");
after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

function writing(chatId: string): AbortSignal {
	const controller = new AbortController();
	shared.run = { chatId, running: true, startedAt: new Date().toISOString(), phase: "writing" };
	shared.controller = controller;
	return controller.signal;
}

it("stops this lesson's recap", async () => {
	const chat = createChat("Made-up lesson");
	const signal = writing(chat.id);
	assert.equal((await deleteChatSession(chat.id, "preserve-graph")).ok, true);
	assert.equal(signal.aborted, true);
});

it("leaves another lesson's recap running", async () => {
	const chat = createChat("Made-up lesson");
	const signal = writing("chat_other");
	assert.equal((await deleteChatSession(chat.id, "preserve-graph")).ok, true);
	assert.equal(signal.aborted, false);
});

it("a refused delete does not stop the recap", async () => {
	const chat = createChat("Made-up lesson");
	const signal = writing(chat.id);
	beginTurn(chat.id);
	assert.equal((await deleteChatSession(chat.id, "preserve-graph")).ok, false);
	assert.equal(signal.aborted, false);
	endTurn(chat.id);
});
