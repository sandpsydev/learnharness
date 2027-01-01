/**
 * THE VERIFY LOOP'S SERVER SIDE (medical fork, spec "Evidence sources for the
 * Changing tier"): what happens to the Expert AI queue after the teacher
 * writes it. The browser extension reaches these functions through the
 * loopback API (verify-api.ts); the app itself never contacts UpToDate.
 *
 *   queueSnapshot / markAsked / dismissItem — the queue the extension serves.
 *   receiveAnswer   — store the learner's returned answer (durable first),
 *                     then deliverAnswer in the background.
 *   deliverAnswer   — cross-check the PMIDs/DOIs through PubMed, then hand
 *                     the teacher a brief (compare, correct, cite, offer
 *                     Anki). Idempotent per item.
 *   receiveHighlight / deliverHighlight — the same for highlighted text.
 *
 * DELIVERY SEAM (named in the PR): a returned answer reaches the session
 * through the existing wake pipeline (server/jobs.ts) as a finished
 * "research" job whose brief is the answer — so queueing while the teacher
 * is mid-turn, waiting for an unanswered quiz, restarts, and crash recovery
 * all behave exactly like a researched brief. A dedicated message kind can
 * replace this later without touching the queue or the API.
 */

import {
	buildAnswerBrief,
	buildHighlightBrief,
	buildSubagentSteer,
	extractCitationIds,
	cleanVerifyReferences,
	VERIFY_LIMITS,
	type CitationCheck,
	type ExpertAiStatus,
	type ExpertAiStopped,
	type VerifyAsideKind,
	describeExpertAi,
	EXPERT_QUESTION_MAX_AGE_DAYS,
	EXPERT_ASKED_STALE_HOURS,
	type JobRecord,
	type ResearchResult,
	type VerifyAnswer,
	type VerifyHighlight,
	type VerifyItem,
	type VerifyReference,
} from "../core/contracts.ts";
import { fetchPubmedRecords } from "../agent/tools/literature.ts";
import { deliverJobResult } from "./jobs.ts";
import { readControl, updateControl, type ControlCommand, type StoredReport } from "../store/verify-control.ts";
import { stores } from "./stores.ts";

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Injection seams (tests run with no network). */
export interface VerifyDeps {
	fetchFn?: FetchLike;
	/** Hands a finished steer to the session. Default: the wake pipeline. */
	deliver?: typeof deliverJobResult;
	now?: () => Date;
}

/** The whole PubMed cross-check may take this long; past it, say so. */
const CROSSCHECK_BUDGET_MS = 25_000;

// ─── extension liveness (read by the evidence_sources tool) ─────────────────

interface LhVerifyGlobal {
	__lhVerifyLastSeen?: string;
}

/** The API calls this on every authenticated request. globalThis, because
 *  the API server and the routes are separate module instances. */
export function noteExtensionContact(now: Date = new Date()): void {
	(globalThis as typeof globalThis & LhVerifyGlobal).__lhVerifyLastSeen = now.toISOString();
}

/** When the extension last contacted the app: this run, or (from the saved
 *  report) an earlier one. */
export function extensionLastSeen(): string | null {
	const memory = (globalThis as typeof globalThis & LhVerifyGlobal).__lhVerifyLastSeen ?? null;
	const saved = readControl().seenAt ?? null;
	return memory && saved ? (memory > saved ? memory : saved) : (memory ?? saved);
}

/** What the extension last said about automatic asking (POST /v1/status). */
export type ExtensionReport = StoredReport;

const REPORT_STATES = ["working", "retrying", "stopped", "limit"] as const;

function shortText(raw: unknown, max: number): string | undefined {
	return typeof raw === "string" && raw.trim() ? raw.trim().slice(0, max) : undefined;
}
function isoOrUndefined(raw: unknown): string | undefined {
	return typeof raw === "string" && Number.isFinite(Date.parse(raw)) ? new Date(raw).toISOString() : undefined;
}
function countOrUndefined(raw: unknown): number | undefined {
	return typeof raw === "number" && Number.isInteger(raw) && raw >= 0 && raw <= 100_000 ? raw : undefined;
}

/** What the extension gets back from a status call: the presses it has not yet confirmed. */
export interface StatusReply {
	commands: Array<{ id: string; type: ControlCommand["type"]; itemId?: string }>;
}

/** Keep what the extension says about itself, and hand back what the learner
 *  pressed. `handled` lists command ids the extension has carried out. */
export function noteExtensionStatus(body: unknown, now: Date = new Date()): VerifyOutcome<StatusReply> {
	const input = (body ?? {}) as Record<string, unknown>;
	if (typeof input.automatic !== "boolean") return { ok: false, code: "invalid", message: '"automatic" must be true or false.' };
	if (input.state !== undefined && !(REPORT_STATES as readonly unknown[]).includes(input.state)) {
		return { ok: false, code: "invalid", message: `"state" must be one of ${REPORT_STATES.join(", ")}.` };
	}
	const handled = Array.isArray(input.handled) ? input.handled.filter((x): x is string => typeof x === "string").slice(0, 50) : [];
	const report: StoredReport = {
		automatic: input.automatic,
		...(shortText(input.paused, 1000) ? { paused: shortText(input.paused, 1000) } : {}),
		...(input.state ? { state: input.state as StoredReport["state"] } : {}),
		...(shortText(input.kind, 40) ? { kind: shortText(input.kind, 40) } : {}),
		...(shortText(input.reason, 1000) ? { reason: shortText(input.reason, 1000) } : {}),
		...(shortText(input.action, 1000) ? { action: shortText(input.action, 1000) } : {}),
		...(shortText(input.detail, 1000) ? { detail: shortText(input.detail, 1000) } : {}),
		...(isoOrUndefined(input.nextAt) ? { nextAt: isoOrUndefined(input.nextAt) } : {}),
		...(isoOrUndefined(input.lastAnswerAt) ? { lastAnswerAt: isoOrUndefined(input.lastAnswerAt) } : {}),
		...(countOrUndefined(input.askedToday) !== undefined ? { askedToday: countOrUndefined(input.askedToday) } : {}),
		...(countOrUndefined(input.dailyCap) !== undefined ? { dailyCap: countOrUndefined(input.dailyCap) } : {}),
		...(countOrUndefined(input.asideCount) !== undefined ? { asideCount: countOrUndefined(input.asideCount) } : {}),
		reportedAt: now.toISOString(),
	};
	const cutoff = now.getTime() - COMMAND_LIFETIME_MS;
	const commands = updateControl((file) => {
		file.report = report;
		file.seenAt = now.toISOString();
		file.commands = file.commands.filter((c) => !handled.includes(c.id) && Date.parse(c.at) > cutoff);
		return file.commands;
	});
	noteExtensionContact(now);
	return { ok: true, value: { commands: commands.map(({ id, type, itemId }) => ({ id, type, ...(itemId ? { itemId } : {}) })) } };
}

/** A press the extension has not confirmed for a day is dropped. */
const COMMAND_LIFETIME_MS = 24 * 60 * 60_000;

/** The counts behind the status, after expiry. */
function queueCounts() {
	const all = stores.verifyStore.listItems({ status: ["queued", "asked", "aside", "expired"] });
	const count = (status: VerifyItem["status"]) => all.filter((i) => i.status === status).length;
	return { waiting: count("queued"), asked: count("asked"), aside: count("aside"), expired: count("expired") };
}

function lastAnswerTime(): string | undefined {
	return stores.verifyStore
		.listItems({ status: ["answered"] })
		.reduce<string | undefined>((latest, i) => (i.answer && (!latest || i.answer.receivedAt > latest) ? i.answer.receivedAt : latest), undefined);
}

/** Everything the queue screen says about automatic asking, in plain words. */
export function expertAiStatus(now: Date = new Date(), upMs: number = process.uptime() * 1000): ExpertAiStatus {
	expireOldItems(now);
	const control = readControl();
	const lastAnswerAt = lastAnswerTime();
	return describeExpertAi({
		now,
		seenAt: extensionLastSeen(),
		upMs,
		...(control.report ? { report: control.report } : {}),
		counts: queueCounts(),
		...(lastAnswerAt ? { lastAnswerAt } : {}),
		resumePending: control.commands.some((c) => c.type === "resume"),
	});
}

/** Why waiting Expert AI questions are not going out, or null when nothing is
 *  waiting or the extension is at work. `upMs` = how long the app has run: a
 *  fresh start gives the extension time to check in. (The home banner.) */
export function expertAiStopped(now: Date = new Date(), upMs: number = process.uptime() * 1000): ExpertAiStopped | null {
	const status = expertAiStatus(now, upMs);
	if (status.waiting === 0) return null;
	const why = status.state === "silent" ? "silent" : status.state === "off" ? "off" : status.state === "stopped" ? "paused" : null;
	if (!why) return null;
	return {
		why,
		waiting: status.waiting,
		...(why === "paused" ? { reason: status.headline.replace(/^Stopped:\s*/, "") } : {}),
		...(status.action ? { action: status.action } : {}),
		...(status.lastAnswerAt ? { lastAnswerAt: status.lastAnswerAt } : {}),
	};
}

// ─── the queue the extension serves ─────────────────────────────────────────

export interface QueueEntry {
	id: string;
	chatId: string;
	chatTitle: string;
	prompt: string;
	status: VerifyItem["status"];
	createdAt: string;
}

/** Mark every question that waited longer than the limit without being asked as
 *  expired, and set aside every question that was sent long ago and never got an
 *  answer. Nothing is deleted: each stays in the list so the learner can see it,
 *  and a late answer to a set-aside question is still accepted. */
export function expireOldItems(now: Date = new Date()): number {
	const cutoff = now.getTime() - EXPERT_QUESTION_MAX_AGE_DAYS * 24 * 60 * 60_000;
	const staleCutoff = now.getTime() - EXPERT_ASKED_STALE_HOURS * 60 * 60_000;
	let changed = 0;
	for (const item of stores.verifyStore.listItems({ status: ["queued", "asked"] })) {
		if (item.status === "queued") {
			if (Date.parse(item.createdAt) >= cutoff) continue;
			stores.verifyStore.updateItem(item.id, { status: "expired", expiredAt: now.toISOString() });
		} else {
			const askedAt = Date.parse(item.askedAt ?? item.updatedAt);
			if (!(askedAt < staleCutoff)) continue;
			const day = new Date(askedAt).toISOString().slice(0, 10);
			stores.verifyStore.updateItem(item.id, { status: "aside", asideKind: "no-answer", asideReason: `Sent on ${day}.`, asideAt: now.toISOString() });
		}
		changed++;
	}
	return changed;
}

/** Questions the extension should offer: queued first, then asked (the
 *  learner may need to re-run one whose page was closed). Oldest first.
 *  Questions that waited too long are expired here, so a backlog never fires. */
export function queueSnapshot(now: Date = new Date()): QueueEntry[] {
	expireOldItems(now);
	const titles = new Map(stores.chatStore.listChats().map((c) => [c.id, c.title]));
	return stores.verifyStore
		.listItems({ status: ["queued", "asked"] })
		.filter((i) => titles.has(i.chatId))
		.map((i) => ({
			id: i.id,
			chatId: i.chatId,
			chatTitle: titles.get(i.chatId) ?? "",
			prompt: i.prompt,
			status: i.status,
			createdAt: i.createdAt,
		}));
}

/** A question that is not going out, and why, for the queue screen. */
export interface SetAsideEntry extends QueueEntry {
	/** What happened, in plain words. */
	note: string;
	at?: string;
}

const ASIDE_NOTES: Record<VerifyAsideKind, string> = {
	uncertain: "Could not confirm it was sent, so it was not asked again. Check Expert AI yourself if you want its answer.",
	failed: "It failed several times, so it was set aside to let the next question go.",
	"no-answer": "It was sent but no finished answer was seen in time.",
	prompt: "Its wording looks like it could contain personal data, so it was not sent. The teacher can ask it again, worded generically.",
};

/** Questions set aside for the learner and questions that expired, newest first. */
export function notAskedSnapshot(limit = 50): { aside: SetAsideEntry[]; expired: SetAsideEntry[] } {
	const titles = new Map(stores.chatStore.listChats().map((c) => [c.id, c.title]));
	const rows = (status: "aside" | "expired"): SetAsideEntry[] =>
		stores.verifyStore
			.listItems({ status: [status] })
			.filter((i) => titles.has(i.chatId))
			.reverse()
			.slice(0, limit)
			.map((i) => ({
				id: i.id,
				chatId: i.chatId,
				chatTitle: titles.get(i.chatId) ?? "",
				prompt: i.prompt,
				status: i.status,
				createdAt: i.createdAt,
				note:
					status === "aside"
						? `${i.asideReason ? `${i.asideReason} ` : ""}${ASIDE_NOTES[i.asideKind ?? "failed"]}`.trim()
						: `Waited more than ${EXPERT_QUESTION_MAX_AGE_DAYS} days, so it was not asked. It is kept here.`,
				...(status === "aside" ? (i.asideAt ? { at: i.asideAt } : {}) : i.expiredAt ? { at: i.expiredAt } : {}),
			}));
	return { aside: rows("aside"), expired: rows("expired") };
}

/** The next question after `afterId` ("Send & ask next"). Only `queued`
 *  ones: an `asked` item is already in flight. The same session's questions
 *  come first (the lesson that just got its answer), then anyone's oldest. */
export function nextQueued(afterId?: string): QueueEntry | null {
	const queued = queueSnapshot().filter((e) => e.status === "queued" && e.id !== afterId);
	const chatId = afterId ? stores.verifyStore.getItem(afterId)?.chatId : undefined;
	return queued.find((e) => e.chatId === chatId) ?? queued[0] ?? null;
}

export type VerifyOutcome<T> = { ok: true; value: T } | { ok: false; code: "not_found" | "invalid" | "conflict"; message: string };

export function markAsked(id: string): VerifyOutcome<VerifyItem> {
	const item = stores.verifyStore.getItem(id);
	if (!item) return { ok: false, code: "not_found", message: `No queued question ${id}.` };
	if (item.status === "answered" || item.status === "dismissed") {
		return { ok: false, code: "conflict", message: `Question ${id} is already ${item.status}.` };
	}
	const next = stores.verifyStore.updateItem(id, { status: "asked", askedAt: new Date().toISOString() });
	return { ok: true, value: next ?? item };
}

export function dismissItem(id: string): VerifyOutcome<VerifyItem> {
	const item = stores.verifyStore.getItem(id);
	if (!item) return { ok: false, code: "not_found", message: `No queued question ${id}.` };
	if (item.status === "answered") return { ok: false, code: "conflict", message: `Question ${id} is already answered.` };
	return { ok: true, value: stores.verifyStore.updateItem(id, { status: "dismissed" }) ?? item };
}

/** The extension could not finish this question and set it aside, so the queue
 *  goes on without it. It is never asked again on its own. */
export function asideItem(id: string, body: unknown, now: Date = new Date()): VerifyOutcome<VerifyItem> {
	const item = stores.verifyStore.getItem(id);
	if (!item) return { ok: false, code: "not_found", message: `No queued question ${id}.` };
	if (item.status === "answered") return { ok: false, code: "conflict", message: `Question ${id} is already answered.` };
	const { kind, reason } = (body ?? {}) as { kind?: unknown; reason?: unknown };
	if (kind !== "uncertain" && kind !== "failed" && kind !== "no-answer" && kind !== "prompt") {
		return { ok: false, code: "invalid", message: '"kind" must be uncertain, failed, no-answer or prompt.' };
	}
	// A question the learner already skipped stays skipped.
	if (item.status === "dismissed") return { ok: true, value: item };
	const why = shortText(reason, 500);
	return {
		ok: true,
		value: stores.verifyStore.updateItem(id, { status: "aside", asideKind: kind, ...(why ? { asideReason: why } : {}), asideAt: now.toISOString() }) ?? item,
	};
}

// ─── what the learner presses ───────────────────────────────────────────────

export type ControlOutcome = VerifyOutcome<{ cleared?: number }>;

/** Resume / Try again, Skip this question and Clear old questions. Skip and Clear
 *  change the list at once; every press that the extension must know about is
 *  kept until it confirms it at its next check. */
export function applyControl(control: unknown, now: Date = new Date()): ControlOutcome {
	const input = (control ?? {}) as { action?: unknown; id?: unknown };
	const at = now.toISOString();
	const command = (type: ControlCommand["type"], itemId?: string): ControlCommand => ({
		id: `cmd_${now.getTime().toString(36)}_${crypto.randomUUID().slice(0, 8)}`,
		type,
		at,
		...(itemId ? { itemId } : {}),
	});
	if (input.action === "resume") {
		updateControl((file) => {
			if (!file.commands.some((c) => c.type === "resume")) file.commands.push(command("resume"));
		});
		return { ok: true, value: {} };
	}
	if (input.action === "skip") {
		if (typeof input.id !== "string" || !/^[A-Za-z0-9_-]+$/.test(input.id)) return { ok: false, code: "invalid", message: '"id" must name a question.' };
		const done = dismissItem(input.id);
		if (!done.ok) return done;
		updateControl((file) => {
			file.commands.push(command("skip", (done.value as VerifyItem).id));
		});
		return { ok: true, value: {} };
	}
	if (input.action === "clear-old") {
		expireOldItems(now);
		let cleared = 0;
		for (const item of stores.verifyStore.listItems({ status: ["expired"] })) {
			stores.verifyStore.updateItem(item.id, { status: "dismissed" });
			cleared++;
		}
		return { ok: true, value: { cleared } };
	}
	return { ok: false, code: "invalid", message: '"action" must be resume, skip or clear-old.' };
}

// ─── payload validation (shared by the API and tests) ───────────────────────

function cleanText(raw: unknown, max: number): string | null {
	if (typeof raw !== "string") return null;
	const text = raw.trim();
	return text.length > 0 && text.length <= max ? text : null;
}

function httpUrl(raw: unknown): string | undefined | null {
	if (raw === undefined) return undefined;
	return typeof raw === "string" && /^https?:\/\//i.test(raw) && raw.length <= 2000 ? raw : null;
}

// ─── returned answers ───────────────────────────────────────────────────────

/** Store the learner's returned answer. Durable BEFORE anything slow runs:
 *  the caller then fires deliverAnswer in the background. Re-sending an
 *  already-answered question is a conflict, not a second delivery. */
export function receiveAnswer(id: string, body: unknown, now: Date = new Date()): VerifyOutcome<VerifyItem> {
	const item = stores.verifyStore.getItem(id);
	if (!item) return { ok: false, code: "not_found", message: `No queued question ${id}.` };
	if (item.status === "answered") return { ok: false, code: "conflict", message: `Question ${id} was already answered.` };
	if (!body || typeof body !== "object") return { ok: false, code: "invalid", message: "Body must be a JSON object." };
	const { text, references, sourceUrl } = body as { text?: unknown; references?: unknown; sourceUrl?: unknown };
	const answerText = cleanText(text, VERIFY_LIMITS.answerChars);
	if (!answerText) {
		return { ok: false, code: "invalid", message: `"text" must be a non-empty string up to ${VERIFY_LIMITS.answerChars} characters.` };
	}
	const refs = cleanVerifyReferences(references);
	if (!refs) return { ok: false, code: "invalid", message: `"references" must be an array of sources with a title or http(s) URL (max ${VERIFY_LIMITS.maxReferences}).` };
	const source = httpUrl(sourceUrl);
	if (source === null) return { ok: false, code: "invalid", message: '"sourceUrl" must be an http(s) URL.' };
	const answer: VerifyAnswer = {
		text: answerText,
		references: refs,
		...(source ? { sourceUrl: source } : {}),
		receivedAt: now.toISOString(),
	};
	const next = stores.verifyStore.updateItem(id, { status: "answered", answer });
	return { ok: true, value: next ?? item };
}

/** PubMed cross-check of every PMID/DOI in the answer and its reference
 *  links. A lookup that cannot run is reported as failed — never as a pass. */
async function crosscheck(
	answer: VerifyAnswer,
	fetchFn: FetchLike | undefined,
): Promise<{ checks: CitationCheck[]; failed: boolean }> {
	const ids = extractCitationIds(answer.text, ...answer.references.flatMap((r) => [r.url ?? "", r.title ?? "", r.section ?? "", r.pmid ? `PMID ${r.pmid}` : "", r.doi ?? ""]));
	if (ids.pmids.length === 0 && ids.dois.length === 0) return { checks: [], failed: false };
	try {
		const lookup = await Promise.race([
			fetchPubmedRecords(ids, fetchFn),
			new Promise<never>((_, reject) => setTimeout(() => reject(new Error("PubMed cross-check timed out")), CROSSCHECK_BUDGET_MS).unref()),
		]);
		const checks: CitationCheck[] = [];
		for (const pmid of ids.pmids) {
			const rec = lookup.records.find((r) => r.pmid === pmid);
			checks.push({ kind: "pmid", id: pmid, found: !lookup.missingPmids.includes(pmid), ...(rec ? { title: rec.title, journal: rec.journal, year: rec.year } : {}) });
		}
		for (const doi of ids.dois) {
			const rec = lookup.records.find((r) => r.doi === doi);
			checks.push({ kind: "doi", id: doi, found: !lookup.missingDois.includes(doi), ...(rec ? { title: rec.title, journal: rec.journal, year: rec.year } : {}) });
		}
		return { checks, failed: false };
	} catch (err) {
		console.error("[verify] PubMed cross-check unavailable:", err instanceof Error ? err.message : err);
		return { checks: [], failed: true };
	}
}

/** Queue a finished brief for a session (see DELIVERY SEAM, above).
 *  Idempotent per `key`: a repeat finds the job and re-offers only what is
 *  still undelivered. Returns the job id. */
function deliverBrief(
	chatId: string,
	key: string,
	question: string,
	context: string,
	brief: string,
	sources: ResearchResult["sources"],
	deliver: typeof deliverJobResult,
): string {
	const { jobStore } = stores;
	const existing = jobStore.findJobByToolCallId(chatId, key);
	const result: ResearchResult = { brief, sources };
	let job: JobRecord = existing ?? jobStore.createJob({ kind: "research", chatId, toolCallId: key, input: { question, context }, activity: "evidence received" });
	if (job.status === "running" && !job.result) {
		// No awaits between create and finish: no worker, nothing to recover.
		job = jobStore.updateJob(job.id, {
			result,
			status: "done",
			activity: "finished",
			delivery: { kind: "result", status: "pending" },
		}) ?? job;
	}
	if (job.delivery?.status === "pending") {
		void deliver(buildSubagentSteer(job, (job.result as ResearchResult | undefined) ?? result)).catch((err: unknown) => {
			console.error(`[verify ${key}] pending delivery:`, err);
		});
	}
	return job.id;
}

function sourcesFor(refs: readonly VerifyReference[], checks: readonly CitationCheck[], extra?: VerifyReference): ResearchResult["sources"] {
	const seen = new Set<string>();
	const out: ResearchResult["sources"] = [];
	const add = (title: string, url: string) => {
		if (!seen.has(url)) {
			seen.add(url);
			out.push({ title, url });
		}
	};
	if (extra?.url) add(extra.title ?? extra.url, extra.url);
	for (const r of refs) if (r.url) add(r.title ?? r.url, r.url);
	for (const c of checks) {
		if (c.found && c.kind === "pmid") add(c.title ?? `PMID ${c.id}`, `https://pubmed.ncbi.nlm.nih.gov/${c.id}/`);
	}
	return out;
}

/** Cross-check an answered item's citations and hand the teacher its brief.
 *  Safe to call again (crash recovery): the job is found by key. */
export async function deliverAnswer(id: string, deps: VerifyDeps = {}): Promise<VerifyItem | null> {
	const item = stores.verifyStore.getItem(id);
	if (!item?.answer || item.status !== "answered") return item;
	if (!stores.chatStore.getChat(item.chatId)) return item; // the session is gone
	const checked = item.citationChecks ? { checks: item.citationChecks, failed: false } : await crosscheck(item.answer, deps.fetchFn);
	const brief = buildAnswerBrief(item, item.answer, checked.checks, checked.failed);
	const sources = sourcesFor(item.answer.references, checked.checks, item.answer.sourceUrl ? { url: item.answer.sourceUrl, title: "UpToDate Expert AI" } : undefined);
	const jobId = deliverBrief(item.chatId, `verify_${item.id}`, item.prompt, "UpToDate Expert AI answer returned by the learner", brief, sources, deps.deliver ?? deliverJobResult);
	return stores.verifyStore.updateItem(id, { deliveryJobId: jobId, ...(checked.failed ? {} : { citationChecks: checked.checks }) });
}

// ─── highlights ─────────────────────────────────────────────────────────────

/** The session a highlight lands in: the one named, else the most recently
 *  active teaching session. */
function highlightTarget(chatId: unknown): string | null {
	if (typeof chatId === "string" && stores.chatStore.getChat(chatId)) return chatId;
	const recent = stores.chatStore.listChats().find((c) => c.kind !== "practice");
	return recent?.id ?? null;
}

export function receiveHighlight(body: unknown, now: Date = new Date()): VerifyOutcome<VerifyHighlight> {
	if (!body || typeof body !== "object") return { ok: false, code: "invalid", message: "Body must be a JSON object." };
	const { text, url, title, references, chatId } = body as Record<string, unknown>;
	const highlighted = cleanText(text, VERIFY_LIMITS.highlightChars);
	if (!highlighted) return { ok: false, code: "invalid", message: `"text" must be a non-empty string up to ${VERIFY_LIMITS.highlightChars} characters.` };
	const page = httpUrl(url);
	if (!page) return { ok: false, code: "invalid", message: '"url" must be the page\'s http(s) URL.' };
	if (title !== undefined && typeof title !== "string") return { ok: false, code: "invalid", message: '"title" must be a string.' };
	const refs = cleanVerifyReferences(references);
	if (!refs) return { ok: false, code: "invalid", message: `"references" must be an array of sources with a title or http(s) URL (max ${VERIFY_LIMITS.maxReferences}).` };
	const target = highlightTarget(chatId);
	if (!target) return { ok: false, code: "conflict", message: "There is no session to send this to — start one in LearnHarness first." };
	return {
		ok: true,
		value: stores.verifyStore.addHighlight({
			chatId: target,
			text: highlighted,
			url: page,
			...(title ? { title: title.slice(0, 300) } : {}),
			references: refs,
			receivedAt: now.toISOString(),
		}),
	};
}

export function deliverHighlight(id: string, deps: VerifyDeps = {}): VerifyHighlight | null {
	const h = stores.verifyStore.getHighlight(id);
	if (!h || !stores.chatStore.getChat(h.chatId)) return h;
	const brief = buildHighlightBrief(h);
	const jobId = deliverBrief(h.chatId, `highlight_${h.id}`, `Highlighted text from ${h.url}`, "Text the learner highlighted in their browser", brief, sourcesFor(h.references, [], { url: h.url, title: h.title }), deps.deliver ?? deliverJobResult);
	return stores.verifyStore.updateHighlight(id, { deliveryJobId: jobId });
}

// ─── startup recovery ───────────────────────────────────────────────────────

/** Re-offer anything answered but never handed to a session (the process
 *  died between the store write and the delivery). The wake pipeline owns
 *  everything after that point. */
export async function redeliverPending(deps: VerifyDeps = {}): Promise<void> {
	for (const item of stores.verifyStore.listItems({ status: ["answered"] })) {
		if (!item.deliveryJobId) await deliverAnswer(item.id, deps).catch((e: unknown) => console.error("[verify] redelivery failed:", e));
	}
}
