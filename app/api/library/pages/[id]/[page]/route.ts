/**
 * GET /api/library/pages/<bookId>/<page> — the picture of one page of a library book
 * (page = the PDF page the library cites), drawn from the library's own copy of the PDF
 * the first time and kept. Read-only. The id must be a book id and the page a whole
 * number inside the book, so no other path can be named; anything else is a 404.
 */
import { libraryPageImage } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string; page: string }> }) {
	const { id, page } = await ctx.params;
	const number = /^\d{1,5}$/.test(page) ? Number(page) : NaN;
	const result = await libraryPageImage(id, number);
	if (!result.ok) return new Response(result.error, { status: result.status });
	return new Response(Buffer.from(result.png), {
		headers: {
			"Content-Type": "image/png",
			// A page of a book never changes; a removed and re-imported book gets a new id.
			"Cache-Control": "private, max-age=31536000, immutable",
			"X-Content-Type-Options": "nosniff",
			"Content-Security-Policy": "default-src 'none'; sandbox",
		},
	});
}
