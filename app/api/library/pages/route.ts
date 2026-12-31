/**
 * GET /api/library/pages — the light list of library books the chat uses to recognise a
 * page the teacher cites ("Nelson 22nd p.1982"): id, title, kind and page count of each
 * book. No outline and no text, so it stays small however big the library is.
 */
import { libraryCiteIndex } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET() {
	return Response.json({ books: libraryCiteIndex() }, { headers: { "Cache-Control": "no-store" } });
}
