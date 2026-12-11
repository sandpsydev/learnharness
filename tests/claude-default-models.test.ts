import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test, { after, type TestContext } from "node:test";

const testData = mkdtempSync(join(tmpdir(), "lh-claude-defaults-data-"));
process.env.LH_DATA_DIR = testData;
after(() => rmSync(testData, { recursive: true, force: true }));
const { SETTINGS_FILE } = await import("../config.ts");
const { CLAUDE_DEFAULT_SLOTS, MODEL_SLOTS, ROLE_SLOT, withClaudeDefaultSlots } = await import("../src/core/settings.ts");
const { resolveRoleSpec } = await import("../src/core/settings-resolution.ts");
const { claudeDefaultsActive, readSettingsWithModelDefaults, withModelDefaults } = await import("../src/server/model-defaults.ts");
const { effectiveSettings } = await import("../src/server/stores.ts");
const { catalogSlots, catalogDefaults } = await import("../src/server/model-catalog.ts");
const { createStampedChat } = await import("../src/server/chats.ts");
const { GET } = await import("../app/api/settings/route.ts");
const { readSettings, writeSettings } = await import("../src/store/settings.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { providerKeyPresent } = await import("../src/server/keys.ts");

const ALL_ROLES = Object.keys(ROLE_SLOT) as (keyof typeof ROLE_SLOT)[];
const claude = (id: string) => ({ provider: "claude-code", id });

/** Put a stand-in `claude` on PATH (never executed: discovery only sees the marker). */
function withClaudeInstalled(t: TestContext, record: Parameters<typeof writeSettings>[0]) {
	const previous = readSettings();
	const path = process.env.PATH;
	const dir = mkdtempSync(join(tmpdir(), "claude-defaults-"));
	writeFileSync(join(dir, process.platform === "win32" ? "claude.exe" : "claude"), "", { mode: 0o755 });
	process.env.PATH = `${dir}${delimiter}${path ?? ""}`;
	t.after(() => {
		if (previous) writeSettings(previous); else rmSync(SETTINGS_FILE, { force: true });
		if (path === undefined) delete process.env.PATH; else process.env.PATH = path;
		rmSync(dir, { recursive: true, force: true });
	});
	writeSettings(record);
}

test("the default mapping: opus for strong and vision, the lighter sonnet for cheap", () => {
	assert.deepEqual(CLAUDE_DEFAULT_SLOTS.strong.model, claude("opus"));
	assert.deepEqual(CLAUDE_DEFAULT_SLOTS.vision.model, claude("opus"));
	assert.deepEqual(CLAUDE_DEFAULT_SLOTS.cheap.model, claude("sonnet"));
	const filled = withClaudeDefaultSlots(undefined);
	assert.deepEqual(MODEL_SLOTS.map((name) => filled[name]?.model), [claude("opus"), claude("sonnet"), claude("opus")]);
});

test("every model role resolves to a Claude model when nothing is picked", () => {
	const record = { version: 1, models: withClaudeDefaultSlots(undefined) };
	const expected: Record<string, string> = { strong: "opus", cheap: "sonnet", vision: "opus" };
	for (const role of ALL_ROLES) {
		const spec = resolveRoleSpec(role, record);
		assert.ok(spec, role);
		assert.equal(spec.provider, "claude-code", role);
		assert.equal(spec.id, expected[ROLE_SLOT[role]], role);
	}
});

test("a model picked by hand stays as picked; only empty slots default", () => {
	const picked = { model: { provider: "chatgpt", id: "gpt-5" }, thinkingLevel: "high" as const };
	const out = withClaudeDefaultSlots({ strong: picked, vision: { thinkingLevel: "low" } });
	assert.deepEqual(out.strong, picked);
	assert.deepEqual(out.cheap?.model, claude("sonnet"));
	// A level-only slot is not a pick: it gets the default model and keeps its level.
	assert.deepEqual(out.vision, { model: claude("opus"), thinkingLevel: "low" });
});

test("defaults apply only with no ChatGPT sign-in and Claude Code available", () => {
	assert.equal(claudeDefaultsActive(() => false, () => true), true);
	assert.equal(claudeDefaultsActive(() => true, () => true), false);
	assert.equal(claudeDefaultsActive(() => false, () => false), false);
	assert.equal(claudeDefaultsActive(() => true, () => false), false);
});

test("inactive defaults leave the record exactly as stored (empty slots stay empty)", () => {
	assert.equal(withModelDefaults(null, false), null);
	const record = { version: 1, models: { strong: { model: { provider: "chatgpt", id: "gpt-5" } } } };
	assert.equal(withModelDefaults(record, false), record);
	assert.equal(resolveRoleSpec("extractor", withModelDefaults(record, false)), undefined);
});

test("no ChatGPT sign-in, Claude Code on: engine wiring, catalog, Settings read and new chats all use Claude", (t) => {
	withClaudeInstalled(t, { version: 1, claudeCode: { enabled: true } });
	const eff = effectiveSettings();
	assert.deepEqual([eff.models.strong, eff.models.cheap, eff.models.vision].map((s) => `${s?.provider}:${s?.id}`),
		["claude-code:opus", "claude-code:sonnet", "claude-code:opus"]);
	assert.equal(eff.agent.models.extractor?.id, "sonnet");
	assert.deepEqual(catalogDefaults()?.model, claude("opus"));
	assert.deepEqual(catalogSlots().vision?.model, claude("opus"));
	assert.equal(providerKeyPresent("claude-code"), true);
	// The stored file is untouched: defaults are read-time, never written.
	assert.equal(JSON.parse(readFileSync(SETTINGS_FILE, "utf-8")).models, undefined);
	assert.deepEqual(readSettingsWithModelDefaults()?.models?.strong?.model, claude("opus"));
	const chat = createStampedChat("probe");
	t.after(() => chatStore.deleteChat?.(chat.id));
	assert.deepEqual(chatStore.getChat(chat.id)?.settings?.model, claude("opus"));
});

test("GET /api/settings shows the defaults the app is running", async (t) => {
	withClaudeInstalled(t, { version: 1, claudeCode: { enabled: true }, models: { cheap: { model: { provider: "openrouter", id: "x/y" } } } });
	const body = await (await GET()).json() as { settings: { models: Record<string, { model: { provider: string; id: string } }> } };
	assert.deepEqual(body.settings.models.strong?.model, claude("opus"));
	assert.deepEqual(body.settings.models.cheap?.model, { provider: "openrouter", id: "x/y" });
	assert.deepEqual(body.settings.models.vision?.model, claude("opus"));
});

test("Claude Code switched off: slots stay empty and nothing silently runs on it", (t) => {
	withClaudeInstalled(t, { version: 1 });
	const eff = effectiveSettings();
	assert.equal(eff.models.strong, null);
	assert.equal(eff.agent.models.extractor, undefined);
	assert.equal(catalogDefaults(), null);
	assert.equal(readSettingsWithModelDefaults()?.models, undefined);
});
