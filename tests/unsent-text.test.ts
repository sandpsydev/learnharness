/**
 * A typed message must survive a send that failed: it stops looking sent, the
 * caller learns it was not delivered, and the text returns to the composer.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SessionModel } from "../components/session-core.ts";
import { applyNote, countUserText, unsentText, withUnsent } from "../components/unsent-text.ts";
import { newUserMessage } from "../src/core/native-messages.ts";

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

describe("putting the text back", () => {
	it("fills an empty box, never doubles itself, and keeps what was typed since", () => {
		assert.equal(withUnsent("", "first"), "first");
		assert.equal(withUnsent("  ", "first"), "first");
		assert.equal(withUnsent("first", "first"), "first");
		assert.equal(withUnsent("second", "first"), "first\nsecond");
	});

	it("notices when the chat turns out to hold the message after all", () => {
		const messages = [newUserMessage("ok"), { role: "assistant", content: "ok" }, newUserMessage("ok"), newUserMessage("other")];
		assert.equal(countUserText(messages, "ok"), 2);
		assert.equal(countUserText(messages, "never sent"), 0);
	});

	it("waits for a composer that is not on screen, and forgets it if the message arrived meanwhile", () => {
		unsentText.giveBack("first");
		assert.deepEqual(unsentText.get(), { text: "first", arrived: false });
		unsentText.arrived("first");
		assert.equal(unsentText.get(), null);
	});

	it("takes an untouched copy back out when the message did arrive, but never edited text", () => {
		assert.equal(applyNote("first", { text: "first", arrived: true }), "");
		assert.equal(applyNote("first, and more", { text: "first", arrived: true }), "first, and more");
	});
});
