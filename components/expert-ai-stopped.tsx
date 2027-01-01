"use client";

/**
 * Says so when Expert AI questions are waiting and nothing is asking them, on
 * the home screen of the Mac and the phone. The details, and the buttons to
 * try again or skip, are on the Expert AI queue page, which this links to.
 */

import Link from "next/link";
import { useEffect, useState } from "react";
import type { ExpertAiStopped } from "@/src/core";
import { cn } from "@/lib/utils";

const REFRESH_MS = 60_000;

export function expertAiStoppedText(s: ExpertAiStopped): { headline: string; fix: string } {
	const last = s.lastAnswerAt
		? `, last answer ${new Date(s.lastAnswerAt).toLocaleDateString(undefined, { day: "numeric", month: "short" })}`
		: "";
	const fix =
		s.why === "paused" ? `${s.reason ?? "The extension needs a person."} ${s.action ?? ""}`.trim()
		: s.why === "off" ? (s.action ?? "Automatic asking is switched off in the Chrome extension's settings.")
		: (s.action ?? "The Chrome extension has not checked in. On the Mac, check that Chrome is open, then click the LearnHarness extension and follow what it says.");
	return { headline: `Expert AI has stopped: ${s.waiting} ${s.waiting === 1 ? "question" : "questions"} waiting${last}`, fix };
}

export function ExpertAiStoppedView({ stopped, className }: { stopped: ExpertAiStopped | null; className?: string }) {
	if (!stopped) return null;
	const { headline, fix } = expertAiStoppedText(stopped);
	return (
		<div role="status" data-testid="expert-ai-stopped" className={cn("rounded-md border border-border bg-card/60 px-3 py-2 text-xs", className)}>
			<p className="font-medium">{headline}</p>
			<p className="mt-0.5 break-words text-muted-foreground">{fix}</p>
			<Link href="/queue" data-testid="expert-ai-stopped-link" className="mt-1 inline-flex min-h-11 items-center underline underline-offset-2">
				Open the Expert AI queue to try again or skip
			</Link>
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
