/**
 * The done tick's side of the automatic recap (owner, 2026-12-20): ticking a
 * lesson done asks the recap service once, un-ticking only takes a waiting
 * lesson out of the line, the answer never depends on the recap, and nothing
 * else (the "[Done]" title conversion, moving a lesson, listing lessons)
 * starts one. The recap service itself is watched, not run: no model.
 * Runs in an isolated data dir with made-up titles only.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-recap-auto-routes-"));
process.env.LH_DATA_DIR = dataDir;

const server = await import("../src/server/index.ts");
const { stores, convertDoneTagsOnce, recapService } = server;
const listRoute = await import("../app/api/chats/route.ts");
const chatDoneRoute = await import("../app/api/chats/[id]/done/route.ts");
const chatFolderRoute = await import("../app/api/chats/[id]/folder/route.ts");
const foldersRoute = await import("../app/api/chat-folders/route.ts");

const original = { requestOnDone: recapService.requestOnDone, cancelWaiting: recapService.cancelWaiting, listNote: recapService.listNote };
after(() => {
	Object.assign(recapService, original);
	fs.rmSync(dataDir, { recursive: true, force: true });
});

const params = (id: string) => ({ params: Promise.resolve({ id }) });
const send = (body?: unknown) =>
	new Request("http://localhost/x", { method: "PUT", headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const afterAnswer = () => new Promise((r) => setTimeout(r, 20));

let asked: string[];
beforeEach(() => {
	fs.rmSync(path.join(dataDir, "chats"), { recursive: true, force: true });
	fs.rmSync(path.join(dataDir, "chat-folders.json"), { force: true });
	asked = [];
	Object.assign(recapService, original);
	recapService.requestOnDone = (id) => void asked.push(`tick:${id}`);
	recapService.cancelWaiting = (id) => void asked.push(`untick:${id}`);
});

describe("the done route and the recap", () => {
	it("a tick answers at once and then asks for the recap once; an un-tick only leaves the line", async () => {
		const chat = stores.chatStore.createChat("Alpha lesson");
		const res = await chatDoneRoute.PUT(send({ done: true }), params(chat.id));
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), { done: true });
		assert.deepEqual(asked, [], "the recap is asked for after the answer, not before it");
		await afterAnswer();
		assert.deepEqual(asked, [`tick:${chat.id}`]);
		assert.deepEqual(stores.chatFolderStore.snapshot().done, [chat.id]);

		await chatDoneRoute.PUT(send({ done: false }), params(chat.id));
		await afterAnswer();
		assert.deepEqual(asked, [`tick:${chat.id}`, `untick:${chat.id}`]);
		assert.deepEqual(stores.chatFolderStore.snapshot().done, []);
	});

	it("the tick is kept and answered 200 even if the recap step throws", async () => {
		const chat = stores.chatStore.createChat("Alpha lesson");
		recapService.requestOnDone = () => {
			throw new Error("the recap step is broken");
		};
		const res = await chatDoneRoute.PUT(send({ done: true }), params(chat.id));
		assert.equal(res.status, 200);
		await afterAnswer();
		assert.deepEqual(stores.chatFolderStore.snapshot().done, [chat.id]);
	});

	it("a refused request (bad body, unknown lesson) asks for nothing", async () => {
		const chat = stores.chatStore.createChat("Alpha lesson");
		assert.equal((await chatDoneRoute.PUT(send({ done: "yes" }), params(chat.id))).status, 400);
		assert.equal((await chatDoneRoute.PUT(send({ done: true }), params("chat_missing"))).status, 404);
		await afterAnswer();
		assert.deepEqual(asked, []);
	});

	it("the \"[Done]\" title conversion, moving a lesson between folders, and listing lessons ask for nothing", async () => {
		const tagged = stores.chatStore.createChat("[Done] Beta lesson");
		const moved = stores.chatStore.createChat("Gamma lesson");
		const subject = ((await (await foldersRoute.POST(new Request("http://localhost/x", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Subject one" }) }))).json()) as { subject: { id: string } }).subject;
		assert.equal(convertDoneTagsOnce(), 1);
		assert.deepEqual(stores.chatFolderStore.snapshot().done, [tagged.id], "the tag became a tick");
		assert.equal((await chatFolderRoute.PUT(send({ subjectId: subject.id }), params(moved.id))).status, 200);
		assert.equal((await chatFolderRoute.PUT(send({ subjectId: null }), params(moved.id))).status, 200);
		await listRoute.GET();
		await afterAnswer();
		assert.deepEqual(asked, [], "none of those started a recap");
	});

	it("the session list carries each lesson's recap line, and leaves it off when there is none", async () => {
		const a = stores.chatStore.createChat("Alpha lesson");
		const b = stores.chatStore.createChat("Beta lesson");
		recapService.listNote = (id) => (id === a.id ? { state: "waiting", text: "Recap waiting for another one to finish" } : null);
		const { chats } = (await (await listRoute.GET()).json()) as { chats: Array<{ id: string; recapNote?: { state: string; text: string } }> };
		assert.deepEqual(chats.find((c) => c.id === a.id)?.recapNote, { state: "waiting", text: "Recap waiting for another one to finish" });
		assert.equal(chats.find((c) => c.id === b.id)?.recapNote, undefined);
	});
});
