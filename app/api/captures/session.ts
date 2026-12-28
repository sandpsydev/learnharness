import type { CaptureItem } from "@/src/core";
import { stores } from "@/src/server";

/**
 * When a capture is done: once the session started from it holds a message
 * from the learner. Until then the session is empty (the phone lost its signal
 * between starting and sending), so the question stays in the queue. The rule
 * reads only what is stored, so it holds after a reload and on every device.
 */
export function captureSession(capture: CaptureItem): { id: string; title: string; started: boolean } | null {
	if (!capture.chatId) return null;
	try {
		const chat = stores.chatStore.getChat(capture.chatId);
		return chat ? { id: chat.id, title: chat.title, started: chat.messages.some((m) => m.role === "user") } : null;
	} catch {
		return null; // cannot be read: the question stays in the queue
	}
}

/** Mark an open capture done if its session has been used since. */
export function settleCapture(capture: CaptureItem): CaptureItem {
	if (capture.status !== "open" || !captureSession(capture)?.started) return capture;
	return stores.captureStore.update(capture.id, { status: "done" }) ?? capture;
}
