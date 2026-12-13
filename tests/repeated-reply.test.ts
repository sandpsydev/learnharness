/** Closing text said twice, and the "Retrying…" marker for a refused question.
 * Synthetic transcripts only (a made-up thermostat lesson); no learner data.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { repeatedReplies, toLlmMessages, UNSEEN_STEP_NOTE, type LhMessage } from "../src/core/native-messages.ts";
import { projectView } from "../src/core/view.ts";
import { teacherProseBlocks } from "../src/core/coverage.ts";

let n = 0;
const id = () => `m${++n}`;
const user = (text: string) => ({ id: id(), role: "user", content: text, timestamp: 1 }) as unknown as LhMessage;
const assistant = (content: unknown[], stopReason = "toolUse") =>
	({ id: id(), role: "assistant", content, stopReason, timestamp: 2 }) as unknown as LhMessage;
const send = (callId: string, message: string) => ({ type: "toolCall", id: callId, name: "send_to_user", arguments: { message } });
const text = (value: string) => ({ type: "text", text: value });
const sentResult = (callId: string, isError = false) =>
	({ id: id(), role: "toolResult", toolCallId: callId, toolName: "send_to_user", content: [{ type: "text", text: "ok" }], isError, timestamp: 3 }) as unknown as LhMessage;
const quizCall = (callId: string) => ({ type: "toolCall", id: callId, name: "quiz", arguments: { question: "Which?", options: [{ label: "A" }], correctAnswer: "A", type: "check", nodeId: "t" } });
const refusal = (callId: string) =>
	({ id: id(), role: "toolResult", toolCallId: callId, toolName: "quiz", content: [{ type: "text", text: UNSEEN_STEP_NOTE }], isError: true, timestamp: 3 }) as unknown as LhMessage;
const answerResult = (callId: string) =>
	({ id: id(), role: "toolResult", toolCallId: callId, toolName: "quiz", content: [{ type: "text", text: "{}" }], details: { kind: "quiz", correct: true }, isError: false, timestamp: 4 }) as unknown as LhMessage;

const closer = "Next is the heating step. A thermostat compares the room temperature with the set point and switches the heater on when the room is colder.";

describe("a closing reply that repeats what send_to_user delivered", () => {
	it("is found when it restates the delivered message word for word", () => {
		const send1 = assistant([send("s1", closer)]);
		const repeat = assistant([text(closer)], "stop");
		const set = repeatedReplies([user("go"), send1, sentResult("s1"), repeat]);
		assert.deepEqual([...set], [repeat]);
	});

	it("is found when it restates the same ask in other words (a plan closer, a first question asked twice)", () => {
		const first = assistant([send("s1", "Here is the plan. The thermostat map has five steps.\n\nReady to start?")]);
		const again = assistant([text("I've written the plan map and the plan. Say ready to start the thermostat steps.")], "stop");
		assert.equal(repeatedReplies([user("go"), first, sentResult("s1"), again]).has(again), true);
		const ask = assistant([send("s1", "Before anything else: what made you pick the heater option? Tell me what you were thinking.")]);
		const askAgain = assistant([text("Why did you pick the heater option? Tell me what you were thinking.")], "stop");
		assert.equal(repeatedReplies([user("go"), ask, sentResult("s1"), askAgain]).has(askAgain), true);
	});

	it("stays when the final text carries new material, or nothing was delivered", () => {
		const first = assistant([send("s1", "The thermostat compares two temperatures.")]);
		const novel = assistant([text("Research is back: the bimetal strip bends about one millimetre per ten degrees, and a mercury switch tilts to close the circuit.")], "stop");
		assert.equal(repeatedReplies([user("go"), first, sentResult("s1"), novel]).size, 0);
		assert.equal(repeatedReplies([user("go"), assistant([text(closer)], "stop")]).size, 0);
	});

	it("only counts a send_to_user from the same turn, and one that was delivered", () => {
		const first = assistant([send("s1", closer)]);
		const repeat = assistant([text(closer)], "stop");
		// A new learner message starts a new turn.
		assert.equal(repeatedReplies([user("go"), first, sentResult("s1"), user("again"), repeat]).size, 0);
		// An answered question starts a new turn too.
		assert.equal(repeatedReplies([user("go"), first, sentResult("s1"), assistant([quizCall("q1")]), answerResult("q1"), repeat]).size, 0);
		// A failed delivery is not teaching that was shown.
		assert.equal(repeatedReplies([user("go"), first, sentResult("s1", true), repeat]).size, 0);
		assert.equal(repeatedReplies([user("go"), assistant([send("s1", closer)], "error"), repeat]).size, 0);
	});

	it("is not shown, not sent back to the model, and not read by the recap", () => {
		const first = assistant([send("s1", closer)]);
		const repeat = assistant([text(closer)], "stop");
		const record = [user("go"), first, sentResult("s1"), repeat];
		const view = projectView(record);
		const shown = view.filter((m) => m.role === "assistant").flatMap((m) => m.parts).filter((p) => p.type === "text");
		assert.equal(shown.length, 1, "the closer shows once");
		const sentBack = toLlmMessages(record as never);
		assert.equal(sentBack.some((m) => m.role === "assistant" && m.content.some((b: { type: string }) => b.type === "text")), false);
		assert.deepEqual(teacherProseBlocks(record), [closer]);
	});
});

describe("a question sent as a message and again as a choice card", () => {
	const ask = (callId: string) => ({ type: "toolCall", id: callId, name: "ask_user_question", arguments: { question: "What made you choose the heater option?", details: "Say what you thought the thermostat was doing." } });
	it("shows the card once and leaves the message out of the view, not out of the record", () => {
		const record = [
			user("go"),
			assistant([send("s1", "What made you choose the heater option? Tell me what you thought the thermostat was doing.")]),
			sentResult("s1"),
			assistant([ask("a1")]),
		];
		const view = projectView(record).filter((m) => m.role === "assistant").flatMap((m) => m.parts);
		assert.equal(view.some((p) => p.type === "text"), false);
		assert.equal(view.filter((p) => p.type === "tool-ask_user_question").length, 1);
		assert.equal(toLlmMessages(record as never).some((m) => m.role === "toolResult"), true, "the result stays paired with its call");
	});

	it("keeps a longer teaching message and a message about something else", () => {
		const teaching = "A thermostat compares the room temperature with the set point and switches the heater on when the room is colder. The gap between the two is called the error, and the heater runs until the error is gone. Which of these would you do first to find the room temperature?";
		for (const message of [teaching, "Here is the plan for the lesson on bimetal strips."]) {
			const record = [user("go"), assistant([send("s1", message)]), sentResult("s1"), assistant([ask("a1")])];
			assert.equal(projectView(record).filter((m) => m.role === "assistant").flatMap((m) => m.parts).some((p) => p.type === "text"), true, message.slice(0, 20));
		}
	});
});

describe("a question refused because its step was not taught", () => {
	it("leaves no Retrying marker, and the retry shows as the lesson then the question", () => {
		const record = [
			user("go"),
			assistant([quizCall("q1")]),
			refusal("q1"),
			assistant([send("s1", "A thermostat compares the room with the set point.")]),
			sentResult("s1"),
			assistant([quizCall("q2")]),
		];
		const parts = projectView(record).flatMap((m) => m.parts);
		assert.equal(parts.some((p) => p.type === "tool-quiz" && p.state === "output-error"), false);
		assert.deepEqual(parts.filter((p) => p.type === "tool-quiz").map((p) => (p as { toolCallId?: string }).toolCallId), ["q2"]);
		assert.ok(parts.some((p) => p.type === "text"));
	});

	it("drops the whole bubble when the refused call was all it held, and keeps other tool errors visible", () => {
		const lone = projectView([user("go"), assistant([quizCall("q1")]), refusal("q1")]);
		assert.deepEqual(lone.map((m) => m.role), ["user"]);
		const other = { ...refusal("q1"), content: [{ type: "text", text: "Invalid options." }] } as LhMessage;
		const kept = projectView([user("go"), assistant([quizCall("q1")]), other]);
		assert.equal(kept.flatMap((m) => m.parts).filter((p) => p.type === "tool-quiz" && p.state === "output-error").length, 1);
	});
});
