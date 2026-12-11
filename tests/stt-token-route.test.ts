/**
 * /api/stt/token: a missing Deepgram key is a normal state, not a server
 * fault. The page pre-mints a token on every load, so a 503 here showed up as
 * a red console error on each page view for anyone who does not dictate.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-stt-token-"));
fs.writeFileSync(path.join(scratch, "auth.json"), "{}");
process.env.LH_DATA_DIR = path.join(scratch, "data");
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
process.env.LH_IGNORE_ENV_KEYS = "1";
delete process.env.DEEPGRAM_API_KEY;
const originalFetch = globalThis.fetch;
after(() => {
	globalThis.fetch = originalFetch;
	fs.rmSync(scratch, { recursive: true, force: true });
});

const route = await import("../app/api/stt/token/route.ts");

describe("/api/stt/token", () => {
	it("answers 200 with keyless: true, and no token, when no Deepgram key is set", async () => {
		globalThis.fetch = async () => { throw new Error("CLOSED: unexpected network request"); };
		const res = await route.GET();
		assert.equal(res.status, 200);
		const body = (await res.json()) as { keyless?: boolean; token?: string };
		assert.equal(body.keyless, true);
		assert.equal(body.token, undefined);
	});

	it("still mints a token when the key is present", async () => {
		fs.writeFileSync(path.join(scratch, "auth.json"), JSON.stringify({ DEEPGRAM_API_KEY: "k".repeat(40) }));
		const seen: string[] = [];
		globalThis.fetch = (async (url: string | URL | Request) => {
			seen.push(String(url));
			return Response.json({ access_token: "short-lived" });
		}) as typeof fetch;
		const res = await route.GET();
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), { token: "short-lived" });
		assert.deepEqual(seen, ["https://api.deepgram.com/v1/auth/grant"]);
	});
});
