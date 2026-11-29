/**
 * A server that is told to stop must stop (2026-11-29, the "flooded by two
 * replies" incident). Next's own SIGTERM handler closes the app's listener and
 * then waits for every kept-alive connection; the Expert AI extension listener
 * (verify-api.ts, started from instrumentation.ts) is a second server Next knows
 * nothing about, so it kept the process alive after Ctrl+C on the pocket server.
 * The orphan went on owning the extension port, and every extension answer was
 * then delivered by a process that could not see the replies the live server ran.
 *
 * On SIGTERM / SIGINT: close the extension listener (dropping its kept-alive
 * connections) and exit after a short grace, so Next's own graceful close gets
 * its moment but a lingering connection can never keep the process up. Once.
 */

export interface ShutdownOptions {
	/** Close what the app opened on its own (the extension listener). */
	close: () => Promise<void> | void;
	/** Exit code 0 after the grace; injectable for tests. */
	exit?: (code: number) => void;
	graceMs?: number;
	signals?: readonly NodeJS.Signals[];
}

const KEY = "__lhShutdownInstalled";

export function installShutdownHandlers(opts: ShutdownOptions): void {
	const g = globalThis as typeof globalThis & { [KEY]?: boolean };
	if (g[KEY]) return;
	g[KEY] = true;
	const { close, exit = (code: number) => process.exit(code), graceMs = 1500, signals = ["SIGTERM", "SIGINT"] } = opts;
	let stopping = false;
	const stop = () => {
		if (stopping) return;
		stopping = true;
		// The timer is the guarantee: even a listener that never closes cannot hold the process.
		setTimeout(() => exit(0), graceMs);
		void Promise.resolve()
			.then(close)
			.catch((err: unknown) => console.error("[shutdown] closing the extension listener failed:", err));
	};
	for (const signal of signals) process.on(signal, stop);
}
