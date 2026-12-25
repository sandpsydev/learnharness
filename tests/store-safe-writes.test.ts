/**
 * What is already saved survives a bad moment: a save cut off half way leaves
 * the old file whole, a damaged file is kept aside before it is replaced, a
 * file that cannot be read is never replaced, and a half-written ledger line
 * does not swallow the next one. Isolated data dir, made-up content only.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-safe-writes-"));
process.env.LH_DATA_DIR = dataDir;

const { writeFileAtomic } = await import("../src/store/safe-file.ts");
const { LEDGER_FILES, PLACEMENTS_FILE, PROMPTS_OVERRIDE_DIR, RENDER_SETTINGS_FILE, SETTINGS_FILE, SOURCES_FILE } = await import("../config.ts");
const { stores } = await import("../src/server/index.ts");
const { graphStore } = await import("../src/store/graph.ts");
const { placementStore } = await import("../src/store/placements.ts");
const { promptOverrides } = await import("../src/store/prompt-overrides.ts");
const { writeRenderSettings } = await import("../src/store/render-settings.ts");
const settingsRoute = await import("../app/api/settings/[section]/route.ts");

after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
beforeEach(() => {
	for (const name of fs.readdirSync(dataDir)) fs.rmSync(path.join(dataDir, name), { recursive: true, force: true });
});

const read = (file: string) => fs.readFileSync(file, "utf-8");
const damagedCopies = (file: string) =>
	fs.readdirSync(path.dirname(file)).filter((f) => f.startsWith(`${path.basename(file)}.damaged-`)).map((f) => path.join(path.dirname(file), f));

/** Run `fn` with every file write stopping half way, as a power cut would. */
function cutOff(fn: () => void): void {
	const real = fs.writeFileSync;
	fs.writeFileSync = ((file: fs.PathOrFileDescriptor, data: string, options: fs.WriteFileOptions) => {
		real(file, String(data).slice(0, Math.floor(String(data).length / 2)), options);
		throw new Error("power cut");
	}) as typeof fs.writeFileSync;
	syncBuiltinESMExports();
	try {
		assert.throws(fn, /power cut/);
	} finally {
		fs.writeFileSync = real;
		syncBuiltinESMExports();
	}
}

const node = (id: string, name: string) => ({ id, name, statement: `${name} is true.`, aliases: [], createdAt: "2026-12-01T00:00:00.000Z", provenance: [{ chatId: "c", messageId: "" }] });
const source = (id: string) => ({ id, filePath: `/x/${id}.md`, importedAt: "2026-12-01T00:00:00.000Z" }) as never;

describe("a save cut off half way leaves the old file whole", () => {
	const chatFile = (id: string) => path.join(dataDir, "chats", `${id}.json`);
	const cases: Record<string, () => { file: string; save: () => void }> = {
		"a lesson": () => {
			const chat = stores.chatStore.createChat("Made-up lesson");
			return { file: chatFile(chat.id), save: () => stores.chatStore.renameChat(chat.id, "New name") };
		},
		"the settings": () => {
			stores.settingsStore.writeSettings({ version: 1, graph: { enabled: false } });
			return { file: SETTINGS_FILE, save: () => stores.settingsStore.writeSettings({ version: 1 }) };
		},
		"a background job": () => {
			const job = stores.jobStore.createJob({ kind: "research", chatId: "c", toolCallId: "t" } as never);
			return { file: path.join(dataDir, "jobs", `${job.id}.json`), save: () => stores.jobStore.updateJob(job.id, { activity: "later" }) };
		},
		"the imported notes list": () => {
			graphStore.upsertSource(source("src_a"));
			return { file: SOURCES_FILE, save: () => graphStore.upsertSource(source("src_b")) };
		},
		"an edited prompt": () => {
			promptOverrides.writeOverride("system-prompt.md", "My made-up text, long enough to cut.");
			return { file: path.join(PROMPTS_OVERRIDE_DIR, "system-prompt.md"), save: () => promptOverrides.writeOverride("system-prompt.md", "Other text") };
		},
		"the graph view settings": () => {
			writeRenderSettings({});
			return { file: RENDER_SETTINGS_FILE, save: () => writeRenderSettings({}) };
		},
	};
	for (const [name, setup] of Object.entries(cases)) {
		it(name, () => {
			const { file, save } = setup();
			const before = read(file);
			const names = fs.readdirSync(path.dirname(file));
			cutOff(save);
			assert.equal(read(file), before);
			assert.deepEqual(fs.readdirSync(path.dirname(file)), names, "no temporary file is left behind");
			save();
			if (name !== "the graph view settings") assert.notEqual(read(file), before, "the next save works");
		});
	}
});

describe("a damaged file is kept aside before it is replaced", () => {
	const foldersFile = path.join(dataDir, "chat-folders.json");
	const capturesFile = path.join(dataDir, "captures", "items.json");
	const quizFile = path.join(dataDir, "lesson-quiz.json");
	const answer = (id: string) => ({ roundId: id, scope: "s", questionId: `q_${id}`, chatId: "c", outcome: "right" as const });
	const cases: Record<string, { file: string; first: () => void; next: () => void }> = {
		folders: { file: foldersFile, first: () => stores.chatFolderStore.createSubject("Surgery"), next: () => stores.chatFolderStore.setDone("chat_1", true) },
		captures: { file: capturesFile, first: () => stores.captureStore.add("one"), next: () => stores.captureStore.add("two") },
		"quiz results": { file: quizFile, first: () => stores.quizResultStore.record(answer("r1")), next: () => stores.quizResultStore.record(answer("r2")) },
		settings: {
			file: SETTINGS_FILE,
			first: () => stores.settingsStore.writeSettings({ version: 1, obsidian: { vaultPath: "/made/up" } }),
			next: () => stores.settingsStore.writeSettings({ version: 1, graph: { enabled: false } }),
		},
		"the imported notes list": { file: SOURCES_FILE, first: () => graphStore.upsertSource(source("src_a")), next: () => graphStore.upsertSource(source("src_b")) },
	};
	for (const [name, c] of Object.entries(cases)) {
		it(`${name}: cut short, then one small change`, () => {
			c.first();
			const cut = read(c.file).slice(0, -5);
			fs.writeFileSync(c.file, cut);
			c.next();
			assert.deepEqual(damagedCopies(c.file).map(read), [cut]);
			assert.doesNotThrow(() => JSON.parse(read(c.file)));
			c.next();
			assert.equal(damagedCopies(c.file).length, 1, "a healthy file is not copied");
		});
		it(`${name}: a file that cannot be read is not replaced`, { skip: process.getuid?.() === 0 }, () => {
			c.first();
			const before = read(c.file);
			fs.chmodSync(c.file, 0o000);
			assert.throws(c.next);
			fs.chmodSync(c.file, 0o600);
			assert.equal(read(c.file), before);
		});
	}

	it("a file holding valid JSON of the wrong kind counts as damaged", () => {
		fs.mkdirSync(path.dirname(capturesFile), { recursive: true });
		fs.writeFileSync(capturesFile, '{"captures":["kept"]}');
		stores.captureStore.add("one");
		assert.deepEqual(damagedCopies(capturesFile).map(read), ['{"captures":["kept"]}']);
	});

	it("changing one setting in the app keeps the damaged settings aside", async () => {
		fs.writeFileSync(SETTINGS_FILE, '{"version":1,"obsidian":{"vaultPath":"/made');
		const res = await settingsRoute.PUT(
			new Request("http://test/x", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ proseFontSize: 18 }) }),
			{ params: Promise.resolve({ section: "appearance" }) },
		);
		assert.equal(res.status, 200);
		assert.deepEqual(damagedCopies(SETTINGS_FILE).map(read), ['{"version":1,"obsidian":{"vaultPath":"/made']);
	});

	it("settings that cannot be read answer with a plain reason", { skip: process.getuid?.() === 0 }, async () => {
		stores.settingsStore.writeSettings({ version: 1 });
		fs.chmodSync(SETTINGS_FILE, 0o000);
		const res = await settingsRoute.PUT(
			new Request("http://test/x", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ proseFontSize: 18 }) }),
			{ params: Promise.resolve({ section: "appearance" }) },
		);
		fs.chmodSync(SETTINGS_FILE, 0o600);
		assert.equal(res.status, 500);
		assert.match(((await res.json()) as { error: string }).error, /settings\.json can't be read, so nothing was changed/);
	});
});

describe("one bad session file does not empty the list", () => {
	for (const content of ["null", "7", "[]", '"text"', "{}", '{"id":"x","title":"t","messages":[]}', '{"id":']) {
		it(`a file holding ${content}`, () => {
			const chat = stores.chatStore.createChat("Made-up lesson");
			stores.chatStore.createChat("Second lesson");
			const bad = path.join(dataDir, "chats", "chat_bad.json");
			fs.writeFileSync(bad, content);
			assert.deepEqual(stores.chatStore.listChats().map((c) => c.title).sort(), ["Made-up lesson", "Second lesson"]);
			assert.ok(stores.chatStore.getChat(chat.id));
			assert.equal(read(bad), content);
		});
	}
});

describe("a half-written ledger line does not swallow the next one", () => {
	it("facts", () => {
		graphStore.appendNode(node("n_a", "Alpha"));
		fs.appendFileSync(LEDGER_FILES.nodes, '{"id":"n_cut","name":"Cut');
		graphStore.appendNode(node("n_b", "Bravo"));
		graphStore.appendNode(node("n_c", "Charlie"));
		assert.deepEqual(graphStore.readNodes().map((n) => n.name), ["Alpha", "Bravo", "Charlie"]);
	});
	it("a whole last line that only lacks its line end is kept too", () => {
		fs.mkdirSync(path.dirname(LEDGER_FILES.nodes), { recursive: true });
		fs.writeFileSync(LEDGER_FILES.nodes, JSON.stringify(node("n_a", "Alpha")));
		graphStore.appendNode(node("n_b", "Bravo"));
		assert.equal(read(LEDGER_FILES.nodes), `${JSON.stringify(node("n_a", "Alpha"))}\n${JSON.stringify(node("n_b", "Bravo"))}\n`);
	});
	it("outline places", () => {
		const topic = (id: string) => ({ kind: "topic" as const, id, name: id, system: "renal" as const, createdAt: "2026-12-01T00:00:00.000Z" });
		placementStore.append([topic("t_a")]);
		fs.appendFileSync(PLACEMENTS_FILE, '{"kind":"topic","id":"t_cut');
		placementStore.append([topic("t_b"), topic("t_c")]);
		assert.deepEqual(placementStore.read().map((l) => (l as { id: string }).id), ["t_a", "t_b", "t_c"]);
	});
});

it("a save keeps the file's permissions, and a link keeps pointing at its file", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-atomic-"));
	const file = path.join(dir, "real.json");
	const link = path.join(dir, "link.json");
	fs.writeFileSync(file, "{}", { mode: 0o600 });
	fs.symlinkSync(file, link);
	writeFileAtomic(link, '{"a":1}');
	assert.equal(read(file), '{"a":1}');
	assert.ok(fs.lstatSync(link).isSymbolicLink());
	assert.equal(fs.statSync(file).mode & 0o777, 0o600);
	assert.deepEqual(fs.readdirSync(dir).sort(), ["link.json", "real.json"]);
	fs.rmSync(dir, { recursive: true, force: true });
});
