/**
 * Research briefs and Expert AI answers are for the TEACHER only.
 *
 * Pinned here (all scripted: fake agents, a faux model, no network, no live
 * UpToDate, a throwaway data folder):
 * - the learner's view never carries a research / Expert AI result — not the
 *   card, the brief, the failure note, nor the raw answer — while the saved
 *   chat keeps the marker so the teacher still gets it;
 * - figure results (and PDF readings, learner highlights) still show at once;
 * - a result that arrives while the teacher is idle starts no reply, waits,
 *   and reaches the learner's next turn exactly once (also after a restart);
 * - a result that arrives during a running reply is steered into that reply
 *   exactly once, as before;
 * - the hand-over text says what the teacher must do with it.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage } from "@earendil-works/pi-ai";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lh-teacher-only-"));
process.env.LH_DATA_DIR = path.join(directory, "data");
process.env.LH_AUTH_FILE = path.join(directory, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";

const { stores } = await import("../src/server/stores.ts");
const { beginTurn, endTurn } = await import("../src/server/turn-liveness.ts");
const { deliverJobResult, discardChatDeliveries, noteSteersDurable, registerLiveAgent, setTurnRunner, settleSteers, unregisterLiveAgent } =
	await import("../src/server/jobs.ts");
const { handleChatInput } = await import("../src/server/chat-handler.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { buildSubagentSteer, buildAnswerBrief, isTeacherOnlyJob } = await import("../src/core/contracts.ts");
const { newUserMessage, toLlmMessages } = await import("../src/core/native-messages.ts");
const { projectView } = await import("../src/core/view.ts");
import type { FigureResult, JobKind, ResearchResult, SteerMessage } from "../src/core/contracts.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import type { SteerInput } from "../src/core/input-events.ts";

const chats: string[] = [];
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
async function until(predicate: () => boolean, ms = 8000): Promise<void> {
	const end = Date.now() + ms;
	while (!predicate()) {
		assert(Date.now() < end, "fixture condition timed out");
		await delay(10);
	}
}
/** Longer than the pump's grace (750 ms) + poll: a wake would have fired by now. */
const QUIET_MS = 1800;

const BRIEF = "Synthetic brief: ESVS-style revascularisation timing, invented for this fixture.";
const research: ResearchResult = { brief: BRIEF, sources: [{ title: "Synthetic guideline", url: "https://example.invalid/g" }] };
const figure: FigureResult = {
	concept: "synthetic figure", outcome: "link", caption: "Synthetic caption", keyFeature: "none", links: [], brief: "Figure brief for the teacher.",
};

function chat(messages: LhMessage[] = [newUserMessage("teach me")]) {
	const value = stores.chatStore.createChat("Teacher-only fixture");
	chats.push(value.id);
	stores.chatStore.saveMessages(value.id, messages);
	return value;
}
/** A finished job whose result waits for the session (delivery pending). */
function pending(chatId: string, kind: JobKind, toolCallId: string, result: unknown = research) {
	const created = stores.jobStore.createJob({ kind, chatId, toolCallId });
	const job = stores.jobStore.updateJob(created.id, {
		status: "done", result, activity: "finished", delivery: { kind: "result", status: "pending" },
	})!;
	return { job, steer: buildSubagentSteer(job, result as never) };
}
function agent() {
	const handed: SteerMessage[] = [];
	return { handed, value: { steer: (marker: SteerMessage) => handed.push(marker) } as unknown as Parameters<typeof registerLiveAgent>[1] };
}
function persist(chatId: string, messages: readonly LhMessage[]): void {
	stores.chatStore.saveMessages(chatId, [...stores.chatStore.getChat(chatId)!.messages, ...messages]);
	noteSteersDurable(chatId, messages);
}
function teacherSays(text: string, id = "teacher_1"): LhMessage {
	return {
		id, role: "assistant", content: [{ type: "text", text }], api: "openai-completions", provider: "faux", model: "faux",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: "stop", timestamp: 2,
	} as unknown as LhMessage;
}
const viewText = (messages: readonly LhMessage[]) => JSON.stringify(projectView(messages as LhMessage[]));

afterEach(() => {
	for (const id of chats.splice(0)) {
		unregisterLiveAgent(id); endTurn(id); discardChatDeliveries(id);
		stores.jobStore.deleteJobsForChat(id); stores.chatStore.deleteChat(id);
	}
	setTurnRunner(async () => 500);
});
after(() => fs.rmSync(directory, { recursive: true, force: true }));

describe("the learner's view", () => {
	for (const [label, toolCallId] of [["a web research result", "call_research_1"], ["an Expert AI answer", "verify_item_1"]] as const) {
		it(`never shows ${label}, but the saved chat keeps it for the teacher`, () => {
			const { steer } = pending(chat().id, "research", toolCallId);
			const saved = [newUserMessage("teach me"), steer, teacherSays("Here is the next step.")];
			const shown = viewText(saved);
			assert.ok(!shown.includes(BRIEF), "the brief text is not in the view");
			assert.ok(!shown.includes("data-subagent-artifact"), "no result card part");
			assert.ok(!projectView(saved).some((m) => m.id === steer.id), "no message for the marker");
			assert.ok(shown.includes("Here is the next step."), "the teacher's own lesson message still shows");
			assert.ok(saved.some((m) => m.id === steer.id), "the marker is still in the record");
			assert.ok(JSON.stringify(toLlmMessages(saved as never)).includes(BRIEF), "and the model still reads the brief");
		});
	}

	it("never shows a failed research result either", () => {
		const failed: ResearchResult = { brief: "Research failed: synthetic outage.", sources: [] };
		const { steer } = pending(chat().id, "research", "call_failed", failed);
		const shown = viewText([newUserMessage("teach me"), steer]);
		assert.ok(!shown.includes("synthetic outage") && !shown.includes("data-subagent-artifact"));
	});

	it("still shows a figure result at once", () => {
		const { steer } = pending(chat().id, "figure", "call_figure", figure);
		const view = projectView([newUserMessage("teach me"), steer] as LhMessage[]);
		const card = view.find((m) => m.id === steer.id);
		assert.ok(card, "the figure steer is in the view");
		const part = card!.parts.find((p) => p.type === "data-subagent-artifact") as { data: { kind: string } } | undefined;
		assert.equal(part?.data.kind, "figure");
	});

	it("still shows a PDF reading and a learner's own highlight", () => {
		const pdf = pending(chat().id, "pdf", "call_pdf", { path: "a.pdf", question: "q", brief: "PDF brief", pagesRead: [1], pagesConsulted: [1] });
		const highlight = pending(chat().id, "research", "highlight_h1");
		const view = projectView([newUserMessage("teach me"), pdf.steer, highlight.steer] as LhMessage[]);
		assert.ok(view.some((m) => m.id === pdf.steer.id));
		assert.ok(view.some((m) => m.id === highlight.steer.id));
	});

	it("isTeacherOnlyJob: research and Expert AI only", () => {
		assert.equal(isTeacherOnlyJob("research", "call_1"), true);
		assert.equal(isTeacherOnlyJob("research", "verify_1"), true);
		for (const kind of ["figure", "pdf", "demo", "visual"] as const) assert.equal(isTeacherOnlyJob(kind, "call_1"), false);
		assert.equal(isTeacherOnlyJob("research", "highlight_1"), false);
	});
});

describe("what the teacher is told", () => {
	it("a research or Expert AI result is for the teacher, used now only if it changes the step, else kept and cited later", () => {
		const { steer } = pending(chat().id, "research", "call_text");
		const text = steer.content;
		assert.match(text, /for you, not the learner/i);
		assert.match(text, /only if it changes the step you are teaching right now/i);
		assert.match(text, /present them when the lesson reaches the step they belong to, citing the sources then/i);
		assert.ok(text.endsWith(BRIEF), "the brief follows the instruction");
		assert.ok(!/weave it into the lesson/i.test(text), "the old instruction is gone");
	});

	it("the Expert AI brief no longer demands a correction in the very next reply", () => {
		const brief = buildAnswerBrief({ prompt: "Q?", provisionalClaim: "claim" }, { text: "A.", references: [], receivedAt: "2026-11-01T00:00:00.000Z" }, [], false);
		assert.ok(!/in this reply/i.test(brief));
		assert.match(brief, /UpToDate Expert AI, 2026-11-01/);
	});

	it("figure and learner-highlight hand-overs are unchanged", () => {
		assert.equal(pending(chat().id, "figure", "call_f", figure).steer.content, "Figure brief for the teacher.");
		assert.match(pending(chat().id, "research", "highlight_h2").steer.content, /^Research complete — the researcher's full brief follows\. Weave it into the lesson/);
	});
});

describe("delivery", () => {
	for (const [label, toolCallId] of [["a research result", "call_research_2"], ["an Expert AI answer", "verify_item_2"]] as const) {
		it(`${label} arriving while the teacher is idle starts no reply and reaches the next turn exactly once`, async () => {
			const owner = chat();
			const { job, steer } = pending(owner.id, "research", toolCallId);
			let wakes = 0;
			setTurnRunner(async () => { wakes++; return 200; });

			const delivery = deliverJobResult(steer);
			await delay(QUIET_MS);
			assert.equal(wakes, 0, "no reply was started");
			assert.equal(stores.jobStore.getJob(job.id)!.delivery?.status, "pending", "the result is held, not lost");

			// The learner's next message: a new run takes it at its start.
			const next = agent();
			assert(beginTurn(owner.id));
			registerLiveAgent(owner.id, next.value);
			assert.deepEqual(next.handed.map((m) => m.id), [steer.id], "handed to the next turn once");
			registerLiveAgent(owner.id, next.value);
			assert.equal(next.handed.length, 1, "the same run is never handed it twice");
			persist(owner.id, [newUserMessage("my reply"), ...next.handed]);
			unregisterLiveAgent(owner.id);
			settleSteers(owner.id, next.handed);
			endTurn(owner.id);
			await delivery;
			assert.equal(stores.jobStore.getJob(job.id)!.delivery?.status, "delivered");

			// Later turns and idle time never bring it back.
			const later = agent();
			assert(beginTurn(owner.id));
			registerLiveAgent(owner.id, later.value);
			assert.equal(later.handed.length, 0, "not delivered a second time");
			unregisterLiveAgent(owner.id);
			endTurn(owner.id);
			await delay(QUIET_MS);
			assert.equal(wakes, 0, "still no reply of its own");
			assert.equal(stores.chatStore.getChat(owner.id)!.messages.filter((m) => m.id === steer.id).length, 1);
		});
	}

	it("a held result survives a restart: it is restored from the job record and rides the next turn once", async () => {
		const owner = chat();
		const { job, steer } = pending(owner.id, "research", "verify_item_3"); // never queued in memory
		let wakes = 0;
		setTurnRunner(async () => { wakes++; return 200; });
		const next = agent();
		assert(beginTurn(owner.id));
		registerLiveAgent(owner.id, next.value);
		assert.deepEqual(next.handed.map((m) => m.id), [steer.id]);
		persist(owner.id, [newUserMessage("hi"), ...next.handed]);
		unregisterLiveAgent(owner.id);
		settleSteers(owner.id, next.handed);
		endTurn(owner.id);
		await delay(100);
		assert.equal(stores.jobStore.getJob(job.id)!.delivery?.status, "delivered");
		assert.equal(wakes, 0);
	});

	it("a result arriving during a running reply is steered into that reply exactly once", async () => {
		const owner = chat();
		const { job, steer } = pending(owner.id, "research", "call_research_3");
		let wakes = 0;
		setTurnRunner(async () => { wakes++; return 200; });
		const live = agent();
		assert(beginTurn(owner.id));
		registerLiveAgent(owner.id, live.value);

		const delivery = deliverJobResult(steer);
		await until(() => live.handed.length === 1);
		await delay(QUIET_MS);
		assert.equal(live.handed.length, 1, "handed once, however long the run lasts");
		assert.equal(wakes, 0, "no extra reply");

		persist(owner.id, [teacherSays("Step done."), ...live.handed]);
		unregisterLiveAgent(owner.id);
		settleSteers(owner.id, live.handed);
		endTurn(owner.id);
		await delivery;
		assert.equal(stores.jobStore.getJob(job.id)!.delivery?.status, "delivered");
		await delay(QUIET_MS);
		assert.equal(wakes, 0);
		assert.equal(stores.chatStore.getChat(owner.id)!.messages.filter((m) => m.id === steer.id).length, 1);
	});

	it("a held result a run never took (the run ended first) keeps waiting for the next turn, with no reply of its own", async () => {
		const owner = chat();
		const { job, steer } = pending(owner.id, "research", "call_research_4");
		let wakes = 0;
		setTurnRunner(async () => { wakes++; return 200; });
		const live = agent();
		assert(beginTurn(owner.id));
		registerLiveAgent(owner.id, live.value);
		void deliverJobResult(steer);
		await until(() => live.handed.length === 1);
		// The run ends (a quiz stopper, say) without injecting it.
		unregisterLiveAgent(owner.id);
		settleSteers(owner.id, [teacherSays("A question for you.")]);
		endTurn(owner.id);
		await delay(QUIET_MS);
		assert.equal(wakes, 0);
		assert.equal(stores.jobStore.getJob(job.id)!.delivery?.status, "pending");
		const next = agent();
		assert(beginTurn(owner.id));
		registerLiveAgent(owner.id, next.value);
		assert.deepEqual(next.handed.map((m) => m.id), [steer.id]);
		persist(owner.id, next.handed);
		unregisterLiveAgent(owner.id);
		settleSteers(owner.id, next.handed);
		endTurn(owner.id);
	});

	it("a figure result still wakes the teacher at once", async () => {
		const owner = chat();
		const { steer } = pending(owner.id, "figure", "call_figure_2", figure);
		const fired: SteerMessage[][] = [];
		setTurnRunner(async (id, input) => {
			fired.push((input as SteerInput).steers as SteerMessage[]);
			persist(id, (input as SteerInput).steers as LhMessage[]);
			return 200;
		});
		await deliverJobResult(steer);
		assert.equal(fired.length, 1, "one wake");
		assert.deepEqual(fired[0]!.map((m) => m.id), [steer.id]);
	});

	it("a held result rides along when another delivery wakes the teacher anyway — still once", async () => {
		const owner = chat();
		const held = pending(owner.id, "research", "verify_item_4");
		const shown = pending(owner.id, "figure", "call_figure_3", figure);
		const fired: SteerMessage[][] = [];
		setTurnRunner(async (id, input) => {
			fired.push((input as SteerInput).steers as SteerMessage[]);
			persist(id, (input as SteerInput).steers as LhMessage[]);
			return 200;
		});
		void deliverJobResult(held.steer);
		await deliverJobResult(shown.steer);
		assert.equal(fired.length, 1);
		assert.deepEqual(fired[0]!.map((m) => m.id).sort(), [held.steer.id, shown.steer.id].sort());
		await delay(100);
		assert.equal(stores.jobStore.getJob(held.job.id)!.delivery?.status, "delivered");
	});

	it("through the real turn handler: the next learner message carries the held brief to the model once", async () => {
		const owner = chat([newUserMessage("teach me")]);
		stores.chatStore.saveSettings(owner.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
		const { job, steer } = pending(owner.id, "research", "verify_item_5");
		let wakes = 0;
		setTurnRunner(async () => { wakes++; return 200; });
		const delivery = deliverJobResult(steer);
		await delay(QUIET_MS);
		assert.equal(wakes, 0);

		let modelCopies = -1;
		const core = createFauxCore({ tokenSize: { min: 64, max: 64 } });
		core.setResponses([(context) => {
			modelCopies = JSON.stringify(context.messages).split(BRIEF).length - 1;
			return fauxAssistantMessage("Next step of the lesson.");
		}]);
		const res = await handleChatInput(owner.id, { type: "text", text: "ready for the next step" }, (opts) =>
			createTeacherAgent(undefined, { engine: { model: core.getModel(), streamFn: core.streamSimple }, tools: {}, messages: opts.messages }),
		);
		assert.equal(res.status, 200);
		const handle = runningTurn(owner.id);
		if (handle) await new Response(handle.subscribe()).text();
		await delivery;

		assert.equal(modelCopies, 1, "the model read the brief once, on the learner's next turn");
		const saved = stores.chatStore.getChat(owner.id)!.messages;
		assert.equal(saved.filter((m) => m.id === steer.id).length, 1, "saved once");
		assert.equal(stores.jobStore.getJob(job.id)!.delivery?.status, "delivered");
		assert.ok(!viewText(saved).includes(BRIEF), "and the learner still sees none of it");
		assert.equal(wakes, 0);
	});
});
