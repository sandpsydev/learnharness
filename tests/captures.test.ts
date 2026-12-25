/**
 * The capture inbox (Phase 8 Pocket mode): the store, the API routes, the
 * text-only rule, and starting a teaching session from a capture. Runs in an
 * isolated data dir (LH_DATA_DIR is set BEFORE the app modules load);
 * nothing here touches the network or any account.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-captures-"));
process.env.LH_DATA_DIR = dataDir;

const { stores } = await import("../src/server/index.ts");
const { parseCaptureBody, parseBulkCaptureBody } = await import("../src/core/index.ts");
const { newUserMessage } = await import("../src/core/native-messages.ts");
const listRoute = await import("../app/api/captures/route.ts");
const bulkRoute = await import("../app/api/captures/bulk/route.ts");
const idRoute = await import("../app/api/captures/[id]/route.ts");
const startRoute = await import("../app/api/captures/[id]/start/route.ts");

const params = (id: string) => ({ params: Promise.resolve({ id }) });
const jsonPost = (body: unknown) =>
	new Request("http://localhost/api/captures", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
const add = async (text: string) => (await (await listRoute.POST(jsonPost({ text }))).json()).capture;

describe("capture inbox", () => {
	after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

	it("adds a capture and lists it newest first", async () => {
		const first = await add("  Why does furosemide cause hypokalaemia?  ");
		await new Promise((r) => setTimeout(r, 5));
		const second = await add("Approach to hyponatraemia");
		assert.equal(first.text, "Why does furosemide cause hypokalaemia?", "text is trimmed");
		assert.equal(first.status, "open");
		assert.match(first.id, /^cp_[a-z0-9]+_[a-f0-9]{8}$/);
		const { captures } = await (await listRoute.GET(new Request("http://localhost/api/captures"))).json();
		assert.deepEqual(captures.map((c: { id: string }) => c.id), [second.id, first.id]);
		assert.ok(fs.existsSync(path.join(dataDir, "captures", "items.json")), "stored under the data dir");
	});

	it("marks a capture done and filters by status", async () => {
		const c = await add("Digoxin toxicity");
		const res = await idRoute.PATCH(
			new Request("http://localhost", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: "done" }) }),
			params(c.id),
		);
		assert.equal((await res.json()).capture.status, "done");
		const open = await (await listRoute.GET(new Request("http://localhost/api/captures?status=open"))).json();
		const done = await (await listRoute.GET(new Request("http://localhost/api/captures?status=done"))).json();
		assert.ok(!open.captures.some((x: { id: string }) => x.id === c.id));
		assert.deepEqual(done.captures.map((x: { id: string }) => x.id), [c.id]);
		assert.equal((await listRoute.GET(new Request("http://localhost/api/captures?status=bogus"))).status, 400);
	});

	it("rejects a bad status and an unknown id on PATCH", async () => {
		const c = await add("Nephrotic vs nephritic");
		const patch = (id: string, body: unknown) =>
			idRoute.PATCH(new Request("http://localhost", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), params(id));
		assert.equal((await patch(c.id, { status: "archived" })).status, 400);
		assert.equal((await patch("cp_zzz_00000000", { status: "done" })).status, 404);
		assert.equal((await patch("../etc/passwd", { status: "done" })).status, 404);
	});

	it("deletes a capture", async () => {
		const c = await add("Delete me");
		assert.equal((await idRoute.DELETE(new Request("http://localhost"), params(c.id))).status, 200);
		assert.equal(stores.captureStore.get(c.id), null);
		assert.equal((await idRoute.DELETE(new Request("http://localhost"), params(c.id))).status, 404);
	});

	const start = async (id: string) => (await startRoute.POST(new Request("http://localhost", { method: "POST" }), params(id))).json();
	const openQueue = async () => (await (await listRoute.GET(new Request("http://localhost/api/captures?status=open"))).json()).captures as { id: string; chatId?: string }[];
	const acceptFirstMessage = (chatId: string, text: string) => stores.chatStore.saveMessages(chatId, [newUserMessage(text)]);

	it("starts a teaching session from a capture: new session titled with it and linked; done once the question is in it", async () => {
		const c = await add("Explain the RAAS cascade");
		const res = await startRoute.POST(new Request("http://localhost", { method: "POST" }), params(c.id));
		assert.equal(res.status, 200);
		const body = await res.json();
		assert.equal(body.text, "Explain the RAAS cascade");
		const chat = stores.chatStore.getChat(body.id);
		assert.ok(chat, "the session exists");
		assert.equal(chat.title, "Explain the RAAS cascade");
		assert.notEqual(chat.kind, "practice", "a teaching session, not practice");
		assert.equal(stores.captureStore.get(c.id)?.chatId, body.id);
		assert.ok((await openQueue()).some((x) => x.id === c.id && x.chatId === body.id), "an empty session does not use the question up");
		acceptFirstMessage(body.id, body.text);
		assert.ok(!(await openQueue()).some((x) => x.id === c.id));
		assert.equal(stores.captureStore.get(c.id)?.status, "done");
		assert.equal((await startRoute.POST(new Request("http://localhost", { method: "POST" }), params("cp_zzz_00000000"))).status, 404);
	});

	it("starting the same capture again gives the same session, also from a second device after the question was sent", async () => {
		const c = await add("Why does the spleen grow in HbH disease?");
		const before = stores.chatStore.listChats().length;
		const first = await start(c.id);
		const second = await start(c.id);
		assert.equal(second.id, first.id);
		assert.equal(second.started, false, "still empty: the question has to be sent");
		acceptFirstMessage(first.id, c.text);
		const third = await start(c.id);
		assert.deepEqual([third.id, third.started], [first.id, true], "in use: just open it, never send the question twice");
		assert.equal(stores.chatStore.listChats().length, before + 1);
		assert.equal(stores.captureStore.get(c.id)?.status, "done");
	});

	it("a capture whose empty session was deleted can be started afresh; reopening a used one unlinks it", async () => {
		const c = await add("Causes of a raised anion gap");
		const first = await start(c.id);
		stores.chatStore.deleteChat(first.id);
		const second = await start(c.id);
		assert.notEqual(second.id, first.id);
		acceptFirstMessage(second.id, c.text);
		assert.ok(!(await openQueue()).some((x) => x.id === c.id));
		await idRoute.PATCH(new Request("http://localhost", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: "open" }) }), params(c.id));
		assert.ok((await openQueue()).some((x) => x.id === c.id && x.chatId === undefined), "reopened stays open");
	});

	it("stores a repeated save once when it carries the same request id", async () => {
		const send = (text: string, requestId?: string) => listRoute.POST(jsonPost({ text, ...(requestId ? { requestId } : {}) }));
		const first = await (await send("Why is the QT long?", "req-aaaaaaaa")).json();
		const again = await send("Why is the QT long?", "req-aaaaaaaa");
		assert.equal(again.status, 200);
		assert.equal((await again.json()).capture.id, first.capture.id);
		await send("Why is the QT long?", "req-bbbbbbbb");
		await send("Why is the QT long?");
		assert.equal(stores.captureStore.list().filter((c) => c.text === "Why is the QT long?").length, 3, "a new save of the same words is still a new item");
		assert.equal((await send("x", "no spaces allowed")).status, 400);
		stores.captureStore.update(first.capture.id, { status: "done" });
		assert.equal((await send("Why is the QT long?", "req-aaaaaaaa")).status, 201, "once done, asking again queues it again");
	});

	it("is text only: attachments, extra fields and non-JSON bodies are refused", async () => {
		const before = stores.captureStore.list().length;
		for (const body of [
			{ text: "ok", image: "data:image/png;base64,AAAA" },
			{ text: "ok", file: "x.pdf" },
			{ text: "ok", attachments: [] },
			{ image: "data:image/png;base64,AAAA" },
			{ text: 42 },
			{ text: "   " },
			{ text: "x".repeat(2001) },
			["text"],
		]) {
			assert.equal((await listRoute.POST(jsonPost(body))).status, 400, JSON.stringify(body).slice(0, 60));
		}
		const form = new FormData();
		form.append("text", "a photo of a rash");
		form.append("file", new File([new Uint8Array([1, 2, 3])], "rash.jpg", { type: "image/jpeg" }));
		assert.equal((await listRoute.POST(new Request("http://localhost/api/captures", { method: "POST", body: form }))).status, 415);
		assert.equal(stores.captureStore.list().length, before, "nothing was stored");
	});

	it("parseCaptureBody trims and accepts plain text", () => {
		assert.deepEqual(parseCaptureBody({ text: " hi " }), { ok: true, text: "hi" });
		assert.equal(parseCaptureBody(null).ok, false);
	});
});

describe("topic lists (bulk add)", () => {
	const bulkPost = (body: unknown) =>
		bulkRoute.POST(new Request("http://localhost/api/captures/bulk", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		}));
	const items = [
		{ text: "Synthetic topic A", section: "Part one" },
		{ text: "Synthetic topic B", section: "Part one" },
		"Synthetic topic C",
	];

	it("adds a named list in order, with optional sections", async () => {
		const res = await bulkPost({ list: " Synthetic list ", items });
		assert.equal(res.status, 201);
		const body = await res.json();
		assert.equal(body.list, "Synthetic list");
		assert.equal(body.added, 3);
		assert.equal(body.skipped, 0);
		assert.deepEqual(body.captures.map((c: { text: string; position: number }) => [c.text, c.position]), [
			["Synthetic topic A", 0], ["Synthetic topic B", 1], ["Synthetic topic C", 2],
		]);
		assert.equal(body.captures[0].section, "Part one");
		assert.equal(body.captures[2].section, undefined);
		assert.ok(body.captures.every((c: { list: string; status: string }) => c.list === "Synthetic list" && c.status === "open"));
	});

	it("skips text already in the list when sent again, and appends new text after it", async () => {
		const again = await (await bulkPost({ list: "Synthetic list", items: [...items, "Synthetic topic D"] })).json();
		assert.equal(again.added, 1);
		assert.equal(again.skipped, 3);
		assert.equal(again.captures[0].position, 3);
	});

	it("items from a list start, finish and delete like captured questions", async () => {
		const { captures } = await (await bulkPost({ list: "Another synthetic list", items: ["One", "Two", "Three"] })).json();
		const started = await (await startRoute.POST(new Request("http://localhost"), params(captures[0].id))).json();
		assert.equal(started.text, "One");
		stores.chatStore.saveMessages(started.id, [newUserMessage("One")]);
		const patched = await idRoute.PATCH(
			new Request("http://localhost", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: "done" }) }),
			params(captures[1].id),
		);
		assert.equal(patched.status, 200);
		assert.equal((await idRoute.DELETE(new Request("http://localhost"), params(captures[2].id))).status, 200);
		const open = stores.captureStore.list("open").filter((c) => c.list === "Another synthetic list");
		assert.equal(open.length, 1, "the started one is settled by the next look at the queue");
		await listRoute.GET(new Request("http://localhost/api/captures?status=open"));
		assert.equal(stores.captureStore.get(captures[0].id)!.status, "done");
	});

	it("refuses bad bodies and stores nothing", async () => {
		const before = stores.captureStore.list().length;
		for (const body of [
			null, [], { items: ["x"] }, { list: "  ", items: ["x"] }, { list: "L" }, { list: "L", items: [] },
			{ list: "L", items: [""] }, { list: "L", items: [{ text: "x", image: "data:image/png;base64,AA" }] },
			{ list: "L", items: [{ text: "x", section: 5 }] }, { list: "L", items: [7] },
			{ list: "L", items: ["x"], attachments: [] }, { list: "x".repeat(81), items: ["x"] },
			{ list: "L", items: Array.from({ length: 301 }, (_, i) => `t${i}`) },
		]) {
			assert.equal((await bulkPost(body)).status, 400, JSON.stringify(body)?.slice(0, 60));
		}
		const form = new FormData();
		form.append("list", "L");
		assert.equal((await bulkRoute.POST(new Request("http://localhost/api/captures/bulk", { method: "POST", body: form }))).status, 415);
		assert.equal(stores.captureStore.list().length, before);
	});

	it("parseBulkCaptureBody accepts plain strings and objects", () => {
		assert.deepEqual(parseBulkCaptureBody({ list: "L", items: [" a ", { text: "b", section: " S " }] }), {
			ok: true, list: "L", entries: [{ text: "a" }, { text: "b", section: "S" }],
		});
	});
});

