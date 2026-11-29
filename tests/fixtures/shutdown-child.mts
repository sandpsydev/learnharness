/**
 * Stands in for the pocket / desktop server process in the shutdown test: a
 * "main" http server whose SIGTERM handler only closes its listener (as Next's
 * does, then waits for kept-alive connections), plus the Expert AI extension
 * listener started the way instrumentation.ts starts it. NO_SHUTDOWN=1 leaves
 * out the app's shutdown handlers, reproducing the old server that never exited.
 */
import * as http from "node:http";

const { startVerifyApi, verifyApiHandle } = await import("../../src/server/verify-api.ts");
const { installShutdownHandlers } = await import("../../src/server/shutdown.ts");

const main = http.createServer((_req, res) => res.end("ok"));
await new Promise<void>((resolve) => main.listen(0, "127.0.0.1", resolve));
process.on("SIGTERM", () => main.close());

const handle = await startVerifyApi({ port: 0, token: "t".repeat(32) });
if (process.env.NO_SHUTDOWN !== "1") installShutdownHandlers({ close: () => verifyApiHandle()?.close(), graceMs: 300 });
console.log(`ready ${handle?.port} ${(main.address() as { port: number }).port}`);
