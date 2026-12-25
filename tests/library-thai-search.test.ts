/** Keyword search in Thai notes: words are found inside running text. Made-up content only. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bm25Search, buildKeywordIndex, tokenize } from "../src/core/library.ts";

const chunks = [
	{ section: "ไส้ติ่งอักเสบ", text: "ผู้ป่วยมาด้วยอาการปวดท้องน้อยด้านขวา มีไข้ต่ำ" },
	{ section: "ตับอ่อน", text: "ผู้ป่วยตับอ่อนอักเสบมีปวดท้องร้าวไปหลัง ค่า lipase สูง และดื่มน้ำไม่ได้" },
	{ section: "Heart failure", text: "Loop diuretics reduce congestion in heart failure." },
].map((c) => ({ ...c, section: c.section as string }));
const index = [buildKeywordIndex(chunks)];
const find = (q: string) => bm25Search(index, q, 5).map((h) => h.chunk);

describe("Thai keyword search", () => {
	for (const [query, first] of [["ปวดท้องน้อย", 0], ["ไข้", 0], ["ตับอ่อนอักเสบ", 1], ["อาการของไส้ติ่งอักเสบ", 0], ["ร้าวไปหลัง", 1], ["lipase", 1], ["ค่าlipaseสูง", 1]] as const) {
		it(`finds ${query}`, () => assert.equal(find(query)[0], first));
	}
	it("finds a word in every passage that has it", () => assert.deepEqual(find("ปวดท้อง").sort(), [0, 1]));
	it("finds sara am however the PDF spelled it", () => {
		for (const q of ["น้ำ", "น้\u0E4D\u0E32", "น\u0E4D้\u0E32"]) assert.deepEqual(find(q), [1], JSON.stringify(q));
	});
	it("keeps Thai numbers", () => assert.deepEqual(tokenize("พ.ศ. ๒๕๖๙").filter((w) => /\d|[๐-๙]/.test(w)), ["๒๕๖๙"]));
	it("does not match on joining words alone, or on a word that is not there", () => {
		assert.deepEqual(find("ของ และ ที่"), []);
		assert.deepEqual(find("กระดูกหัก"), []);
	});
	it("leaves English and other text exactly as it was", () => {
		assert.deepEqual(tokenize("The Diuretics of the Loop: Na-K-2Cl, T2, café, β-blockers"), ["diuretic", "loop", "na", "2cl", "t2", "cafe", "blocker"]);
	});
});
