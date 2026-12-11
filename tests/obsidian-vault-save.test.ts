import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

const testData = mkdtempSync(join(tmpdir(), "lh-vault-save-data-"));
process.env.LH_DATA_DIR = testData;
const scratch = mkdtempSync(join(tmpdir(), "lh-vault-save-"));
after(() => {
	rmSync(testData, { recursive: true, force: true });
	rmSync(scratch, { recursive: true, force: true });
});
const { PUT } = await import("../app/api/settings/[section]/route.ts");
const { vaultProblem } = await import("../src/store/obsidian-vault.ts");
const { readSettings } = await import("../src/store/settings.ts");

async function save(vaultPath: string) {
	const res = await PUT(new Request("http://test/api/settings/obsidian", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ vaultPath }) }), {
		params: Promise.resolve({ section: "obsidian" }),
	});
	return { status: res.status, body: (await res.json()) as { error?: string } };
}

test("the vault folder is checked when it is saved: home folder, a file and a missing folder are refused with the reason", async () => {
	const file = join(scratch, "note.txt");
	writeFileSync(file, "x");
	for (const [path, reason] of [
		[homedir(), /home folder/],
		["~", /home folder/],
		["~/", /home folder/],
		[file, /file, not a folder/],
		[join(scratch, "missing"), /doesn't exist/],
	] as const) {
		const { status, body } = await save(path);
		assert.equal(status, 400, path);
		assert.match(body.error ?? "", reason, path);
	}
	assert.equal(readSettings()?.obsidian?.vaultPath, undefined, "nothing was kept");
});

test("a link to the home folder is the home folder", async () => {
	const link = join(scratch, "home-link");
	symlinkSync(homedir(), link);
	assert.match(vaultProblem(link) ?? "", /home folder/);
});

test("a real folder, even inside the home folder, saves; an empty path still turns the copy off", async () => {
	const vault = join(scratch, "vault");
	mkdirSync(vault);
	assert.equal((await save(vault)).status, 200);
	assert.equal(readSettings()?.obsidian?.vaultPath, vault);
	assert.equal((await save("")).status, 200);
	assert.equal(readSettings()?.obsidian?.vaultPath, undefined);
});
