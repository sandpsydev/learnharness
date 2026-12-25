"use client";

/**
 * Says so when Expert AI questions are waiting and nothing is asking them.
 * The Chrome extension can only put a "!" on its own toolbar icon, which is
 * easy to miss for weeks. View only: the fix is always in Chrome, on the Mac.
 */

import { useEffect, useState } from "react";
import type { ExpertAiStopped } from "@/src/core";
import { cn } from "@/lib/utils";

const REFRESH_MS = 60_000;

export function expertAiStoppedText(s: ExpertAiStopped): { headline: string; fix: string } {
	const last = s.lastAnswerAt
		? `, last answer ${new Date(s.lastAnswerAt).toLocaleDateString(undefined, { day: "numeric", month: "short" })}`
		: "";
	const fix =
		s.why === "paused" ? `The Chrome extension paused. ${s.reason ?? ""}`.trim()
		: s.why === "off" ? "Automatic asking is switched off in the Chrome extension's settings."
		: "The Chrome extension has not checked in. On the Mac, check that Chrome is open, then click the LearnHarness extension and follow what it says.";
	return { headline: `Expert AI has stopped: ${s.waiting} ${s.waiting === 1 ? "question" : "questions"} waiting${last}`, fix };
}

export function ExpertAiStoppedView({ stopped, className }: { stopped: ExpertAiStopped | null; className?: string }) {
	if (!stopped) return null;
	const { headline, fix } = expertAiStoppedText(stopped);
	return (
		<div role="status" data-testid="expert-ai-stopped" className={cn("rounded-md border border-border bg-card/60 px-3 py-2 text-xs", className)}>
			<p className="font-medium">{headline}</p>
			<p className="mt-0.5 break-words text-muted-foreground">{fix}</p>
		</div>
	);
}

/** The self-fetching version, for screens that do not load the queue themselves. */
export function ExpertAiStoppedNotice({ className }: { className?: string }) {
	const [stopped, setStopped] = useState<ExpertAiStopped | null>(null);
	useEffect(() => {
		let live = true;
		const load = () => {
			if (document.visibilityState !== "visible") return;
			fetch("/api/verify/queue", { cache: "no-store" })
				.then((r) => (r.ok ? (r.json() as Promise<{ stopped?: ExpertAiStopped | null }>) : null))
				.then((body) => { if (live && body) setStopped(body.stopped ?? null); })
				.catch(() => { /* offline or restarting: the next refresh catches up */ });
		};
		load();
		const timer = setInterval(load, REFRESH_MS);
		document.addEventListener("visibilitychange", load);
		return () => {
			live = false;
			clearInterval(timer);
			document.removeEventListener("visibilitychange", load);
		};
	}, []);
	return <ExpertAiStoppedView stopped={stopped} className={className} />;
}
