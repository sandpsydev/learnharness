/**
 * THE COMPOSITION ROOT for storage — the single place concrete store
 * adapters are wired. Everything else (core, services, agents) codes against
 * the port types in core/ports.ts and receives instances through this
 * module. Swapping the fs adapter for SQLite later changes exactly this
 * file (and the adapter implementations in src/store/).
 */

import { captureStore } from "../store/captures.ts";
import { chatStore } from "../store/chats.ts";
import { chatFolderStore } from "../store/chat-folders.ts";
import { graphStore } from "../store/graph.ts";
import { jobStore } from "../store/jobs.ts";
import { libraryStore } from "../store/library.ts";
import { placementStore } from "../store/placements.ts";
import { quizResultStore } from "../store/quiz-results.ts";
import { settingsStore } from "../store/settings.ts";
import { verifyStore } from "../store/verify.ts";
import { resolveSettings, type EffectiveSettings } from "../core/settings-resolution.ts";
import { syncCustomProvider } from "./custom-provider.ts";
import { readSettingsWithModelDefaults } from "./model-defaults.ts";
/** The wired adapters. Satisfies core/graph.ts's GraphDeps structurally. */
export const stores = {
	chatStore,
	chatFolderStore,
	graphStore,
	jobStore,
	settingsStore,
	libraryStore,
	verifyStore,
	captureStore,
	placementStore,
	quizResultStore,
};

export type Stores = typeof stores;

/**
 * The resolved view of the settings record (core/settings-resolution.ts):
 * every knob concrete over its factory default — EXCEPT MODELS (BYOK all
 * the way down, owner 2026-09-22): no factory pins exist, so unset model
 * slots resolve to null and per-need refusal gates fire downstream. Read
 * fresh on every call — the record is a small file and turns are rare, so
 * no caching layer (stale toggles after a settings PUT would be worse).
 */
export function effectiveSettings(): EffectiveSettings {
	return resolveSettings(readSettingsWithModelDefaults());
}

// Boot: register the custom endpoint (when configured) into piModels(); the
// POST /api/custom-provider route re-syncs after every connect.
syncCustomProvider();
