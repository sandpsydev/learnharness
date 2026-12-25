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
const { ModelNotListedError, piEngineForSpec } = await import("../src/agent/models.ts");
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

test("a helper whose model list has not loaded yet loads it once and then runs, never twice", { timeout: 5000 }, async () => {
	// After a restart the ChatGPT list is empty until something asks for it, and
	// recovery re-runs interrupted helpers before that.
	const chat = stores.chatStore.createChat("Made-up session");
	const job = stores.jobStore.createJob({ kind: "visual", chatId: chat.id, toolCallId: "made-up-call" });
	let loaded = false, loads = 0, keyChecks = 0;
	const deps = {
		chatStore: stores.chatStore, jobStore: stores.jobStore, deliver: async () => {},
		engineFor: () => { if (!loaded) throw new ModelNotListedError("chatgpt", "made-up-model"); return { model: { provider: "chatgpt" } }; },
		reloadModels: async () => { loads++; await new Promise((resolve) => setTimeout(resolve, 20)); loaded = true; return "ready"; },
		// Reaching the key check means the engine was found; refusing there keeps the test offline.
		providerKeyMissing: () => { keyChecks++; return { error: "stopped by the test", code: "provider_key_missing", provider: "chatgpt", slots: [] }; },
	} as never;
	const runner = createJobRunner(deps);
	const first = runner.runJob(job.id, { title: "Made-up", brief: "Made-up" } as never);
	await runner.runJob(job.id); // the recovery sweep looks again meanwhile
	await createJobRunner(deps).runJob(job.id); // and so may another copy of this module (Next dev)
	assert.equal(stores.jobStore.getJob(job.id)!.status, "running", "not failed while the list is loading");
	await first;
	assert.equal(loads, 1); assert.equal(keyChecks, 1);
	assert.equal(stores.jobStore.getJob(job.id)!.error, "stopped by the test");
});
