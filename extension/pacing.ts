/**
 * How gently and how patiently the unattended mode behaves. One place, so the
 * numbers are easy to read and to test.
 */
const MINUTE = 60_000;
export const PACING = {
  /** Wait this long after a question ends (answered or set aside) before starting the next. */
  gapMs: 5 * MINUTE,
  /** The most questions started in one local day. */
  dailyCap: 20,
  /** Waits before each retry of a temporary problem with the same question. After the last one
   *  fails too, the next question gets one go to tell a bad question from a bad page. */
  retryDelaysMs: [2 * MINUTE, 5 * MINUTE, 15 * MINUTE],
  /** Waits between quiet rechecks while stopped: the last one repeats. */
  recheckDelaysMs: [10 * MINUTE, 30 * MINUTE, 60 * MINUTE, 120 * MINUTE, 240 * MINUTE],
  /** A sent question whose finished answer is not seen in this long is set aside. */
  answerWaitMs: 30 * MINUTE,
  /** A question set aside long ago, that the app knows about, is forgotten here after this long. */
  asideMemoryMs: 30 * 24 * 60 * MINUTE,
  /** A question taken over by hand in the popup is left alone this long before the app says it is holding the queue. */
  manualGraceMs: 15 * MINUTE,
  /** A saved answer the app keeps refusing for this long is given up on. */
  returnGiveUpMs: 24 * 60 * MINUTE,
} as const;

/** Failed attempts one question gets before the next question is given a go. */
export const MAX_TRIES = PACING.retryDelaysMs.length + 1;
export const retryDelay = (tries: number) => PACING.retryDelaysMs[Math.min(Math.max(tries, 1), PACING.retryDelaysMs.length) - 1]!;
export const recheckDelay = (checks: number) => PACING.recheckDelaysMs[Math.min(Math.max(checks, 1), PACING.recheckDelaysMs.length) - 1]!;
/** The learner's local calendar day, as text. */
export const dayKey = (time: number) => {
  const date = new Date(time);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};
export const nextMidnight = (time: number) => {
  const date = new Date(time);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime();
};
