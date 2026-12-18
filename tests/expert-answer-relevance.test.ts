/**
 * The teacher decides what a returned Expert AI answer is worth to the learner,
 * like a teacher who looked something up after a hard question: a correction is
 * always passed on, a must-know addition briefly, and an answer that adds
 * nothing is not reported at all (no bare "confirmed").
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-expert-relevance-"));
process.env.LH_DATA_DIR = tmp;
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const { composeInstructions } = await import("../src/agent/teacher-agent.ts");
const { buildAnswerBrief } = await import("../src/core/contracts.ts");

const teacher = composeInstructions("teacher");
const brief = buildAnswerBrief(
	{ prompt: "Approach to a febrile infant?", provisionalClaim: "Sepsis work-up first." },
	{ text: "Start with a sepsis work-up.", references: [], receivedAt: "2026-12-19T00:00:00.000Z" },
	[],
	false,
);

describe("a returned Expert AI answer", () => {
	it("the teacher's rule: relevance decides, a correction is always shown, silence when nothing is added", () => {
		for (const text of [
			"decide what this learner needs from it",
			"A correction is always relevant",
			"A must-know addition",
			"If it adds nothing the learner needs",
			"say nothing about it",
			"no \"confirmed\"",
		]) assert.ok(teacher.includes(text), text);
		assert.equal(teacher.includes("say the claim is confirmed"), false, "the old report-every-answer rule is gone");
		assert.equal(teacher.includes("Pass on only the must-know point, in a line or two, never the whole answer"), false);
	});

	it("the brief the teacher is handed says the same, so the two never disagree", () => {
		assert.match(brief, /for you, not the learner/);
		assert.match(brief, /If anything differs from what you taught, correct it plainly/);
		assert.match(brief, /pass it on in a line or two/);
		assert.match(brief, /adds nothing they need, say nothing about it/);
		assert.doesNotMatch(brief, /say the provisional claim is now confirmed/);
		assert.match(brief, /UpToDate Expert AI, 2026-12-19/);
	});

	it("the Anki offer only follows something the teacher actually passed on", () => {
		assert.match(brief, /If you passed something on, you may then offer/);
	});
});
