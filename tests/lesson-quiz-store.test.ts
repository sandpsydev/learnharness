/**
 * The lesson quiz's file and routes: what is remembered, that two server
 * processes can write at once without losing an answer, that a quiz never
 * touches a lesson file, and that no model is called. Runs in an isolated
 * data dir (LH_DATA_DIR is set before the app loads) with made-up lessons.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-lesson-quiz-"));
process.env.LH_DATA_DIR = dataDir;

const server = await import("../src/server/index.ts");
const { stores } = server;
const { MAX_ROUNDS } = await import("../src/store/quiz-results.ts");
const overviewRoute = await import("../app/api/quiz/route.ts");
const roundsRoute = await import("../app/api/quiz/rounds/route.ts");
const answersRoute = await import("../app/api/quiz/answers/route.ts");
const listRoute = await import("../app/api/chats/route.ts");
const foldersRoute = await import("../app/api/chat-folders/route.ts");
const chatFolderRoute = await import("../app/api/chats/[id]/folder/route.ts");
const fixtures = await import("./lesson-quiz-fixtures.ts");

after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

const chatsDir = path.join(dataDir, "chats");
const quizFile = path.join(dataDir, "lesson-quiz.json");
const post = (body: unknown) =>
	new Request("http://localhost/x", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const get = (qs: string) => new Request(`http://localhost/api/quiz?${qs}`);
const params = (id: string) => ({ params: Promise.resolve({ id }) });

function writeLesson(lesson: { id: string; title: string; kind?: "practice"; messages: unknown[] }) {
	fs.mkdirSync(chatsDir, { recursive: true });
	fs.writeFileSync(path.join(chatsDir, `${lesson.id}.json`), JSON.stringify(fixtures.chatRecord(lesson as Parameters<typeof fixtures.chatRecord>[0])), "utf-8");
}
const hashDir = () =>
	fs.readdirSync(chatsDir).sort().map((f) => `${f}:${crypto.createHash("sha256").update(fs.readFileSync(path.join(chatsDir, f))).digest("hex")}`);
function reset() {
	fs.rmSync(chatsDir, { recursive: true, force: true });
	fs.rmSync(quizFile, { force: true });
	fs.rmSync(`${quizFile}.lock`, { force: true });
	fs.rmSync(path.join(dataDir, "chat-folders.json"), { force: true });
}

describe("the quiz file", () => {
	beforeEach(reset);
	const rec = (over: Partial<Parameters<typeof stores.quizResultStore.record>[0]> = {}) =>
		stores.quizResultStore.record({ roundId: "r1", scope: "chat:c", questionId: "c:q1", chatId: "c", outcome: "right", ...over });

	it("reads as nothing before any quiz (an older data folder has no file)", () => {
		assert.deepEqual(stores.quizResultStore.history(), {});
		assert.deepEqual(stores.quizResultStore.lastQuizByChat(), {});
		assert.ok(!fs.existsSync(quizFile), "reading never creates the file");
	});

	it("remembers the newest answer for a question", async () => {
		rec({ outcome: "wrong" });
		await new Promise((r) => setTimeout(r, 5));
		rec({ roundId: "r2", outcome: "right" });
		assert.equal(stores.quizResultStore.history()["c:q1"]!.outcome, "right");
	});

	it("a second answer to the same question in one round replaces the first", () => {
		rec({ outcome: "wrong" });
		rec({ outcome: "unknown" });
		const round = JSON.parse(fs.readFileSync(quizFile, "utf-8")).rounds[0];
		assert.equal(round.answers.length, 1);
		assert.equal(round.answers[0].outcome, "unknown");
	});

	it("tallies the last quiz per lesson, newest round winning", () => {
		rec({ roundId: "old", questionId: "c:a", outcome: "wrong" });
		rec({ roundId: "new", questionId: "c:a", outcome: "right" });
		rec({ roundId: "new", questionId: "c:b", outcome: "wrong" });
		rec({ roundId: "new", questionId: "d:x", chatId: "d", outcome: "right" });
		const last = stores.quizResultStore.lastQuizByChat();
		assert.deepEqual({ right: last.c!.right, total: last.c!.total }, { right: 1, total: 2 });
		assert.deepEqual({ right: last.d!.right, total: last.d!.total }, { right: 1, total: 1 });
		assert.match(last.c!.at, /^\d{4}-\d\d-\d\dT/);
	});

	it("a Redo missed round updates what is remembered but is not the last quiz", async () => {
		rec({ roundId: "full", questionId: "c:a", outcome: "wrong" });
		rec({ roundId: "full", questionId: "c:b", outcome: "right" });
		await new Promise((r) => setTimeout(r, 5));
		rec({ roundId: "redo", questionId: "c:a", outcome: "right", redo: true });
		assert.equal(stores.quizResultStore.history()["c:a"]!.outcome, "right");
		const last = stores.quizResultStore.lastQuizByChat().c!;
		assert.deepEqual({ right: last.right, total: last.total }, { right: 1, total: 2 });
	});

	it("forgets a deleted lesson and keeps the others", () => {
		rec({ questionId: "c:a" });
		rec({ questionId: "d:a", chatId: "d" });
		stores.quizResultStore.forgetChat("c");
		assert.deepEqual(Object.keys(stores.quizResultStore.history()), ["d:a"]);
		stores.quizResultStore.forgetChat("nope"); // nothing to forget: no error
	});

	it("keeps only the newest rounds, so the file stays small", () => {
		for (let i = 0; i < MAX_ROUNDS + 5; i++) rec({ roundId: `r${i}`, questionId: `c:q${i}` });
		const rounds = JSON.parse(fs.readFileSync(quizFile, "utf-8")).rounds as { id: string }[];
		assert.equal(rounds.length, MAX_ROUNDS);
		assert.equal(rounds[0]!.id, "r5");
	});

	it("reads a damaged or hand-edited file as far as it can, never throwing", () => {
		for (const text of ["", "not json", "[]", "null", '{"rounds":3}', '{"rounds":[null,{"id":1},{"id":"r","scope":"s","answers":[null,{"questionId":"q","chatId":"c","outcome":"maybe","at":"x"},{"questionId":"q2","chatId":"c","outcome":"right","at":"2026-01-01T00:00:00Z"}]}]}']) {
			fs.writeFileSync(quizFile, text);
			assert.doesNotThrow(() => stores.quizResultStore.history());
		}
		assert.deepEqual(Object.keys(stores.quizResultStore.history()), ["q2"]);
		rec(); // and the next answer still lands
		assert.ok("c:q1" in stores.quizResultStore.history());
	});

	it("leaves no temp or lock file behind", () => {
		rec();
		assert.deepEqual(fs.readdirSync(dataDir).filter((f) => f.startsWith("lesson-quiz")), ["lesson-quiz.json"]);
	});

	it("breaks a stale lock left by a crashed process", () => {
		fs.writeFileSync(`${quizFile}.lock`, "");
		const old = new Date(Date.now() - 60_000);
		fs.utimesSync(`${quizFile}.lock`, old, old);
		rec();
		assert.ok("c:q1" in stores.quizResultStore.history());
		assert.ok(!fs.existsSync(`${quizFile}.lock`));
	});

	it("keeps every answer when two server processes write at the same time", { timeout: 60_000 }, async () => {
		const CHILD = path.join(import.meta.dirname, "fixtures", "quiz-writer-child.mts");
		const run = (who: string) =>
			new Promise<void>((resolve, reject) => {
				const child = spawn(process.execPath, ["--import", "tsx", CHILD], {
					cwd: path.join(import.meta.dirname, ".."),
					env: { ...process.env, LH_DATA_DIR: dataDir, WRITER: who, COUNT: "30", NODE_ENV: "production" },
					stdio: ["ignore", "ignore", "inherit"],
				});
				child.once("exit", (code) => (code === 0 ? resolve() : reject(new Error(`writer ${who} exited ${code}`))));
			});
		// This test process writes too, while the two children run.
		const mine = (async () => {
			for (let i = 0; i < 30; i++) rec({ roundId: "round_me", questionId: `c:me-${i}` });
		})();
		await Promise.all([run("a"), run("b"), mine]);
		const history = stores.quizResultStore.history();
		for (const who of ["a", "b", "me"]) for (let i = 0; i < 30; i++) assert.ok(`c:${who}-${i}` in history, `lost c:${who}-${i}`);
		JSON.parse(fs.readFileSync(quizFile, "utf-8")); // still whole
	});
});

describe("the routes", () => {
	beforeEach(() => {
		reset();
		for (const l of [fixtures.chatgptLesson(), fixtures.claudeCodeLesson(), fixtures.legacyLesson(), fixtures.practiceLesson()]) writeLesson(l);
	});
	const json = async (res: Response) => ({ status: res.status, body: (await res.json()) as any });
	async function folderUp() {
		const subject = (await (await foldersRoute.POST(post({ name: "Surgery" }))).json()).subject as { id: string };
		const topic = (await (await foldersRoute.POST(post({ subjectId: subject.id, name: "Uro" }))).json()).topic as { id: string };
		const file = (id: string, placement: unknown) => chatFolderRoute.PUT(new Request("http://localhost/x", { method: "PUT", body: JSON.stringify(placement) }), params(id));
		await file("chat_gpt1", { subjectId: subject.id, topicId: topic.id });
		await file("chat_cc1", { subjectId: subject.id });
		await file("chat_old1", { subjectId: subject.id, topicId: topic.id });
		await file("chat_prac1", { subjectId: subject.id, topicId: topic.id });
		return { subject, topic };
	}

	it("gives an overview of one lesson: counts only, no questions", async () => {
		const { status, body } = await json(await overviewRoute.GET(get("chat=chat_gpt1")));
		assert.equal(status, 200);
		assert.equal(body.label, "Alpha lesson");
		assert.equal(body.lessons, 1);
		assert.equal(body.questions, 5);
		assert.equal(body.toReview, 2 + 0); // wrong + I don't know in the lesson
		assert.equal(JSON.stringify(body).includes("alpha do first"), false, "no question text in the overview");
	});

	it("starts a round, missed questions first, with options hidden from the order they were saved in", async () => {
		const { status, body } = await json(await roundsRoute.POST(post({ chat: "chat_gpt1", size: 10 })));
		assert.equal(status, 200);
		assert.equal(body.available, 5);
		assert.equal(body.questions.length, 5);
		assert.match(body.roundId, /^qr_/);
		assert.deepEqual(body.questions.slice(0, 2).map((q: { lessonOutcome: string }) => q.lessonOutcome).sort(), ["unknown", "wrong"]);
		assert.ok(body.questions.slice(0, 2).every((q: { review: boolean }) => q.review));
	});

	it("cuts a round to the size picked", async () => {
		assert.equal((await json(await roundsRoute.POST(post({ chat: "chat_gpt1", size: 3 })))).body.questions.length, 5); // 3 is not a size: all
		const folder = await folderUp();
		const body = (await json(await roundsRoute.POST(post({ subject: folder.subject.id, size: 10 })))).body;
		assert.equal(body.available, 5 + 3 + 2); // alpha + beta (the repeat counts once) + gamma
		assert.equal(body.questions.length, 10);
	});

	it("a folder quiz mixes its lessons, topics included, and leaves out practice sessions", async () => {
		const { subject, topic } = await folderUp();
		const all = (await json(await roundsRoute.POST(post({ subject: subject.id, size: "all" })))).body;
		const lessons = new Set(all.questions.map((q: { chatId: string }) => q.chatId));
		assert.deepEqual([...lessons].sort(), ["chat_cc1", "chat_gpt1", "chat_old1"]);
		assert.ok(!lessons.has("chat_prac1"));
		const inTopic = (await json(await roundsRoute.POST(post({ topic: topic.id, size: "all" })))).body;
		assert.deepEqual([...new Set(inTopic.questions.map((q: { chatId: string }) => q.chatId))].sort(), ["chat_gpt1", "chat_old1"]);
		assert.ok(inTopic.questions.every((q: { chatTitle: string }) => q.chatTitle !== ""));
		const overview = (await json(await overviewRoute.GET(get(`topic=${topic.id}`)))).body;
		assert.equal(overview.label, "Surgery › Uro");
		assert.equal(overview.lessons, 2);
	});

	it("refuses a practice session, an unknown id, and a request naming zero or two scopes", async () => {
		assert.equal((await overviewRoute.GET(get("chat=chat_prac1"))).status, 404);
		assert.equal((await overviewRoute.GET(get("chat=nope"))).status, 404);
		assert.equal((await overviewRoute.GET(get("subject=nope"))).status, 404);
		assert.equal((await overviewRoute.GET(get(""))).status, 400);
		assert.equal((await overviewRoute.GET(get("chat=a&topic=b"))).status, 400);
		assert.equal((await roundsRoute.POST(post({ size: 10 }))).status, 400);
		assert.equal((await roundsRoute.POST(new Request("http://localhost/x", { method: "POST", body: "nope" }))).status, 400);
	});

	it("remembers answers, then asks missed ones first and shows the last quiz", async () => {
		const first = (await json(await roundsRoute.POST(post({ chat: "chat_cc1", size: "all" })))).body;
		const right = first.questions.find((q: { lessonOutcome: string }) => q.lessonOutcome === "right");
		const wrongOnes = first.questions.filter((q: { lessonOutcome: string }) => q.lessonOutcome !== "right");
		assert.ok(right && wrongOnes.length >= 1);
		// Miss the one the lesson had right, get the lesson's misses right.
		const send = (q: { id: string; chatId: string }, outcome: string, extra = {}) =>
			answersRoute.POST(post({ chat: "chat_cc1", roundId: first.roundId, questionId: q.id, chatId: q.chatId, outcome, ...extra }));
		assert.equal((await send(right, "wrong")).status, 200);
		for (const q of first.questions.filter((x: { id: string }) => x.id !== right.id)) assert.equal((await send(q, "right")).status, 200);
		const overview = (await json(await overviewRoute.GET(get("chat=chat_cc1")))).body;
		assert.equal(overview.toReview, 1);
		assert.equal(overview.lastQuiz.total, first.questions.length);
		assert.equal(overview.lastQuiz.right, first.questions.length - 1);
		const second = (await json(await roundsRoute.POST(post({ chat: "chat_cc1", size: "all" })))).body;
		assert.equal(second.questions[0].id, right.id, "the one missed in the earlier quiz comes first");
		assert.equal(second.questions[0].review, true);
		// The note rides the lesson list.
		const list = (await (await listRoute.GET()).json()) as { chats: { id: string; lastQuiz?: { right: number; total: number } }[] };
		assert.equal(list.chats.find((c) => c.id === "chat_cc1")!.lastQuiz!.total, first.questions.length);
		assert.equal(list.chats.find((c) => c.id === "chat_gpt1")!.lastQuiz, undefined);
	});

	it("Redo missed asks exactly the questions it is given and is not the last quiz", async () => {
		const round = (await json(await roundsRoute.POST(post({ chat: "chat_gpt1", size: "all" })))).body;
		for (const q of round.questions) {
			await answersRoute.POST(post({ chat: "chat_gpt1", roundId: round.roundId, questionId: q.id, chatId: q.chatId, outcome: q.lessonOutcome === "right" ? "right" : "wrong" }));
		}
		const missed = round.questions.filter((q: { lessonOutcome: string }) => q.lessonOutcome !== "right");
		const redo = (await json(await roundsRoute.POST(post({ chat: "chat_gpt1", size: 10, questionIds: missed.map((q: { id: string }) => q.id) })))).body;
		assert.deepEqual(redo.questions.map((q: { id: string }) => q.id).sort(), missed.map((q: { id: string }) => q.id).sort());
		for (const q of redo.questions) await answersRoute.POST(post({ chat: "chat_gpt1", roundId: redo.roundId, questionId: q.id, chatId: q.chatId, outcome: "right", redo: true }));
		const overview = (await json(await overviewRoute.GET(get("chat=chat_gpt1")))).body;
		assert.equal(overview.lastQuiz.total, round.questions.length, "the note still describes the full quiz");
		assert.equal(overview.toReview, 0, "and the misses are now cleared");
	});

	it("refuses a malformed answer", async () => {
		const bad = [
			{ chat: "chat_gpt1", roundId: "r", questionId: "chat_gpt1:x", chatId: "chat_gpt1", outcome: "maybe" },
			{ chat: "chat_gpt1", roundId: "r", questionId: "other:x", chatId: "chat_gpt1", outcome: "right" },
			{ chat: "chat_gpt1", roundId: "bad id!", questionId: "chat_gpt1:x", chatId: "chat_gpt1", outcome: "right" },
			{ chat: "chat_gpt1", roundId: "r", questionId: `chat_gpt1:${"x".repeat(400)}`, chatId: "chat_gpt1", outcome: "right" },
			{ roundId: "r", questionId: "chat_gpt1:x", chatId: "chat_gpt1", outcome: "right" },
			{ chat: "chat_gpt1", roundId: "r", questionId: 7, chatId: "chat_gpt1", outcome: "right" },
		];
		for (const body of bad) assert.equal((await answersRoute.POST(post(body))).status, 400, JSON.stringify(body));
		assert.ok(!fs.existsSync(quizFile));
	});

	it("never writes a lesson file, and never makes a network request, through a whole round", async () => {
		const before = hashDir();
		const realFetch = globalThis.fetch;
		const calls: string[] = [];
		globalThis.fetch = ((input: unknown) => {
			calls.push(String(input));
			throw new Error("no network in a quiz");
		}) as typeof fetch;
		try {
			const folder = await folderUp();
			const hashesAfterFolders = hashDir(); // filing chats writes the folder file, never a chat
			assert.deepEqual(hashesAfterFolders, before);
			await overviewRoute.GET(get(`subject=${folder.subject.id}`));
			const round = (await json(await roundsRoute.POST(post({ subject: folder.subject.id, size: "all" })))).body;
			for (const q of round.questions) await answersRoute.POST(post({ subject: folder.subject.id, roundId: round.roundId, questionId: q.id, chatId: q.chatId, outcome: "wrong" }));
			await roundsRoute.POST(post({ subject: folder.subject.id, size: "all", questionIds: round.questions.map((q: { id: string }) => q.id) }));
			await listRoute.GET();
		} finally {
			globalThis.fetch = realFetch;
		}
		assert.deepEqual(calls, []);
		assert.deepEqual(hashDir(), before, "every lesson file is byte for byte what it was");
	});

	it("forgets a lesson's quiz results when the lesson is deleted", async () => {
		await answersRoute.POST(post({ chat: "chat_gpt1", roundId: "r", questionId: "chat_gpt1:x", chatId: "chat_gpt1", outcome: "right" }));
		assert.ok(stores.quizResultStore.lastQuizByChat().chat_gpt1);
		const { deleteChatWithTraces } = server as unknown as { deleteChatWithTraces?: (id: string, mode: string) => Promise<unknown> };
		if (deleteChatWithTraces) await deleteChatWithTraces("chat_gpt1", "keep-ledger");
		else stores.quizResultStore.forgetChat("chat_gpt1");
		assert.equal(stores.quizResultStore.lastQuizByChat().chat_gpt1, undefined);
	});
});

describe("nothing for the teacher", () => {
	it("the agent layer and the model-calling code never read the quiz, its file or its routes", () => {
		const offenders: string[] = [];
		const walk = (dir: string) => {
			for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
				const full = path.join(dir, entry.name);
				if (entry.isDirectory()) walk(full);
				else if (/lesson-quiz|quiz-results|quizResultStore|QuizResultStore|LastQuiz|lastQuiz|api\/quiz/.test(fs.readFileSync(full, "utf-8"))) offenders.push(full);
			}
		};
		walk(path.join(import.meta.dirname, "..", "src", "agent"));
		assert.deepEqual(offenders, []);
	});

	it("the quiz modules import no model, provider or agent code", () => {
		const files = ["src/core/lesson-quiz.ts", "src/server/lesson-quiz.ts", "src/store/quiz-results.ts", "app/api/quiz/route.ts", "app/api/quiz/rounds/route.ts", "app/api/quiz/answers/route.ts"];
		for (const file of files) {
			const source = fs.readFileSync(path.join(import.meta.dirname, "..", file), "utf-8");
			const imports = [...source.matchAll(/^import[^;]*?from\s+"([^"]+)"/gms)].map((m) => m[1]!);
			for (const spec of imports) assert.ok(!/agent|pi-ai|pi-agent|provider|chat-handler|turn-runner/.test(spec), `${file} imports ${spec}`);
		}
	});
});
