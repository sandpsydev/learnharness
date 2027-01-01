/**
 * The app's side of unattended Expert AI: expiry of old questions, questions set aside,
 * what the learner is told in plain words, and the presses the extension picks up. Isolated
 * data folder; no network; the extension itself is never involved (see extension-unattended).
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-unattended-"));
process.env.LH_DATA_DIR = dataDir;
delete process.env.LH_EXTENSION_ORIGIN;
delete process.env.LH_VERIFY_TOKEN;

const { stores, createStampedChat } = await import("../src/server/index.ts");
const server = await import("../src/server/index.ts");
const api = await import("../src/server/verify-api.ts");
const queueRoute = await import("../app/api/verify/queue/route.ts");
const controlRoute = await import("../app/api/verify/control/route.ts");
const { describeExpertAi, EXPERT_AI_STOP_ACTIONS, EXPERT_QUESTION_MAX_AGE_DAYS } = await import("../src/core/contracts.ts");

const TOKEN = "t".repeat(64);
const PORT = 47615;
const EXT = `chrome-extension://${"a".repeat(32)}`;
const DAY = 86_400_000;
const NOW = new Date("2027-01-02T08:00:00.000Z");

after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
beforeEach(() => {
	fs.rmSync(path.join(dataDir, "verify"), { recursive: true, force: true });
	delete (globalThis as { __lhVerifyLastSeen?: string }).__lhVerifyLastSeen;
});

const request = (over: { method?: string; path: string; body?: unknown; headers?: Record<string, string> }) =>
	api.handleVerifyRequest(
		{
			method: over.method ?? "GET",
			path: over.path,
			headers: { host: `127.0.0.1:${PORT}`, origin: EXT, authorization: `Bearer ${TOKEN}`, "content-type": "application/json", ...over.headers },
			...(over.body !== undefined ? { body: JSON.stringify(over.body) } : {}),
		},
		{ port: PORT, token: TOKEN, now: () => NOW },
	);
const json = (r: { body: string }) => JSON.parse(r.body) as Record<string, any>;

/** Queue questions that were created `ageDays` ago. */
function addQuestions(chatTitle: string, prompts: string[], ageDays = 0) {
	const chat = createStampedChat(chatTitle);
	const items = stores.verifyStore.addItems(chat.id, prompts.map((prompt) => ({ prompt })));
	const createdAt = new Date(NOW.getTime() - ageDays * DAY).toISOString();
	const file = path.join(dataDir, "verify", "items.json");
	const all = JSON.parse(fs.readFileSync(file, "utf-8")) as Array<{ id: string; createdAt: string }>;
	for (const item of items) all.find((i) => i.id === item.id)!.createdAt = createdAt;
	fs.writeFileSync(file, JSON.stringify(all));
	return items;
}
const byId = (id: string) => stores.verifyStore.getItem(id)!;

describe("old questions expire and are kept", () => {
	it("a question older than the limit is expired, listed, and never offered to the extension", async () => {
		const [old] = addQuestions("Old lesson", ["Q old"], EXPERT_QUESTION_MAX_AGE_DAYS + 1);
		const [fresh] = addQuestions("Recent lesson", ["Q fresh"], 1);
		const queue = json(await request({ path: "/v1/queue" })).items as Array<{ id: string }>;
		assert.deepEqual(queue.map((q) => q.id), [fresh!.id]);
		assert.equal(byId(old!.id).status, "expired");
		assert.ok(byId(old!.id).expiredAt);
		assert.equal(byId(old!.id).prompt, "Q old", "nothing is deleted");
		assert.deepEqual(server.notAskedSnapshot().expired.map((e) => e.id), [old!.id]);
		assert.match(server.notAskedSnapshot().expired[0]!.note, /not asked/);
	});

	it("a backlog of weeks-old questions does not fire: none of them reach the extension", async () => {
		addQuestions("Back in November", Array.from({ length: 24 }, (_, i) => `Q ${i}`), 33);
		assert.deepEqual(json(await request({ path: "/v1/queue" })).items, []);
		assert.equal(server.notAskedSnapshot().expired.length, 24);
	});

	it("the age limit is seven days, and a question just inside it still goes out", () => {
		assert.equal(EXPERT_QUESTION_MAX_AGE_DAYS, 7);
		addQuestions("Lesson", ["Q edge"], 6.9);
		assert.equal(server.queueSnapshot(NOW).length, 1);
	});

	it("a question that was sent long ago and never answered is set aside, and a late answer is still taken", async () => {
		const [stale, recent] = addQuestions("Lesson", ["Q sent long ago", "Q sent today"], 1);
		stores.verifyStore.updateItem(stale!.id, { status: "asked", askedAt: new Date(NOW.getTime() - 41 * DAY).toISOString() });
		stores.verifyStore.updateItem(recent!.id, { status: "asked", askedAt: new Date(NOW.getTime() - 3_600_000).toISOString() });
		assert.deepEqual(server.queueSnapshot(NOW).map((q) => q.id), [recent!.id]);
		assert.equal(byId(stale!.id).status, "aside");
		assert.equal(byId(stale!.id).asideKind, "no-answer");
		assert.match(server.notAskedSnapshot().aside[0]!.note, /Sent on 2026-11-22\. It was sent but no finished answer was seen in time/);
		assert.equal(server.expertAiStatus(NOW, 60_000).asked, 1, "so the screen no longer says an answer is on its way for it");
		const late = await request({ method: "POST", path: `/v1/queue/${stale!.id}/answer`, body: { text: "A late answer.", references: [] } });
		assert.equal(late.status, 200);
		assert.equal(byId(stale!.id).status, "answered");
	});

	it("the teacher can queue the same question again once the old one expired", () => {
		const [old] = addQuestions("Lesson", ["Q same"], 9);
		server.queueSnapshot(NOW);
		const [again] = stores.verifyStore.addItems(old!.chatId, [{ prompt: "Q same" }]);
		assert.notEqual(again!.id, old!.id);
		assert.equal(again!.status, "queued");
	});
});

describe("a question the extension sets aside", () => {
	it("leaves the queue at once, with its reason in plain words, and is never deleted", async () => {
		const [a, b] = addQuestions("Lesson", ["Q a", "Q b"]);
		const res = await request({ method: "POST", path: `/v1/queue/${a!.id}/aside`, body: { kind: "uncertain", reason: "The tab did not confirm it." } });
		assert.equal(res.status, 200);
		assert.equal(byId(a!.id).status, "aside");
		assert.deepEqual((json(await request({ path: "/v1/queue" })).items as Array<{ id: string }>).map((q) => q.id), [b!.id]);
		const [row] = server.notAskedSnapshot().aside;
		assert.match(row!.note, /The tab did not confirm it\..*Could not confirm it was sent/);
	});

	it("needs a known kind and the pairing token, and cannot undo an answer or a skip", async () => {
		const [a] = addQuestions("Lesson", ["Q a"]);
		assert.equal((await request({ method: "POST", path: `/v1/queue/${a!.id}/aside`, body: { kind: "because" } })).status, 400);
		assert.equal((await request({ method: "POST", path: `/v1/queue/${a!.id}/aside`, body: { kind: "failed" }, headers: { authorization: "Bearer wrong" } })).status, 401);
		assert.equal((await request({ method: "POST", path: "/v1/queue/nope/aside", body: { kind: "failed" } })).status, 404);
		stores.verifyStore.updateItem(a!.id, { status: "dismissed" });
		assert.equal((await request({ method: "POST", path: `/v1/queue/${a!.id}/aside`, body: { kind: "failed" } })).status, 200);
		assert.equal(byId(a!.id).status, "dismissed", "a question the learner skipped stays skipped");
		stores.verifyStore.updateItem(a!.id, { status: "answered" });
		assert.equal((await request({ method: "POST", path: `/v1/queue/${a!.id}/aside`, body: { kind: "failed" } })).status, 409);
	});
});

describe("what the extension reports, and what it is told back", () => {
	it("keeps the report across an app restart and says when the extension was last heard", async () => {
		const res = await request({ method: "POST", path: "/v1/status", body: { automatic: true, state: "stopped", kind: "signed-out", reason: "Expert AI is showing its sign-in page.", detail: "The window stayed on a page outside Expert AI.", nextAt: "2027-01-02T09:00:00.000Z", lastAnswerAt: "2026-11-29T17:14:00.000Z", askedToday: 3, dailyCap: 20 } });
		assert.equal(res.status, 200);
		delete (globalThis as { __lhVerifyLastSeen?: string }).__lhVerifyLastSeen; // a restarted app remembers nothing in memory
		addQuestions("Lesson", ["Q a"]);
		const status = server.expertAiStatus(new Date(NOW.getTime() + 60_000), 3600_000);
		assert.equal(status.state, "stopped");
		assert.match(status.headline, /^Stopped: Expert AI is showing its sign-in page/);
		assert.equal(status.action, EXPERT_AI_STOP_ACTIONS["signed-out"]);
		assert.equal(status.detail, "The window stayed on a page outside Expert AI.");
		assert.equal(status.lastAnswerAt, "2026-11-29T17:14:00.000Z");
		assert.equal(status.nextAt, "2027-01-02T09:00:00.000Z");
		assert.equal(status.canResume, true);
		assert.equal(server.extensionLastSeen(), NOW.toISOString());
	});

	it("refuses a report with nonsense in it, and trims what it keeps", async () => {
		assert.equal((await request({ method: "POST", path: "/v1/status", body: { automatic: true, state: "dancing" } })).status, 400);
		assert.equal((await request({ method: "POST", path: "/v1/status", body: { state: "working" } })).status, 400);
		const res = await request({ method: "POST", path: "/v1/status", body: { automatic: true, state: "retrying", reason: "x".repeat(5000), nextAt: "not a date", askedToday: -4 } });
		assert.equal(res.status, 200);
		const saved = JSON.parse(fs.readFileSync(path.join(dataDir, "verify", "extension.json"), "utf-8")).report;
		assert.equal(saved.reason.length, 1000);
		assert.equal(saved.nextAt, undefined);
		assert.equal(saved.askedToday, undefined);
	});

	it("hands back each press until the extension confirms it, and forgets it after", async () => {
		addQuestions("Lesson", ["Q a"]);
		assert.equal(server.applyControl({ action: "resume" }, NOW).ok, true);
		assert.equal(server.applyControl({ action: "resume" }, NOW).ok, true, "pressing twice is one press");
		const first = json(await request({ method: "POST", path: "/v1/status", body: { automatic: true } }));
		assert.equal(first.commands.length, 1);
		assert.equal(first.commands[0].type, "resume");
		const again = json(await request({ method: "POST", path: "/v1/status", body: { automatic: true } }));
		assert.equal(again.commands.length, 1, "not confirmed yet, so it comes again");
		const done = json(await request({ method: "POST", path: "/v1/status", body: { automatic: true, handled: [first.commands[0].id] } }));
		assert.deepEqual(done.commands, []);
	});

	it("drops a press nobody confirmed for a day", async () => {
		server.applyControl({ action: "resume" }, new Date(NOW.getTime() - 2 * DAY));
		const reply = json(await request({ method: "POST", path: "/v1/status", body: { automatic: true } }));
		assert.deepEqual(reply.commands, []);
	});

	it("says a press is waiting for the extension's next check", async () => {
		await request({ method: "POST", path: "/v1/status", body: { automatic: true, state: "stopped", kind: "popup", reason: "a pop-up" } });
		addQuestions("Lesson", ["Q a"]);
		assert.equal(server.expertAiStatus(NOW, 0).resumePending, false);
		server.applyControl({ action: "resume" }, NOW);
		assert.equal(server.expertAiStatus(NOW, 0).resumePending, true);
	});
});

describe("what the learner presses in the app", () => {
	it("Skip dismisses the question and tells the extension, and refuses nonsense", async () => {
		const [a] = addQuestions("Lesson", ["Q a"]);
		assert.equal(server.applyControl({ action: "skip" }).ok, false);
		assert.equal(server.applyControl({ action: "skip", id: "../x" }).ok, false);
		const missing = server.applyControl({ action: "skip", id: "vq_missing" });
		assert.equal(missing.ok === false && missing.code, "not_found");
		assert.equal(server.applyControl({ action: "skip", id: a!.id }, NOW).ok, true);
		assert.equal(byId(a!.id).status, "dismissed");
		const reply = json(await request({ method: "POST", path: "/v1/status", body: { automatic: true } }));
		assert.deepEqual(reply.commands.map((c: { type: string; itemId: string }) => [c.type, c.itemId]), [["skip", a!.id]]);
	});

	it("Skip does not undo an answer", () => {
		const [a] = addQuestions("Lesson", ["Q a"]);
		stores.verifyStore.updateItem(a!.id, { status: "answered" });
		const result = server.applyControl({ action: "skip", id: a!.id });
		assert.equal(result.ok === false && result.code, "conflict");
	});

	it("Clear old questions dismisses the expired ones only, and deletes nothing", () => {
		const old = addQuestions("Old", ["Q old 1", "Q old 2"], 20);
		const [fresh] = addQuestions("New", ["Q new"], 0);
		const result = server.applyControl({ action: "clear-old" }, NOW);
		assert.deepEqual(result.ok && result.value, { cleared: 2 });
		assert.deepEqual(old.map((o) => byId(o.id).status), ["dismissed", "dismissed"]);
		assert.equal(byId(fresh!.id).status, "queued");
		assert.equal(stores.verifyStore.listItems().length, 3, "every question is still in the data folder");
		assert.deepEqual(server.notAskedSnapshot().expired, []);
	});

	it("refuses an unknown action", () => {
		assert.equal(server.applyControl({ action: "delete-everything" }).ok, false);
		assert.equal(server.applyControl(null).ok, false);
	});
});

describe("the words the learner reads", () => {
	const counts = { waiting: 3, asked: 0, aside: 0, expired: 0 };
	const describe1 = (over: Partial<Parameters<typeof describeExpertAi>[0]>) => describeExpertAi({ now: NOW, seenAt: NOW.toISOString(), upMs: 3_600_000, counts, resumePending: false, ...over });

	it("working: says so and has nothing to press", () => {
		const s = describe1({ report: { automatic: true, state: "working" } });
		assert.equal(s.state, "working");
		assert.match(s.headline, /^Working\./);
		assert.equal(s.canResume, false);
		assert.equal(s.action, undefined);
	});
	it("working with nothing waiting is idle", () => {
		assert.equal(describe1({ counts: { waiting: 0, asked: 0, aside: 0, expired: 0 }, report: { automatic: true } }).state, "idle");
	});
	it("a question that is out is said to be coming back by itself", () => {
		assert.match(describe1({ counts: { waiting: 0, asked: 1, aside: 0, expired: 0 }, report: { automatic: true } }).headline, /answer will come back by itself/);
	});
	it("stopped: says why, what to do for each kind of screen, and offers Try again", () => {
		for (const kind of ["signed-out", "access", "popup", "layout", "hidden"] as const) {
			const s = describe1({ report: { automatic: true, state: "stopped", kind, reason: "Because of the page." } });
			assert.equal(s.state, "stopped");
			assert.equal(s.headline, "Stopped: Because of the page.");
			assert.equal(s.action, EXPERT_AI_STOP_ACTIONS[kind]);
			assert.equal(s.canResume, true);
		}
		assert.match(EXPERT_AI_STOP_ACTIONS["signed-out"], /never signs in for you/);
		assert.match(EXPERT_AI_STOP_ACTIONS.popup, /never clicks it/);
		assert.match(EXPERT_AI_STOP_ACTIONS.access, /never works around an access limit/);
	});
	it("an extension that only sends the older paused text is still shown as stopped", () => {
		const s = describe1({ report: { automatic: true, paused: "Sign in first." } });
		assert.equal(s.state, "stopped");
		assert.equal(s.headline, "Stopped: Sign in first.");
	});
	it("retrying and the daily limit are not stops", () => {
		const r = describe1({ report: { automatic: true, state: "retrying", reason: "the page was slow to load.", nextAt: "2027-01-02T08:05:00.000Z" } });
		assert.equal(r.state, "retrying");
		assert.equal(r.canResume, true);
		assert.equal(r.nextAt, "2027-01-02T08:05:00.000Z");
		const l = describe1({ report: { automatic: true, state: "limit", dailyCap: 20 } });
		assert.equal(l.state, "limit");
		assert.match(l.headline, /limit of 20/);
		assert.equal(l.canResume, false);
	});
	it("off and silent say what to do", () => {
		const off = describe1({ report: { automatic: false } });
		assert.equal(off.state, "off");
		assert.match(off.action!, /settings/);
		const silent = describe1({ seenAt: new Date(NOW.getTime() - 3 * DAY).toISOString() });
		assert.equal(silent.state, "silent");
		assert.equal(silent.canResume, true);
		assert.match(silent.action!, /Open Chrome/);
	});
	it("a fresh start gives the extension time to check in", () => {
		assert.notEqual(describe1({ seenAt: null, upMs: 60_000 }).state, "silent");
		assert.equal(describe1({ seenAt: null, upMs: 3_600_000 }).state, "silent");
	});
	it("uses the later of the extension's and the app's last answer time", () => {
		const s = describe1({ report: { automatic: true, lastAnswerAt: "2027-01-01T00:00:00.000Z" }, lastAnswerAt: "2026-12-01T00:00:00.000Z" });
		assert.equal(s.lastAnswerAt, "2027-01-01T00:00:00.000Z");
	});
	it("the home banner shows only real stops with questions waiting", async () => {
		addQuestions("Lesson", ["Q a"]);
		await request({ method: "POST", path: "/v1/status", body: { automatic: true, state: "retrying", reason: "slow" } });
		assert.equal(server.expertAiStopped(NOW, 3_600_000), null);
		await request({ method: "POST", path: "/v1/status", body: { automatic: true, state: "stopped", kind: "access", reason: "no access" } });
		const banner = server.expertAiStopped(NOW, 3_600_000);
		assert.equal(banner?.why, "paused");
		assert.equal(banner?.action, EXPERT_AI_STOP_ACTIONS.access);
	});
});

describe("the queue screen's routes", () => {
	it("the queue route is still read only, and now carries the status, the set-aside and the expired", async () => {
		assert.deepEqual(Object.keys(queueRoute).filter((k) => /^(GET|POST|PUT|PATCH|DELETE)$/.test(k)), ["GET"]);
		const [a] = addQuestions("Lesson", ["Q waiting"]);
		const [b] = addQuestions("Lesson two", ["Q aside"]);
		addQuestions("Old lesson", ["Q old"], 30);
		server.asideItem(b!.id, { kind: "failed", reason: "It failed." });
		const body = await (await queueRoute.GET()).json() as { queue: Array<{ id: string }>; status: { state: string; waiting: number; aside: number; expired: number }; aside: unknown[]; expired: unknown[] };
		assert.deepEqual(body.queue.map((q) => q.id), [a!.id]);
		assert.equal(body.aside.length, 1);
		assert.equal(body.expired.length, 1);
		assert.deepEqual([body.status.waiting, body.status.aside, body.status.expired], [1, 1, 1]);
	});

	it("the control route takes Resume, Skip and Clear old, and is the only way the app's screens press them", async () => {
		assert.deepEqual(Object.keys(controlRoute).filter((k) => /^(GET|POST|PUT|PATCH|DELETE)$/.test(k)), ["POST"]);
		const [a] = addQuestions("Lesson", ["Q a"]);
		const post = (body: unknown, headers: Record<string, string> = { "content-type": "application/json" }) =>
			controlRoute.POST(new Request("http://localhost/api/verify/control", { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) }));
		assert.equal((await post({ action: "resume" })).status, 200);
		const skipped = await post({ action: "skip", id: a!.id });
		assert.equal(skipped.status, 200);
		assert.equal(byId(a!.id).status, "dismissed");
		assert.equal((await post({ action: "skip", id: "vq_missing" })).status, 404);
		assert.equal((await post({ action: "boom" })).status, 400);
		assert.equal((await post("{not json")).status, 400);
		assert.equal((await post({ action: "resume" }, { "content-type": "text/plain" })).status, 415, "a plain cross-site form post is refused");
	});

	it("the extension's own API has no door for the learner's presses, and keeps its guards", async () => {
		assert.equal((await request({ method: "POST", path: "/v1/control", body: { action: "resume" } })).status, 404);
		assert.equal((await request({ method: "POST", path: "/v1/status", body: { automatic: true }, headers: { authorization: "Bearer wrong" } })).status, 401);
		assert.equal((await request({ method: "POST", path: "/v1/status", body: { automatic: true }, headers: { origin: "https://evil.example" } })).status, 403);
		assert.equal((await request({ method: "POST", path: "/v1/status", body: { automatic: true }, headers: { host: "evil.example:47615" } })).status, 403);
	});
});
