/**
 * Pocket mode's launcher (scripts/pocket.mjs) and its lock. Every process and
 * Tailscale call is a fake: nothing here starts a server, runs Tailscale,
 * touches network or sleep settings, or reads the owner's real data folder.
 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
	BIND_HOST,
	DEFAULT_POCKET_PORT,
	DEFAULT_SHARE_PORT,
	PocketError,
	desktopUserDataDir,
	dropRepoCopies,
	inspectServeConfig,
	parseArgs,
	phoneLink,
	serveOffArgs,
	serverEnv,
	startPocket,
} from "../scripts/pocket.mjs";

const require = createRequire(import.meta.url);
const lock = require("../electron/pocket-lock.cjs");

let tmp: string;
let userData: string;
let dataDir: string;
beforeEach(() => {
	tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-pocket-"));
	userData = path.join(tmp, "Library", "Application Support", "LearnHarness");
	dataDir = path.join(userData, "data");
	fs.mkdirSync(path.join(tmp, "repo", ".next", "standalone"), { recursive: true });
	fs.writeFileSync(path.join(tmp, "repo", ".next", "standalone", "server.js"), "");
	fs.writeFileSync(path.join(tmp, "repo", ".next", "pocket-build.json"), JSON.stringify({ head: "abc" }));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const TAILSCALE_OK = JSON.stringify({ BackendState: "Running", Self: { DNSName: "mac.tail1234.ts.net." } });

interface Calls { spawns: { cmd: string; args: string[]; env?: Record<string, string> }[]; tailscale: string[][]; logs: string[]; kills: string[]; built: number }

function fakeDeps(over: Record<string, unknown> = {}) {
	const calls: Calls = { spawns: [], tailscale: [], logs: [], kills: [], built: 0 };
	const deps = {
		platform: "darwin",
		homedir: tmp,
		env: { HOSTNAME: "0.0.0.0", LH_DESKTOP_SERVER: "1", LH_DESKTOP_API_SECRET: "x".repeat(64), PATH: "/usr/bin" } as Record<string, string>,
		pid: process.pid,
		execPath: "/fake/node",
		rootDir: path.join(tmp, "repo"),
		pidAlive: (pid: number) => pid === process.pid,
		readlink: () => { throw Object.assign(new Error("none"), { code: "ENOENT" }); },
		portFree: async () => true,
		spawn: (cmd: string, args: string[], o: { env?: Record<string, string> }) => {
			calls.spawns.push({ cmd, args, env: o?.env });
			const child = new EventEmitter() as EventEmitter & { kill: (s: string) => void };
			child.kill = (s) => calls.kills.push(`${cmd}:${s}`);
			return child;
		},
		tailscale: async (args: string[]) => {
			calls.tailscale.push(args);
			if (args[0] === "status") return { code: 0, stdout: TAILSCALE_OK, stderr: "" };
			if (args[0] === "serve" && args[1] === "status") return { code: 0, stdout: "{}", stderr: "" };
			return { code: 0, stdout: "", stderr: "" };
		},
		waitUntilUp: async () => {},
		gitHead: () => "abc",
		buildServer: async () => { calls.built++; },
		log: (line: string) => calls.logs.push(line),
		...over,
	};
	return { deps, calls };
}
const opts = (extra = {}) => ({ ...parseArgs([]), ...extra });
const refusal = (p: Promise<unknown>, re: RegExp) => assert.rejects(p, (e: Error) => e instanceof PocketError && re.test(e.message));

describe("pocket launcher: bind address", () => {
	it("binds 127.0.0.1 on the fixed port, whatever the inherited environment says", async () => {
		const { deps, calls } = fakeDeps();
		const pocket = await startPocket(opts(), deps);
		const server = calls.spawns.find((s) => s.cmd === "/fake/node")!;
		assert.equal(server.env!.HOSTNAME, "127.0.0.1", "never 0.0.0.0");
		assert.equal(BIND_HOST, "127.0.0.1");
		assert.equal(server.env!.PORT, String(DEFAULT_POCKET_PORT));
		assert.equal(server.env!.NODE_ENV, "production");
		assert.equal(server.env!.LH_DATA_DIR, dataDir);
		assert.equal(server.env!.LH_AUTH_FILE, path.join(userData, "auth.json"));
		assert.equal(server.env!.LH_DESKTOP_SERVER, undefined, "browser mode carries no desktop API lock");
		assert.equal(server.env!.LH_DESKTOP_API_SECRET, undefined);
		await pocket.stop();
	});

	it("has no way to choose a bind address", () => {
		assert.throws(() => parseArgs(["--host", "0.0.0.0"]), PocketError);
		assert.throws(() => parseArgs(["--hostname=0.0.0.0"]), PocketError);
		assert.equal(serverEnv({ HOSTNAME: "0.0.0.0" }, { port: 1, dataDir: "/d", authFile: "/a" }).HOSTNAME, "127.0.0.1");
	});

	it("parses --port and rejects nonsense", () => {
		assert.equal(parseArgs(["--port", "50000"]).port, 50000);
		assert.throws(() => parseArgs(["--port", "80"]), PocketError);
		assert.throws(() => parseArgs(["--port"]), PocketError);
	});

	it("shares the app only on the tailnet, on its own port 4443, with Serve (never Funnel), and prints the phone link with the port", async () => {
		const { deps, calls } = fakeDeps();
		const pocket = await startPocket(opts(), deps);
		assert.equal(DEFAULT_SHARE_PORT, 4443);
		assert.deepEqual(calls.tailscale.at(-1), ["serve", "--bg", "--https=4443", `http://127.0.0.1:${DEFAULT_POCKET_PORT}`]);
		assert.ok(!calls.tailscale.some((a) => a.includes("funnel")), "funnel is never called");
		assert.equal(pocket.link, "https://mac.tail1234.ts.net:4443/capture");
		assert.ok(calls.logs.some((l) => l.includes("https://mac.tail1234.ts.net:4443/capture")));
		assert.equal(phoneLink("a.b.ts.net."), "https://a.b.ts.net:4443/capture");
		assert.equal(phoneLink("a.b.ts.net.", 8443), "https://a.b.ts.net:8443/capture");
		assert.equal(phoneLink("a.b.ts.net.", 443), "https://a.b.ts.net/capture");
		await pocket.stop();
	});

	it("--share-port picks another tailnet port, used for the serve call, the link and the stop", async () => {
		assert.equal(parseArgs([]).sharePort, 4443);
		assert.equal(parseArgs(["--share-port", "8443"]).sharePort, 8443);
		assert.throws(() => parseArgs(["--share-port", "0"]), PocketError);
		assert.throws(() => parseArgs(["--share-port", "70000"]), PocketError);
		assert.throws(() => parseArgs(["--share-port"]), PocketError);
		const { deps, calls } = fakeDeps();
		const pocket = await startPocket(opts({ sharePort: 8443 }), deps);
		assert.deepEqual(calls.tailscale.at(-1), ["serve", "--bg", "--https=8443", `http://127.0.0.1:${DEFAULT_POCKET_PORT}`]);
		assert.equal(pocket.link, "https://mac.tail1234.ts.net:8443/capture");
		await pocket.stop();
		assert.deepEqual(calls.tailscale.at(-1), ["serve", "--https=8443", "--set-path=/", "off"]);
	});

	it("keeps the Mac awake while running and undoes everything on stop", async () => {
		const { deps, calls } = fakeDeps();
		const pocket = await startPocket(opts(), deps);
		const awake = calls.spawns.find((s) => s.cmd === "caffeinate")!;
		assert.deepEqual(awake.args, ["-i", "-s", "-w", String(process.pid)]);
		assert.ok(fs.existsSync(lock.lockPath(dataDir)));
		await pocket.stop();
		assert.deepEqual(calls.tailscale.at(-1), ["serve", "--https=4443", "--set-path=/", "off"]);
		assert.ok(calls.kills.includes("caffeinate:SIGTERM") && calls.kills.includes("/fake/node:SIGTERM"));
		assert.ok(!fs.existsSync(lock.lockPath(dataDir)), "lock released");
	});

	it("--no-tailscale runs browser mode on this Mac only", async () => {
		const { deps, calls } = fakeDeps();
		const pocket = await startPocket(opts({ tailscale: false }), deps);
		assert.equal(calls.tailscale.length, 0);
		assert.equal(pocket.link, null);
		await pocket.stop();
	});
});

describe("pocket launcher: refusals", () => {
	it("refuses while the desktop app is running", async () => {
		fs.mkdirSync(userData, { recursive: true });
		const { deps, calls } = fakeDeps({ readlink: () => `host-${process.pid}` });
		await refusal(startPocket(opts(), deps), /desktop app is open/);
		assert.equal(calls.spawns.length, 0, "nothing was started");
		assert.ok(!fs.existsSync(lock.lockPath(dataDir)));
	});

	it("goes ahead when the desktop app's lock is stale (its process is gone)", async () => {
		const { deps } = fakeDeps({ readlink: () => "host-999999", pidAlive: (pid: number) => pid === process.pid });
		await (await startPocket(opts(), deps)).stop();
	});

	it("refuses while another pocket server holds the data folder", async () => {
		fs.mkdirSync(dataDir, { recursive: true });
		fs.writeFileSync(lock.lockPath(dataDir), JSON.stringify({ pid: 4242, port: DEFAULT_POCKET_PORT }));
		const { deps, calls } = fakeDeps({ pidAlive: (pid: number) => pid === 4242 || pid === process.pid });
		await refusal(startPocket(opts(), deps), /already running \(process 4242\)/);
		assert.equal(calls.spawns.length, 0);
		assert.equal(lock.pocketRunning(dataDir, () => true).pid, 4242, "the other server's lock is untouched");
	});

	it("replaces a stale pocket lock", async () => {
		fs.mkdirSync(dataDir, { recursive: true });
		fs.writeFileSync(lock.lockPath(dataDir), JSON.stringify({ pid: 4242, port: 1 }));
		const { deps } = fakeDeps();
		const pocket = await startPocket(opts(), deps);
		assert.equal(lock.pocketRunning(dataDir)?.pid, process.pid);
		await pocket.stop();
	});

	it("refuses when the port is taken", async () => {
		const { deps, calls } = fakeDeps({ portFree: async () => false });
		await refusal(startPocket(opts(), deps), /already in use/);
		assert.equal(calls.spawns.length, 0);
	});

	it("refuses when Tailscale is missing or signed out", async () => {
		await refusal(startPocket(opts(), fakeDeps({ tailscale: async () => ({ code: "ENOENT", stdout: "", stderr: "" }) }).deps), /isn't installed/);
		await refusal(startPocket(opts(), fakeDeps({ tailscale: async () => ({ code: 1, stdout: JSON.stringify({ BackendState: "NeedsLogin" }), stderr: "" }) }).deps), /isn't signed in/);
	});

	it("undoes the lock when the server never comes up", async () => {
		const { deps } = fakeDeps({ waitUntilUp: async () => { throw new PocketError("never answered"); } });
		await refusal(startPocket(opts(), deps), /never answered/);
		assert.ok(!fs.existsSync(lock.lockPath(dataDir)));
	});

	it("on a platform other than the Mac, asks for --data-dir", async () => {
		await refusal(startPocket(opts(), fakeDeps({ platform: "linux" }).deps), /--data-dir/);
	});
});

describe("pocket launcher: build and data folder", () => {
	it("builds when the app isn't built or the code changed, not otherwise", async () => {
		const up = fakeDeps();
		await (await startPocket(opts(), up.deps)).stop();
		assert.equal(up.calls.built, 0, "up to date → no build");
		const changed = fakeDeps({ gitHead: () => "def" });
		await (await startPocket(opts(), changed.deps)).stop();
		assert.equal(changed.calls.built, 1);
		assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, "repo", ".next", "pocket-build.json"), "utf8")).head, "def");
	});

	it("uses the desktop app's data folder by default", () => {
		assert.equal(desktopUserDataDir("darwin", "/Users/x"), "/Users/x/Library/Application Support/LearnHarness");
		assert.equal(desktopUserDataDir("linux", "/home/x"), null);
	});
});

function fakeDepsWithServe(config: object) {
	const made = fakeDeps();
	const base = made.deps.tailscale;
	made.deps.tailscale = async (args: string[]) => {
		if (args[0] === "serve" && args[1] === "status") {
			made.calls.tailscale.push(args);
			return { code: 0, stdout: JSON.stringify(config), stderr: "" };
		}
		return base(args);
	};
	return made;
}
const MAC = "mac.tail1234.ts.net";
const OURS = `http://127.0.0.1:${DEFAULT_POCKET_PORT}`;
/** The other app's setup: port 443 serves only /mcp, with Funnel on. */
const CONNECTOR_ON_443 = {
	TCP: { "443": { HTTPS: true } },
	Web: { [`${MAC}:443`]: { Handlers: { "/mcp": { Proxy: "http://127.0.0.1:8787" } } } },
	AllowFunnel: { [`${MAC}:443`]: true },
};
const RESET_ADVICE = /(?:serve|funnel) reset/;

describe("pocket launcher: its own port, next to another app", () => {
	it("starts when Funnel is on for another port, and says plainly that LearnHarness is not on it", async () => {
		const { deps, calls } = fakeDepsWithServe(CONNECTOR_ON_443);
		const pocket = await startPocket(opts(), deps);
		assert.deepEqual(calls.tailscale.at(-1), ["serve", "--bg", "--https=4443", OURS]);
		const note = calls.logs.filter((l) => /public/.test(l));
		assert.equal(note.length, 1, "exactly one plain line");
		assert.match(note[0]!, /port 443 on this Mac is public.*LearnHarness is not on it/);
		await pocket.stop();
	});

	it("refuses when Funnel is on for its own port, and starts nothing", async () => {
		const funnel = { ...CONNECTOR_ON_443, AllowFunnel: { [`${MAC}:4443`]: true } };
		const { deps, calls } = fakeDepsWithServe(funnel);
		await refusal(startPocket(opts(), deps), /Funnel is on for port 4443/);
		assert.equal(calls.spawns.length, 0);
		assert.ok(!calls.tailscale.some((a) => a[0] === "serve" && a.includes("--bg")), "nothing was shared");
		// Funnel off (false) on its own port is not Funnel.
		const off = fakeDepsWithServe({ AllowFunnel: { [`${MAC}:4443`]: false } });
		await (await startPocket(opts(), off.deps)).stop();
	});

	it("refuses when Funnel is on for a port chosen with --share-port", async () => {
		const { deps } = fakeDepsWithServe({ AllowFunnel: { [`${MAC}:8443`]: true } });
		await refusal(startPocket(opts({ sharePort: 8443 }), deps), /Funnel is on for port 8443/);
	});

	it("adopts the entry already on its port when it is exactly this app at \"/\", and removes it on stop", async () => {
		const mine = { TCP: { "4443": { HTTPS: true } }, Web: { [`${MAC}:4443`]: { Handlers: { "/": { Proxy: OURS } } } } };
		const { deps, calls } = fakeDepsWithServe({ ...CONNECTOR_ON_443, TCP: { ...CONNECTOR_ON_443.TCP, ...mine.TCP }, Web: { ...CONNECTOR_ON_443.Web, ...mine.Web } });
		const pocket = await startPocket(opts(), deps);
		assert.ok(!calls.tailscale.some((a) => a.includes("--bg")), "an adopted entry is not set up again");
		assert.equal(pocket.link, "https://mac.tail1234.ts.net:4443/capture");
		assert.ok(calls.logs.some((l) => /already shares this app privately/.test(l)));
		await pocket.stop();
		assert.deepEqual(calls.tailscale.at(-1), ["serve", "--https=4443", "--set-path=/", "off"]);
	});

	it("refuses when its port serves something else, naming the port and the other-port option", async () => {
		const other = { Web: { [`${MAC}:4443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:3000" } } } } };
		const { deps, calls } = fakeDepsWithServe(other);
		await assert.rejects(startPocket(opts(), deps), (e: Error) => e instanceof PocketError && /port 4443/.test(e.message) && /--share-port/.test(e.message));
		assert.equal(calls.spawns.length, 0);
		// Our own target plus anything else on that port is not "exactly ours" either.
		const extra = { Web: { [`${MAC}:4443`]: { Handlers: { "/": { Proxy: OURS }, "/x": { Proxy: "http://127.0.0.1:3000" } } } } };
		await refusal(startPocket(opts(), fakeDepsWithServe(extra).deps), /something else on port 4443/);
		// Our own target mounted at another path, or plain TCP forwarding, is something else too.
		const elsewhere = { Web: { [`${MAC}:4443`]: { Handlers: { "/other": { Proxy: OURS } } } } };
		await refusal(startPocket(opts(), fakeDepsWithServe(elsewhere).deps), /something else on port 4443/);
		const tcp = { TCP: { "4443": { TCPForward: "127.0.0.1:22" } } };
		await refusal(startPocket(opts(), fakeDepsWithServe(tcp).deps), /something else on port 4443/);
	});

	it("something on 443 alone is never a conflict, and stop touches only its own port", async () => {
		const { deps, calls } = fakeDepsWithServe(CONNECTOR_ON_443);
		const pocket = await startPocket(opts(), deps);
		await pocket.stop();
		const writes = calls.tailscale.filter((a) => a[0] === "serve" && a[1] !== "status");
		assert.equal(writes.length, 2, "one serve on, one serve off");
		for (const args of writes) {
			assert.ok(args.includes("--https=4443"), `only port 4443: ${args.join(" ")}`);
			assert.ok(!args.some((a) => /443$/.test(a) && a !== "--https=4443"), "never 443");
			assert.ok(!args.includes("reset") && !args.includes("clear") && !args.includes("funnel"));
		}
		assert.deepEqual(serveOffArgs(4443), ["serve", "--https=4443", "--set-path=/", "off"]);
	});

	it("no message, refusal or log line suggests a reset", async () => {
		const messages: string[] = [];
		const configs = [
			CONNECTOR_ON_443,
			{ AllowFunnel: { [`${MAC}:4443`]: true } },
			{ Web: { [`${MAC}:4443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:3000" } } } } },
		];
		for (const config of configs) {
			const { deps, calls } = fakeDepsWithServe(config);
			try {
				await (await startPocket(opts(), deps)).stop();
			} catch (err) {
				messages.push((err as Error).message);
			}
			messages.push(...calls.logs);
		}
		assert.ok(messages.length >= 3);
		for (const m of messages) assert.doesNotMatch(m, RESET_ADVICE, m);
		const source = fs.readFileSync(path.join(import.meta.dirname, "..", "scripts", "pocket.mjs"), "utf8");
		// The only mentions of a reset in the launcher are the warning comment that forbids it.
		const mentions = source.split("\n").filter((l) => RESET_ADVICE.test(l));
		assert.ok(mentions.every((l) => l.trimStart().startsWith("*")), mentions.join("\n"));
	});
});

describe("Tailscale serve status", () => {
	const target = "http://127.0.0.1:47616";
	it("looks only at its own port: Funnel there, a different entry there, or our own entry to adopt", () => {
		const free = inspectServeConfig("{}", "m.ts.net", target, 4443);
		assert.deepEqual(free, { funnel: false, otherFunnelPorts: [], conflict: false, adopt: false });
		assert.equal(inspectServeConfig('{"AllowFunnel":{"m.ts.net:4443":true}}', "m.ts.net", target, 4443).funnel, true);
		assert.equal(inspectServeConfig('{"AllowFunnel":{"m.ts.net:4443":false}}', "m.ts.net", target, 4443).funnel, false);
		const elsewhere = inspectServeConfig('{"AllowFunnel":{"m.ts.net:443":true,"m.ts.net:8443":true}}', "m.ts.net", target, 4443);
		assert.equal(elsewhere.funnel, false);
		assert.deepEqual(elsewhere.otherFunnelPorts, ["443", "8443"]);
		const other443 = '{"Web":{"m.ts.net:443":{"Handlers":{"/mcp":{"Proxy":"http://127.0.0.1:8787"}}}}}';
		assert.equal(inspectServeConfig(other443, "m.ts.net", target, 4443).conflict, false, "443 is not our port");
		const other = '{"Web":{"m.ts.net:4443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:3000"}}}}}';
		assert.equal(inspectServeConfig(other, "m.ts.net", target, 4443).conflict, true);
		const ours = `{"Web":{"m.ts.net:4443":{"Handlers":{"/":{"Proxy":"${target}"}}}}}`;
		const adopted = inspectServeConfig(ours, "m.ts.net", target, 4443);
		assert.equal(adopted.conflict, false);
		assert.equal(adopted.adopt, true);
		assert.equal(inspectServeConfig(ours, "m.ts.net", target, 8443).adopt, false, "a different port is a different question");
		assert.deepEqual(inspectServeConfig("not json", "m.ts.net", target, 4443), { funnel: false, otherFunnelPorts: [], conflict: false, adopt: false });
	});
});

describe("pocket lock", () => {
	it("is exclusive, releasable, and the desktop check reads Chromium's SingletonLock", () => {
		const a = lock.acquirePocketLock(dataDir, { pid: 10, port: 1 }, () => true);
		assert.equal(a.ok, true);
		const b = lock.acquirePocketLock(dataDir, { pid: 11, port: 1 }, () => true);
		assert.equal(b.ok, false);
		assert.equal(b.holder.pid, 10);
		a.release();
		assert.equal(lock.pocketRunning(dataDir, () => true), null);
		assert.equal(lock.desktopRunning(userData, () => true, () => "my-mac.local-777"), 777);
		assert.equal(lock.desktopRunning(userData, () => false, () => "my-mac.local-777"), null);
		assert.equal(lock.desktopRunning(userData, () => true, () => { throw new Error("none"); }), null);
	});

	it("the desktop shell checks the lock before starting its server", () => {
		const main = fs.readFileSync(path.join(import.meta.dirname, "..", "electron", "main.cjs"), "utf8");
		assert.ok(main.indexOf("pocketRunning(DATA_DIR())") > 0 && main.indexOf("pocketRunning(DATA_DIR())") < main.indexOf("starting server:"));
	});
});

describe("dropRepoCopies (the build's trace sweep)", () => {
	it("removes the swept-in data/ folder and dev sign-ins, and nothing else", () => {
		const standalone = path.join(tmp, "repo", ".next", "standalone");
		fs.mkdirSync(path.join(standalone, "data", "chats"), { recursive: true });
		for (const name of ["chatgpt-credentials.json", "chatgpt-credentials.json.tmp-1", "xai-credentials.json", "auth.json", ".env.local", "package.json"]) {
			fs.writeFileSync(path.join(standalone, name), "{}");
		}
		fs.mkdirSync(path.join(standalone, "node_modules"), { recursive: true });
		assert.deepEqual(dropRepoCopies(standalone), [".env.local", "auth.json", "chatgpt-credentials.json", "chatgpt-credentials.json.tmp-1", "data", "xai-credentials.json"]);
		assert.deepEqual(fs.readdirSync(standalone).sort(), ["node_modules", "package.json", "server.js"]);
	});

	it("is a no-op when there is no build output", () => {
		assert.deepEqual(dropRepoCopies(path.join(tmp, "nowhere")), []);
	});
});
