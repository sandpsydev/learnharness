import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, mock, test } from "node:test";
import type { ModelsSettings, ModelSlotName } from "../src/core/settings.ts";

// Every app import follows isolation. No installed credentials, ambient keys,
// OAuth, or provider requests: subscription state comes from synthetic IPC.
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-models-repair-"));
process.env.LH_DATA_DIR = directory;
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
process.env.LH_IGNORE_ENV_KEYS = "1";
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
const originalSend = Object.getOwnPropertyDescriptor(process, "send");
const originalConnected = Object.getOwnPropertyDescriptor(process, "connected");
const marker = process.env.LH_DESKTOP_SERVER, secret = process.env.LH_DESKTOP_API_SECRET;
process.env.LH_DESKTOP_SERVER = "1";
process.env.LH_DESKTOP_API_SECRET = "d".repeat(64);
Object.defineProperty(process, "connected", { configurable: true, value: true });

const { piModels, piEngineForSpec } = await import("../src/agent/models.ts");
const { loadConnectionCatalog, modelCatalog, refreshConnectionCatalog, validateModelsSettings } = await import("../src/server/model-catalog.ts");
const { readSettings: readSettingsRecord, writeSettings: writeSettingsRecord } = await import("../src/store/settings.ts");
const { PUT } = await import("../app/api/settings/[section]/route.ts");
const { clampThinkingLevel, normalizeContext } = await import("@earendil-works/pi-ai");
const native = piModels().getModels("openai").find((model) => model.api === "openai-responses" && model.reasoning)!;
const signedIn = { provider: "chatgpt", id: native.id };
const replacement = { provider: "openrouter", id: "z-ai/glm-5.3-flash" };
const slots: ModelSlotName[] = ["strong", "cheap", "vision"];
const initial: ModelsSettings = Object.fromEntries(slots.map((slot) => [slot, { model: signedIn, thinkingLevel: "high" }]));
let connected = false, revision = 0, leases = 0, modelRequests = 0;
let hold: Promise<void> | null = null, listFailure: "empty" | "reject" | "unknown-models" | null = null;
function snapshot() {
	return {
		epoch: revision, authorityRevision: revision, revision,
		status: { available: true, pending: false, allowBackgroundUse: true, activeId: connected ? "fixture-account" : null, accounts: connected ? [{ id: "fixture-account", email: "fixture@example.invalid", connected: true, planEnabled: true }] : [], error: null, catalogError: listFailure === "empty" ? "fixture offline" : null },
		accountId: connected ? "fixture-account" : null,
		models: connected && listFailure !== "empty" ? [{ id: listFailure === "unknown-models" ? "made-up-new-model" : native.id, name: "Fixture model" }] : [],
	};
}
Object.defineProperty(process, "send", { configurable: true, value: (message: { id: string; op: string }, callback?: () => void) => {
	if (message.op !== "models") { leases++; throw new Error("No credential lease expected"); }
	modelRequests++;
	const failed = listFailure === "reject";
	void (hold ?? Promise.resolve()).then(() => (process.emit as (event: string, value: unknown) => boolean)("message", { channel: "lh:chatgpt", id: message.id, op: message.op, ...(failed ? { ok: false, error: "fixture list failure" } : { ok: true, value: snapshot() }) }));
	callback?.(); return true;
} });
async function connection(value: boolean) { connected = value; revision++; await refreshConnectionCatalog("chatgpt"); }
async function put(body: unknown) {
	return PUT(new Request("http://localhost/api/settings/models", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ section: "models" }) });
}
beforeEach(async () => {
	await connection(false);
	writeSettingsRecord({ version: 1, models: initial, general: { autoUpdate: false }, graph: { rendering: false } });
});
after(() => {
	if (originalSend) Object.defineProperty(process, "send", originalSend); else delete process.send;
	if (originalConnected) Object.defineProperty(process, "connected", originalConnected); else delete (process as { connected?: boolean }).connected;
	for (const [key, value] of [["LH_DESKTOP_SERVER", marker], ["LH_DESKTOP_API_SECRET", secret]]) {
		if (value === undefined) delete process.env[key!]; else process.env[key!] = value;
	}
	fs.rmSync(directory, { recursive: true, force: true });
});

for (const slot of slots) test(`${slot} can be replaced while the other disconnected slots remain saved`, async () => {
	const response = await put({ ...initial, [slot]: { model: replacement, thinkingLevel: "xhigh" } });
	assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
	const stored = readSettingsRecord()!;
	assert.deepEqual(stored.models?.[slot], { model: replacement, thinkingLevel: "max" });
	for (const other of slots.filter((name) => name !== slot)) assert.deepEqual(stored.models?.[other], initial[other]);
	assert.deepEqual(stored.general, { autoUpdate: false });
	assert.deepEqual(stored.graph, { rendering: false });
	assert.deepEqual((await response.json()).settings, stored);
	assert(!modelCatalog().models.some((model) => model.provider === signedIn.provider), "saving stale pins must not make them available choices");
});

test("all three slots can be repaired successively without reconnecting", async () => {
	for (const slot of slots) {
		const response = await put({ ...readSettingsRecord()!.models, [slot]: { model: replacement } });
		assert.equal(response.status, 200);
	}
	assert.deepEqual(readSettingsRecord()!.models, Object.fromEntries(slots.map((slot) => [slot, { model: replacement }])));
});

test("thinking preferences on unchanged disconnected models can be changed, removed, and restored", async () => {
	for (const thinkingLevel of ["max", undefined, "minimal"] as const) {
		const strong = { model: signedIn, ...(thinkingLevel ? { thinkingLevel } : {}) };
		const response = await put({ ...initial, strong });
		assert.equal(response.status, 200);
		assert.deepEqual(readSettingsRecord()!.models?.strong, strong);
	}
	await connection(true);
	const engine = piEngineForSpec({ ...signedIn, thinkingLevel: "minimal" }, false);
	assert.equal(engine.level, clampThinkingLevel(native, "minimal"), "reconnected runtime clamps the saved preference");
	assert.equal((await put(readSettingsRecord()!.models)).status, 200);
	assert.equal(readSettingsRecord()!.models?.strong?.thinkingLevel, engine.level, "known metadata still clamps on write");
});

test("introduced or replaced unknown models still reject, without writing any section", async () => {
	for (const model of [
		{ provider: signedIn.provider, id: "fixture-not-in-catalog" },
		{ provider: "xai-subscription", id: signedIn.id },
		{ provider: "fixture-unknown-provider", id: signedIn.id },
		{ provider: replacement.provider, id: "fixture-not-in-catalog" },
	]) {
		const before = readSettingsRecord();
		assert.equal((await put({ ...initial, strong: { model } })).status, 400);
		assert.deepEqual(readSettingsRecord(), before);
	}
	writeSettingsRecord({ version: 1, models: { strong: initial.strong } });
	assert.equal((await put({ strong: initial.strong, cheap: initial.strong })).status, 400, "a pin saved in one slot cannot authorize another slot");
	assert.equal((await put(initial)).status, 400, "missing slots cannot introduce disconnected models");
});

test("a first models write cannot introduce disconnected selections", async () => {
	fs.unlinkSync(path.join(directory, "settings.json"));
	assert.equal((await put(initial)).status, 400);
	assert.equal(readSettingsRecord(), null);
});

test("a replaced stale selection cannot be reintroduced without availability", async () => {
	assert.equal((await put({ ...initial, strong: { model: replacement } })).status, 200);
	assert.equal((await put(initial)).status, 400);
	assert.deepEqual(readSettingsRecord()!.models?.strong?.model, replacement);
});

test("slot removal still replaces the whole section, including clearing all slots", async () => {
	assert.equal((await put({ cheap: initial.cheap })).status, 200);
	assert.deepEqual(readSettingsRecord()!.models, { cheap: initial.cheap });
	assert.equal((await put({})).status, 200);
	assert.deepEqual(readSettingsRecord()!.models, {});
});

test("unchanged model identity does not bypass body shape validation", async () => {
	for (const body of [
		{ ...initial, strong: { model: signedIn, thinkingLevel: 7 } },
		{ ...initial, strong: { thinkingLevel: "high" } },
		{ ...initial, strong: { model: { provider: signedIn.provider } } },
	]) assert.equal((await put(body)).status, 400);
	assert.deepEqual(readSettingsRecord()!.models, initial);
});

test("standalone catalog validation stays strict without a stored section", () => {
	assert.equal(validateModelsSettings(initial).ok, false);
	assert.equal(validateModelsSettings({ strong: { model: replacement } }).ok, true);
});

test("retained selections remain unavailable at runtime, with no API-key fallback or credential lease", async () => {
	await connection(true);
	const engine = piEngineForSpec(signedIn, false);
	await connection(false);
	assert.equal((await put({ ...initial, cheap: { model: replacement } })).status, 200);
	assert.throws(() => piEngineForSpec(signedIn, false), /catalog has no model/);
	let requests = 0;
	const before = leases;
	const key = process.env.OPENAI_API_KEY;
	process.env.OPENAI_API_KEY = "sk-fixture-must-not-be-used";
	try {
		const result = await engine.streamFn(engine.model, normalizeContext({ messages: [] }), { fetch: async () => { requests++; throw new Error("Must not dispatch"); } }).result();
		assert.equal(result.stopReason, "error");
		assert.match(result.errorMessage ?? "", /No API-key fallback was used/);
		assert.equal(requests, 0);
		assert.equal(leases, before);
	} finally {
		if (key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = key;
	}
});

test("a restarting helper joins a model list already being loaded instead of cancelling it", async () => {
	connected = true; revision++; modelRequests = 0;
	const page = refreshConnectionCatalog();
	await loadConnectionCatalog();
	assert.equal(modelRequests, 1, "the page's own request was not replaced");
	assert.equal(piEngineForSpec(signedIn).model.id, signedIn.id);
	await page;
	assert(modelCatalog().models.some((model) => model.provider === "chatgpt"), "the page still gets its list");
});

test("a restarting helper still gets the list when a newer request replaces its own", async () => {
	connected = true; revision++;
	const helper = loadConnectionCatalog();
	let release = () => {};
	hold = new Promise<void>((resolve) => { release = resolve; });
	const page = refreshConnectionCatalog();
	await new Promise((resolve) => setTimeout(resolve, 10)); // the helper's own, replaced request has answered by now
	hold = null; release();
	assert.equal(await helper, "ready");
	assert.equal(piEngineForSpec(signedIn).model.id, signedIn.id);
	await page;
});

test("a restarting helper asks again when the request it joined was voided by an account change", async () => {
	connected = true; revision++;
	let release = () => {};
	hold = new Promise<void>((resolve) => { release = resolve; });
	const page = refreshConnectionCatalog();
	hold = null; revision++;
	const { models: _models, accountId: _accountId, status, ...stamp } = snapshot();
	(process.emit as (event: string, value: unknown) => boolean)("message", { channel: "lh:chatgpt", kind: "state", stamp, status, invalidate: "all" });
	const helper = loadConnectionCatalog();
	release();
	assert.equal(await helper, "ready");
	await page;
});

test("the loader tells a list that could not be loaded from a real sign-out", async () => {
	connected = true; revision++; listFailure = "empty";
	assert.equal(await loadConnectionCatalog(), "unavailable", "offline: the account is connected but the list is empty");
	listFailure = "reject"; revision++;
	assert.equal(await loadConnectionCatalog(), "unavailable", "the request itself failed");
	listFailure = "unknown-models"; revision++;
	assert.equal(await loadConnectionCatalog(), "ready", "a real answer without a model this app knows");
	listFailure = null; connected = false; revision++;
	assert.equal(await loadConnectionCatalog(), "signed-out");
});

// Through the app's own recovery path: the sweep, the chat handler's wiring and the job runner.
test("after a restart an interrupted helper waits out a failed list load, then runs", { timeout: 15000 }, async () => {
	await import("../src/server/chat-handler.ts");
	const { recoverStaleJobs, setTurnRunner } = await import("../src/server/jobs.ts");
	const { stores } = await import("../src/server/stores.ts");
	setTurnRunner(async () => 200); // the finished job wakes the lesson; no teacher runs here
	// setTimeout is a stand-in clock here, so the half-minute waits take no time.
	mock.timers.enable({ apis: ["setTimeout"] });
	try {
		const until = async (done: () => boolean) => { while (!done()) await new Promise((resolve) => setImmediate(resolve)); };
		const recover = () => {
			const chat = stores.chatStore.createChat("Made-up session");
			const job = stores.jobStore.createJob({ kind: "visual", chatId: chat.id, toolCallId: "made-up-call" });
			(globalThis as { __lhWakePipeline?: { lastSweepAt: number } }).__lhWakePipeline!.lastSweepAt = 0;
			recoverStaleJobs();
			return () => stores.jobStore.getJob(job.id)!;
		};
		connected = true; revision++; listFailure = "empty"; modelRequests = 0;
		const before = leases;
		const resumed = recover();
		await until(() => resumed().activity === "waiting for the ChatGPT connection");
		assert.equal(resumed().status, "running", "a connection failure must not end it");
		assert.equal(leases, before);
		listFailure = null;
		mock.timers.tick(30_000);
		await until(() => leases > before);
		assert.equal(modelRequests, 2, "one list request for each look");
		await until(() => { mock.timers.tick(1_000); return resumed().status !== "running"; });
		assert.doesNotMatch(resumed().error ?? "", /has no model|not connected|not be reached/, "it got as far as using the model");

		// A failure that never clears must still end the helper, after about ten minutes.
		revision++; listFailure = "empty"; await refreshConnectionCatalog(); modelRequests = 0;
		const givenUp = recover();
		let waited = 0;
		await until(() => { if (givenUp().status !== "running") return true; mock.timers.tick(1_000); waited++; return false; });
		assert.match(givenUp().error ?? "", /^ChatGPT could not be reached/);
		assert.equal(modelRequests, 21);
		assert(waited >= 600, "not before ten minutes");
	} finally { mock.timers.reset(); listFailure = null; }
});

test("after a restart a helper ends with a clear reason when ChatGPT was signed out", { timeout: 15000 }, async () => {
	const { recoverStaleJobs } = await import("../src/server/jobs.ts");
	const { stores } = await import("../src/server/stores.ts");
	const chat = stores.chatStore.createChat("Made-up session");
	const job = stores.jobStore.createJob({ kind: "visual", chatId: chat.id, toolCallId: "made-up-call" });
	(globalThis as { __lhWakePipeline?: { lastSweepAt: number } }).__lhWakePipeline!.lastSweepAt = 0;
	recoverStaleJobs();
	while (stores.jobStore.getJob(job.id)!.status === "running") await new Promise((resolve) => setTimeout(resolve, 5));
	assert.equal(stores.jobStore.getJob(job.id)!.error, "ChatGPT is not connected — connect it in Settings → Providers or pick another model");
});
