/**
 * Interactive demos were removed from the app. Sessions, jobs and settings
 * saved before that must keep opening. All records here are made up; the
 * golden fixture session (tests/fixtures/golden-data) holds one more.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React; // tsx classic-JSX shim (see render-cards.test.tsx)

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { renderToStaticMarkup } from "react-dom/server";

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-retired-demos-"));
process.env.LH_DATA_DIR = DATA;
process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";
after(() => fs.rmSync(DATA, { recursive: true, force: true }));

const { artifactRenderers } = await import("../components/artifacts/index.ts");
const { SubagentSteerCard } = await import("../components/artifacts/steer-card.tsx");
const { JobsContext } = await import("../components/jobs-context.ts");
const { createJobRunner } = await import("../src/agent/subagents/runner.ts");
const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { createTeacherTools } = await import("../src/agent/tools.ts");
const { buildAbortSteer, buildSubagentSteer } = await import("../src/core/contracts.ts");
const { sanitizeUserSettings } = await import("../src/core/settings.ts");
const { projectView } = await import("../src/core/view.ts");
const { handleChatRequest } = await import("../src/server/chat-handler.ts");
const { parseAgentSettingsBody } = await import("../src/server/settings-body.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");

const RESULT = {
	title: "Made-up slider",
	html: "<!doctype html><html><body><script>window.marker=1</script></body></html>",
	tested: true as const,
	notes: "Move the slider.",
};

/** What a session looked like after the teacher used a demo. The marker text
 *  is the wording the app saved at the time. */
function oldMessages(): never[] {
	return [
		{ id: "u1", role: "user", content: "show me", timestamp: 1 },
		{
			id: "a1", role: "assistant", api: "openai-completions", provider: "openrouter", model: "test", stopReason: "toolUse", timestamp: 2,
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			content: [
				{ type: "text", text: "I'm having a demo built." },
				{ type: "toolCall", id: "call-old", name: "demo", arguments: { title: RESULT.title, brief: "one slider" } },
			],
		},
		{ id: "r1", role: "toolResult", toolCallId: "call-old", toolName: "demo", content: [{ type: "text", text: "Dispatched (job job_old)." }], details: "Dispatched (job job_old).", isError: false, timestamp: 3 },
		{
			id: "steer_job_old", role: "custom", customType: "subagent-steer", display: true, timestamp: 4,
			content: `The demo "${RESULT.title}" is built, headlessly tested, and rendered in the lesson.`,
			details: { jobId: "job_old", kind: "demo", toolCallId: "call-old", result: RESULT, ui: { inverted: true } },
		},
	] as never[];
}

/** An old demo job as it sits on disk (nothing in the app can create one now). */
function oldJob(chatId: string, patch: Record<string, unknown>): string {
	const id = `job_old_${Math.random().toString(36).slice(2, 8)}`;
	const now = new Date().toISOString();
	fs.mkdirSync(path.join(DATA, "jobs"), { recursive: true });
	fs.writeFileSync(path.join(DATA, "jobs", `${id}.json`), JSON.stringify({ id, kind: "demo", chatId, toolCallId: "call-old", status: "running", activity: "building demo", createdAt: now, updatedAt: now, ...patch }));
	return id;
}

describe("an old session with an interactive demo", () => {
	it("opens: a quiet line for the request and a plain note for the demo, which is never run", () => {
		const chat = chatStore.createChat("Old demo session");
		chatStore.saveMessages(chat.id, oldMessages());
		const view = projectView(chatStore.getChat(chat.id)!.messages);

		const call = view.flatMap((m) => m.parts).find((p) => p.type === "tool-demo");
		assert.ok(call, "the request is still in the transcript");
		const Card = artifactRenderers.demo!;
		// No job in the feed: the old dispatch card would have spun on "Dispatched…" for ever.
		const line = renderToStaticMarkup(<JobsContext.Provider value={[]}><Card part={call as never} /></JobsContext.Provider>);
		assert.match(line, /Interactive demo/);
		assert.match(line, /no longer available/, "a demo that never arrived must explain itself");
		assert.match(line, /Made-up slider/);
		assert.doesNotMatch(line, /Dispatched/);

		const delivered = view.find((m) => m.id === "steer_job_old");
		const note = renderToStaticMarkup(<SubagentSteerCard message={delivered as never} />);
		assert.match(note, /Made-up slider/);
		assert.match(note, /have been removed from the app/);
		assert.match(note, /retired-demo-save/, "the saved page can still be kept");
		assert.doesNotMatch(note, /<iframe|window\.marker/, "the demo's code is not in the page");
	});

	it("shows the same note for a demo that failed or whose record is damaged", () => {
		for (const result of [{ title: "T", html: "", tested: true, notes: "FAILED: x" }, {}, null]) {
			const [view] = projectView([{ id: "s", role: "custom", customType: "subagent-steer", content: "x", display: true, timestamp: 1, details: { jobId: "j", kind: "demo", toolCallId: "c", result } }] as never);
			const html = renderToStaticMarkup(<SubagentSteerCard message={view as never} />);
			assert.match(html, /have been removed from the app/);
			assert.doesNotMatch(html, /retired-demo-save/, "nothing to save");
		}
	});

	it("can be continued: the next turn runs with the old demo call in its history", async () => {
		const chat = chatStore.createChat("Old demo session, continued");
		chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
		chatStore.saveMessages(chat.id, oldMessages());
		const faux = createFauxCore({});
		faux.setResponses([fauxAssistantMessage("Carrying on in words.")]);
		const response = await handleChatRequest(
			new Request("http://test/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId: chat.id, input: { type: "text", text: "go on" } }) }),
			(opts) => createTeacherAgent(undefined, {
				engine: { model: faux.getModel(), streamFn: faux.streamSimple },
				messages: opts.messages,
				tools: createTeacherTools({ chatId: chat.id, chatStore, jobStore, spawn: () => {} }),
			}),
		);
		assert.equal(response.status, 200, await response.clone().text());
		const running = runningTurn(chat.id);
		if (running) await new Response(running.subscribe()).text();
		assert.match(JSON.stringify(chatStore.getChat(chat.id)!.messages.at(-1)), /Carrying on in words/);
	});
});

describe("old demo jobs", () => {
	it("one still running at the update ends with a reason; it is not re-run and does not wake the teacher", async () => {
		const chat = chatStore.createChat("Old demo job");
		const id = oldJob(chat.id, {});
		let steers = 0;
		await createJobRunner({ chatStore, jobStore, deliver: async () => { steers++; } }).runJob(id);
		const job = jobStore.getJob(id)!;
		assert.equal(job.status, "error");
		assert.equal(job.error, "interactive demos have been removed");
		assert.equal(steers, 0);
	});

	it("one finished but never delivered tells the teacher there is no demo", () => {
		const job = { id: "job_p", kind: "demo" as const, toolCallId: "c" };
		for (const steer of [buildSubagentSteer(job, RESULT), buildSubagentSteer(job, { ...RESULT, html: "" }), buildAbortSteer(job)]) {
			assert.match(steer.content, /have been removed from the app/);
			assert.doesNotMatch(steer.content, /rendered in the lesson|re-call|re-dispatch/);
		}
	});
});

describe("old settings that mention demos", () => {
	it("a saved demo switch and demo-builder model are dropped, so the settings screen can save again", () => {
		const read = sanitizeUserSettings({
			version: 1,
			agent: { tools: { demo: false, pdf: false }, models: { demoBuilder: { thinkingLevel: "low" }, researcher: { thinkingLevel: "low" } } },
		})!;
		assert.deepEqual(read.agent, { tools: { pdf: false }, models: { researcher: { thinkingLevel: "low" } } });
		assert.equal(parseAgentSettingsBody(read.agent).ok, true, "what the screen reads is what the server accepts");
		assert.equal(sanitizeUserSettings({ version: 1, agent: { tools: { demo: true } } })!.agent?.tools, undefined);
	});

	it("the teacher has no demo tool", () => {
		const chat = chatStore.createChat("Teacher tools");
		assert.equal("demo" in createTeacherTools({ chatId: chat.id, chatStore, jobStore, spawn: () => {} }), false);
	});
});
