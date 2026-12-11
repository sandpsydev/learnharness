import { chatGPTConnected } from "../agent/chatgpt-bridge.ts";
import { withClaudeDefaultSlots, type UserSettings } from "../core/settings.ts";
import { settingsStore } from "../store/settings.ts";
import { claudeCodeAvailable } from "./claude-code-config.ts";

/** Do empty model slots default to Claude right now? Only when there is no
 *  usable ChatGPT sign-in and Claude Code is switched on and installed. With
 *  Claude Code off the slots stay empty, so the app keeps asking the learner
 *  to set up a model instead of failing on a provider it cannot reach. */
export function claudeDefaultsActive(connected: () => boolean = chatGPTConnected, available: () => boolean = claudeCodeAvailable): boolean {
	return !connected() && available();
}

/** The settings record with the Claude defaults applied to empty model slots.
 *  For READING models only (engine wiring, slot gates, the Settings display):
 *  never write this back, or the defaults would become stored picks. */
export function withModelDefaults(record: UserSettings | null, active: boolean = claudeDefaultsActive()): UserSettings | null {
	if (!active) return record;
	return { ...(record ?? { version: 1 }), models: withClaudeDefaultSlots(record?.models) };
}

/** The stored record seen through the Claude defaults. */
export function readSettingsWithModelDefaults(): UserSettings | null {
	return withModelDefaults(settingsStore.readSettings());
}
