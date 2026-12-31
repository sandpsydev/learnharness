"use client";

import { useContext, useEffect, useMemo, useState } from "react";
import { citedPageImagePath, resolveCitedPages } from "@/src/core";
import type { CitedPageResult, CitedPageShown, CiteBook } from "@/src/core";
import { FigureRefsContext } from "@/components/figure-refs";

/**
 * CITED PAGES (medical fork). When the teacher's text cites a page of a library book
 * ("Nelson 22nd p.1982"), the picture of that page is printed under the text, so the
 * learner never has to look it up. A page that cannot be shown (the book is not in the
 * library, the page is past its end, the picture will not draw) gets one plain line that
 * says which book and page, never an empty or broken image.
 *
 * The rules for what counts as a citation and which book it names live in
 * src/core/page-cites.ts; the picture itself is drawn on demand by
 * app/api/library/pages/<book>/<page>. This file is the seam to the page.
 */

/** How long a fetched list of library books is trusted (a book imported meanwhile shows up on the next lesson turn). */
const INDEX_TTL_MS = 20_000;

let cached: { at: number; books: CiteBook[] } | null = null;
let inFlight: Promise<CiteBook[]> | null = null;

async function loadBooks(): Promise<CiteBook[]> {
	if (cached && Date.now() - cached.at < INDEX_TTL_MS) return cached.books;
	inFlight ??= fetch("/api/library/pages", { cache: "no-store" })
		.then(async (res) => {
			if (!res.ok) throw new Error(`library list ${res.status}`);
			const body = (await res.json()) as { books?: CiteBook[] };
			const books = Array.isArray(body.books) ? body.books : [];
			cached = { at: Date.now(), books };
			return books;
		})
		.finally(() => {
			inFlight = null;
		});
	return inFlight;
}

/** Forget the fetched list (tests, and after the learner changes the library). */
export function resetCitedPagesCache(): void {
	cached = null;
	inFlight = null;
}

/** The library's books, once known. `null` until the first answer; a failed read leaves it an empty list (nothing is cited then). */
function useLibraryBooks(enabled: boolean): CiteBook[] | null {
	const [books, setBooks] = useState<CiteBook[] | null>(cached && Date.now() - cached.at < INDEX_TTL_MS ? cached.books : null);
	useEffect(() => {
		if (!enabled) return;
		let live = true;
		loadBooks().then(
			(b) => live && setBooks(b),
			() => live && setBooks((prev) => prev ?? []),
		);
		return () => {
			live = false;
		};
	}, [enabled]);
	return books;
}

function PageLine({ children, testId }: { children: string; testId: string }) {
	return (
		<p className="text-xs text-muted-foreground" data-testid={testId}>
			{children}
		</p>
	);
}

/** One cited page: its picture, scaled to the column, with the library's label under it. */
function CitedPageFigure({ item }: { item: CitedPageShown }) {
	const [failed, setFailed] = useState(false);
	if (failed) return <PageLine testId="cited-page-missing">{`Couldn't show ${item.label}: the page picture could not be drawn from your library copy.`}</PageLine>;
	const src = citedPageImagePath(item.book.id, item.page);
	return (
		<figure className="my-2 w-full max-w-full" data-testid="cited-page" data-cited-page={item.key}>
			<a href={src} target="_blank" rel="noopener noreferrer" aria-label={`Open ${item.label} full size`}>
				{/* A plain <img>: the page is drawn and kept on this machine, so next/image's optimizer has nothing to add. */}
				{/* eslint-disable-next-line @next/next/no-img-element */}
				<img
					src={src}
					alt={item.label}
					loading="lazy"
					draggable={false}
					onError={() => setFailed(true)}
					className="mx-auto block h-auto max-h-[75vh] w-auto max-w-full rounded-lg border bg-white object-contain"
					data-testid="cited-page-image"
				/>
			</a>
			<figcaption className="mt-1 break-words text-xs text-muted-foreground" data-testid="cited-page-caption">
				{item.label} · From your library
			</figcaption>
		</figure>
	);
}

/** The pictures and plain lines for an already resolved set of cited pages. */
export function CitedPagesList({ result }: { result: CitedPageResult }) {
	if (result.items.length === 0 && result.more === 0) return null;
	return (
		<div className="my-3 flex flex-col gap-1" data-testid="cited-pages">
			{result.items.map((item) =>
				item.kind === "page" ? <CitedPageFigure key={item.key} item={item} /> : <PageLine key={item.key} testId="cited-page-missing">{item.line}</PageLine>,
			)}
			{result.more > 0 && <PageLine testId="cited-pages-more">{`${result.more} more cited ${result.more === 1 ? "page is" : "pages are"} not shown here.`}</PageLine>}
		</div>
	);
}

/**
 * The pictures (and plain lines) for the pages one run of the teacher's text cites.
 * `streaming` holds everything back while the text is still arriving: "p.19" on its way to
 * "p.1982" must not draw page 19.
 */
export function CitedPages({ text, streaming = false }: { text: string; streaming?: boolean }) {
	const cards = useContext(FigureRefsContext)?.cards;
	// Only a text that can cite a page asks for the library at all.
	const mayCite = !streaming && /\b(?:pp?\.|pages?\s|slides?\s)\s*\d/i.test(text);
	const books = useLibraryBooks(mayCite);
	const result = useMemo(() => (mayCite && books ? resolveCitedPages(text, books, { cards }) : null), [mayCite, books, text, cards]);
	return result ? <CitedPagesList result={result} /> : null;
}
