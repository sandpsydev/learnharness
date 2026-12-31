"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { SidebarToggle } from "@/components/sidebar";

/**
 * /cite — what a blue mention of a library book's page, figure or table opens, in its own tab:
 * only the figure or table with its caption, or the cited passage, with the book and page and
 * an "Open full page" link. The crop is worked out when this page is opened (and kept beside the
 * book), so there is a quiet loading state first. When no box can be found with confidence the
 * page says so in one line and shows the full page here, which is fine on a page the learner
 * asked for by clicking.
 */

interface CropItem {
	page: number;
	mode: "crop" | "page";
	kind: "figure" | "table" | "text" | "slide" | "page";
	title: string;
	how: string;
	hash?: string;
	note?: string;
}

type Answer = { book: { id: string; title: string; kind: string }; items: CropItem[]; note?: string };

const KIND_WORD: Record<string, string> = { figure: "Figure", table: "Table", text: "Passage" };

function CiteView() {
	const params = useSearchParams();
	const query = params.toString();
	const [answer, setAnswer] = useState<Answer | null>(null);
	const [error, setError] = useState("");
	useEffect(() => {
		let live = true;
		setAnswer(null);
		setError("");
		fetch(`/api/library/crop?${query}`, { cache: "no-store" })
			.then(async (res) => {
				const body = await res.json().catch(() => ({}));
				if (!res.ok) throw new Error(typeof body.error === "string" ? body.error : `Could not open this (${res.status})`);
				if (live) setAnswer(body as Answer);
			})
			.catch((err: unknown) => live && setError(err instanceof Error ? err.message : "Could not open this."));
		return () => {
			live = false;
		};
	}, [query]);

	const first = params.get("p")?.split(",")[0];
	return (
		<div className="min-h-dvh">
			<header className="flex items-center gap-2 px-3 py-2">
				<SidebarToggle />
				<h1 className="font-ui text-sm uppercase tracking-wider text-muted-foreground">From your library</h1>
			</header>
			<main className="mx-auto flex w-full max-w-[56rem] flex-col gap-6 px-3 pb-12 pt-1 sm:px-4" aria-live="polite" aria-busy={!answer && !error}>
				{error && (
					<p role="alert" className="text-sm text-destructive" data-testid="cite-error">
						{error}
					</p>
				)}
				{!answer && !error && (
					<div className="flex flex-col gap-3" data-testid="cite-loading">
						<p className="text-sm text-muted-foreground">Finding the part of {first ? `p.${first}` : "the book"} that matters…</p>
						<div className="h-56 w-full animate-pulse rounded-lg border bg-muted/40 motion-reduce:animate-none" />
					</div>
				)}
				{answer?.note && (
					<p className="text-sm text-muted-foreground" data-testid="cite-note">
						{answer.note}
					</p>
				)}
				{answer?.items.length === 0 && !answer.note && <p className="text-sm text-muted-foreground">Nothing to show for this mention.</p>}
				{answer?.items.map((item, i) => {
					const full = `/api/library/pages/${answer.book.id}/${item.page}`;
					const crop = item.hash ? `/api/library/crop/${answer.book.id}/${item.page}/${item.hash}` : null;
					const heading = `${answer.book.title}, ${answer.book.kind === "slidescribe" ? `slide ${item.page}` : `p.${item.page}`}`;
					return (
						<figure key={`${item.page}-${item.hash ?? "page"}-${i}`} className="flex flex-col gap-2" data-testid="cite-item" data-mode={item.mode}>
							<figcaption className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
								<span className="break-words text-sm font-medium" data-testid="cite-heading">
									{heading}
									{item.mode === "crop" && item.title ? ` · ${/^(?:fig|figure|table|box|plate|chart)\b/i.test(item.title) ? "" : `${KIND_WORD[item.kind] ?? ""} `}${item.title}`.replace(/\s+$/, "") : ""}
								</span>
								<a href={full} target="_blank" rel="noopener noreferrer" className="lh-library-ref text-sm" data-testid="cite-full-page">
									Open full page
								</a>
							</figcaption>
							{item.mode === "page" && item.note && (
								<p className="text-sm text-muted-foreground" data-testid="cite-page-note">
									{item.note}
								</p>
							)}
							{/* A plain <img>: the picture is drawn and kept on this machine, so next/image's optimizer has nothing to add. */}
							{/* eslint-disable-next-line @next/next/no-img-element */}
							<img
								src={crop ?? full}
								alt={item.mode === "crop" ? `${heading}, cropped` : `${heading}, full page`}
								draggable={false}
								className="mx-auto block h-auto max-h-[85vh] w-auto max-w-full rounded-lg border bg-white object-contain"
								data-testid="cite-image"
							/>
							{crop && (
								<a href={crop} target="_blank" rel="noopener noreferrer" className="lh-library-ref self-end text-xs">
									Open this picture full size
								</a>
							)}
						</figure>
					);
				})}
			</main>
		</div>
	);
}

export function CitePage() {
	return (
		<Suspense fallback={null}>
			<CiteView />
		</Suspense>
	);
}
