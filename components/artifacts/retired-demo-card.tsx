"use client";

import { downloadFile, slugFilename } from "@/components/artifacts/download";
import type { ArtifactPartProps, DemoResult } from "@/src/core";

/**
 * Interactive demos were removed from the app. Old sessions still hold them,
 * so these two cards stand in: a quiet line where the teacher asked for the
 * demo, and a plain note where the demo itself used to run. The demo's saved
 * page is never run here; it can be saved as a file.
 */

function titleOf(value: unknown): string {
	const title = (value as { title?: unknown } | null | undefined)?.title;
	return typeof title === "string" ? title.trim() : "";
}

/** The teacher's request for a demo. It says so itself, because a demo that
 * never arrived has no second card to explain it. */
export function RetiredDemoCallCard({ part }: ArtifactPartProps) {
	const title = titleOf(part.input);
	return (
		<div className="flex items-center gap-2 text-xs text-muted-foreground" data-testid="retired-demo-call">
			<span className="shrink-0 font-medium uppercase tracking-wide">Interactive demo</span>
			{title && <span className="truncate">{title}</span>}
			<span className="shrink-0">no longer available</span>
		</div>
	);
}

/** The delivered demo. */
export function RetiredDemoCard({ output }: { output: unknown }) {
	const title = titleOf(output);
	const html = (output as Partial<DemoResult> | null | undefined)?.html;
	return (
		<div className="rounded-xl border bg-card p-4 text-card-foreground" data-testid="retired-demo">
			<div className="flex min-w-0 items-baseline gap-2">
				<span className="shrink-0 text-xs font-medium uppercase tracking-wide text-muted-foreground">
					Interactive demo
				</span>
				{title && <span className="truncate text-xs font-medium tracking-wide">{title}</span>}
			</div>
			<p className="mt-2 text-sm text-muted-foreground">
				Interactive demos have been removed from the app, so this one no longer runs here.
			</p>
			{typeof html === "string" && html.length > 0 && (
				<button
					type="button"
					onClick={() => downloadFile(`${slugFilename(title)}.html`, html, "text/html")}
					className="mt-2 rounded-md border px-2 py-1 text-xs font-medium hover:bg-accent"
					data-testid="retired-demo-save"
				>
					Save it as a file
				</button>
			)}
		</div>
	);
}
