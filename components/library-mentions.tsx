"use client";

import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { LIBRARY_REF_TAG, libraryBooksKey, remarkLibraryMentions } from "@/src/core";
import type { CiteBook } from "@/src/core";

/**
 * LIBRARY MENTIONS (medical fork). Every mention of a page, figure or table of a library book in
 * the teacher's text ("Nelson Fig. 379.1 (p.2970)", "*Schwartz* 2019, p.597", "Table 27.2") is a
 * blue link, in place in the sentence. It opens the crop page in a new tab (app/cite): just the
 * figure or table with its caption, or the cited passage, worked out when the link is opened.
 * Nothing is drawn or paid for until a click.
 *
 * The rules for what counts as a mention are in src/core/page-cites.ts and the markdown plugin in
 * src/core/mention-links.ts; this file is the seam to the page:
 *
 *   • useLibraryMentionPlugins — the text renderer adds the plugin once the library's books are known.
 *   • LibraryRefLink — what a mention renders as: a real link.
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
export function resetLibraryMentionsCache(): void {
	cached = null;
	inFlight = null;
}

/** Hand over the library's books without asking the server (the lesson page already has them; tests). */
export function seedLibraryBooks(books: CiteBook[]): void {
	cached = { at: Date.now(), books };
}

/** Could this text mention a page, figure or table at all? Only then is the library asked about. */
export const mayMention = (text: string): boolean => /\b(?:pp?\.|pages?\s|slides?\s|fig(?:ure)?s?\b|tables?\b|box\b)\s*\.?\s*[A-Z]?\d/i.test(text);

/** The library's books, once known; empty until the first answer and after a failed read (nothing is linked then). */
function useLibraryBooks(enabled: boolean): CiteBook[] {
	const [books, setBooks] = useState<CiteBook[]>(cached && Date.now() - cached.at < INDEX_TTL_MS ? cached.books : []);
	useEffect(() => {
		if (!enabled) return;
		let live = true;
		loadBooks().then(
			(b) => live && setBooks(b),
			() => undefined,
		);
		return () => {
			live = false;
		};
	}, [enabled]);
	return books;
}

/** The custom tag the plugin emits, let through sanitization with its attributes (hast property names; they reach React as data-href, data-title). */
export const LIBRARY_ALLOWED_TAGS = { [LIBRARY_REF_TAG]: ["dataHref", "dataTitle"] };

type PluginBag = { cjk?: { remarkPluginsAfter?: unknown[] } } & Record<string, unknown>;

/** The text renderer's plugin set, plus the mention-link plugin when the text may mention the library and the library has books. */
export function useLibraryMentionPlugins<T extends object>(base: T, text: string): T {
	const may = mayMention(text);
	const books = useLibraryBooks(may);
	return useMemo(() => {
		if (!may || books.length === 0) return base;
		const bag = base as PluginBag;
		return {
			...bag,
			cjk: { ...bag.cjk, remarkPluginsAfter: [...(bag.cjk?.remarkPluginsAfter ?? []), [remarkLibraryMentions, { books, toJSON: () => libraryBooksKey(books) }]] },
		} as unknown as T;
	}, [base, may, books]);
}

/** A mention: a real blue link, opening the crop page in a new tab. Reachable by keyboard; underlined so it never relies on colour alone. */
export function LibraryRefLink({ children, ...rest }: { children?: ReactNode; "data-href"?: string; "data-title"?: string }) {
	const href = rest["data-href"] ?? "";
	// Only our own crop page: never a link the model could have written into the attribute.
	if (!href.startsWith("/cite?")) return <>{children}</>;
	return (
		<a
			href={href}
			target="_blank"
			rel="noopener noreferrer"
			className="lh-library-ref"
			data-testid="library-ref"
			title={rest["data-title"] ? `Open ${rest["data-title"]}, cropped, in a new tab` : "Open the cropped figure or passage in a new tab"}
		>
			{children}
		</a>
	);
}
