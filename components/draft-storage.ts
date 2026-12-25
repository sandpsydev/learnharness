/**
 * Unsent typing, kept on this device so a reload, a tab change or turning the
 * phone does not lose it. One entry per box; an empty value removes it.
 * Storage may be full, blocked or absent: then drafts just are not kept.
 */
const PREFIX = "lh:draft:";
/** Forgotten drafts must not pile up: past this many, the oldest go. */
export const MAX_DRAFTS = 50;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;
function local(): Store | null {
	try {
		return typeof window === "undefined" ? null : window.localStorage;
	} catch {
		return null;
	}
}

function parse(raw: string | null): { text: string; at: number } | null {
	try {
		const v = JSON.parse(raw ?? "null") as { text?: unknown; at?: unknown } | null;
		return typeof v?.text === "string" && typeof v.at === "number" ? { text: v.text, at: v.at } : null;
	} catch {
		return null;
	}
}

export function readDraft(key: string, store: Store | null = local()): string {
	try {
		return parse(store?.getItem(PREFIX + key) ?? null)?.text ?? "";
	} catch {
		return "";
	}
}

export function saveDraft(key: string, text: string, store: Store | null = local(), now = Date.now()): void {
	if (!store) return;
	try {
		if (!text.trim()) return store.removeItem(PREFIX + key);
		const isNew = store.getItem(PREFIX + key) === null;
		store.setItem(PREFIX + key, JSON.stringify({ text, at: now }));
		if (!isNew) return;
		const kept: Array<{ key: string; at: number }> = [];
		for (let i = 0; i < store.length; i++) {
			const k = store.key(i);
			if (k?.startsWith(PREFIX)) kept.push({ key: k, at: parse(store.getItem(k))?.at ?? 0 });
		}
		kept.sort((a, b) => b.at - a.at);
		for (const old of kept.slice(MAX_DRAFTS)) store.removeItem(old.key);
	} catch {
		/* full or blocked: the text is still in the box */
	}
}
