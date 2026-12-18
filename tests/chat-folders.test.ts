/**
 * Browse-only chat folders and the done tick: the pure grouping and the done
 * tag reader, the folder file, the routes, the one-time "[Done]" conversion,
 * and the promise that a folder or done change never opens a chat file.
 * Runs in an isolated data dir (LH_DATA_DIR is set before the app loads) with
 * made-up titles only.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-chat-folders-"));
process.env.LH_DATA_DIR = dataDir;

const core = await import("../src/core/index.ts");
const server = await import("../src/server/index.ts");
const { stores, convertDoneTagsOnce } = server;
const listRoute = await import("../app/api/chats/route.ts");
const foldersRoute = await import("../app/api/chat-folders/route.ts");
const folderIdRoute = await import("../app/api/chat-folders/[id]/route.ts");
const chatFolderRoute = await import("../app/api/chats/[id]/folder/route.ts");
const chatDoneRoute = await import("../app/api/chats/[id]/done/route.ts");

after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

const params = (id: string) => ({ params: Promise.resolve({ id }) });
const send = (method: string, body?: unknown) =>
	new Request("http://localhost/x", {
		method,
		headers: { "Content-Type": "application/json" },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
const chatsDir = path.join(dataDir, "chats");
const foldersFile = path.join(dataDir, "chat-folders.json");

function reset() {
	fs.rmSync(chatsDir, { recursive: true, force: true });
	fs.rmSync(foldersFile, { force: true });
	fs.rmSync(path.join(dataDir, "turns"), { recursive: true, force: true });
}
const list = async () => (await (await listRoute.GET()).json()) as {
	chats: { id: string; title: string; folder?: { subjectId: string; topicId?: string }; done?: boolean }[];
	folders: { subjects: { id: string; name: string; topics: { id: string; name: string }[] }[] };
};
async function newSubject(name: string) {
	return (await (await foldersRoute.POST(send("POST", { name }))).json()).subject as { id: string };
}
async function newTopic(subjectId: string, name: string) {
	return (await (await foldersRoute.POST(send("POST", { subjectId, name }))).json()).topic as { id: string };
}

describe("done tag reader", () => {
	const read = core.readDoneTag;
	it("reads the tag at the start or the end, any case, and tidies spaces", () => {
		assert.deepEqual(read("[Done] Alpha topic"), { tagged: true, title: "Alpha topic" });
		assert.deepEqual(read("Alpha topic [done]"), { tagged: true, title: "Alpha topic" });
		assert.deepEqual(read("  [DONE]   Alpha   topic  "), { tagged: true, title: "Alpha topic" });
		assert.deepEqual(read("Alpha topic   [Done]  "), { tagged: true, title: "Alpha topic" });
	});
	it("reads the typo with a curly closing bracket", () => {
		assert.deepEqual(read("[Done} Beta topic"), { tagged: true, title: "Beta topic" });
		assert.deepEqual(read("Beta topic [done}"), { tagged: true, title: "Beta topic" });
	});
	it("tolerates spaces inside the brackets and tags at both ends", () => {
		assert.deepEqual(read("[ done ] Gamma [Done]"), { tagged: true, title: "Gamma" });
	});
	it("leaves a title with no tag, a tag in the middle, or the plain word alone", () => {
		assert.equal(read("Alpha topic").tagged, false);
		assert.equal(read("Alpha [done] topic").tagged, false);
		assert.equal(read("Done and dusted").tagged, false);
		assert.equal(read("(done) Alpha").tagged, false);
		assert.equal(read("Alpha topic").title, "Alpha topic");
	});
	it("a title that is only the tag becomes empty (the store supplies the fallback)", () => {
		assert.deepEqual(read("[Done]"), { tagged: true, title: "" });
	});
});

describe("grouping", () => {
	const tree = {
		subjects: [
			{ id: "s1", name: "One", topics: [{ id: "t1", name: "Alpha" }, { id: "t2", name: "Beta" }] },
			{ id: "s2", name: "Two", topics: [] },
		],
	};
	const chat = (id: string, updatedAt: string, folder?: { subjectId: string; topicId?: string }) => ({ id, updatedAt, ...(folder ? { folder } : {}) });
	it("nests subject > topic > chat, newest first, keeps empty folders, and unfiles the rest", () => {
		const g = core.groupChats(
			[
				chat("a", "2026-01-01", { subjectId: "s1", topicId: "t1" }),
				chat("b", "2026-03-01", { subjectId: "s1", topicId: "t1" }),
				chat("c", "2026-02-01", { subjectId: "s1" }),
				chat("d", "2026-02-02"),
			],
			tree,
		);
		assert.deepEqual(g.subjects.map((s) => [s.subject.id, s.total]), [["s1", 3], ["s2", 0]]);
		assert.deepEqual(g.subjects[0]!.topics[0]!.chats.map((c) => c.id), ["b", "a"]);
		assert.deepEqual(g.subjects[0]!.topics[1]!.chats, []);
		assert.deepEqual(g.subjects[0]!.chats.map((c) => c.id), ["c"]);
		assert.deepEqual(g.unfiled.map((c) => c.id), ["d"]);
	});
	it("a chat whose folder no longer exists falls into Unfiled, never vanishes", () => {
		const g = core.groupChats([chat("x", "2026-01-01", { subjectId: "gone" }), chat("y", "2026-01-02", { subjectId: "s2", topicId: "gone" })], tree);
		assert.deepEqual(g.unfiled.map((c) => c.id), ["x"]);
		assert.deepEqual(g.subjects[1]!.chats.map((c) => c.id), ["y"], "an unknown topic drops back to its subject");
	});
	it("labels a placement", () => {
		assert.equal(core.placementLabel({ subjectId: "s1", topicId: "t2" }, tree), "One › Beta");
		assert.equal(core.placementLabel({ subjectId: "s2" }, tree), "Two");
		assert.equal(core.placementLabel({ subjectId: "nope" }, tree), null);
	});
	it("cleans names", () => {
		assert.equal(core.cleanFolderName("  Uro   logy "), "Uro logy");
		assert.equal(core.cleanFolderName("   "), null);
		assert.equal(core.cleanFolderName("x".repeat(61)), null);
		assert.equal(core.cleanFolderName(42), null);
	});
});

describe("folder routes", () => {
	beforeEach(reset);

	it("creates, renames and refuses duplicate or empty names", async () => {
		const s = await newSubject("Alpha");
		const t = await newTopic(s.id, "Beta");
		assert.equal((await foldersRoute.POST(send("POST", { name: "  " }))).status, 400);
		assert.equal((await foldersRoute.POST(send("POST", { name: "alpha" }))).status, 409, "duplicate subject, any case");
		assert.equal((await foldersRoute.POST(send("POST", { subjectId: s.id, name: "BETA" }))).status, 409, "duplicate topic");
		assert.equal((await foldersRoute.POST(send("POST", { subjectId: "nope", name: "X" }))).status, 404);
		assert.equal((await folderIdRoute.PUT(send("PUT", { name: "Gamma" }), params(t.id))).status, 200);
		assert.equal((await folderIdRoute.PUT(send("PUT", { name: "Delta" }), params(s.id))).status, 200);
		assert.equal((await folderIdRoute.PUT(send("PUT", { name: "Delta" }), params("nope"))).status, 404);
		const { folders } = await list();
		assert.deepEqual(folders.subjects.map((x) => [x.name, x.topics.map((y) => y.name)]), [["Delta", ["Gamma"]]]);
	});

	it("moves a chat, and Unfiled puts it back", async () => {
		const chat = stores.chatStore.createChat("Alpha chat");
		const s = await newSubject("One");
		const t = await newTopic(s.id, "Two");
		const move = await chatFolderRoute.PUT(send("PUT", { subjectId: s.id, topicId: t.id }), params(chat.id));
		assert.equal(move.status, 200);
		assert.deepEqual((await list()).chats[0]!.folder, { subjectId: s.id, topicId: t.id });
		await chatFolderRoute.PUT(send("PUT", { subjectId: s.id }), params(chat.id));
		assert.deepEqual((await list()).chats[0]!.folder, { subjectId: s.id });
		await chatFolderRoute.PUT(send("PUT", { subjectId: null }), params(chat.id));
		assert.equal((await list()).chats[0]!.folder, undefined);
	});

	it("refuses an unknown chat, folder or topic of another subject", async () => {
		const chat = stores.chatStore.createChat("Alpha chat");
		const s1 = await newSubject("One");
		const s2 = await newSubject("Two");
		const t2 = await newTopic(s2.id, "Inner");
		assert.equal((await chatFolderRoute.PUT(send("PUT", { subjectId: s1.id }), params("chat_missing"))).status, 404);
		assert.equal((await chatFolderRoute.PUT(send("PUT", { subjectId: "nope" }), params(chat.id))).status, 404);
		assert.equal((await chatFolderRoute.PUT(send("PUT", { subjectId: s1.id, topicId: t2.id }), params(chat.id))).status, 404);
		assert.equal((await chatFolderRoute.PUT(send("PUT", { subjectId: 5 }), params(chat.id))).status, 400);
	});

	it("deleting a non-empty subject or topic moves its chats to Unfiled and deletes no chat", async () => {
		const a = stores.chatStore.createChat("Alpha chat");
		const b = stores.chatStore.createChat("Beta chat");
		const c = stores.chatStore.createChat("Gamma chat");
		const s = await newSubject("One");
		const t = await newTopic(s.id, "Two");
		await chatFolderRoute.PUT(send("PUT", { subjectId: s.id, topicId: t.id }), params(a.id));
		await chatFolderRoute.PUT(send("PUT", { subjectId: s.id }), params(b.id));
		await chatFolderRoute.PUT(send("PUT", { subjectId: s.id }), params(c.id));
		assert.equal((await folderIdRoute.DELETE(send("DELETE"), params(t.id))).status, 200);
		let now = await list();
		assert.equal(now.chats.find((x) => x.id === a.id)!.folder, undefined, "the topic's chat is Unfiled");
		assert.deepEqual(now.chats.find((x) => x.id === b.id)!.folder, { subjectId: s.id });
		assert.equal((await folderIdRoute.DELETE(send("DELETE"), params(s.id))).status, 200);
		now = await list();
		assert.equal(now.chats.length, 3, "no chat is deleted");
		assert.ok(now.chats.every((x) => x.folder === undefined));
		assert.equal((await folderIdRoute.DELETE(send("DELETE"), params(s.id))).status, 404);
	});

	it("ticks done and not done, and forgets a chat that is deleted", async () => {
		const chat = stores.chatStore.createChat("Alpha chat");
		assert.equal((await chatDoneRoute.PUT(send("PUT", { done: true }), params(chat.id))).status, 200);
		assert.equal((await list()).chats[0]!.done, true);
		await chatDoneRoute.PUT(send("PUT", { done: false }), params(chat.id));
		assert.equal((await list()).chats[0]!.done, undefined);
		assert.equal((await chatDoneRoute.PUT(send("PUT", { done: "yes" }), params(chat.id))).status, 400);
		assert.equal((await chatDoneRoute.PUT(send("PUT", { done: true }), params("chat_missing"))).status, 404);
		await chatDoneRoute.PUT(send("PUT", { done: true }), params(chat.id));
		const outcome = await server.deleteChatSession(chat.id, "preserve-graph");
		assert.equal(outcome.ok, true);
		assert.deepEqual(stores.chatFolderStore.snapshot().done, []);
	});

	it("a new chat can be filed in a topic at birth, and a stale folder leaves no orphan chat", async () => {
		const s = await newSubject("One");
		const t = await newTopic(s.id, "Two");
		const made = await listRoute.POST(send("POST", { title: "Delta lesson", folder: { subjectId: s.id, topicId: t.id } }));
		const { id } = await made.json();
		assert.deepEqual((await list()).chats.find((x) => x.id === id)!.folder, { subjectId: s.id, topicId: t.id });
		const before = (await list()).chats.length;
		const stale = await listRoute.POST(send("POST", { title: "Epsilon lesson", folder: { subjectId: "gone" } }));
		assert.equal(stale.status, 404);
		assert.equal((await list()).chats.length, before, "no chat was created");
		const practice = await listRoute.POST(send("POST", { title: "Zeta drill", kind: "practice", folder: { subjectId: s.id } }));
		const practiceId = (await practice.json()).id;
		assert.equal((await list()).chats.find((x) => x.id === practiceId)!.folder, undefined, "practice sessions are not filed");
	});
});

describe("storage safety", () => {
	beforeEach(reset);

	it("a folder move and a done tick never open the chat file (it stays byte for byte the same)", async () => {
		const chat = stores.chatStore.createChat("Alpha chat");
		const file = path.join(chatsDir, `${chat.id}.json`);
		const before = fs.readFileSync(file);
		const mtime = fs.statSync(file).mtimeMs;
		const s = await newSubject("One");
		await chatFolderRoute.PUT(send("PUT", { subjectId: s.id }), params(chat.id));
		await chatDoneRoute.PUT(send("PUT", { done: true }), params(chat.id));
		await folderIdRoute.PUT(send("PUT", { name: "Renamed" }), params(s.id));
		await folderIdRoute.DELETE(send("DELETE"), params(s.id));
		assert.ok(before.equals(fs.readFileSync(file)));
		assert.equal(fs.statSync(file).mtimeMs, mtime);
	});

	it("a change made by another server process between two of ours is kept", async () => {
		const s1 = await newSubject("One");
		// Another process adds a subject straight to the file.
		const snapshot = JSON.parse(fs.readFileSync(foldersFile, "utf-8"));
		snapshot.subjects.push({ id: "sub_other", name: "Other", topics: [] });
		fs.writeFileSync(foldersFile, JSON.stringify(snapshot));
		await newTopic(s1.id, "Two");
		assert.deepEqual(
			stores.chatFolderStore.snapshot().subjects.map((s) => s.name),
			["One", "Other"],
		);
	});

	it("an older data folder (no folder file) and a damaged file both read as no folders", async () => {
		stores.chatStore.createChat("Alpha chat");
		assert.deepEqual((await list()).folders, { subjects: [] });
		fs.writeFileSync(foldersFile, "{ not json");
		const { chats, folders } = await list();
		assert.equal(chats.length, 1);
		assert.deepEqual(folders, { subjects: [] });
	});

	it("a chat record without the new fields reads and writes exactly as before", () => {
		const chat = stores.chatStore.createChat("Alpha chat");
		const raw = JSON.parse(fs.readFileSync(path.join(chatsDir, `${chat.id}.json`), "utf-8"));
		assert.equal("folder" in raw, false);
		assert.equal("done" in raw, false);
		assert.equal("titleBeforeDoneTag" in raw, false);
	});
});

describe("one-time done tag conversion", () => {
	beforeEach(reset);

	it("ticks the chat, strips the tag, keeps the original title, and runs once", async () => {
		const a = stores.chatStore.createChat("[Done] Alpha lesson");
		const b = stores.chatStore.createChat("Beta lesson [Done}");
		const c = stores.chatStore.createChat("Gamma lesson");
		const updatedBefore = stores.chatStore.getChat(a.id)!.updatedAt;
		const { chats } = await list();
		const byId = new Map(chats.map((x) => [x.id, x]));
		assert.equal(byId.get(a.id)!.title, "Alpha lesson");
		assert.equal(byId.get(a.id)!.done, true);
		assert.equal(byId.get(b.id)!.title, "Beta lesson");
		assert.equal(byId.get(b.id)!.done, true);
		assert.equal(byId.get(c.id)!.title, "Gamma lesson");
		assert.equal(byId.get(c.id)!.done, undefined);
		const record = stores.chatStore.getChat(a.id)!;
		assert.equal(record.titleBeforeDoneTag, "[Done] Alpha lesson", "the original title stays recoverable in the chat file");
		assert.equal(record.updatedAt, updatedBefore, "the list does not reorder");
		assert.equal(stores.chatStore.getChat(c.id)!.titleBeforeDoneTag, undefined);
		// One time only: a tag typed afterwards is just text.
		const d = stores.chatStore.createChat("Delta lesson [done]");
		assert.equal(convertDoneTagsOnce(), 0);
		assert.equal(stores.chatStore.getChat(d.id)!.title, "Delta lesson [done]");
	});

	it("skips a chat whose reply is running and finishes it on a later pass", async () => {
		const a = stores.chatStore.createChat("[done] Alpha lesson");
		assert.equal(server.beginTurn(a.id), true);
		try {
			assert.equal(convertDoneTagsOnce(), 0, "the running chat is left alone");
			assert.equal(stores.chatStore.getChat(a.id)!.title, "[done] Alpha lesson");
			assert.equal(stores.chatFolderStore.doneTagsConverted(), false, "the pass stays open");
		} finally {
			server.endTurn(a.id);
		}
		assert.equal(convertDoneTagsOnce(), 1);
		assert.equal(stores.chatStore.getChat(a.id)!.title, "Alpha lesson");
		assert.equal(stores.chatFolderStore.doneTagsConverted(), true);
	});

	it("a title that is only the tag becomes Untitled session", async () => {
		const a = stores.chatStore.createChat("[Done]");
		convertDoneTagsOnce();
		assert.equal(stores.chatStore.getChat(a.id)!.title, "Untitled session");
		assert.equal(stores.chatStore.getChat(a.id)!.titleBeforeDoneTag, "[Done]");
	});
});

describe("browse only", () => {
	it("nothing in the agent layer reads folders, placements or the done tick", () => {
		const agentDir = path.join(import.meta.dirname, "..", "src", "agent");
		const offenders: string[] = [];
		const walk = (dir: string) => {
			for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
				const full = path.join(dir, entry.name);
				if (entry.isDirectory()) walk(full);
				else if (/chat-folders|chatFolderStore|ChatFolder|ChatPlacement|titleBeforeDoneTag/.test(fs.readFileSync(full, "utf-8"))) offenders.push(full);
			}
		};
		walk(agentDir);
		assert.deepEqual(offenders, []);
	});
});
