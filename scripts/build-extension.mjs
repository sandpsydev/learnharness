import { build } from "esbuild";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
const root = fileURLToPath(new URL("../", import.meta.url));
const SCRIPTS = ["worker", "content", "popup", "options", "clipboard"];
const STATIC = ["manifest.json", "popup.html", "options.html", "clipboard.html", "style.css"];
/** Stands in for the build's own fingerprint until every file is known. */
const PLACEHOLDER = "__LH_BUILD_FINGERPRINT__";
/**
 * Builds the unpacked extension. Each build carries a fingerprint of all its files, both inside
 * the worker and in build.json next to it. Chrome keeps running the worker it loaded even after
 * the files on disk are replaced, so the worker compares the two and reloads the extension by
 * itself when an app update has rebuilt it (extension/worker.ts, reloadIfRebuilt).
 */
export async function buildExtension(out = path.join(root, "dist/extension")) {
await mkdir(out, { recursive: true });
const result = await build({
  absWorkingDir: root,
  entryPoints: SCRIPTS.map((name) => `extension/${name}.ts`),
  outdir: out, bundle: true, format: "iife", platform: "browser", target: "chrome116", legalComments: "none",
  write: false, define: { __LH_BUILD__: JSON.stringify(PLACEHOLDER) },
});
const files = new Map(result.outputFiles.map((file) => [path.basename(file.path), file.text]));
for (const file of STATIC) files.set(file, await readFile(path.join(root, "extension", file), "utf-8"));
const hash = createHash("sha256");
for (const name of [...files.keys()].sort()) hash.update(name).update("\0").update(files.get(name)).update("\0");
const id = hash.digest("hex").slice(0, 16);
for (const [name, text] of files) await writeFile(path.join(out, name), text.replaceAll(PLACEHOLDER, id), "utf-8");
// Written last: the worker only sees a new fingerprint once every other file is in place.
await writeFile(path.join(out, "build.json"), JSON.stringify({ id }) + "\n", "utf-8");
return out;
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  console.log(`Chrome extension ready: ${await buildExtension()}`);
}
