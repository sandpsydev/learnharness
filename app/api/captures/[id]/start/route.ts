/**
 * POST /api/captures/[id]/start — start a teaching session on a capture.
 * Creates the session (titled with the capture's text, stamped from the
 * strong model slot like any new session) and links the two. The client then
 * hands the capture text over as the opening prompt
 * (components/start-session.ts) and opens /chat/<id>.
 *
 * One capture, one session: starting it again (a lost answer, a second device)
 * returns the linked session. `started` says the question is already in it, so
 * the client only opens it. The capture is done once that is so (../../session.ts).
 */
import { createStampedChat, stores, titleFromPrompt } from "@/src/server";
import { captureSession, settleCapture } from "../../session";

export const dynamic = "force-dynamic";

const CAPTURE_ID = /^cp_[a-z0-9]+_[a-f0-9]{8}$/;

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const capture = CAPTURE_ID.test(id) ? stores.captureStore.get(id) : null;
	if (!capture) return Response.json({ error: "Not found" }, { status: 404 });
	const linked = captureSession(capture);
	if (linked) return Response.json({ ...linked, text: capture.text, capture: settleCapture(capture) });
	const chat = createStampedChat(titleFromPrompt(capture.text));
	return Response.json({ id: chat.id, title: chat.title, started: false, text: capture.text, capture: stores.captureStore.update(id, { chatId: chat.id }) });
}
