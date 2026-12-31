/**
 * GET /api/library/crop/<bookId>/<page>/<hash> — the kept picture of one crop (only the box,
 * drawn from the library's own copy of the PDF). The three parts are checked, so no other path
 * can be named; anything else is a 404.
 */
import { readCropImage } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string; page: string; hash: string }> }) {
	const { id, page, hash } = await ctx.params;
	const bytes = /^\d{1,5}$/.test(page) ? readCropImage(id, Number(page), hash) : null;
	if (!bytes) return new Response("Not found", { status: 404 });
	return new Response(Buffer.from(bytes), {
		headers: {
			"Content-Type": "image/png",
			// A crop never changes: its name is made from the box it holds.
			"Cache-Control": "private, max-age=31536000, immutable",
			"X-Content-Type-Options": "nosniff",
			"Content-Security-Policy": "default-src 'none'; sandbox",
		},
	});
}
