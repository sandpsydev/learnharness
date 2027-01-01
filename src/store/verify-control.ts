/**
 * What the browser extension last reported and what the learner has asked it
 * to do (data/verify/extension.json). Kept in a file, not in memory, so an app
 * restart does not forget that the extension stopped, or why, or lose a
 * Resume press that the extension has not picked up yet. Small and sync, like
 * the other verify files; the loopback API and the routes may run in different
 * module instances, so the file is the only shared state.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";

const FILE = path.join(PATHS.data, "verify", "extension.json");

/** What the extension said about itself (POST /v1/status), validated. */
export interface StoredReport {
	automatic: boolean;
	/** The plain-English reason automatic asking has stopped (older extensions send only this). */
	paused?: string;
	state?: "working" | "retrying" | "stopped" | "limit";
	kind?: string;
	reason?: string;
	action?: string;
	/** What the extension actually saw (the longer, more technical words). */
	detail?: string;
	/** ISO times. */
	nextAt?: string;
	lastAnswerAt?: string;
	askedToday?: number;
	dailyCap?: number;
	asideCount?: number;
	reportedAt: string;
}

/** Something the learner pressed in the app; the extension picks it up at its next check. */
export interface ControlCommand {
	id: string;
	type: "resume" | "skip";
	itemId?: string;
	at: string;
}

export interface ControlFile {
	seenAt?: string;
	report?: StoredReport;
	commands: ControlCommand[];
}

export function readControl(): ControlFile {
	try {
		const parsed = JSON.parse(fs.readFileSync(FILE, "utf-8")) as Partial<ControlFile>;
		return { ...(parsed.seenAt ? { seenAt: parsed.seenAt } : {}), ...(parsed.report ? { report: parsed.report } : {}), commands: Array.isArray(parsed.commands) ? parsed.commands : [] };
	} catch {
		return { commands: [] };
	}
}

/** Read, change and save in one step (no awaits, so atomic in the event loop). */
export function updateControl<T>(change: (file: ControlFile) => T): T {
	const file = readControl();
	const result = change(file);
	fs.mkdirSync(path.dirname(FILE), { recursive: true });
	const tmp = `${FILE}.${process.pid}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify(file, null, "\t"), "utf-8");
	fs.renameSync(tmp, FILE);
	return result;
}
