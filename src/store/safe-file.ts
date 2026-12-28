/**
 * Safe writes for the fs adapters: a save never leaves half a file, and what
 * is already on disk is never silently replaced.
 */

import fs from "node:fs";
import * as path from "node:path";

/** Temp file beside the target, then rename: a crash leaves the old file or the new one, never a cut one.
 *  A link keeps pointing at its file, and the file keeps its permissions. */
export function writeFileAtomic(link: string, text: string): void {
	const now = fs.lstatSync(link, { throwIfNoEntry: false });
	const file = now?.isSymbolicLink() && fs.existsSync(link) ? fs.realpathSync(link) : link;
	const mode = now && fs.existsSync(file) ? fs.statSync(file).mode & 0o777 : undefined;
	const tmp = `${file}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`;
	try {
		fs.writeFileSync(tmp, text, { encoding: "utf-8", flush: true });
		if (mode !== undefined) fs.chmodSync(tmp, mode);
		fs.renameSync(tmp, file);
	} catch (err) {
		fs.rmSync(tmp, { force: true });
		throw err;
	}
}

const isObject = (v: unknown): boolean => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Call right before replacing a JSON file whose reader answers "empty" for a
 * damaged one. Damaged content is copied to `<file>.damaged-<time>` first. A
 * file that is there but cannot be read throws, so it is never replaced.
 */
export function keepDamagedCopy(file: string, isWhole: (v: unknown) => boolean = isObject): void {
	let bytes: Buffer;
	try {
		bytes = fs.readFileSync(file);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
		throw new Error(`${path.basename(file)} can't be read, so nothing was changed.`, { cause: err });
	}
	if (bytes.length === 0) return; // nothing in it to keep
	try {
		if (isWhole(JSON.parse(bytes.toString("utf-8")))) return;
	} catch {
		/* not JSON: damaged */
	}
	const copy = `${file}.damaged-${new Date().toISOString().replace(/[:.]/g, "-")}`;
	fs.writeFileSync(copy, bytes, { mode: 0o600 });
	console.error(`[store] ${file} was damaged; its content is kept in ${copy}`);
}

/** Append whole lines. A last line cut short by a crash is closed first, so it cannot swallow the new one. */
export function appendLines(file: string, text: string): void {
	const fd = fs.openSync(file, "a+");
	try {
		const { size } = fs.fstatSync(fd);
		const last = Buffer.alloc(1);
		const open = size > 0 && fs.readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 0x0a;
		fs.appendFileSync(fd, `${open ? "\n" : ""}${text}`, "utf-8");
	} finally {
		fs.closeSync(fd);
	}
}
