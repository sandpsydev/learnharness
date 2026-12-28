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

/**
 * Project files the built server reads while it runs. By file type, never a whole
 * folder, so a private file saved inside one of these folders stays out as well.
 */
export const RUNTIME_FILES = [
	"package.json",
	"LICENSE",
	"src/agent/system-prompt.md",
	"src/agent/prompts/**/*.md",
	"src/agent/image-processing/*.mjs", // the image worker, started by path
	"src/agent/image-processing/LICENSE",
	"electron/*.cjs", // the browser helper is started with the output folder as its app
];
/** Filled by Next and build-server.mjs, not from the project's own files. */
const BUILD_FOLDERS = ["node_modules/", ".next/", "public/"];

const listed = (relative) => RUNTIME_FILES.some((rule) => path.posix.matchesGlob(relative, rule));
/** Could this folder (ending in "/") hold a listed file? */
const leadsToListed = (folder) => RUNTIME_FILES.some((rule) => {
	const fixed = rule.split("*")[0];
	return fixed.startsWith(folder) || (rule.includes("**") && folder.startsWith(fixed));
});

/** May this project file (path relative to the project folder) be copied into the build? */
export function isRuntimeFile(relative) {
	const file = relative.replaceAll("\\", "/");
	return file.startsWith("node_modules/") || file.startsWith(".next/") || listed(file);
}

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

/** Sort a folder's files into listed and not; a folder that can hold no listed file is named once, not opened. */
function sortFiles(root) {
	const wanted = [];
	const others = [];
	const visit = (folder) => {
		for (const entry of fs.readdirSync(path.join(root, folder), { withFileTypes: true })) {
			const relative = `${folder}${entry.name}`;
			if (!entry.isDirectory()) (listed(relative) ? wanted : others).push(relative);
			else if (leadsToListed(`${relative}/`)) visit(`${relative}/`);
			else others.push(`${relative}/`);
		}
	};
	visit("");
	return { wanted, others: others.sort() };
}

/** Everything in a finished output folder that has no business there (folders end with "/"). */
export const unexpectedFiles = (standaloneDir) =>
	sortFiles(standaloneDir).others.filter((name) => name !== "server.js" && !BUILD_FOLDERS.includes(name));

/** Listed project files that did not reach the output: they get there only through the trace lists. */
export const missingFiles = (projectDir, standaloneDir) =>
	sortFiles(projectDir).wanted.filter((file) => !fs.existsSync(path.join(standaloneDir, file)));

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
	const root = path.resolve(import.meta.dirname, "..");
	const standalone = path.join(root, ".next", "standalone");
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
	const missing = missingFiles(root, standalone);
	if (missing.length > 0) {
		console.error(`[standalone-files] the build is missing files the server reads: ${missing.join(", ")}`);
		process.exit(1);
	}
	listenLocallyByDefault(standalone);
	console.log("[standalone-files] build output checked: only listed project files are in it.");
}

// realpath: Node resolves links in import.meta.url but not in argv, and a check that silently skips itself is worse than none.
if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) main();
