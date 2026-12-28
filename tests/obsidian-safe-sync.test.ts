/**
 * The Obsidian copy when the vault misbehaves: a note that cannot be read is
 * left alone, a folder that comes back is picked up without a click, and a
 * copy made in Obsidian does not stop the real note from updating. Real files
 * in a temp vault, made-up facts only.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { GraphNode } from "../src/core/contracts.ts";
import type { ReviewStore } from "../src/core/ports.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-obsidian-safe-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
const { createObsidianSync, newSyncState, OBSIDIAN_RETRY_MS } = await import("../src/server/obsidian.ts");
const { createVault } = await import("../src/store/obsidian-vault.ts");
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const vaultDir = path.join(scratch, "vault");
const away = path.join(scratch, "vault-away");
const nodesDir = path.join(vaultDir, "LearnHarness", "Nodes");
const read = (file: string) => fs.readFileSync(file, "utf-8");
const asRoot = process.getuid?.() === 0;

beforeEach(() => {
	fs.rmSync(vaultDir, { recursive: true, force: true });
	fs.rmSync(away, { recursive: true, force: true });
	fs.mkdirSync(vaultDir);
});

const node = (id: string, name: string, statement = `${name} is true.`): GraphNode => ({
	id, name, statement, aliases: [], createdAt: "2026-12-01T00:00:00.000Z", provenance: [{ chatId: "c", messageId: "" }],
});
const noReview = { listScripts: () => [], getScript: () => null, putScript() {}, readAsset: () => null, assetSize: () => null, readCatalogue: () => null, writeCatalogue() {} } as unknown as ReviewStore;

function harness(nodes: GraphNode[]) {
	const h = { nodes, revision: 1, clock: 1_000_000, timer: undefined as (() => void) | undefined, runs: 0 };
	const sync = createObsidianSync({
		readSettings: () => ({ version: 1, obsidian: { vaultPath: vaultDir } }),
		graphStore: { readNodes: () => h.nodes, readChains: () => [], readSources: () => [] },
		reviewStore: noReview,
		makeVault: (p) => { h.runs++; return createVault(p); },
		revision: () => h.revision,
		now: () => new Date(h.clock),
		suggest: () => null,
		setTimer: ((fn: () => void) => { h.timer = fn; return 1; }) as never,
		clearTimer: () => { h.timer = undefined; },
		state: newSyncState(),
	});
	return Object.assign(h, { sync, /** The watch looks once, `ms` later. */ tick(ms: number) { h.clock += ms; sync.tick(); const t = h.timer; h.timer = undefined; t?.(); } });
}

describe("a note that cannot be read during an update", { skip: asRoot }, () => {
	it("keeps My notes, says so, and is updated by itself once it can be read", () => {
		const h = harness([node("n_a", "Low GFR"), node("n_b", "Retained urea")]);
		h.tick(0);
		const file = path.join(nodesDir, "Low GFR.md");
		fs.appendFileSync(file, "\nMy own made-up line\n");
		fs.chmodSync(file, 0o000);
		h.nodes = [node("n_a", "Low GFR", "A new statement."), node("n_b", "Retained urea", "Another one.")];
		h.revision++;
		h.tick(2000);
		assert.match(h.sync.status().problem ?? "", /1 note couldn't be read, so it was left as it is: Nodes\/Low GFR\.md/);
		assert.equal(h.sync.status().lastReport?.skipped, 1);
		assert.match(read(path.join(nodesDir, "Retained urea.md")), /Another one/, "the other notes still update");
		fs.chmodSync(file, 0o644);
		assert.match(read(file), /My own made-up line/);
		h.tick(OBSIDIAN_RETRY_MS);
		assert.match(read(file), /A new statement[\s\S]*My own made-up line/);
		assert.equal(h.sync.status().problem, undefined);
	});

	it("is not removed when its fact is gone", () => {
		const h = harness([node("n_a", "Low GFR")]);
		h.sync.run();
		const file = path.join(nodesDir, "Low GFR.md");
		fs.chmodSync(file, 0o000);
		h.nodes = [];
		h.sync.run();
		assert.ok(fs.existsSync(file));
		fs.chmodSync(file, 0o644);
	});

	it("a folder that cannot be listed is left alone too", () => {
		const h = harness([node("n_a", "Low GFR")]);
		h.sync.run();
		const file = path.join(nodesDir, "Low GFR.md");
		fs.appendFileSync(file, "\nMy own made-up line\n");
		fs.chmodSync(nodesDir, 0o300);
		h.nodes = [node("n_a", "Low GFR", "A new statement.")];
		h.sync.run();
		fs.chmodSync(nodesDir, 0o755);
		assert.match(read(file), /My own made-up line/);
	});
});

describe("My notes through a rename", () => {
	it("a note that is renamed while it can't be read waits, then moves with My notes", { skip: asRoot }, () => {
		const h = harness([node("n_a", "Low GFR")]);
		h.tick(0);
		const file = path.join(nodesDir, "Low GFR.md");
		fs.appendFileSync(file, "\nMine\n");
		fs.chmodSync(file, 0o000);
		h.nodes = [node("n_a", "Reduced GFR")];
		h.revision++;
		h.tick(2000);
		assert.ok(!fs.existsSync(path.join(nodesDir, "Reduced GFR.md")));
		assert.match(h.sync.status().problem ?? "", /couldn't be read/);
		fs.chmodSync(file, 0o644);
		h.tick(OBSIDIAN_RETRY_MS);
		assert.match(read(path.join(nodesDir, "Reduced GFR.md")), /Mine/);
		assert.ok(!fs.existsSync(file));
	});

	it("an accented name the disk spells with separate accents is the same note", () => {
		const h = harness([node("n_a", "M\u00e9ni\u00e8re disease")]);
		h.sync.run();
		const file = path.join(nodesDir, "M\u00e9ni\u00e8re disease.md");
		fs.appendFileSync(file, "\nMine\n");
		fs.renameSync(file, `${file}.x`);
		fs.renameSync(`${file}.x`, file.normalize("NFD"));
		for (let i = 0; i < 2; i++) {
			h.sync.run();
			const files = fs.readdirSync(nodesDir);
			assert.equal(files.length, 1);
			assert.match(read(path.join(nodesDir, files[0]!)), /Mine/);
		}
	});

	it("a locked note whose fact is gone does not leave a new copy at every try", { skip: asRoot }, () => {
		const h = harness([node("n_a", "Low GFR")]);
		h.tick(0);
		const file = path.join(nodesDir, "Low GFR.md");
		fs.appendFileSync(file, "\nMine\n");
		fs.chmodSync(nodesDir, 0o500); // its folder refuses deletions
		h.nodes = [];
		h.revision++;
		for (let i = 0; i < 4; i++) h.tick(OBSIDIAN_RETRY_MS);
		const salvage = path.join(vaultDir, "LearnHarness", "Removed nodes");
		assert.deepEqual(fs.existsSync(salvage) ? fs.readdirSync(salvage) : [], []);
		fs.chmodSync(nodesDir, 0o755);
		h.tick(OBSIDIAN_RETRY_MS);
		assert.equal(fs.readdirSync(salvage).length, 1);
		assert.ok(!fs.existsSync(file));
	});
});

describe("a vault folder that goes away and comes back", () => {
	it("is updated again without a click, and not tried more often than every 30 seconds", () => {
		const h = harness([node("n_a", "Low GFR")]);
		h.tick(0);
		fs.renameSync(vaultDir, away);
		h.nodes = [node("n_a", "Low GFR"), node("n_b", "Retained urea")];
		h.revision++;
		h.tick(2000);
		assert.equal(h.sync.status().state, "error");
		const runs = h.runs;
		h.tick(2000);
		h.tick(2000);
		assert.equal(h.runs, runs);
		assert.equal(h.sync.status().state, "error", "the reason stays on screen while it waits");
		fs.renameSync(away, vaultDir);
		h.tick(OBSIDIAN_RETRY_MS);
		assert.equal(h.sync.status().state, "idle");
		assert.ok(fs.existsSync(path.join(nodesDir, "Retained urea.md")));
		const settled = h.runs;
		h.tick(OBSIDIAN_RETRY_MS * 2);
		assert.equal(h.runs, settled, "a healthy vault is not rewritten on a timer");
	});
});

describe("a copy made in Obsidian", () => {
	it("is left alone while the real note keeps updating", () => {
		const h = harness([node("n_a", "Low GFR")]);
		h.sync.run();
		const file = path.join(nodesDir, "Low GFR.md");
		const copy = path.join(nodesDir, "Low GFR 1.md");
		fs.appendFileSync(file, "\nMine\n");
		fs.copyFileSync(file, copy);
		const copied = read(copy);
		h.nodes = [node("n_a", "Low GFR", "A new statement.")];
		h.sync.run();
		assert.match(read(file), /A new statement[\s\S]*Mine/);
		assert.equal(read(copy), copied);
		h.nodes = [node("n_a", "Reduced GFR", "A new statement.")];
		h.sync.run();
		assert.match(read(path.join(nodesDir, "Reduced GFR.md")), /Mine/);
		assert.ok(!fs.existsSync(file), "after a rename the real note moves, not the copy");
		assert.equal(read(copy), copied);
	});
});
