import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_CONFIG } from "../extension/config";
import type { SessionState } from "../extension/types";
import { answer, fixture } from "./fixtures/extension-harness";

test("alarm discovers queue with popup closed; sleeping worker resumes automatic return and processes one at a time", async () => {
  const h = await fixture();
  assert.deepEqual(JSON.parse(JSON.stringify(h.alarm())), { name: "expert-ai-queue", settings: { periodInMinutes: 1 } });
  h.tick(); h.tick();
  await h.until(() => h.session.state?.active?.phase === "asked" && Boolean(h.session.state.notice));
  assert.equal(h.submissions.length, 1);
  assert.equal(h.submissions[0]!.automatic, true);
  assert.equal(h.submissions[0]!.prompt, h.queue[0]!.prompt);
  assert.equal(h.tabs.get(7)!.active, true, "learner tab is untouched");
  assert.equal(h.session.state!.managedTabId, 99);
  await h.boot(); // storage and content-script binding survive; worker memory does not
  const requestId = h.session.state!.active!.requestId;
  const sender = { id: "local-fixture", frameId: 0, url: DEFAULT_CONFIG.expertUrl, tab: { id: 99 } };
  assert.equal((await h.send({ type: "auto-ready", requestId: "old-request" }, sender)).ok, false);
  assert.equal((await h.send({ type: "auto-ready", requestId }, { ...sender, tab: { id: 7 } })).ok, false);
  h.ready();
  assert.equal((await h.send({ type: "auto-ready", requestId }, sender)).ok, true);
  await h.until(() => !h.session.state?.active);
  assert.deepEqual(h.returns, [answer]);
  assert.equal(h.submissions.length, 1, "return never resubmits");
  h.tick(); await new Promise((r) => setImmediate(r));
  assert.equal(h.submissions.length, 1, "the next question waits out the gap after the last answer");
  h.advance(5 * 60_000 + 1);
  h.tick();
  await h.until(() => h.session.state?.active?.item.id === "b" && h.session.state.active.phase === "asked");
  assert.equal(h.submissions.length, 2);
  assert.equal(h.submissions[1]!.tabId, 99, "reuses only extension-managed tab");
});

test("a signed-out page stops new questions, is rechecked quietly, and resumes by itself once the page works", async () => {
  const h = await fixture({ signedOut: true });
  h.tick();
  await h.until(() => h.health().stop?.kind === "signed-out");
  assert.equal(h.badge(), "!");
  assert.match(h.session.state!.notice!, /stopped.*Sign in/i);
  assert.equal(h.session.state!.active, undefined);
  assert.equal(h.queue[0]!.status, "queued");
  assert.equal(h.submissions.length, 0);
  const work = () => h.calls.filter((c) => c !== "status").length;
  const calls = work();
  h.signIn(); h.tick();
  await new Promise((r) => setImmediate(r));
  assert.equal(work(), calls, "the page is left alone until the next quiet check");
  h.advance(10 * 60_000 + 1); // the first recheck is ten minutes later
  h.tick();
  await h.until(() => h.session.state?.active?.phase === "asked");
  assert.equal(h.submissions.length, 1, "it went on by itself, no click needed");
  assert.equal(h.health().stop, undefined);
  assert.equal(h.session.state!.automaticPaused, undefined);
  assert.equal(h.badge(), "•");
});

test("off switch blocks discovery and return; enabling resumes without resubmission", async () => {
  const h = await fixture({ automatic: false });
  h.tick(); await new Promise((r) => setImmediate(r));
  assert.deepEqual(h.calls.filter((c) => c !== "status"), []);
  await h.send({ type: "save-config", config: { ...h.local.config, automatic: true } });
  await h.until(() => h.session.state?.active?.phase === "asked");
  await h.send({ type: "save-config", config: { ...h.local.config, automatic: false } });
  h.ready(); h.tick(); await new Promise((r) => setImmediate(r));
  assert.equal(h.returns.length, 0);
  assert.equal(h.submissions.length, 1);
  await h.send({ type: "save-config", config: { ...h.local.config, automatic: true } });
  await h.until(() => h.returns.length === 1);
  assert.equal(h.submissions.length, 1);
});

test("an uncertain submission is set aside for the learner, never asked twice, and the next question goes on", async () => {
  const h = await fixture({ uncertain: true });
  h.tick(); await h.until(() => h.asides.length === 1);
  assert.equal(h.asides[0]!.id, "a");
  assert.equal(h.asides[0]!.kind, "uncertain");
  assert.match(h.asides[0]!.reason, /may have been sent/);
  assert.equal(h.session.state!.active, undefined, "it does not block the queue");
  assert.equal(h.session.state!.automaticPaused, undefined, "and it is not a stop");
  await h.boot();
  h.advance(5 * 60_000 + 1);
  h.tick(); await h.until(() => h.asides.length === 2);
  assert.deepEqual(h.submissions.map((s) => s.prompt.at(-12)), ["condition a.", "condition b."].map((t) => t.at(-12)));
  assert.equal(h.submissions.length, 2, "a and b were each sent once");
  h.advance(5 * 60_000 + 1); h.tick(); await new Promise((r) => setImmediate(r));
  assert.equal(h.submissions.length, 2, "nothing is asked a second time");
});

test("a set-aside question stays set aside even when the app could not be told, and is told later", async () => {
  const h = await fixture({ uncertain: true });
  h.appRefusesAside(true);
  h.tick(); await h.until(() => h.health().aside?.a);
  assert.equal(h.health().aside.a.told, undefined);
  await h.boot();
  h.advance(5 * 60_000 + 1);
  h.tick(); await h.until(() => h.submissions.length === 2);
  assert.equal(h.submissions.filter((s) => s.prompt.endsWith("condition a.")).length, 1, "a is never chosen again while the app still lists it as queued");
  h.appRefusesAside(false);
  h.advance(60_000); h.tick();
  await h.until(() => h.asides.some((x) => x.id === "a"));
  assert.equal(h.health().aside.a.told, true);
});

test("an answer the app cannot take yet is kept and sent again later, without stopping", async () => {
  const h = await fixture({ returnFails: true });
  h.tick(); await h.until(() => h.session.state?.active?.phase === "asked");
  h.ready(); h.tick(); await h.until(() => h.session.state?.recovery?.kind === "answer");
  assert.deepEqual(h.session.state!.recovery, { kind: "answer", answer });
  assert.equal(h.session.state!.automaticPaused, undefined, "an app that restarted is not a reason to stop");
  h.fixReturn(); await h.boot();
  h.tick();
  await h.until(() => h.returns.length === 1 && !h.session.state?.active);
  assert.equal(h.submissions.length, 1);
  assert.deepEqual(h.returns, [answer]);
});

test("a question whose window cannot prove what happened is set aside, not sent again", async () => {
  const h = await fixture();
  h.tick(); await h.until(() => h.session.state?.active?.phase === "asked");
  h.session.state!.active!.phase = "starting";
  await h.boot(); h.tick();
  await h.until(() => h.asides.length === 1);
  assert.equal(h.submissions.length, 1);
  assert.match(h.asides[0]!.reason, /could not prove/);
});

test("an answer that never shows up is waited for, then the question is set aside and the queue goes on", async () => {
  const h = await fixture();
  h.tick(); await h.until(() => h.session.state?.active?.phase === "asked");
  h.loseBinding();
  await h.boot(); h.tick(); await new Promise((r) => setTimeout(r, 20));
  assert.equal(h.asides.length, 0, "still waiting");
  assert.equal(h.session.state!.automaticPaused, undefined);
  h.advance(30 * 60_000 + 1); h.tick();
  await h.until(() => h.asides.length === 1);
  assert.equal(h.asides[0]!.kind, "no-answer");
  assert.equal(h.submissions.length, 1);
  h.advance(5 * 60_000 + 1); h.tick();
  await h.until(() => h.submissions.length === 2);
  assert.ok(h.submissions[1]!.prompt.endsWith("condition b."));
});

test("automatic mode screens queue prompts again and never fills identifier-bearing text, setting only that question aside", async () => {
  const h = await fixture();
  h.queue[0]!.prompt = "Manage patient HN 123456789 with fever";
  h.tick(); await h.until(() => h.asides.length === 1);
  assert.equal(h.submissions.length, 0);
  assert.equal(h.tabs.has(99), false);
  assert.equal(h.asides[0]!.kind, "prompt");
  assert.equal(h.session.state!.automaticPaused, undefined, "one bad question does not stop the others");
  h.advance(5 * 60_000 + 1); h.tick();
  await h.until(() => h.submissions.length === 1);
  assert.ok(h.submissions[0]!.prompt.endsWith("condition b."));
});

test("a browser restart that clears session storage keeps set-aside questions set aside", async () => {
  const h = await fixture({ uncertain: true });
  h.tick(); await h.until(() => h.asides.length === 1);
  h.session.state = undefined; // Chrome clears storage.session on browser restart.
  await h.boot();
  h.advance(5 * 60_000 + 1); h.tick();
  await h.until(() => h.asides.length === 2);
  assert.equal(h.submissions.filter((s) => s.prompt.endsWith("condition a.")).length, 1, "the durable record keeps it from being asked again");
});

test("a page that fails before Send is retried after spaced waits; when the next question fails too, the page is called changed and nothing is set aside", async () => {
  const h = await fixture();
  h.pageFails("Expert AI did not show the expected fresh conversation or submit control.");
  h.tick(); await h.until(() => h.health().tries?.a === 1);
  assert.equal(h.session.state!.active, undefined, "no stuck binding for the learner to release");
  assert.equal(h.local.attempt, null, "the durable guard is cleared because nothing was sent");
  assert.equal(h.queue[0]!.status, "queued");
  assert.equal(h.session.state!.automaticPaused, undefined, "a hiccup is not a stop");
  assert.match(h.session.state!.notice!, /filled in but never submitted/);
  assert.equal(h.calls.some((c) => c.endsWith("/asked")), false);
  const retryNow = async (waitMs: number, expectTries: number) => {
    h.tick(); await new Promise((r) => setImmediate(r));
    assert.equal(h.health().tries?.a, expectTries, "it waits for the spaced time before trying again");
    h.advance(waitMs + 1); h.tick();
  };
  await retryNow(2 * 60_000, 1);
  await h.until(() => h.health().tries?.a === 2);
  await retryNow(5 * 60_000, 2);
  await h.until(() => h.health().tries?.a === 3);
  await retryNow(15 * 60_000, 3);
  await h.until(() => h.health().suspect?.id === "a");
  assert.equal(h.health().stop, undefined, "one question failing is not yet a verdict on the page");
  await retryNow(2 * 60_000, 4); // the next question gets one go
  await h.until(() => Boolean(h.health().stop));
  assert.equal(h.health().stop.kind, "layout", "two questions failing the same way mean the page is not what it was");
  assert.equal(h.submissions.length, 0);
  assert.equal(h.asides.length, 0, "no question is set aside for a page that stopped working");
  assert.deepEqual(h.queue.map((q) => q.status), ["queued", "queued"]);
});

test("once the page works again after a failure, the question goes out", async () => {
  const h = await fixture();
  h.pageFails("Expert AI did not show the expected fresh conversation or submit control.");
  h.tick(); await h.until(() => h.health().tries?.a === 1);
  h.pageFails(undefined);
  h.advance(2 * 60_000 + 1); h.tick();
  await h.until(() => h.session.state?.active?.phase === "asked");
  assert.equal(h.submissions.length, 1);
  assert.equal(h.health().tries?.a, undefined);
});

test("after a reload, an attempt the page proves was never sent goes back to the queue and is asked again", async () => {
  for (const phase of ["manual", "uncertain", "starting"] as const) {
    const h = await fixture();
    h.leftBehind(phase, "Expert AI did not show the expected fresh conversation or submit control.");
    h.probeSays("not-sent");
    await h.boot();
    h.tick();
    await h.until(() => h.session.state?.active?.requestId !== undefined && h.session.state.active.requestId !== "old-request" && h.session.state.active.phase === "asked");
    assert.equal(h.session.state!.automaticPaused, undefined, `no stuck pause from ${phase}`);
    assert.equal(h.submissions.length, 1, "asked once, by the new attempt");
    assert.equal(h.submissions[0]!.prompt, h.queue[0]!.prompt);
    assert.equal(h.session.state!.managedTabId, 99, "the same managed tab is reused");
    assert.deepEqual(h.probes, ["not-sent"]);
  }
});

test("after a reload, an attempt the page proves was sent is collected and returned without a second submit", async () => {
  for (const phase of ["asked", "starting", "uncertain"] as const) {
    const h = await fixture();
    h.leftBehind(phase, "The tab did not confirm submission.");
    h.probeSays("sent");
    h.ready();
    await h.boot();
    h.tick();
    await h.until(() => h.returns.length === 1 && !h.session.state?.active);
    assert.equal(h.submissions.length, 0, `${phase}: never submitted again`);
    assert.equal(h.session.state!.automaticPaused, undefined);
    assert.ok(h.calls.some((c) => c === "queue/a/asked"), "the app is told it was asked");
  }
});

test("when the tab cannot prove it, the question is set aside with what went wrong first, and settings do not bring it back", async () => {
  const h = await fixture();
  h.leftBehind("manual", "Switch Expert AI to Standard, then retry.");
  h.probeSays("unknown");
  await h.boot();
  h.tick(); await h.until(() => h.asides.length === 1);
  assert.match(h.asides[0]!.reason, /fixture says unknown.*Switch Expert AI to Standard/s);
  assert.equal(h.session.state!.active, undefined, "nothing is left blocking the queue");
  assert.equal(h.submissions.length, 0);
  await h.send({ type: "save-config", config: h.local.config });
  await h.until(() => h.session.state?.active?.phase === "asked");
  assert.ok(h.submissions[0]!.prompt.endsWith("condition b."), "the next question goes, the set-aside one does not");
  assert.equal(h.submissions.length, 1);
});

test("a missing or foreign tab is never trusted, and a tab without the script is injected then inspected", async () => {
  const closed = await fixture();
  closed.leftBehind("uncertain", "x"); closed.tabs.delete(99);
  await closed.boot(); closed.tick(); await closed.until(() => closed.asides.length === 1);
  assert.match(closed.asides[0]!.reason, /tab was closed/);
  assert.equal(closed.submissions.length, 0);
  const foreign = await fixture();
  foreign.leftBehind("uncertain", "x"); foreign.tabs.get(99)!.url = "https://example.org/";
  await foreign.boot(); foreign.tick(); await foreign.until(() => foreign.asides.length === 1);
  assert.match(foreign.asides[0]!.reason, /no longer on Expert AI/);
  const loaded = await fixture();
  loaded.leftBehind("manual", "x"); loaded.needInjection(); loaded.probeSays("not-sent");
  await loaded.boot(); loaded.tick();
  await loaded.until(() => loaded.submissions.length === 1);
  assert.equal(loaded.injected(), 1, "the page script was added once to inspect the old tab");
});

test("a page that is still working on the question is left alone until it finishes", async () => {
  const h = await fixture();
  h.leftBehind("starting", "x"); (h.local.attempt as { startedAt: number }).startedAt = Date.now();
  h.probeSays("busy");
  await h.boot(); h.tick(); await new Promise((r) => setTimeout(r, 20));
  assert.equal(h.session.state?.automaticPaused, undefined);
  assert.equal(h.submissions.length, 0);
});

test("manual Copy prompt takes over the current question until return or release", async () => {
  const h = await fixture();
  h.tick(); await h.until(() => h.session.state?.active?.phase === "asked");
  // Clipboard API is deliberately absent: the manual path must still work and
  // report that the prompt can be copied from the popup.
  const reply = await h.send({ type: "manual", id: "a" });
  assert.equal(reply.ok, true);
  h.ready(); h.tick(); await new Promise((r) => setImmediate(r));
  assert.equal(h.session.state!.active!.automatic, false);
  assert.equal(h.returns.length, 0);
});


test("a question with no finished answer in time is set aside with it left intact, and is never resubmitted", async () => {
  const h = await fixture();
  h.tick(); await h.until(() => h.session.state?.active?.phase === "asked");
  h.tick(); await new Promise((r) => setImmediate(r));
  assert.equal(h.asides.length, 0, "a slow answer is simply waited for");
  assert.equal(h.session.state!.automaticPaused, undefined);
  h.advance(30 * 60_000 + 1);
  h.tick(); await h.until(() => h.asides.length === 1);
  assert.equal(h.asides[0]!.kind, "no-answer");
  assert.equal(h.session.state!.active, undefined);
  assert.equal(h.submissions.length, 1);
});

test("starting the app after Chrome requires no popup click to discover its queue", async () => {
  const h = await fixture({ appOffline: true });
  h.tick(); await h.until(() => Boolean(h.session.state?.notice?.includes("waiting for LearnHarness")));
  assert.equal(h.session.state!.automaticPaused, undefined);
  assert.equal(h.submissions.length, 0);
  h.startApp(); h.tick(); await h.until(() => h.session.state?.active?.phase === "asked");
  assert.equal(h.submissions.length, 1);
});

test("a manual question left behind by a restart still pauses automation and trusts no old tab ID", async () => {
  const h = await fixture();
  h.leftBehind("manual", "Sign in first.");
  (h.local.attempt as { automatic: boolean }).automatic = false;
  await h.boot();
  const reply = await h.send({ type: "state" });
  const state = (reply as { ok: true; data: SessionState }).data;
  assert.equal(state.active!.phase, "uncertain");
  assert.equal(state.active!.tabId, undefined);
  assert.match(state.automaticPaused!, /browser restarted.*Sign in first/);
  h.tick(); await new Promise((r) => setImmediate(r));
  assert.deepEqual(h.probes, [], "a learner's manual question is never probed or released automatically");
  assert.equal(h.submissions.length, 0);
});

// Interrupted attempts: whether Send was pressed is known from the durable marker, not guessed from the page.
test("an extension reload mid-fill, before Send was ever recorded, re-asks the question by itself", async () => {
  for (const phase of ["starting", "uncertain"] as const) {
    const h = await fixture();
    h.leftBehind(phase, undefined, { tracked: true });
    h.probeSays("unknown"); // The reloaded page shows nothing useful, exactly as the owner saw.
    await h.boot();
    h.tick();
    await h.until(() => h.session.state?.active?.requestId !== undefined && h.session.state.active.requestId !== "old-request" && h.session.state.active.phase === "asked");
    assert.equal(h.session.state!.automaticPaused, undefined, `${phase}: no stuck pause`);
    assert.equal(h.submissions.length, 1, "asked once, by the new attempt");
    assert.deepEqual(h.probes, [], "the marker settles it; the page is not consulted");
  }
});

test("a late Send marker from the cut-off attempt is refused once the question went back to the queue", async () => {
  const h = await fixture();
  h.leftBehind("starting", undefined, { tracked: true });
  await h.boot();
  const old = { id: "local-fixture", frameId: 0, url: DEFAULT_CONFIG.expertUrl, tab: { id: 99 } };
  h.tick();
  await h.until(() => h.session.state?.active?.phase === "asked");
  assert.equal((await h.send({ type: "sending", requestId: "old-request" }, old)).ok, false, "the old page script can no longer press Send");
  assert.equal(h.submissions.length, 1);
});

test("an interruption after the Send marker is set aside as uncertain and never asked again", async () => {
  for (const phase of ["starting", "uncertain"] as const) {
    const h = await fixture();
    h.leftBehind(phase, "The tab did not confirm submission.", { tracked: true, marked: true });
    h.probeSays("unknown");
    await h.boot();
    h.tick();
    await h.until(() => h.asides.length === 1);
    assert.equal(h.asides[0]!.kind, "uncertain");
    assert.match(h.asides[0]!.reason, /could not prove/);
    assert.equal(h.session.state!.automaticPaused, undefined);
    assert.equal(h.submissions.length, 0);
    assert.deepEqual(h.probes, ["unknown"], "with the marker the page is asked for evidence, as before");
  }
});

test("an attempt saved by a version without the Send marker is not assumed unsent", async () => {
  const h = await fixture();
  h.leftBehind("starting"); // No sendTracked flag: nothing can prove it.
  h.probeSays("unknown");
  await h.boot();
  h.tick();
  await h.until(() => h.asides.length === 1);
  assert.equal(h.submissions.length, 0);
});

test("a page reloaded or redirected before Send is retried once by itself", async () => {
  const h = await fixture();
  h.pageDiesBeforeSend(1);
  h.tick();
  await h.until(() => h.session.state?.active?.phase === "asked");
  assert.equal(h.session.state!.automaticPaused, undefined);
  assert.equal(h.submissions.length, 1, "only the retry reached Send");
  assert.equal(h.queue[0]!.status, "asked");
  assert.equal(h.calls.filter((c) => c === "queue/a/asked").length, 1);
  // The retry budget is spent per question: finishing it clears the count.
  h.ready(); await h.send({ type: "auto-ready", requestId: h.session.state!.active!.requestId }, { id: "local-fixture", frameId: 0, url: DEFAULT_CONFIG.expertUrl, tab: { id: 99 } });
  await h.until(() => h.returns.length === 1);
  assert.deepEqual((h.local as unknown as { interruptions: object }).interruptions, {});
});

test("the same question cut off before Send twice is retried after a wait, not in a loop and not as a stop", async () => {
  const h = await fixture();
  h.pageDiesBeforeSend(2);
  h.tick();
  await h.until(() => h.health().tries?.a === 1);
  assert.equal(h.session.state!.automaticPaused, undefined);
  assert.match(h.session.state!.notice!, /Nothing was sent.*second time in a row.*stopped responding or reloaded/s);
  assert.equal(h.session.state!.active, undefined, "nothing to release");
  assert.equal(h.local.attempt, null);
  assert.equal(h.queue[0]!.status, "queued");
  assert.equal(h.submissions.length, 0);
  h.tick(); await new Promise((r) => setImmediate(r));
  assert.equal(h.submissions.length, 0, "it waits before trying again");
  h.advance(2 * 60_000 + 1);
  h.tick();
  await h.until(() => h.session.state?.active?.phase === "asked");
  assert.equal(h.submissions.length, 1);
});

/** Ask and return both fixture questions' first one, leaving the managed window open and idle. */
async function answeredOnce(h: Awaited<ReturnType<typeof fixture>>) {
  h.tick();
  await h.until(() => h.session.state?.active?.phase === "asked" && Boolean(h.session.state.notice));
  h.ready(); h.tick();
  await h.until(() => h.returns.length === 1 && !h.session.state?.active);
}

test("a managed window that drifted to a sign-in page is taken back to Expert AI, so signing in anywhere is enough", async () => {
  const h = await fixture();
  await answeredOnce(h);
  h.advance(5 * 60_000 + 1);
  h.drift(false); // The learner has already signed in, in a tab of their own.
  h.tick();
  await h.until(() => h.submissions.length === 2 || Boolean(h.session.state?.automaticPaused));
  assert.equal(h.session.state?.automaticPaused, undefined);
  assert.equal(h.navigations.length, 1, "taken back once");
  assert.equal(h.submissions[1]!.prompt, "Explain the management approach for generic condition b.");
});

test("a paused extension keeps telling the app that it stopped and why, without touching the page", async () => {
  const h = await fixture({ signedOut: true });
  h.tick();
  await h.until(() => h.reports.some((r) => r.paused));
  assert.match(h.reports.at(-1)!.paused!, /asking for a sign-in/);
  assert.match(String(h.reports.at(-1)!.detail), /Nothing was sent to Expert AI/);
  assert.equal(h.reports.at(-1)!.state, "stopped");
  assert.equal(h.reports.at(-1)!.kind, "signed-out");
  assert.match(String(h.reports.at(-1)!.action), /fresh sign-in page.*Sign in there.*never signs in/s);
  const told = h.reports.length, asked = h.calls.filter((c) => c === "queue").length;
  h.tick();
  await h.until(() => h.reports.length > told);
  assert.equal(h.calls.filter((c) => c === "queue").length, asked, "no new attempt while paused");
  assert.equal(h.submissions.length, 0);
});

test("switched off, it says so; an app without this call is no problem", async () => {
  const h = await fixture({ automatic: false });
  h.tick();
  await h.until(() => h.reports.length > 0);
  assert.deepEqual(h.reports.at(-1), { automatic: false, askedToday: 0, dailyCap: 20, asideCount: 0 });
  assert.equal(h.calls.includes("queue"), false);
});

test("Resume in the popup clears the pause and asks again, no settings form needed", async () => {
  const h = await fixture({ signedOut: true });
  h.tick();
  await h.until(() => Boolean(h.session.state?.automaticPaused));
  h.signIn();
  assert.equal((await h.send({ type: "resume" })).ok, true);
  await h.until(() => h.session.state?.active?.phase === "asked");
  assert.equal(h.submissions.length, 1);
});

test("still signed out after being taken back: it pauses and says so, and asks nothing", async () => {
  const h = await fixture();
  await answeredOnce(h);
  h.advance(5 * 60_000 + 1);
  h.drift(true);
  h.expire(); // skip the 30-second wait for the page to come back
  h.tick();
  await h.until(() => Boolean(h.session.state?.automaticPaused));
  assert.equal(h.health().stop.kind, "signed-out");
  assert.match(h.session.state!.automaticPaused!, /sign-in/);
  assert.equal(h.submissions.length, 1);
  assert.equal(h.queue[0]!.status, "queued");
});
