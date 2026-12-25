/**
 * Capture inbox (medical fork, Phase 8 "Pocket mode"): short text notes the
 * learner jots down on the ward — a question or a topic — to teach from later
 * at the Mac. Text only (owner decision: no photo or file attachments, for
 * patient privacy), so a record has no field for anything but words.
 */

export type CaptureStatus = "open" | "done";

export interface CaptureItem {
	id: string;
	/** The question or topic, as typed. Plain text. */
	text: string;
	status: CaptureStatus;
	createdAt: string;
	updatedAt: string;
	/** The teaching session started from this capture, once there is one. The
	 *  capture is done only when that session holds the learner's message. */
	chatId?: string;
	/** Made by the phone for one save, so a repeated save is not stored twice. */
	requestId?: string;
	/** Set on items added as part of a named topic list (the bulk route). The
	 *  home page shows them as one collapsible group under this name; a plain
	 *  capture has no list. */
	list?: string;
	/** Optional short heading inside the list (for example one of its parts). */
	section?: string;
	/** Order inside the list, as sent (0 first). */
	position?: number;
}

/** Longest capture the store accepts (characters). A question or topic, not an essay. */
export const MAX_CAPTURE_CHARS = 2000;

/** Longest list name or section label the bulk route accepts (characters). */
export const MAX_LIST_LABEL_CHARS = 80;

/** Most items one bulk request may carry. */
export const MAX_BULK_ITEMS = 300;
