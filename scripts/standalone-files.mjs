/**
 * standalone-files.mjs — which of the project's own files may enter a build.
 *
 * `next build` copies every file named in its trace lists (.next/server/**\/*.nft.json)
 * into .next/standalone. Those lists name far too much: the app opens files at
 * paths worked out while it runs, so Next assumes it may need any file in the
 * project folder. next.config.ts's outputFileTracingExcludes removes the private
 * ones from the pages' lists, but Next never applies it to the startup list
 * (instrumentation.js.nft.json), so data/ and sign-in files were copied anyway.
 *
 * So the rule here is an ALLOW list, applied to every trace list before Next copies
 * anything (next.config.ts, compiler.runAfterProductionCompile). A file nobody
 * listed stays out, whatever it is called. If the server starts reading a new file
 * from the project folder at run time, add it to RUNTIME_FILES.
 *
 * Run directly (the last step of `npm run build`) it finishes and checks the output.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

/** Project files the built server reads while it runs. A trailing slash means the whole folder. */
export const RUNTIME_FILES = [
	"package.json",
	"LICENSE",
	"src/agent/system-prompt.md",
	"src/agent/prompts/",
	"src/agent/image-processing/", // the image worker, started by path
	"electron/", // the browser helper is started with the output folder as its app
];
/** What Next and build-server.mjs put there themselves. */
const BUILD_FILES = ["node_modules/", ".next/", "server.js", "public/"];

const allowed = (relative, rules) => rules.some((rule) => (rule.endsWith("/") ? relative.startsWith(rule) : relative === rule));
const slashes = (file) => file.replaceAll("\\", "/");

/** May this project file (path relative to the project folder) be copied into the build? */
export const isRuntimeFile = (relative) => allowed(slashes(relative), [...RUNTIME_FILES, "node_modules/", ".next/"]);

/**
 * One trace list without the files `keep` refuses. `fileHashes` runs parallel to
 * `files`, and `symlinks` points into it by position, so both follow the change.
 */
export function filterTrace(trace, keep) {
	const kept = [];
	const position = new Map();
	trace.files.forEach((file, index) => {
		if (!keep(file)) return;
		position.set(index, kept.length);
		kept.push(index);
	});
	return {
		...trace,
		files: kept.map((index) => trace.files[index]),
		...(trace.fileHashes ? { fileHashes: kept.map((index) => trace.fileHashes[index]) } : {}),
		...(trace.symlinks
			? { symlinks: trace.symlinks.filter(([index]) => position.has(index)).map(([index, ...rest]) => [position.get(index), ...rest]) }
			: {}),
	};
}

/** Apply the allow list to every trace list of a compiled build. */
export function filterTraces({ projectDir, distDir }) {
	const server = path.join(distDir, "server");
	const lists = fs.readdirSync(server, { recursive: true }).map(String).filter((name) => name.endsWith(".nft.json"));
	if (lists.length === 0) throw new Error("No trace lists found in the build. Next may have changed how it records them; check scripts/standalone-files.mjs.");
	for (const name of lists) {
		const file = path.join(server, name);
		const trace = JSON.parse(fs.readFileSync(file, "utf8"));
		const filtered = filterTrace(trace, (entry) => {
			const relative = path.relative(projectDir, path.resolve(path.dirname(file), entry));
			// Outside the project folder: not ours to judge (Next skips those itself).
			return relative.startsWith("..") || path.isAbsolute(relative) || isRuntimeFile(relative);
		});
		if (filtered.files.length !== trace.files.length) fs.writeFileSync(file, JSON.stringify(filtered));
	}
}

/** Everything in a finished output folder that has no business there (folders end with "/"). */
export function unexpectedFiles(standaloneDir) {
	const rules = [...RUNTIME_FILES, ...BUILD_FILES];
	const found = [];
	const visit = (folder) => {
		for (const entry of fs.readdirSync(path.join(standaloneDir, folder), { withFileTypes: true })) {
			const relative = `${folder}${entry.name}`;
			if (!entry.isDirectory()) {
				if (!allowed(relative, rules)) found.push(relative);
			} else if (rules.includes(`${relative}/`)) {
				// The whole folder is allowed.
			} else if (rules.some((rule) => rule.startsWith(`${relative}/`))) visit(`${relative}/`);
			else found.push(`${relative}/`);
		}
	};
	visit("");
	return found.sort();
}

/** The allowed files that are missing: they reach the build only through the trace lists. */
export const missingFiles = (standaloneDir) => RUNTIME_FILES.filter((file) => !fs.existsSync(path.join(standaloneDir, file)));

const LOCAL_ONLY = 'process.env.HOSTNAME ||= "127.0.0.1"; // This computer only, unless HOSTNAME says otherwise.\n';

/**
 * Next's generated server.js listens on every network address when HOSTNAME is
 * unset. The app has no login, so started by hand it must stay on this computer.
 * The desktop app and phone mode already set HOSTNAME themselves.
 */
export function listenLocallyByDefault(standaloneDir) {
	const file = path.join(standaloneDir, "server.js");
	const source = fs.readFileSync(file, "utf8");
	if (!source.startsWith(LOCAL_ONLY)) fs.writeFileSync(file, LOCAL_ONLY + source);
}

function main() {
	const standalone = path.resolve(import.meta.dirname, "..", ".next", "standalone");
	// Next copies these two on purpose, after the trace lists. `npm start` reads the
	// originals in the project folder; the desktop app and phone mode never use them.
	for (const name of [".env", ".env.production"]) fs.rmSync(path.join(standalone, name), { force: true });
	const unexpected = unexpectedFiles(standalone);
	if (unexpected.length > 0) {
		// The output is rebuilt from nothing every time, so remove it: private copies must not stay behind.
		fs.rmSync(standalone, { recursive: true, force: true });
		console.error(`[standalone-files] REFUSING this build: it copied project files that don't belong in it, so .next/standalone was removed.`);
		for (const name of unexpected.slice(0, 20)) console.error(`    ${name}`);
		if (unexpected.length > 20) console.error(`    … and ${unexpected.length - 20} more`);
		console.error("    If the server really reads one of these, add it to RUNTIME_FILES in scripts/standalone-files.mjs.");
		process.exit(1);
	}
	const missing = missingFiles(standalone);
	if (missing.length > 0) {
		console.error(`[standalone-files] the build is missing files the server reads: ${missing.join(", ")}`);
		process.exit(1);
	}
	listenLocallyByDefault(standalone);
	console.log("[standalone-files] build output checked: only listed project files are in it.");
}

// realpath: Node resolves links in import.meta.url but not in argv, and a check that silently skips itself is worse than none.
if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) main();
