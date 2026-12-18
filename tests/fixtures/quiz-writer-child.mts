/**
 * A second server process for the quiz store test: records N answers into the
 * shared data folder (LH_DATA_DIR), one after another, as fast as it can.
 */
const { quizResultStore } = await import("../../src/store/quiz-results.ts");
const who = process.env.WRITER ?? "w";
const count = Number(process.env.COUNT ?? "25");
for (let i = 0; i < count; i++) {
	quizResultStore.record({ roundId: `round_${who}`, scope: "chat:c", questionId: `c:${who}-${i}`, chatId: "c", outcome: "right" });
}
console.log("done");
