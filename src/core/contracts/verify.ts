/**
 * Evidence-verification contracts — the Expert AI question queue, the
 * highlights the browser extension sends back, and the pure helpers around
 * them (medical fork, spec "Evidence sources for the Changing tier").
 *
 * THE LOOP (owner's design): the teacher writes self-contained, generic
 * questions into a queue; the learner's browser extension runs them ONE AT A
 * TIME, automatically when enabled or by a manual click, in a logged-in
 * Expert AI tab, and sends each answer (text + reference links) back through
 * the loopback API (src/server/verify-api.ts, docs/verify-api.md). The app
 * itself NEVER contacts UpToDate. Management claims taught before their
 * check are provisional; when the answer arrives the teacher is steered to
 * compare, correct, and cite.
 *
 * Pure types + tiny pure helpers (browser-safe, no imports).
 */

// ─── The queue ──────────────────────────────────────────────────────────────

/** queued → asked (the extension filled the prompt in) → answered (the
 *  learner sent the answer back). dismissed = the learner skipped it.
 *  aside = the extension could not finish it and set it aside for the learner
 *  (it is never asked again on its own). expired = it waited longer than
 *  EXPERT_QUESTION_MAX_AGE_DAYS without being asked, so it is kept but not asked. */
export type VerifyStatus = "queued" | "asked" | "answered" | "dismissed" | "aside" | "expired";

/** A question not asked after this many days is expired, not asked: a lesson that
 *  old has moved on, and a backlog of them must not fire when the extension returns. */
export const EXPERT_QUESTION_MAX_AGE_DAYS = 7;

/** A question that was sent and has had no answer for this long is set aside:
 *  the extension gives up on an answer long before this, so nothing is coming. */
export const EXPERT_ASKED_STALE_HOURS = 48;

/** Why the extension set a question aside instead of stopping the whole queue. */
export type VerifyAsideKind = "uncertain" | "failed" | "no-answer" | "prompt";

/** Why automatic asking is stopped and only a person can fix it. */
export type ExpertAiStopKind = "signed-out" | "access" | "popup" | "layout" | "hidden" | "unreachable";

/** What the extension last said it is doing. */
export type ExpertAiExtensionState = "working" | "retrying" | "stopped" | "limit";

/** What the learner sees, in one word. */
export type ExpertAiState = "working" | "idle" | "retrying" | "stopped" | "limit" | "off" | "silent";

/** Questions are waiting and nothing is asking them. `silent` = the browser
 *  extension has not checked in; `paused` carries the extension's own reason. */
export interface ExpertAiStopped {
	why: "silent" | "off" | "paused";
	waiting: number;
	reason?: string;
	/** What to do about it, in plain words. */
	action?: string;
	lastAnswerAt?: string;
}

/** What the learner is told about automatic asking, in plain words, on any device. */
export interface ExpertAiStatus {
	state: ExpertAiState;
	/** One sentence: what is happening. */
	headline: string;
	/** What to do, when anything is needed. */
	action?: string;
	/** What the extension actually saw, for when the short words are not enough. */
	detail?: string;
	lastAnswerAt?: string;
	/** When the next try or the next question is due. */
	nextAt?: string;
	waiting: number;
	asked: number;
	aside: number;
	expired: number;
	askedToday?: number;
	dailyCap?: number;
	/** Show Resume / Try again. */
	canResume: boolean;
	/** A Resume or Try again press is waiting for the extension's next check. */
	resumePending: boolean;
}

/** What the learner may press. The extension picks each one up at its next check. */
export type ExpertAiControl =
	| { action: "resume" }
	| { action: "skip"; id: string }
	| { action: "clear-old" };

/** A source returned by the learner. Inspected UpToDate topic cards carry
 * title + section but no link; legacy URL references remain valid. */
export interface VerifyReference {
	title?: string;
	url?: string;
	type?: string;
	section?: string;
	pmid?: string;
	doi?: string;
}

/** Shared validation for the extension and local API; never invent a URL. */
export function cleanVerifyReferences(raw: unknown): VerifyReference[] | null {
	if (raw === undefined) return [];
	if (!Array.isArray(raw) || raw.length > VERIFY_LIMITS.maxReferences) return null;
	const out: VerifyReference[] = [];
	for (const value of raw) {
		if (!value || typeof value !== "object") return null;
		const ref: VerifyReference = {};
		for (const field of ["title", "url", "type", "section", "pmid", "doi"] as const) {
			const text = value[field];
			if (text === undefined) continue;
			if (typeof text !== "string" || !text.trim() || text.length > 2000) return null;
			ref[field] = text.trim();
		}
		if (!ref.url && !ref.title) return null;
		if (ref.url) {
			try { if (!["http:", "https:"].includes(new URL(ref.url).protocol)) return null; } catch { return null; }
		}
		if (ref.pmid && !/^\d{4,9}$/.test(ref.pmid)) return null;
		if (ref.doi && !/^10\.\d{4,9}\/\S+$/i.test(ref.doi)) return null;
		out.push(ref);
	}
	return out;
}

export function formatVerifyReference(ref: VerifyReference): string {
	return [ref.type ? `(${ref.type})` : "", ref.title, ref.section, ref.url,
		ref.pmid ? `PMID ${ref.pmid}` : "", ref.doi ? `DOI ${ref.doi}` : ""].filter(Boolean).join(" — ");
}

/** The learner's returned Expert AI answer. */
export interface VerifyAnswer {
	text: string;
	references: VerifyReference[];
	/** The page the answer was sent from, when the extension says. */
	sourceUrl?: string;
	/** ISO timestamp the app received it. */
	receivedAt: string;
}

/** One PubMed cross-check of an ID found in an answer. */
export interface CitationCheck {
	kind: "pmid" | "doi";
	id: string;
	/** True when PubMed returned a record for it. */
	found: boolean;
	title?: string;
	journal?: string;
	year?: string;
}

export interface VerifyItem {
	id: string;
	chatId: string;
	/** The self-contained, generic question for Expert AI. */
	prompt: string;
	/** The management claim being taught PROVISIONALLY while this waits —
	 *  what the teacher will compare against the answer when it arrives. */
	provisionalClaim?: string;
	status: VerifyStatus;
	createdAt: string;
	updatedAt: string;
	askedAt?: string;
	/** Set aside by the extension (status "aside"): why, in plain words, and when. */
	asideKind?: VerifyAsideKind;
	asideReason?: string;
	asideAt?: string;
	/** When it was marked expired (status "expired"). Nothing is deleted. */
	expiredAt?: string;
	answer?: VerifyAnswer;
	/** PubMed cross-check of the PMIDs/DOIs found in the answer. */
	citationChecks?: CitationCheck[];
	/** The job record that carries the answer to the teacher (set once the
	 *  delivery to the session has been queued). */
	deliveryJobId?: string;
}

/** Text the learner highlighted on any page and sent to the app. */
export interface VerifyHighlight {
	id: string;
	/** The session it was delivered to. */
	chatId: string;
	text: string;
	/** The page it came from. */
	url: string;
	title?: string;
	references: VerifyReference[];
	receivedAt: string;
	deliveryJobId?: string;
}

// ─── What the learner is told about automatic asking ───────────────────────

/** One short sentence for each reason automatic asking stops. */
export const EXPERT_AI_STOP_REASONS: Record<ExpertAiStopKind, string> = {
	"signed-out": "Expert AI is asking for a sign-in.",
	access: "Expert AI says this browser has no access.",
	popup: "Expert AI is showing a notice that needs you on the Mac.",
	layout: "Expert AI's page no longer looks the way the extension expects.",
	hidden: "The Expert AI window on the Mac is hidden.",
	unreachable: "Expert AI's page could not be opened or did not respond.",
};

/** What to do about each of them, in plain words. */
export const EXPERT_AI_STOP_ACTIONS: Record<ExpertAiStopKind, string> = {
	"signed-out":
		"Press Try again first: within a minute it opens a fresh sign-in page in the separate Expert AI window on the Mac (an old sign-in page expires). Sign in there, or in any tab of the same Chrome profile, and tick “Stay signed in”. Remote desktop from another device is fine. The extension never signs in for you; it carries on by itself once the page works.",
	access:
		"Expert AI is showing its no-access notice. Sign in and use the university network (or its VPN) on the Mac, then press Try again. The extension never works around an access limit.",
	popup:
		"Expert AI is showing a notice or pop-up (for example one with Accept and Decline, which can come back after a sign-in). Read and answer it yourself in the Expert AI window on the Mac; remote desktop is fine. The extension never clicks it. Then press Try again, or wait for the next quiet check.",
	layout:
		"Expert AI's page did not look the way the extension expects, several times in a row. Open the Expert AI window on the Mac and look: a notice or security check to clear, or a redesigned page that needs a new extension build. Then press Try again.",
	hidden:
		"The Expert AI window on the Mac is minimized or completely covered, so the site will not enable Send. Show the window, then press Try again.",
	unreachable:
		"Nothing to do unless it lasts: this is usually the network or the site, and no question was lost. It keeps checking by itself, less often. If it lasts, look at the Mac's network and the Expert AI window, then press Try again.",
};

export const EXPERT_AI_SILENT_AFTER_MS = 10 * 60_000;

/** What the extension last reported (the parts the wording needs). */
export interface ExpertAiReportView {
	automatic: boolean;
	paused?: string;
	state?: ExpertAiExtensionState;
	kind?: string;
	reason?: string;
	action?: string;
	detail?: string;
	nextAt?: string;
	lastAnswerAt?: string;
	askedToday?: number;
	dailyCap?: number;
}

/** The one place that turns the extension's report and the queue counts into the
 *  words and buttons the learner sees, so the Mac and the phone always agree. */
export function describeExpertAi(input: {
	now: Date;
	/** When the extension last contacted the app, or null if never this run. */
	seenAt: string | null;
	/** How long the app has run; a fresh start gives the extension time to check in. */
	upMs: number;
	report?: ExpertAiReportView;
	counts: { waiting: number; asked: number; aside: number; expired: number };
	lastAnswerAt?: string;
	resumePending: boolean;
}): ExpertAiStatus {
	const { now, seenAt, report, counts } = input;
	const base = {
		waiting: counts.waiting,
		asked: counts.asked,
		aside: counts.aside,
		expired: counts.expired,
		...(report?.lastAnswerAt || input.lastAnswerAt ? { lastAnswerAt: [report?.lastAnswerAt, input.lastAnswerAt].filter((x): x is string => Boolean(x)).sort().at(-1) } : {}),
		...(report?.askedToday !== undefined ? { askedToday: report.askedToday } : {}),
		...(report?.dailyCap !== undefined ? { dailyCap: report.dailyCap } : {}),
		resumePending: input.resumePending,
	};
	const silent = seenAt ? now.getTime() - Date.parse(seenAt) > EXPERT_AI_SILENT_AFTER_MS : input.upMs > EXPERT_AI_SILENT_AFTER_MS;
	if (silent) {
		return {
			...base,
			state: "silent",
			headline: "The Chrome extension has not checked in.",
			action: "Chrome may be closed, or the Mac asleep. Open Chrome on the Mac (you can do it over remote desktop); the extension carries on by itself once it is running. Try again is picked up as soon as it checks in.",
			canResume: true,
		};
	}
	if (report && !report.automatic) {
		return { ...base, state: "off", headline: "Automatic asking is switched off.", action: "Switch it on in the Chrome extension's settings on the Mac.", canResume: false };
	}
	if (report && (report.state === "stopped" || (report.state === undefined && report.paused))) {
		const kind = report.kind as ExpertAiStopKind | undefined;
		const action = report.action ?? (kind && EXPERT_AI_STOP_ACTIONS[kind]) ?? "Open the Chrome extension on the Mac and follow what it says, then press Try again.";
		return {
			...base,
			state: "stopped",
			headline: `Stopped: ${(report.reason ?? report.paused ?? "the extension needs a person.").replace(/^Stopped:\s*/i, "")}`,
			action,
			...(report.detail ? { detail: report.detail } : {}),
			...(report.nextAt ? { nextAt: report.nextAt } : {}),
			canResume: true,
		};
	}
	if (report?.state === "retrying") {
		return {
			...base,
			state: "retrying",
			headline: `Trying again shortly: ${report.reason ?? "a temporary problem."}`,
			...(report.nextAt ? { nextAt: report.nextAt } : {}),
			canResume: true,
		};
	}
	if (report?.state === "limit") {
		return {
			...base,
			state: "limit",
			headline: `Today's limit of ${report.dailyCap ?? "a few"} questions is reached, to stay gentle on Expert AI. It carries on tomorrow.`,
			...(report.nextAt ? { nextAt: report.nextAt } : {}),
			canResume: false,
		};
	}
	const idle = counts.waiting === 0 && counts.asked === 0;
	return {
		...base,
		state: idle ? "idle" : "working",
		headline: idle ? "Working. Nothing is waiting." : counts.asked > 0 ? "Working. A question is out and its answer will come back by itself." : "Working. Questions go out one at a time, spaced apart.",
		...(report?.nextAt && !idle ? { nextAt: report.nextAt } : {}),
		canResume: false,
	};
}

// ─── Limits (the API contract's numbers) ────────────────────────────────────

export const VERIFY_LIMITS = {
	/** Longest prompt the teacher may queue (Expert AI's own box is short). */
	promptChars: 1500,
	/** Longest returned answer / highlight the app accepts. */
	answerChars: 60_000,
	highlightChars: 20_000,
	maxReferences: 100,
	/** Most questions one verify_queue call may add. */
	perCall: 12,
} as const;

// ─── The no-identifiers guard ───────────────────────────────────────────────
//
// Expert AI's page warns "Do not input any personal data, including PHI".
// The PROMPT rule is primary (the teacher never writes identifiers, even when
// the learner mentions a real patient); this is the cheap mechanical backstop
// that bounces the obvious shapes back to the teacher to rewrite. It is a
// guard, not a guarantee — a name written as an ordinary word cannot be
// detected by pattern.

const IDENTIFIER_PATTERNS: Array<{ re: RegExp; problem: string }> = [
	{ re: /[\w.+-]+@[\w-]+\.[\w.-]+/, problem: "contains an email address" },
	{
		re: /(?:\+?\d{1,3}[\s.-]?)?\(?\d{2,4}\)?[\s.-]\d{3,4}[\s.-]\d{3,4}/,
		problem: "contains a phone-number-like sequence",
	},
	{ re: /\d{6,}/, problem: "contains a long digit run (hospital number / ID number / phone)" },
	{
		re: /\b(?:HN|MRN|AN|NHS|CPR|SSN)\b\s*[:#.-]?\s*\d/i,
		problem: "contains a hospital / record number",
	},
	{
		re: /\b(?:hospital|medical record|patient|national id|passport)\s*(?:number|no\.?|id|#)/i,
		problem: "mentions a hospital / record / ID number",
	},
	{ re: /\b(?:DOB|date of birth|born on)\b/i, problem: "contains a date of birth" },
	{
		re: /\b\d{1,2}[/.-]\d{1,2}[/.-](?:\d{2}|\d{4})\b/,
		problem: "contains a calendar date (dates of care can identify a patient)",
	},
	{
		re: /\b(?:Mr|Mrs|Ms|Miss|Khun|Nong)\.?\s+[A-Z][a-z]+/,
		problem: "appears to name a person",
	},
	{ re: /(?:นาย|นาง|นางสาว|คุณ)\s*[฀-๿]{2,}/, problem: "appears to name a person" },
	{
		re: /\b(?:patient|pt)\s+(?:named|called)\s+\S+/i,
		problem: "appears to name the patient",
	},
];

/** Why a prompt may not go to Expert AI as written (empty = looks clean). */
export function identifierProblems(prompt: string): string[] {
	const problems: string[] = [];
	for (const { re, problem } of IDENTIFIER_PATTERNS) {
		if (re.test(prompt) && !problems.includes(problem)) problems.push(problem);
	}
	return problems;
}

/** Every reason a queued prompt is refused (empty = acceptable). */
export function verifyPromptProblems(prompt: string): string[] {
	const problems: string[] = [];
	const trimmed = prompt.trim();
	if (trimmed.length === 0) problems.push("prompt is empty");
	if (trimmed.length > VERIFY_LIMITS.promptChars) {
		problems.push(`prompt is ${trimmed.length} characters; keep it under ${VERIFY_LIMITS.promptChars}`);
	}
	for (const p of identifierProblems(trimmed)) {
		problems.push(`${p} — Expert AI forbids personal data. Rewrite it generic ("a 58-year-old man…").`);
	}
	return problems;
}

// ─── Citation ids in returned text ──────────────────────────────────────────

const PMID_RES = [
	/\bPMID\s*[:#]?\s*(\d{4,9})\b/gi,
	/pubmed\.ncbi\.nlm\.nih\.gov\/(\d{4,9})/gi,
	/ncbi\.nlm\.nih\.gov\/pubmed\/(\d{4,9})/gi,
];
const DOI_RE = /\b10\.\d{4,9}\/[^\s<>"'\])},;]+/gi;

/** PMIDs and DOIs mentioned anywhere in the given texts (deduped, in
 *  order of first appearance; DOIs lower-cased, trailing punctuation
 *  trimmed). */
export function extractCitationIds(...texts: string[]): { pmids: string[]; dois: string[] } {
	const pmids: string[] = [];
	const dois: string[] = [];
	for (const text of texts) {
		for (const re of PMID_RES) {
			for (const m of text.matchAll(re)) if (m[1] && !pmids.includes(m[1])) pmids.push(m[1]);
		}
		for (const m of text.matchAll(DOI_RE)) {
			const doi = m[0].replace(/[.:;]+$/, "").toLowerCase();
			if (!dois.includes(doi)) dois.push(doi);
		}
	}
	return { pmids, dois };
}

// ─── What the teacher reads when an answer arrives ──────────────────────────

/** The citation form the teacher uses after a correction (spec: "UpToDate
 *  Expert AI, [date]"). */
export function expertAiCitation(isoDate: string): string {
	return `UpToDate Expert AI, ${isoDate.slice(0, 10)}`;
}

/** Offer hook for Anki (spec: "key points are offered for Anki (offer hook
 *  only)"). The learner turns the offer into cards with the session's "Make
 *  Anki cards…" action (docs/medical-spec.md Phase 5); the teacher only
 *  offers and points there, and never makes or sends cards itself. */
export const ANKI_OFFER_INSTRUCTION =
	'If you passed something on, you may then offer, in one short line, to save the key points for Anki, and say the learner can do it with "Make Anki cards…" (right-click this session in the session list). Offer only — you cannot make or send cards, so do not write cards yourself.';

function checkLine(c: CitationCheck): string {
	const label = c.kind === "pmid" ? `PMID ${c.id}` : `DOI ${c.id}`;
	if (!c.found) return `- ${label}: NOT FOUND in PubMed — treat this citation as unverified.`;
	const where = [c.journal, c.year].filter(Boolean).join(", ");
	return `- ${label}: found — "${c.title ?? "(no title)"}"${where ? ` (${where})` : ""}.`;
}

/** The "PubMed cross-check" section of a brief. `checked` false = the
 *  lookup itself failed (offline / PubMed down): say so, never imply a pass. */
function crosscheckSection(checks: readonly CitationCheck[], lookupFailed: boolean): string {
	if (lookupFailed) {
		return "PubMed cross-check: could not reach PubMed, so the citations above are UNVERIFIED. Say so plainly if you rely on them.";
	}
	if (checks.length === 0) return "PubMed cross-check: the answer cites no PMIDs or DOIs, so there was nothing to cross-check.";
	return `PubMed cross-check of the citations in the answer:\n${checks.map(checkLine).join("\n")}`;
}

/** The brief a returned Expert AI answer becomes in the teacher's session. */
export function buildAnswerBrief(
	item: Pick<VerifyItem, "prompt" | "provisionalClaim">,
	answer: VerifyAnswer,
	checks: readonly CitationCheck[],
	lookupFailed: boolean,
): string {
	const cite = expertAiCitation(answer.receivedAt);
	const refs =
		answer.references.length > 0
			? answer.references.map((r) => `- ${formatVerifyReference(r)}`).join("\n")
			: "(none sent)";
	return [
		`UpToDate Expert AI answered a question you queued (received ${answer.receivedAt.slice(0, 10)}). The browser extension returned the answer.`,
		`Question asked:\n${item.prompt}`,
		item.provisionalClaim
			? `What you taught provisionally while waiting:\n${item.provisionalClaim}`
			: "You did not record a provisional claim for this question.",
		`Expert AI's answer:\n${answer.text}`,
		`Sources it gave (UpToDate topics are cited by title and section; inline source IDs are omitted because their mapping to these sources is unknown):\n${refs}`,
		crosscheckSection(checks, lookupFailed),
		[
			"This is for you, not the learner. Decide what this learner needs from it for this lesson, and compare it with what you taught. If anything differs from what you taught, correct it plainly and cite it as " +
				`"${cite}". If it adds a must-know point they would miss, pass it on in a line or two, cited the same way. If it agrees or adds nothing they need, say nothing about it (no "confirmed") and cite the claim as "${cite}" where you next use it.`,
			"Expert AI is an experimental Gen-AI pilot — if a reference it cites was NOT FOUND above, say that claim stays unverified instead of presenting it as settled.",
			ANKI_OFFER_INSTRUCTION,
		].join(" "),
	].join("\n\n");
}

/** The brief a highlight becomes. */
export function buildHighlightBrief(h: Pick<VerifyHighlight, "text" | "url" | "title" | "references" | "receivedAt">): string {
	const refs =
		h.references.length > 0
			? h.references.map((r) => `- ${formatVerifyReference(r)}`).join("\n")
			: "(none sent)";
	return [
		`The learner highlighted this text in their browser and sent it to you (${h.receivedAt.slice(0, 10)}).`,
		`Page: ${h.title ? `${h.title} — ` : ""}${h.url}`,
		`Highlighted text:\n${h.text}`,
		`Reference links on the page:\n${refs}`,
		"What to do now: use it as evidence for whatever you are teaching. Cite it by page title and URL. If it changes something you taught, say so and correct it; if you cannot tell what kind of source the page is, say that rather than treating it as a guideline.",
	].join("\n\n");
}
