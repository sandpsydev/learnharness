/** Private project files never enter the build output (scripts/standalone-files.mjs). Made-up files only. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import nextConfig from "../next.config.ts";
import { filterTrace, filterTraces, isRuntimeFile, listenLocallyByDefault, unexpectedFiles } from "../scripts/standalone-files.mjs";

const PRIVATE = [
	"data/chats/chat.json", "data/library/book/book.pdf", "nested/data/private.json", "auth.json",
	"chatgpt-credentials.json", "chatgpt-credentials.json.tmp-1", ".env", ".env.local", ".fresh-data/auth.json",
	"loose-notes.txt", "debug.log", "dist/old.app/x", "src/agent/notes.txt", "electron-notes.txt",
	// Inside a folder the server does read from.
	"electron/auth.json", "electron/data/chat.json", "src/agent/prompts/teacher/my-notes.txt", "src/agent/image-processing/x.log",
];
const NEEDED = [
	"package.json", "LICENSE", "electron/main.cjs", "src/agent/system-prompt.md", "src/agent/prompts/teacher/20-teaching.md",
	"src/agent/image-processing/resize-worker.mjs", "node_modules/some-package/data/models.json", ".next/server/chunks/a.js",
];

let root: string;
const write = (relative: string, content = "made up") => {
	const file = path.join(root, relative);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, content);
};
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-standalone-files-")); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("the allow list", () => {
	it("keeps what the server reads and refuses everything else, on both path styles", () => {
		for (const file of NEEDED) {
			assert.equal(isRuntimeFile(file), true, file);
			assert.equal(isRuntimeFile(file.replaceAll("/", "\\")), true, file);
		}
		for (const file of PRIVATE) assert.equal(isRuntimeFile(file), false, file);
	});

	it("keeps hashes and links attached to the right files", () => {
		const trace = { version: 1, files: ["a", "private", "link", "b"], fileHashes: ["ha", "hp", "hl", "hb"], symlinks: [[1, "x"], [2, "b", 0]], entryHash: "e" };
		assert.deepEqual(filterTrace(trace, (file: string) => file !== "private"), {
			version: 1, files: ["a", "link", "b"], fileHashes: ["ha", "hl", "hb"], symlinks: [[1, "b", 0]], entryHash: "e",
		});
	});
});

describe("the build hook", () => {
	it("is wired into next.config.ts and cleans the startup list and the pages' lists", async () => {
		const distDir = path.join(root, ".next");
		const lists = ["server/instrumentation.js.nft.json", "server/app/api/chats/route.js.nft.json"];
		for (const list of lists) {
			const from = path.dirname(path.join(distDir, list));
			write(path.join(".next", list), JSON.stringify({ version: 1, files: [...PRIVATE, ...NEEDED].map((file) => path.relative(from, path.join(root, file))) }));
		}
		await nextConfig.compiler!.runAfterProductionCompile!({ projectDir: root, distDir });
		for (const list of lists) {
			const file = path.join(distDir, list);
			const { files } = JSON.parse(fs.readFileSync(file, "utf8")) as { files: string[] };
			assert.deepEqual(files.map((entry) => path.relative(root, path.resolve(path.dirname(file), entry)).replaceAll("\\", "/")), NEEDED, list);
		}
	});

	it("always builds from this folder, even under a parent folder with its own lockfile", () => {
		assert.equal(nextConfig.outputFileTracingRoot, path.resolve(import.meta.dirname, ".."));
	});

	it("stops the build when there is no list to clean", () => {
		fs.mkdirSync(path.join(root, ".next", "server"), { recursive: true });
		assert.throws(() => filterTraces({ projectDir: root, distDir: path.join(root, ".next") }), /No trace lists/);
	});
});

describe("the check at the end of npm run build", () => {
	const out = path.join(".next", "standalone");
	const seed = () => {
		write(path.join("scripts", "standalone-files.mjs"), fs.readFileSync(new URL("../scripts/standalone-files.mjs", import.meta.url), "utf8"));
		for (const file of NEEDED) write(file);
		for (const file of [...NEEDED, "server.js", "public/a.png"]) write(path.join(out, file));
	};
	const run = () => spawnSync(process.execPath, [path.join(root, "scripts", "standalone-files.mjs")], { encoding: "utf8", timeout: 10_000 });

	it("runs as part of npm run build", () => {
		const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { scripts: Record<string, string> };
		assert.equal(pkg.scripts.build, "next build && node scripts/standalone-files.mjs");
		assert.match(pkg.scripts["desktop:dist"] ?? "", /npm run build && /);
	});

	it("fails and removes the output for every private file, and leaves the original alone", () => {
		for (const file of PRIVATE.filter((name) => name !== ".env")) {
			seed();
			write(file);
			write(path.join(out, file));
			const result = run();
			assert.equal(result.status, 1, file);
			assert.match(result.stderr, /REFUSING/);
			assert.equal(fs.existsSync(path.join(root, out)), false, file);
			assert.ok(fs.existsSync(path.join(root, file)), file);
		}
	});

	it("passes a clean build and drops only the .env copies Next makes on purpose", () => {
		seed();
		for (const name of [".env", ".env.production"]) { write(name); write(path.join(out, name)); }
		const result = run();
		assert.equal(result.status, 0, result.stderr);
		assert.deepEqual(unexpectedFiles(path.join(root, out)), []);
		assert.match(fs.readFileSync(path.join(root, out, "server.js"), "utf8"), /^process\.env\.HOSTNAME \|\|= "127\.0\.0\.1"/);
		for (const name of [".env", ".env.production"]) {
			assert.equal(fs.existsSync(path.join(root, out, name)), false, name);
			assert.ok(fs.existsSync(path.join(root, name)), name);
		}
	});

	it("fails when a file the server reads is missing", () => {
		seed();
		fs.rmSync(path.join(root, out, "electron"), { recursive: true });
		const result = run();
		assert.equal(result.status, 1);
		assert.match(result.stderr, /missing files the server reads: electron\/main\.cjs/);
	});
});

describe("a server started by hand", () => {
	it("listens on this computer only unless HOSTNAME is set, and is changed once", () => {
		write("server.js", "console.log(process.env.HOSTNAME || '0.0.0.0')\n");
		listenLocallyByDefault(root);
		listenLocallyByDefault(root);
		const start = (env: Record<string, string>) => spawnSync(process.execPath, [path.join(root, "server.js")], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", ...env } as unknown as NodeJS.ProcessEnv }).stdout.trim();
		assert.equal(start({}), "127.0.0.1");
		assert.equal(start({ HOSTNAME: "0.0.0.0" }), "0.0.0.0");
		assert.equal(fs.readFileSync(path.join(root, "server.js"), "utf8").match(/HOSTNAME \|\|=/g)?.length, 1);
	});
});
