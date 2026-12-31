/**
 * GET /api/library/crop?b=<bookId>&p=<page,page>&f=<kind:number,…>&q=<the sentence> — what to
 * show for one mention of a library book's page, figure or table: for each page, the box of it
 * that matters (worked out now, then kept), or a note that the whole page is shown because no
 * box could be found with confidence. Read-only apart from the files kept beside the book.
 * Nothing is drawn or asked of a model until this is called, which is when the learner clicks.
 */
import { cropAnswer, parseCropLabels } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
	const url = new URL(req.url);
	const pages = (url.searchParams.get("p") ?? "")
		.split(",")
		.filter((s) => /^\d{1,5}$/.test(s))
		.map(Number)
		.slice(0, 3);
	const answer = await cropAnswer({ bookId: url.searchParams.get("b") ?? "", pages, labels: parseCropLabels(url.searchParams.get("f")), claim: (url.searchParams.get("q") ?? "").slice(0, 500) });
	if (!answer.ok) return Response.json({ error: answer.error }, { status: answer.status, headers: { "Cache-Control": "no-store" } });
	return Response.json(answer, { headers: { "Cache-Control": "no-store" } });
}
