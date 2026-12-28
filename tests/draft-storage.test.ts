/** Unsent typing survives a reload, one box never shows another's, and old drafts do not pile up. */
import assert from "node:assert/strict";
import { it } from "node:test";
import { MAX_DRAFTS, readDraft, saveDraft } from "../components/draft-storage.ts";

function memory() {
	const map = new Map<string, string>();
	return {
		map,
		getItem: (k: string) => map.get(k) ?? null,
		setItem: (k: string, v: string) => void map.set(k, v),
		removeItem: (k: string) => void map.delete(k),
		key: (i: number) => [...map.keys()][i] ?? null,
		get length() { return map.size; },
	};
}

it("keeps each box's text and forgets it once emptied", () => {
	const s = memory();
	saveDraft("capture", "why does RLQ pain move?", s);
	assert.equal(readDraft("capture", s), "why does RLQ pain move?");
	assert.equal(readDraft("chat:a", s), "");
	saveDraft("capture", " ", s);
	assert.equal(s.map.size, 0);
});

it("drops the oldest past the limit and leaves other settings alone", () => {
	const s = memory();
	s.setItem("lh:sidebar-open", "true");
	for (let i = 0; i <= MAX_DRAFTS; i++) saveDraft(`chat:${i}`, "x", s, i);
	assert.equal(readDraft("chat:0", s), "");
	assert.equal(readDraft("chat:1", s), "x");
	assert.equal(s.getItem("lh:sidebar-open"), "true");
});

it("a damaged entry or blocked storage reads as no draft and never throws", () => {
	const s = memory();
	s.setItem("lh:draft:capture", "{oops");
	assert.equal(readDraft("capture", s), "");
	const blocked = { ...memory(), length: 0, setItem: () => { throw new Error("full"); }, getItem: () => { throw new Error("blocked"); } };
	saveDraft("capture", "x", blocked);
	assert.equal(readDraft("capture", blocked), "");
});
