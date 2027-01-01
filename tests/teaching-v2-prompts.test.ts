/**
 * Teaching v2 prompt pins: check sets, one-concept steps, first-pass depth, drug
 * introductions and medical figures. Wording lives in src/agent/prompts/;
 * these pins keep the rules from silently dropping out of the composed
 * teacher prompt (and keep the probe and practice prompts free of them).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-teaching-v2-"));
process.env.LH_DATA_DIR = tmp;
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const { composeInstructions } = await import("../src/agent/teacher-agent.ts");
const { SCRIPT_SECTIONS } = await import("../src/core/contracts/review.ts");

const teacher = composeInstructions("teacher");

describe("teaching v2 prompt rules", () => {
	it("a step is one small concept and is checked with a set, not a single check", () => {
		for (const text of [
			"One step, one small concept",
			"**A step is one small concept**",
			"One step, one check set",
			"check set of `quiz` calls",
			"the checks that follow the teaching form one set in one turn",
		]) assert.ok(teacher.includes(text), text);
		assert.equal(teacher.includes("One step, one coherent chunk"), false);
		assert.equal(teacher.includes("fewer, fuller steps"), false);
		assert.equal(teacher.includes("bigger chunks still"), false);
		assert.equal(teacher.includes("earns a bigger next step"), false);
		assert.equal(teacher.includes("One step, one fact."), false);
		assert.equal(teacher.includes("One step, one check."), false);
	});

	it("the teacher is told who the learner is; trial names are not evidence unless asked (04-whoami.md)", () => {
		for (const text of [
			"Who you are teaching",
			"their own faculty's lecture slides",
			"which treatment for whom, and why",
			"Teach the take-home message concisely",
			"Do not cite trial names, PMIDs or trial statistics as evidence unless the learner asks for them",
			"Teach first, check second, in a visible message.",
			"a question with no visible prose since their last message or answer is refused",
			"give the key takeaway behind its placement",
		]) assert.ok(teacher.includes(text), text);
		assert.equal(teacher.includes("explain the actual trial"), false);
		for (const agent of ["prober", "practice"] as const) assert.equal(composeInstructions(agent).includes("Who you are teaching"), false, agent);
	});

	it("each step opens with a plain summary sentence, look-alikes share one table, the teacher keeps going after the last answer (2026-11-18)", () => {
		for (const text of [
			"Say where the lesson is",
			"never an abstract framing",
			"contrast only two things the learner would truly confuse",
			"Look-alikes and sibling conditions, tests or drugs go in one table",
			"Keep going after the last answer",
			"carry straight on into the next step in the same turn",
		]) assert.ok(teacher.includes(text), text);
		assert.equal(teacher.includes("don't announce the choreography"), false);
	});

	it("retention (2026-12-19): each step ends with a Remember list the recap can lift, one check looks back, differentials are checked as differentials, hooks stay sparing", () => {
		for (const text of [
			"End the step with what to remember",
			"a short **Remember** list",
			"the one to three points of this step worth carrying out of the lesson, never more, and nothing new",
			"cue first and answer second",
			"each line opens with the illness-script heading it files under, in bold (Definition, Who gets it, Pathophysiology, Presentation, Differentials, Investigations, Management, Complications:",
			"the session recap is written from them",
			"They are the step's only closing device: no summary, takeaway box or `> [!IMPORTANT]` callout says them a second time",
			"the step is no longer for having them",
			"**One question looks back.**",
			"in place of one of the others and never an extra",
			"asked from its cue with nothing in this step's prose restating it",
			"It takes the slot of a medium or hard question, so the set is the size it would have been without it, and it carries this set's `nodeId`",
			"**Differentials are checked as differentials.**",
			"a case whose answer is the look-alike and not the condition being taught",
			"what it is confused with and what tells them apart",
			"**Memory hooks, sparingly:** no first-letter acronyms",
			"At most one a step",
		]) assert.ok(teacher.includes(text), text);
		// the per-step Remember list replaces the per-section summary; the look-back replaces periodic integration
		assert.equal(teacher.includes("2-4 line plain summary"), false);
		assert.equal(teacher.includes("Periodic integration"), false);
		assert.equal(teacher.includes("Reserve memory hooks for discriminating look-alikes"), false);
		// the illness-script headings named to the teacher are the note's own section titles
		for (const title of ["Definition", "Who gets it", "Pathophysiology", "Presentation", "Differentials", "Investigations", "Management"]) {
			assert.ok(SCRIPT_SECTIONS.some((sec) => sec.title === title), title);
		}
		// no past-paper or earlier-lesson recall in a lesson, and no quota in the wording
		assert.equal(/past[- ]paper/i.test(teacher), false);
	});

	it("a pre-test stays one question per turn and never joins a set", () => {
		assert.ok(teacher.includes("A pre-test is one question in its own turn"));
	});

	it("the pre-test checks the prerequisite of the next message: graph first, probe once, one short question, skipped when held, never recall", () => {
		for (const text of [
			"Three things stay separate",
			"The **graph** (`find`, `list_sessions`, `list_propositions`) shows what the learner already knows; read it first",
			"The **probe** measured their base knowledge of the topic once, at the start, and is not repeated",
			"checks the prerequisites of the one teaching message coming next",
			"If the graph or the probe shows it is held, skip it",
			"If the graph has no sign of it, ask first; if the answer shows it is missing, teach that prerequisite first",
			"Never a recall question about an earlier lesson",
			"one line per correct option",
			"labelled \"Pre-test\"",
			"A step gets a pre-test only when its message rests on a prerequisite the graph and probe do not show the learner holds",
		]) {
			assert.ok(teacher.includes(text), text);
		}
		assert.equal(/prediction/i.test(teacher.replace("28-predictions.md", "")), false, "the learner-facing word is retired from the teacher's prompt (the fragment's file name stays)");
	});

	it("Expert AI is for a must-know or good-to-know management or work-up point, a middle ground; treatment stops at the approach and why", () => {
		for (const text of ["a current-guidance check would help a **must-know or good-to-know** management or work-up point", "you need not be unsure first", "At planning time, queue its main management question (for an approach to a symptom, the first work-up)", "Never for regimens, doses or trial data", "about one to three in all", "the app queues at most two per learner message", "no regimens or doses", "not regimens or doses", "only when the learner asks, and never test one", "Good-to-know is Optional deeper", "even when a probe question touched it"]) {
			assert.ok(teacher.includes(text), text);
		}
		assert.equal(teacher.includes("up front, when you plan"), false, "no more writing the lesson's questions up front for every lesson");
		assert.equal(teacher.includes("only when a **must-know** management principle truly needs checking"), false, "the near-zero wording is retired");
	});

	it("symptomatology: an approach-to-symptom topic is built around the symptom, a disease lesson tells look-alikes apart by symptom and sign, and symptom-first questions sit beside vignettes", () => {
		for (const text of [
			"An \"approach to <symptom or sign>\" topic is built around the symptom, not a disease list",
			"what it is and why it happens, the causes to think of (by age group where that matters), the history and examination features that separate them, the red flags, the first work-up",
			"tell it from its look-alikes by symptom and sign",
			"**An approach-to-symptom topic is planned from the symptom.**",
			"Those parts are its To-build items and its map nodes, whatever the probe's strands were called, and the Coverage lines and the checklist below go by part, not by condition",
			"No cause gets a node or a step to itself",
			"A symptom-first question has no patient in it: no age-and-story sentence",
			"only the symptom or one finding, with an age band at most, in one or two lines (\"Nocturnal cough in a child: which causes fit?\"",
			"On an approach-to-symptom topic every question of a set but the last is written this way",
			"only the last question may be a patient case",
			"In a disease lesson the easy question and one other are symptom-first, and the patient cases come last. The question count is unchanged",
			"On a symptom topic its stem is the symptom or finding itself",
		]) assert.ok(teacher.includes(text), text);
		assert.equal(teacher.includes("about half of an approach-to-symptom topic's questions"), false, "the share that reached 15% is replaced by a default stem");
		const prober = composeInstructions("prober");
		for (const text of [
			"# An approach-to-symptom topic is measured from the symptom",
			"**The strands (§3) are the parts of the approach, and only those:**",
			"Never one strand per disease",
			"**Every question (§4) starts from the symptom:** one or two lines from the symptom or a finding, with no patient story",
			"Never a case built to be one disease",
			"**`probe_done` names its strands after the parts.**",
		]) assert.ok(prober.includes(text), text);
	});

	it("a first pass is bird's-eye first, complete, and hands specialist detail to Optional", () => {
		for (const text of ["Overview first", "urgency", "Good-to-know is Optional deeper", "never a sample", "Must-know checklist", "The plan is your judgement"]) {
			assert.ok(teacher.includes(text), text);
		}
	});

	it("a check set is shown one question at a time, and the plan is complete and right first time", () => {
		for (const text of [
			"one at a time, each only after the previous is answered",
			"each only after the previous is answered",
			"must be complete and right the first time",
			"only ever adds points they heard in a lecture or on ward rounds",
			"ask for a go-ahead, never what to include",
		]) assert.ok(teacher.includes(text), text);
	});

	it("classification grids are a preferred figure when a topic has two natural axes", () => {
		for (const text of ["Classification grids are a preferred figure", "two natural axes", "surgical jaundice"]) assert.ok(teacher.includes(text), text);
	});

	it("the first time a drug comes up it gets a class and mechanism introduction", () => {
		assert.ok(teacher.includes("A drug gets a short introduction the first time it comes up"));
		assert.ok(teacher.includes("tagged pharmacology"));
	});

	it("medical figures: sourced flowcharts only, never anatomy", () => {
		for (const text of ["Comparison tables first", "only when sourced", "Mechanism chains stay short", "Never draw anatomy"]) {
			assert.ok(teacher.includes(text), text);
		}
	});

	it("no agent is told about the removed interactive demos", () => {
		for (const agent of ["teacher", "prober", "practice"] as const) assert.doesNotMatch(composeInstructions(agent), /\bdemos?\b/i, agent);
	});

	it("the probe and practice prompts do not carry the teacher's rules", () => {
		for (const agent of ["prober", "practice"] as const) {
			const prompt = composeInstructions(agent);
			assert.equal(prompt.includes("One small concept, then a check set"), false, agent);
			assert.equal(prompt.includes("Planning a first pass"), false, agent);
		}
	});
});
