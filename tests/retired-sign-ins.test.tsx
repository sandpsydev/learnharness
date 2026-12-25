/**
 * The GitHub Copilot and Grok sign-ins were removed from the app. Old sessions,
 * settings and usage records still name them, so they must open, say plainly
 * that the sign-in is gone, and never be sent to another model or to an API key
 * with a similar name. Everything here is made up; nothing reaches a network.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-retired-sign-ins-"));
process.env.LH_DATA_DIR = path.join(directory, "data");
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
process.env.LH_IGNORE_ENV_KEYS = "1";
delete process.env.LH_DESKTOP_SERVER;
delete process.env.LH_DESKTOP_API_SECRET;
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}", { mode: 0o600 });
// Leftover sign-in files from the old version, in the shape it wrote. Not real.
const leftovers = ["github-copilot-credentials.json", "xai-credentials.json"].map((name) => path.join(directory, name));
const leftover = JSON.stringify({ version: 1, allowBackgroundUse: true, connectionId: "00000000-0000-4000-8000-000000000001", credential: { type: "oauth", access: "fixture-access", refresh: "fixture-refresh", expires: 9999999999999 } });
for (const file of leftovers) fs.writeFileSync(file, leftover, { mode: 0o600 });

const { RETIRED_SUBSCRIPTIONS } = await import("../src/core/contracts/subscriptions.ts");
const { handleChatInput } = await import("../src/server/chat-handler.ts");
const { stores } = await import("../src/server/stores.ts");
const { writeSettings, readSettings } = await import("../src/store/settings.ts");
const { saveKey, deleteKey, providerKeyPresent } = await import("../src/server/keys.ts");
const { modelCatalog } = await import("../src/server/model-catalog.ts");
const { automaticFollowUpAllowed } = await import("../src/server/jobs.ts");
const { piEngineForSpec } = await import("../src/agent/models.ts");
const { createJobRunner } = await import("../src/agent/subagents/runner.ts");
const { isProviderKeyRefusal, ProviderKeyMissingError } = await import("../src/core/settings.ts");
const { parseProviderKeyRefusal } = await import("../components/chat.tsx");
const { toBlobs } = await import("../components/activity-dock.tsx");
const { library } = await import("../src/server/library.ts");
const { selectedModelUnavailable } = await import("../components/setup-cta.tsx");
const { GET: openChat } = await import("../app/api/chats/[id]/route.ts");
const { PUT: saveSection } = await import("../app/api/settings/[section]/route.ts");
const { GET: subscriptions, POST: controlSubscriptions } = await import("../app/api/subscriptions/route.ts");
const { SubscriptionConnections } = await import("../components/settings/subscription-connections.tsx");

const realFetch = globalThis.fetch;
let network = 0;
globalThis.fetch = async () => { network++; throw new Error("no network in this test"); };
after(() => { globalThis.fetch = realFetch; fs.rmSync(directory, { recursive: true, force: true }); });
beforeEach(() => { network = 0; writeSettings({ version: 1 }); });

const replacement = { provider: "openrouter", id: "z-ai/glm-5.3-flash" };
/** A session taught through a sign-in that no longer exists. */
function oldSession(provider: string) {
	const chat = stores.chatStore.createChat("Made-up old session");
	stores.chatStore.saveSettings(chat.id, { model: { provider, id: "made-up-model" } });
	stores.chatStore.saveMessages(chat.id, [
		{ id: "u1", role: "user", content: "Teach me the made-up topic", timestamp: 1 },
		{ id: "a1", role: "assistant", provider, api: "openai-responses", model: "made-up-model", content: [{ type: "text", text: "A made-up explanation" }], stopReason: "stop", timestamp: 2, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } },
	] as never);
	return chat.id;
}
const request = (command?: unknown) => new Request("http://localhost:3000/api/subscriptions", {
	method: command ? "POST" : "GET",
	headers: { host: "localhost:3000", origin: "http://localhost:3000", "sec-fetch-site": "same-origin", "x-learnharness-subscriptions": "1", "content-type": "application/json" },
	...(command ? { body: JSON.stringify(command) } : {}),
});

for (const { logicalId, label } of RETIRED_SUBSCRIPTIONS) describe(`${label}: sessions and settings from before the sign-in was removed`, () => {
	it("an old session opens with its lesson intact", async () => {
		const id = oldSession(logicalId);
		const response = await openChat(new Request(`http://localhost/api/chats/${id}`), { params: Promise.resolve({ id }) });
		assert.equal(response.status, 200);
		const text = await response.text();
		assert.match(text, /Teach me the made-up topic/);
		assert.match(text, /A made-up explanation/);
	});

	it("sending in it is refused by name, changes nothing, and asks for another model", async () => {
		const id = oldSession(logicalId);
		const before = stores.chatStore.getChat(id)!.messages;
		const response = await handleChatInput(id, { type: "text", text: "Carry on" } as never);
		assert.equal(response.status, 503);
		const body = await response.text();
		assert.equal(JSON.parse(body).error, `${label} sign-in has been removed from the app — pick another model`);
		assert(parseProviderKeyRefusal(body), "the page restores the draft and opens the model picker");
		assert.deepEqual(stores.chatStore.getChat(id)!.messages, before);
		assert.equal(network, 0);
	});

	it("results waiting for that session stay queued until another model is picked", () => {
		const id = oldSession(logicalId);
		assert.equal(automaticFollowUpAllowed(id), false);
		stores.chatStore.saveSettings(id, { model: replacement });
		assert.equal(automaticFollowUpAllowed(id), true);
	});

	it("a similarly named API key is never used in its place", () => {
		assert(saveKey("XAI_API_KEY", "xai-made-up-key-that-is-long-enough").ok);
		try {
			assert.equal(providerKeyPresent("xai"), true, "the xAI API key row still works");
			assert.equal(providerKeyPresent(logicalId), false);
			assert.throws(() => piEngineForSpec({ provider: logicalId, id: "made-up-model" }), ProviderKeyMissingError);
		} finally { deleteKey("XAI_API_KEY"); }
	});

	it("a helper job set to it ends with the reason instead of waiting for ever", { timeout: 5000 }, async () => {
		const id = oldSession(logicalId);
		const job = stores.jobStore.createJob({ kind: "research", chatId: id, toolCallId: "made-up-call" });
		const delivered: unknown[] = [];
		const runner = createJobRunner({ chatStore: stores.chatStore, jobStore: stores.jobStore, deliver: async (steer: unknown) => { delivered.push(steer); }, engineFor: () => piEngineForSpec({ provider: logicalId, id: "made-up-model" }) } as never);
		await runner.runJob(job.id, { query: "made-up question" } as never);
		const ended = stores.jobStore.getJob(job.id)!;
		assert.equal(ended.status, "error");
		assert.equal(ended.error, `${label} sign-in has been removed from the app — pick another model`);
		assert(isProviderKeyRefusal(ended.error), "shown in the quiet needs-setup tone, not as a crash");
		assert.equal(delivered.length, 1, "the teacher is told");
		assert.equal(toBlobs({ jobs: [ended], extractions: [] } as never)[0]!.activity, "needs another model");
	});

	it("the library says why image descriptions can't run, without sending anyone to a missing sign-in", () => {
		writeSettings({ version: 1, models: { vision: { model: { provider: logicalId, id: "made-up-model" } } } });
		assert.deepEqual(library.listing().vision, { available: false, reason: `${label} sign-in has been removed from the app — pick another model in Settings → Agent.` });
	});

	it("saved model choices are kept, can be replaced one by one, and are never offered again", async () => {
		const pin = { model: { provider: logicalId, id: "made-up-model" } };
		writeSettings({ version: 1, models: { strong: pin, cheap: pin, vision: pin } });
		const catalog = modelCatalog();
		assert(!catalog.models.some((m) => m.provider === logicalId));
		assert(!catalog.providers.some((p) => p.id === logicalId));
		assert(selectedModelUnavailable(catalog, `${logicalId}:made-up-model`), "a new session opens the model picker");
		const put = (body: unknown) => saveSection(new Request("http://localhost/api/settings/models", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ section: "models" }) });
		assert.equal((await put({ strong: { model: replacement }, cheap: pin, vision: pin })).status, 200);
		assert.deepEqual(readSettings()!.models, { strong: { model: replacement }, cheap: pin, vision: pin });
		assert.equal((await put({ strong: pin, cheap: pin, vision: pin })).status, 400, "a replaced choice cannot come back");
	});
});

describe("the sign-in controls", () => {
	it("Settings offers ChatGPT and nothing else", () => {
		for (const html of [renderToStaticMarkup(<SubscriptionConnections />), renderToStaticMarkup(<SubscriptionConnections setup />)]) {
			assert.match(html, /data-testid="chatgpt-connection"/);
			assert.doesNotMatch(html, /Copilot|Grok/);
		}
	});

	it("the server reports ChatGPT only, refuses the old names, and leaves old sign-in files alone", async () => {
		const status = await (await subscriptions(request())).json();
		assert.deepEqual(Object.keys(status), ["chatgpt"]);
		assert.equal(status.chatgpt.available, true);
		for (const providerId of ["github-copilot", "xai", "github-copilot-subscription", "xai-subscription"]) for (const op of ["login", "disconnect", "consent"]) {
			assert.equal((await controlSubscriptions(request({ providerId, op }))).status, 400);
		}
		assert.equal((await controlSubscriptions(request({ providerId: "chatgpt", op: "consent", enabled: true }))).status, 200);
		for (const file of leftovers) assert.equal(fs.readFileSync(file, "utf8"), leftover);
	});
});

describe("the Claude route", () => {
	it("still resolves its own models, with no sign-in connected", () => {
		for (const id of ["sonnet", "haiku", "opus"]) {
			const engine = piEngineForSpec({ provider: "claude-code", id });
			assert.equal(engine.model.provider, "claude-code");
			assert.equal(engine.model.id, id);
		}
	});
	it("still resolves with an Anthropic API key", () => {
		assert(saveKey("ANTHROPIC_API_KEY", "sk-ant-made-up-key-that-is-long-enough").ok);
		try {
			assert.equal(providerKeyPresent("anthropic"), true);
			const offered = modelCatalog().models.find((m) => m.provider === "anthropic");
			assert(offered);
			assert.equal(piEngineForSpec({ provider: "anthropic", id: offered.id }).model.provider, "anthropic");
		} finally { deleteKey("ANTHROPIC_API_KEY"); }
	});
});
