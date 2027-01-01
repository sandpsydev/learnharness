/**
 * The extension running with nobody at the Mac (local fixtures only, never the live site): what each
 * kind of trouble does, how it recovers, the never-twice rule, the presses that arrive from the app,
 * the daily limit and the gap between questions.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_CONFIG } from "../extension/config";
import { PACING } from "../extension/pacing";
import { answer, fixture } from "./fixtures/extension-harness";

const MIN = 60_000;
type Harness = Awaited<ReturnType<typeof fixture>>;
const settle = () => new Promise((resolve) => setImmediate(resolve));
/** Ask and return the first question, leaving the window open. */
async function answeredOnce(h: Harness) {
  h.tick();
  await h.until(() => h.session.state?.active?.phase === "asked" && Boolean(h.session.state.notice));
  h.ready(); h.tick();
  await h.until(() => h.returns.length === 1 && !h.session.state?.active);
}
const sender = { id: "local-fixture", frameId: 0, url: DEFAULT_CONFIG.expertUrl, tab: { id: 99 } };

// ─── what needs a person ────────────────────────────────────────────────────────────────────

for (const [kind, text] of [
  ["signed-out", "Expert AI is showing its sign-in page instead of its start screen."],
  ["access", "Expert AI is showing its signed-out or no-access notice."],
  ["popup", "Close the Expert AI pop-up, then retry."],
  ["hidden", "The Expert AI page is hidden from the browser."],
] as const) {
  test(`${kind} stops new questions at once, tells the app in plain words, and leaves the question queued`, async () => {
    const h = await fixture();
    h.pageProblem(kind, text);
    h.tick();
    await h.until(() => h.health().stop?.kind === kind);
    assert.equal(h.queue[0]!.status, "queued");
    assert.equal(h.submissions.length, 0);
    assert.equal(h.health().tries?.a, undefined, "a screen that needs a person is not a failed question");
    assert.equal(h.badge(), "!");
    await h.until(() => h.reports.some((r) => r.state === "stopped"));
    const report = h.reports.findLast((r) => r.state === "stopped")!;
    assert.equal(report.kind, kind);
    assert.ok(String(report.action).length > 40, "it says what to do");
    assert.equal(typeof report.nextAt, "string", "and when it will look again");
    assert.equal(report.paused, h.health().stop.reason, "an older app still sees a pause reason");
  });
}

test("a page that redirects to a site the extension cannot see counts as signed out (without new permissions)", async () => {
  const h = await fixture();
  await answeredOnce(h);
  h.advance(PACING.gapMs + 1);
  h.foreignSite(true); // Chrome hides the address of www.uptodate.com/login from this extension
  h.expire();          // skip the 30-second wait
  h.tick();
  await h.until(() => h.health().stop?.kind === "signed-out");
  assert.match(h.health().stop.detail, /outside Expert AI|sign-in or other page/);
  assert.equal(h.health().stop.reason, "Expert AI is asking for a sign-in.");
  assert.equal(h.submissions.length, 1, "nothing was filled on a page that is not Expert AI");
});

test("while stopped it only looks again at quiet, growing intervals, and never hammers the site", async () => {
  const h = await fixture();
  h.pageProblem("signed-out", "Expert AI is showing its sign-in page instead of its start screen.");
  h.tick(); await h.until(() => h.health().stop?.checks === 1);
  const attempts = () => h.calls.filter((c) => c === "queue").length;
  const first = attempts();
  for (let i = 0; i < 5; i++) { h.advance(MIN); h.tick(); await settle(); }
  assert.equal(attempts(), first, "five minutes later: still quiet");
  h.advance(6 * MIN); h.tick(); await h.until(() => h.health().stop?.checks === 2);
  assert.ok(h.health().stop.nextCheckAt - h.now() > 25 * MIN, "the second wait is longer");
  let expected = 2;
  for (const wait of [30, 60, 120, 240, 240]) {
    h.advance(wait * MIN + 1); h.tick();
    expected++;
    await h.until(() => h.health().stop.checks === expected);
    h.advance(MIN); h.tick(); await settle(); await settle();
    assert.equal(h.health().stop.checks, expected, "one check per interval");
  }
  assert.equal(h.submissions.length, 0);
  // Its waits stop growing at four hours.
  assert.ok(h.health().stop.nextCheckAt - h.now() <= 240 * MIN + 1000);
});

test("nothing is waiting, nothing is checked: a stopped extension with an empty queue leaves the site alone", async () => {
  const h = await fixture();
  h.pageProblem("signed-out", "x");
  h.tick(); await h.until(() => h.health().stop?.checks === 1);
  h.queue.length = 0;
  h.advance(11 * MIN); h.tick(); await settle();
  assert.equal(h.health().stop.checks, 1);
  assert.equal(h.tabs.get(99)?.url, DEFAULT_CONFIG.expertUrl);
});

test("a different problem on a recheck replaces the stop: still a screen for a person, with its own words", async () => {
  const h = await fixture();
  h.pageProblem("signed-out", "x");
  h.tick(); await h.until(() => h.health().stop?.kind === "signed-out");
  h.pageProblem("popup", "Close the Expert AI pop-up, then retry.");
  h.advance(10 * MIN + 1); h.tick();
  await h.until(() => h.health().stop?.kind === "popup");
  assert.equal(h.health().stop.checks, 1, "a new kind of stop starts counting again");
});

test("it never signs in, never dismisses a pop-up and never goes around an access notice: it only reports them", async () => {
  const h = await fixture();
  h.pageProblem("access", "Expert AI is showing its signed-out or no-access notice.");
  h.tick(); await h.until(() => h.health().stop?.kind === "access");
  assert.equal(h.submissions.length, 0);
  assert.match(String(h.reports.findLast((r) => r.kind === "access")?.action), /never works around an access limit/);
});

test("a notice with Accept and Decline that comes back after a sign-in needs you on the Mac: said in the app, never clicked, and asking carries on once it is gone", async () => {
  const h = await fixture();
  h.pageProblem("popup", "Expert AI is showing a notice with Accept and Decline. Read it and answer it yourself in the Expert AI window; the extension never clicks it.");
  h.tick(); await h.until(() => h.health().stop?.kind === "popup");
  assert.equal(h.submissions.length, 0, "nothing was filled or sent behind the notice");
  assert.deepEqual(h.queue.map((q) => q.status), ["queued", "queued"]);
  assert.equal(h.asides.length, 0);
  await h.until(() => h.reports.some((r) => r.kind === "popup"));
  const report = h.reports.findLast((r) => r.kind === "popup")!;
  assert.equal(report.state, "stopped");
  assert.equal(report.reason, "Expert AI is showing a notice that needs you on the Mac.");
  assert.match(String(report.action), /Accept and Decline.*yourself.*on the Mac.*never clicks it/s);
  assert.match(String(report.detail), /Accept and Decline/);
  // The learner answers it on the Mac; the next quiet check finds the page usable and goes on.
  h.pageProblem(undefined);
  h.advance(PACING.recheckDelaysMs[0] + 1); h.tick();
  await h.until(() => h.submissions.length === 1);
  assert.equal(h.health().stop, undefined);
});

test("Try again opens a fresh sign-in page in the managed window instead of leaving an old, expired one", async () => {
  const h = await fixture();
  await answeredOnce(h);
  h.advance(PACING.gapMs + 1);
  h.foreignSite(true); h.expire();
  h.tick(); await h.until(() => h.health().stop?.kind === "signed-out");
  const before = h.navigations.length;
  assert.match(String(h.health().stop.action), /Try again first.*fresh sign-in page.*old sign-in page expires/s);
  // Later the learner presses Try again from another device: the window is sent to Expert AI's own
  // address again, which is where the site hands out a new sign-in page.
  h.press({ id: "cmd_fresh", type: "resume" });
  h.tick(); await h.until(() => h.navigations.length > before);
  assert.equal(h.navigations.at(-1), DEFAULT_CONFIG.expertUrl);
  assert.equal(h.submissions.length, 1, "still nothing filled while signed out");
});

// ─── what passes by itself ──────────────────────────────────────────────────────────────────────

/** Fail the first question until it has used up its tries (waits of 2, 5 and 15 minutes between them). */
async function useUpTries(h: Harness, firstTryDone = false) {
  if (!firstTryDone) { h.tick(); await h.until(() => h.health().tries?.a === 1); }
  h.tick(); await settle();
  assert.equal(h.health().tries?.a, 1, "not before the wait is over");
  h.advance(2 * MIN + 1); h.tick(); await h.until(() => h.health().tries?.a === 2);
  h.advance(5 * MIN + 1); h.tick(); await h.until(() => h.health().tries?.a === 3);
  h.advance(15 * MIN + 1); h.tick(); await h.until(() => h.health().suspect?.id === "a");
}

for (const [kind, text] of [
  ["slow", "The Expert AI window did not become ready within 30 seconds."],
  ["tab", "The Expert AI tab stopped responding before anything was sent."],
] as const) {
  test(`${kind}: a passing problem is retried after growing waits; if it lasts, no question is lost and it falls back to quiet checks`, async () => {
    const h = await fixture();
    h.pageProblem(kind, text);
    h.tick(); await h.until(() => h.health().tries?.a === 1);
    assert.equal(h.health().stop, undefined);
    assert.equal(h.session.state!.automaticPaused, undefined);
    await h.until(() => h.reports.some((r) => r.state === "retrying"));
    assert.equal(String(h.reports.findLast((r) => r.state === "retrying")!.reason).includes(text.slice(0, 20)), true);
    await useUpTries(h, true);
    assert.equal(h.health().stop, undefined, "one question failing is not yet a stop");
    // The next question gets one go. It fails the same way, so the fault is not the first question's.
    h.advance(2 * MIN + 1); h.tick();
    await h.until(() => h.health().stop?.kind === "unreachable");
    assert.equal(h.asides.length, 0, "an outage sets nothing aside");
    assert.deepEqual(h.queue.map((q) => q.status), ["queued", "queued"]);
    assert.equal(h.health().suspect, undefined);
    await h.until(() => h.reports.some((r) => r.kind === "unreachable"));
    assert.match(String(h.reports.findLast((r) => r.kind === "unreachable")!.action), /no question was lost/);
    // A quiet check that still fails keeps the stop and waits longer.
    h.advance(10 * MIN + 1); h.tick();
    await h.until(() => h.health().stop?.checks === 2);
    assert.equal(h.health().stop.kind, "unreachable");
    assert.equal(h.health().tries?.a, undefined, "a failed quiet check is not counted against the question");
    // When the page works again it carries on by itself, oldest question first.
    h.pageProblem(undefined);
    h.advance(30 * MIN + 1); h.tick();
    await h.until(() => h.session.state?.active?.phase === "asked");
    assert.ok(h.submissions[0]!.prompt.endsWith("condition a."));
    assert.equal(h.health().stop, undefined);
    assert.equal(h.session.state!.automaticPaused, undefined);
  });
}

test("the only question waiting uses up its tries: it stays queued and the extension falls back to quiet checks", async () => {
  const h = await fixture();
  h.queue.splice(1);
  h.pageProblem("slow", "The Expert AI window did not become ready within 30 seconds.");
  await useUpTries(h);
  h.advance(2 * MIN + 1); h.tick();
  await h.until(() => h.health().stop?.kind === "unreachable");
  assert.match(h.health().stop.detail, /for the only question waiting/);
  assert.equal(h.asides.length, 0);
  assert.equal(h.queue[0]!.status, "queued");
});

test("a tab closed before anything was submitted simply gets a new window on the next try", async () => {
  const h = await fixture();
  h.tick(); await h.until(() => h.session.state?.active?.phase === "asked");
  h.ready(); h.tick(); await h.until(() => h.returns.length === 1);
  h.tabs.delete(99); // the learner closed the managed window
  h.advance(PACING.gapMs + 1); h.tick();
  await h.until(() => h.session.state?.active?.phase === "asked");
  assert.equal(h.submissions.length, 2);
  assert.equal(h.session.state!.automaticPaused, undefined);
});

test("the app being closed or restarted is never a stop: the queue is checked again at every alarm", async () => {
  const h = await fixture({ appOffline: true });
  for (let i = 0; i < 3; i++) { h.tick(); await settle(); await settle(); }
  assert.equal(h.session.state!.automaticPaused, undefined);
  assert.equal(h.health().stop, undefined);
  h.startApp(); h.tick();
  await h.until(() => h.session.state?.active?.phase === "asked");
});

test("page steps that fail for one question and then the next mean the page layout is no longer recognised", async () => {
  const h = await fixture();
  h.pageFails("Step failed: finding the question box. It is unavailable (none found on the page).");
  await useUpTries(h);
  h.advance(2 * MIN + 1); h.tick();
  await h.until(() => h.health().stop?.kind === "layout");
  assert.match(h.health().stop.detail, /4 times in a row for more than one question.*layout may have changed/s);
  assert.equal(h.submissions.length, 0);
  assert.equal(h.asides.length, 0);
});

test("a question that keeps failing while another goes out gets one last go and is then set aside; the page is not called broken", async () => {
  const h = await fixture();
  h.queue.push({ ...h.queue[1]!, id: "c", prompt: "Explain the management approach for generic condition c." });
  h.pageFails("Step failed: enabling Send.");
  h.failOnlyFor("condition a.");
  await useUpTries(h);
  h.advance(2 * MIN + 1); h.tick();
  await h.until(() => h.session.state?.active?.item.id === "b" && h.session.state.active.phase === "asked");
  assert.equal(h.health().suspect?.last, true, "the page works, so the first question gets one last go");
  assert.equal(h.asides.length, 0);
  h.ready(); h.tick(); await h.until(() => h.returns.length === 1 && !h.session.state?.active);
  h.advance(PACING.gapMs + 1); h.tick();
  await h.until(() => h.asides.length === 1);
  assert.equal(h.asides[0]!.id, "a");
  assert.equal(h.asides[0]!.kind, "failed");
  assert.equal(h.health().stop, undefined);
  h.advance(PACING.gapMs + 1); h.tick();
  await h.until(() => h.session.state?.active?.item.id === "c");
  assert.equal(h.submissions.filter((s) => s.prompt.endsWith("condition a.")).length, 0);
});

test("a question that failed and then goes out on its last go is not set aside", async () => {
  const h = await fixture();
  h.pageFails("Step failed: enabling Send.");
  h.failOnlyFor("condition a.");
  await useUpTries(h);
  h.advance(2 * MIN + 1); h.tick();
  await h.until(() => h.session.state?.active?.item.id === "b" && h.session.state.active.phase === "asked");
  h.ready(); h.tick(); await h.until(() => h.returns.length === 1 && !h.session.state?.active);
  h.pageFails(undefined);
  h.advance(PACING.gapMs + 1); h.tick();
  await h.until(() => h.session.state?.active?.item.id === "a" && h.session.state.active.phase === "asked");
  assert.equal(h.health().suspect, undefined);
  assert.equal(h.asides.length, 0);
});

test("a quiet check that fails for a passing reason keeps the sign-in stop and its words", async () => {
  const h = await fixture();
  h.pageProblem("signed-out", "Expert AI is showing its sign-in page instead of its start screen.");
  h.tick(); await h.until(() => h.health().stop?.kind === "signed-out");
  const reason = h.health().stop.reason;
  h.pageProblem("slow", "The Expert AI window did not become ready within 30 seconds.");
  h.advance(10 * MIN + 1); h.tick();
  await h.until(() => h.health().stop?.checks === 2);
  assert.equal(h.health().stop.kind, "signed-out");
  assert.equal(h.health().stop.reason, reason);
  assert.equal(h.health().tries?.a, undefined);
});

// ─── the never-twice rule ───────────────────────────────────────────────────────────────────────

test("a question that may have been sent is never sent again by a retry, a resume, or a restart", async () => {
  const h = await fixture({ uncertain: true });
  h.tick(); await h.until(() => h.asides.some((a) => a.id === "a"));
  await h.send({ type: "resume" });
  await h.send({ type: "save-config", config: h.local.config });
  h.press({ id: "c1", type: "resume" });
  await h.boot();
  for (let i = 0; i < 4; i++) { h.advance(PACING.gapMs + 1); h.tick(); await settle(); await settle(); }
  const sentA = h.submissions.filter((s) => s.prompt.endsWith("condition a."));
  assert.equal(sentA.length, 1, "asked exactly once");
});

test("an answer that is on its way back is never asked again either", async () => {
  const h = await fixture();
  h.tick(); await h.until(() => h.session.state?.active?.phase === "asked");
  await h.boot();
  await h.send({ type: "resume" });
  h.tick(); await settle(); await settle();
  assert.equal(h.submissions.length, 1);
});

// ─── pressing things in the app ─────────────────────────────────────────────────────────────

test("Resume from the app clears a stop and tries at once, and is confirmed to the app exactly once", async () => {
  const h = await fixture({ signedOut: true });
  h.tick(); await h.until(() => h.health().stop?.kind === "signed-out");
  h.signIn();
  h.press({ id: "cmd_1", type: "resume" });
  h.tick(); // the report carries the press back; the extension acts on it in the same check
  await h.until(() => h.session.state?.active?.phase === "asked");
  assert.equal(h.submissions.length, 1);
  assert.equal(h.health().stop, undefined);
  await h.until(() => h.unconfirmed().length === 0);
  assert.ok(h.reports.some((r) => Array.isArray(r.handled) && (r.handled as string[]).includes("cmd_1")));
});

test("the same press delivered again is not applied twice", async () => {
  const h = await fixture();
  h.pageProblem("popup", "Close the Expert AI pop-up, then retry.");
  h.tick(); await h.until(() => h.health().stop?.kind === "popup");
  h.pageProblem(undefined);
  h.press({ id: "cmd_2", type: "resume" });
  h.tick(); await h.until(() => h.session.state?.active?.phase === "asked");
  h.pageProblem("popup", "Close the Expert AI pop-up, then retry.");
  h.ready(); h.tick(); await h.until(() => h.returns.length === 1);
  h.advance(PACING.gapMs + 1);
  h.press({ id: "cmd_2", type: "resume" }); // delivered a second time
  h.tick(); await h.until(() => h.health().stop?.kind === "popup");
  assert.equal(h.submissions.length, 1, "the repeated press changed nothing");
});

test("Skip from the app drops the question in flight without asking it again, and the next one goes on", async () => {
  const h = await fixture();
  h.tick(); await h.until(() => h.session.state?.active?.phase === "asked");
  h.queue.find((q) => q.id === "a")!.status = "dismissed"; // the app did this when Skip was pressed
  h.press({ id: "cmd_3", type: "skip", itemId: "a" });
  h.tick(); await h.until(() => !h.session.state?.active);
  assert.equal(h.submissions.length, 1);
  h.advance(PACING.gapMs + 1); h.tick();
  await h.until(() => h.session.state?.active?.item.id === "b");
  assert.equal(h.submissions.length, 2);
});

test("Skip for a question that is not the current one changes nothing in the extension", async () => {
  const h = await fixture();
  h.tick(); await h.until(() => h.session.state?.active?.phase === "asked");
  h.press({ id: "cmd_4", type: "skip", itemId: "b" });
  h.tick(); await settle(); await settle();
  assert.equal(h.session.state!.active!.item.id, "a");
});

// ─── gentle on the site ─────────────────────────────────────────────────────────────────────────

test("one question at a time, and a gap after each answer before the next", async () => {
  const h = await fixture();
  await answeredOnce(h);
  for (let i = 0; i < 4; i++) { h.advance(MIN); h.tick(); await settle(); }
  assert.equal(h.submissions.length, 1, "four minutes after the answer: still waiting");
  await h.until(() => h.reports.some((r) => r.state === "working" && typeof r.nextAt === "string"));
  h.advance(2 * MIN); h.tick();
  await h.until(() => h.submissions.length === 2);
});

test("a daily limit holds the queue until the next day and says so", async () => {
  const h = await fixture();
  const today = new Date(h.now()).toLocaleDateString("sv");
  (h.local as unknown as { health: object }).health = { day: { date: today, count: PACING.dailyCap } };
  h.tick();
  await h.until(() => h.reports.some((r) => r.state === "limit"));
  assert.equal(h.submissions.length, 0);
  assert.equal(h.reports.findLast((r) => r.state === "limit")!.dailyCap, PACING.dailyCap);
  assert.equal(h.session.state!.automaticPaused, undefined, "a limit is not a stop");
  h.advance(26 * 60 * MIN); h.tick();
  await h.until(() => h.session.state?.active?.phase === "asked");
  assert.equal(h.health().day.count, 1);
});

test("what it reports each minute: working, stopped or retrying, with the last answer time", async () => {
  const h = await fixture();
  h.tick(); await h.until(() => h.reports.some((r) => r.state === "working"));
  h.ready(); h.tick(); await h.until(() => h.returns.length === 1);
  await h.until(() => h.reports.some((r) => typeof r.lastAnswerAt === "string"));
  const last = h.reports.findLast((r) => typeof r.lastAnswerAt === "string")!;
  assert.equal(last.askedToday, 1);
  assert.equal(last.dailyCap, PACING.dailyCap);
  assert.equal(last.asideCount, 0);
});

test("a saved answer survives an app that is down for a while and is returned when it is back", async () => {
  const h = await fixture({ returnFails: true });
  h.tick(); await h.until(() => h.session.state?.active?.phase === "asked");
  h.ready();
  for (let i = 0; i < 3; i++) { h.tick(); await settle(); await settle(); }
  assert.equal(h.session.state!.recovery?.kind, "answer");
  assert.equal(h.asides.length, 0, "an app that is down for minutes does not lose the question");
  h.fixReturn(); h.tick();
  await h.until(() => h.returns.length === 1);
  assert.deepEqual(h.returns, [answer]);
});

// ─── old questions, questions left open by hand, and updates ────────────────────────────────

test("a question that waited more than a week is never asked, even if an older app still lists it", async () => {
  const h = await fixture();
  h.queue[0]!.createdAt = new Date(h.now() - 8 * 24 * 60 * MIN).toISOString();
  h.tick();
  await h.until(() => h.session.state?.active?.phase === "asked");
  assert.equal(h.session.state!.active!.item.id, "b");
  h.ready(); h.tick(); await h.until(() => h.returns.length === 1 && !h.session.state?.active);
  for (let i = 0; i < 3; i++) { h.advance(PACING.gapMs + 1); h.tick(); await settle(); await settle(); }
  assert.equal(h.submissions.length, 1, "the old question was left alone");
  assert.equal(h.queue[0]!.status, "queued", "and nothing was done to it");
});

test("a question left open by hand holds the queue: the app says so after a while, and Try again from the app puts it back", async () => {
  const h = await fixture();
  await h.send({ type: "manual", id: "a" });
  h.tick(); await h.until(() => h.reports.length > 0);
  assert.equal(h.reports.at(-1)!.state, "working", "the learner may be at the Mac right now");
  h.advance(PACING.manualGraceMs + 1); h.tick();
  await h.until(() => h.reports.at(-1)?.kind === "manual");
  assert.match(String(h.reports.at(-1)!.action), /press Try again here/);
  assert.equal(h.submissions.length, 0);
  h.press({ id: "cmd_m", type: "resume" });
  h.tick();
  await h.until(() => h.session.state?.active?.automatic === true && h.session.state.active.phase === "asked");
  assert.equal(h.session.state!.active!.item.id, "a", "nothing had been sent, so it went back in the queue");
  assert.equal(h.asides.length, 0);
});

test("Try again from the app sets aside a hand-started question that may have been sent, and never asks it again", async () => {
  const h = await fixture();
  // What a browser restart leaves behind when the learner had asked a question by hand.
  h.local.attempt = { item: h.queue[0], requestId: "by-hand", tabId: 7, automatic: false, startedAt: Date.now() - 600_000, phase: "asked" };
  h.tick(); await h.until(() => h.reports.at(-1)?.kind === "manual");
  assert.equal(h.submissions.length, 0, "automatic asking waits for it");
  h.press({ id: "cmd_u", type: "resume" });
  h.tick();
  await h.until(() => h.asides.some((a) => a.id === "a" && a.kind === "uncertain"));
  h.advance(PACING.gapMs + 1); h.tick();
  await h.until(() => h.session.state?.active?.phase === "asked");
  assert.equal(h.session.state!.active!.item.id, "b");
  assert.equal(h.submissions.filter((s) => s.prompt.endsWith("condition a.")).length, 0);
});

test("Skip from the app also forgets what the extension remembered about that question", async () => {
  const h = await fixture({ uncertain: true });
  h.tick(); await h.until(() => h.asides.some((a) => a.id === "a"));
  assert.ok(h.health().aside.a);
  h.press({ id: "cmd_s", type: "skip", itemId: "a" });
  h.tick(); await h.until(() => h.unconfirmed().length === 0);
  assert.equal(h.health().aside.a, undefined);
});

test("a set-aside question the app knows about is forgotten after a month; one it has not heard of is kept", async () => {
  const h = await fixture({ uncertain: true });
  h.tick(); await h.until(() => h.health().aside?.a?.told === true);
  h.health().aside.z = { kind: "failed", reason: "kept", at: h.now() };
  h.appRefusesAside(true);
  h.queue.length = 0;
  h.advance(PACING.asideMemoryMs + MIN); h.tick();
  await h.until(() => h.health().aside?.a === undefined);
  assert.ok(h.health().aside.z, "the app was never told about this one, so it is still remembered");
});

test("when an app update has rebuilt the extension on disk, it reloads itself once, between questions", async () => {
  const h = await fixture();
  h.tick(); await h.until(() => h.session.state?.active?.phase === "asked");
  h.rebuild("a-newer-build");
  h.tick(); await settle(); await settle();
  assert.equal(h.reloads(), 0, "never in the middle of a question");
  h.ready(); h.tick(); await h.until(() => h.returns.length === 1 && !h.session.state?.active);
  h.tick(); await h.until(() => h.reloads() === 1);
  assert.deepEqual(h.closedTabs, [99], "its own window is closed first; a fresh one opens when next needed");
  h.tick(); await settle(); await settle();
  assert.equal(h.reloads(), 1, "a reload that changed nothing is not repeated");
});

test("no fingerprint file on disk, or the same one, means no reload", async () => {
  const h = await fixture();
  h.rebuild(undefined);
  h.tick(); await h.until(() => h.session.state?.active?.phase === "asked");
  h.ready(); h.tick(); await h.until(() => h.returns.length === 1);
  h.tick(); await settle();
  assert.equal(h.reloads(), 0);
});
