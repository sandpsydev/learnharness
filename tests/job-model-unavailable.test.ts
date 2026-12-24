/** A helper job whose saved model cannot be built (a disconnected sign-in, a
 * model that left the catalog) must end with the reason. It used to throw where
 * nothing listened, and the chat showed "Dispatched…" for ever. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-job-model-"));
process.env.LH_DATA_DIR = path.join(directory, "data");
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}", { mode: 0o600 });
const { stores } = await import("../src/server/stores.ts");
const { piEngineForSpec } = await import("../src/agent/models.ts");
const { createJobRunner } = await import("../src/agent/subagents/runner.ts");
after(() => fs.rmSync(directory, { recursive: true, force: true }));

test("a helper model that cannot be built ends its job and tells the teacher", { timeout: 5000 }, async () => {
	const chat = stores.chatStore.createChat("Made-up session");
	const job = stores.jobStore.createJob({ kind: "visual", chatId: chat.id, toolCallId: "made-up-call" });
	const delivered: unknown[] = [];
	const runner = createJobRunner({ chatStore: stores.chatStore, jobStore: stores.jobStore, deliver: async (steer: unknown) => { delivered.push(steer); }, engineFor: () => piEngineForSpec({ provider: "chatgpt", id: "made-up-model" }) } as never);
	await runner.runJob(job.id, { title: "Made-up", brief: "Made-up" } as never);
	const ended = stores.jobStore.getJob(job.id)!;
	assert.equal(ended.status, "error");
	assert.match(ended.error ?? "", /no model made-up-model/);
	assert.equal(delivered.length, 1);
});
