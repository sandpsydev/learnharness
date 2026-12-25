/**
 * A typed message must survive a send that failed: it stops looking sent, the
 * caller learns it was not delivered, and the text returns to the composer.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SessionModel } from "../components/session-core.ts";
import { applyNote, COMPOSER, countSent, unsentText, withUnsent } from "../components/unsent-text.ts";
import { newThinkingMessage, newUserMessage } from "../src/core/native-messages.ts";

const offline = (async () => { throw new TypeError("Failed to fetch"); }) as typeof globalThis.fetch;
const texts = (model: SessionModel) => model.getState().nativeMessages.map((m) => (m as { content?: unknown }).content);

describe("a message that could not be sent", () => {
	it("does not stay in the chat looking sent, and reports it was not delivered", async () => {
		const earlier = newUserMessage("earlier");
		const model = new SessionModel({ chatId: "chat_x", initialMessages: [earlier], fetch: offline });
		assert.equal(await model.send({ type: "text", text: "my long question" }), false);
		assert.deepEqual(texts(model), ["earlier"]);
		assert.equal(model.getState().error?.message, "Failed to fetch");
	});

	it("a server refusal counts as not delivered too", async () => {
		const model = new SessionModel({ chatId: "chat_x", initialMessages: [], fetch: (async () => new Response("Your input could not be saved.", { status: 500 })) as typeof globalThis.fetch });
		assert.equal(await model.send({ type: "text", text: "my long question" }), false);
		assert.deepEqual(texts(model), []);
	});

	it("a message typed while the teacher works reports a failed delivery", async () => {
		const down = new SessionModel({ chatId: "chat_x", initialMessages: [], fetch: offline });
		assert.equal(await down.steer("wait, why the tip?"), false);
		assert.deepEqual(down.getState().steerQueue, []);
		const up = new SessionModel({ chatId: "chat_x", initialMessages: [], fetch: (async () => Response.json({ ok: true })) as typeof globalThis.fetch });
		assert.equal(await up.steer("wait, why the tip?"), true);
	});
});

describe("practice thinking that could not be sent", () => {
	it("does not stay in the chat looking sent, whether offline or refused because a reply is running", async () => {
		const model = new SessionModel({ chatId: "chat_x", initialMessages: [], fetch: offline });
		assert.equal(await model.send({ type: "thinking", problemCallId: "p1", text: "somatic pain" }), false);
		assert.deepEqual(texts(model), []);
		const busy = new SessionModel({ chatId: "chat_x", initialMessages: [], fetch: (() => new Promise(() => {})) as typeof globalThis.fetch });
		void busy.send({ type: "thinking", problemCallId: "p1", text: "one" });
		assert.equal(await busy.send({ type: "thinking", problemCallId: "p1", text: "two" }), false);
	});

	it("is recognised in the record by its own problem", () => {
		const messages = [newThinkingMessage("p1", "somatic pain"), newUserMessage("somatic pain")];
		assert.equal(countSent(messages, "p1", "somatic pain"), 1);
		assert.equal(countSent(messages, "p2", "somatic pain"), 0);
		assert.equal(countSent(messages, COMPOSER, "somatic pain"), 1);
	});
});

describe("putting the text back", () => {
	it("fills an empty box, never doubles itself, and keeps what was typed since", () => {
		assert.equal(withUnsent("", "first"), "first");
		assert.equal(withUnsent("  ", "first"), "first");
		assert.equal(withUnsent("first", "first"), "first");
		assert.equal(withUnsent("second", "first"), "first\nsecond");
	});

	it("notices when the chat turns out to hold the message after all", () => {
		const messages = [newUserMessage("ok"), { role: "assistant", content: "ok" }, newUserMessage("ok"), newUserMessage("other")];
		assert.equal(countSent(messages, COMPOSER, "ok"), 2);
		assert.equal(countSent(messages, COMPOSER, "never sent"), 0);
	});

	it("waits for a composer that is not on screen, and forgets it if the message arrived meanwhile", () => {
		unsentText.giveBack(COMPOSER, "first");
		assert.deepEqual(unsentText.get(COMPOSER), { text: "first", arrived: false });
		unsentText.arrived(COMPOSER, "first");
		assert.equal(unsentText.get(COMPOSER), null);
	});

	it("takes an untouched copy back out when the message did arrive, but never edited text", () => {
		assert.equal(applyNote("first", { text: "first", arrived: true }), "");
		assert.equal(applyNote("first, and more", { text: "first", arrived: true }), "first, and more");
	});
});
