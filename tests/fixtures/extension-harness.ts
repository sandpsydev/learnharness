import assert from "node:assert/strict";
import { build } from "esbuild";
import { runInNewContext } from "node:vm";
import { DEFAULT_CONFIG } from "../../extension/config";
import type { Answer, Config, QueueItem, Reply, Request, SessionState } from "../../extension/types";

// Browser API reconstruction only. Every fetch is intercepted, including any
// accidental external request; no live page or browser is used by this suite.
export const answer: Answer = { text: "Generic completed guidance", references: [{ title: "Generic topic", section: "Management" }], sourceUrl: "https://example.org/fixture" };
/** The fingerprint the fixture worker believes it was built with (see scripts/build-extension.mjs). */
export const FIXTURE_BUILD = "fixture-build";
const bundle = build({ entryPoints: [new URL("../../extension/worker.ts", import.meta.url).pathname], bundle: true, write: false, format: "iife", platform: "browser", define: { __LH_BUILD__: JSON.stringify(FIXTURE_BUILD) } });
export async function fixture(options: { automatic?: boolean; signedOut?: boolean; uncertain?: boolean; returnFails?: boolean; appOffline?: boolean } = {}) {
  const id = "local-fixture";
  const base = `chrome-extension://${id}/`;
  const local: { config: Config; attempt?: unknown } = { config: { ...DEFAULT_CONFIG, token: "private-fixture-token", automatic: options.automatic !== false } };
  const session: { state?: SessionState } = {};
  const queue: QueueItem[] = ["a", "b"].map((key) => ({ id: key, chatId: "chat", chatTitle: "Generic lesson", prompt: `Explain the management approach for generic condition ${key}.`, status: "queued", createdAt: new Date().toISOString() }));
  const calls: string[] = [];
  const tabs = new Map([[7, { id: 7, windowId: 1, active: true, url: DEFAULT_CONFIG.expertUrl }]]);
  const submissions: Array<{ tabId: number; prompt: string; requestId: string; automatic: boolean }> = [];
  let listeners: Record<string, (...args: any[]) => any> = {};
  let alarm: unknown;
  let badge = "";
  let completed = false;
  let returnFails = options.returnFails;
  let appOffline = options.appOffline;
  let signedOut = options.signedOut;
  let bound: string | undefined;
  const navigations: string[] = [];
  const reports: Array<Record<string, unknown> & { automatic: boolean; paused?: string; state?: string; kind?: string }> = [];
  const asides: Array<{ id: string; kind: string; reason: string }> = [];
  let commands: Array<{ id: string; type: "resume" | "skip"; itemId?: string }> = [];
  let asideRefused = false;
  let diskBuild: string | undefined = FIXTURE_BUILD; // what build.json on disk says
  let reloads = 0;
  const closedTabs: number[] = [];
  let signInRequired = false;
  let skipWaits = false, skipped = 0; // A clock that jumps over waits instead of sitting through them.
  // What the managed tab's page shows about the prompt, and whether it needs injecting first.
  let probeVerdict: "sent" | "not-sent" | "unknown" | "busy" = "unknown";
  let needsInjection = false;
  let injected = 0;
  const probes: string[] = [];
  let askFails: string | undefined;
  let pageKind: string | undefined;
  let foreignSite = false;
  let pageKindText = "The page said so.";
  let failOnly: string | undefined; // When set, only prompts containing this text hit askFails / pageKind.
  let pageDies = 0; // How many lh-ask calls lose their page after the fill started but before Send.
  const returns: Answer[] = [];
  const area = (data: object) => ({
    async setAccessLevel() {},
    async get(key: string) { return structuredClone({ [key]: (data as Record<string, unknown>)[key] }); },
    async set(values: object) { Object.assign(data, structuredClone(values)); },
  });
  const send = (message: Request, sender: unknown = { id, url: base + "popup.html" }) => new Promise<Reply>((resolve) => listeners.message!(message, sender, resolve));
  const chrome = {
    storage: { local: area(local), session: area(session) },
    runtime: {
      id, getURL: (file: string) => base + file,
      reload() { reloads++; },
      onMessage: { addListener(fn: (...args: any[]) => any) { listeners.message = fn; } },
      onStartup: { addListener(fn: () => void) { listeners.startup = fn; } },
      onInstalled: { addListener(fn: () => void) { listeners.installed = fn; } },
    },
    alarms: {
      async get() { return alarm; },
      async create(name: string, settings: unknown) { alarm = { name, settings }; },
      onAlarm: { addListener(fn: (...args: any[]) => any) { listeners.alarm = fn; } },
    },
    action: { async setBadgeText(value: { text: string }) { badge = value.text; }, async setTitle() {} },
    contextMenus: { removeAll(fn: () => void) { fn(); }, create() {}, onClicked: { addListener() {} } },
    commands: { onCommand: { addListener() {} } },
    tabs: {
      async create() { assert.fail("automatic work opens a window of its own, never a background tab"); },
      async get(tabId: number) { if (!tabs.has(tabId)) throw new Error("Tab closed"); return tabs.get(tabId); },
      async remove(tabId: number) { assert.equal(tabId, 99, "only the managed tab may be closed"); closedTabs.push(tabId); tabs.delete(tabId); },
      async query() { assert.fail("automatic work must not choose any existing learner tab"); },
      async update(tabId: number, value: { url?: string; active?: boolean }) {
        assert.equal(tabId, 99, "only the managed tab may be navigated");
        assert.equal(value.active, undefined, "automatic work must not activate a tab");
        assert.equal(value.url, DEFAULT_CONFIG.expertUrl);
        navigations.push(value.url!);
        const tab = tabs.get(tabId)!;
        tab.url = signInRequired ? "https://www.example.org/login" : value.url!;
        // A site the extension has no access to: Chrome shows no address and no page script can run there.
        if (foreignSite) { delete (tab as { url?: string }).url; (tab as { status?: string }).status = "complete"; }
        return tab;
      },
      async sendMessage(tabId: number, message: { type: string; prompt: string; requestId: string; automatic: boolean }) {
        assert.equal(tabId, 99);
        if (message.type === "lh-probe") {
          if (needsInjection && !injected) throw new Error("Receiving end does not exist.");
          probes.push(probeVerdict);
          if (probeVerdict === "sent") bound = message.requestId; // The page adopts a sent prompt.
          return { ok: true, verdict: probeVerdict, why: `fixture says ${probeVerdict}` };
        }
        if (message.type === "lh-ready") { if (foreignSite) throw new Error("Could not establish connection. Receiving end does not exist."); return { ok: true }; }
        if (message.type === "lh-returned") { bound = undefined; return { ok: true }; }
        if (message.type === "lh-collect") {
          if (bound !== message.requestId) return { ok: false, error: "Binding lost; use manual return, do not resubmit." };
          if (signedOut) return { ok: false, kind: "signed-out", error: "Sign in to Expert AI yourself." };
          return { ok: true, ...(completed ? { answer } : {}) };
        }
        assert.equal(message.type, "lh-ask");
        if (pageDies > 0) {
          pageDies--;
          const granted = await send({ type: "begin", requestId: message.requestId }, { id, frameId: 0, url: DEFAULT_CONFIG.expertUrl, tab: { id: tabId } });
          assert.equal(granted.ok, true);
          throw new Error("The message port closed before a response was received.");
        }
        const failing = !failOnly || message.prompt.includes(failOnly);
        if (askFails && failing) {
          // The page began filling, then failed before pressing Send, as Chrome did in the background.
          const granted = await send({ type: "begin", requestId: message.requestId }, { id, frameId: 0, url: DEFAULT_CONFIG.expertUrl, tab: { id: tabId } });
          assert.equal(granted.ok, true);
          return { ok: false, submitted: false, untouched: false, error: askFails };
        }
        if (signedOut) return { ok: false, submitted: false, untouched: true, signedOut: true, kind: "signed-out", error: "Sign in to Expert AI yourself." };
        if (pageKind && failing) return { ok: false, submitted: false, untouched: true, kind: pageKind, error: pageKindText };
        const granted = await send({ type: "begin", requestId: message.requestId }, { id, frameId: 0, url: DEFAULT_CONFIG.expertUrl, tab: { id: tabId } });
        assert.equal(granted.ok, true);
        // Like the real page, record durably that Send is about to be pressed, then press it.
        assert.equal((await send({ type: "sending", requestId: message.requestId }, { id, frameId: 0, url: DEFAULT_CONFIG.expertUrl, tab: { id: tabId } })).ok, true);
        submissions.push({ tabId, prompt: message.prompt, requestId: message.requestId, automatic: message.automatic });
        bound = message.requestId;
        if (options.uncertain) throw new Error("Lost submit acknowledgement");
        return { ok: true, submitted: true };
      },
    },
    scripting: {
      async executeScript(value: { target: { tabId: number }; files: string[] }) {
        assert.equal(JSON.stringify(value), JSON.stringify({ target: { tabId: 99, frameIds: [0] }, files: ["content.js"] }));
        injected++;
      },
    },
    windows: {
      async create(value: { url: string; focused: boolean; type: string }) {
        assert.equal(value.focused, false, "automatic work must not take focus");
        assert.equal(value.type, "normal");
        const tab = { id: 99, windowId: 2, active: true, url: value.url };
        tabs.set(99, tab); return { id: 2, focused: false, state: "normal", tabs: [tab] };
      },
      async get() { return { id: 2, focused: false, state: "normal" }; },
      async getLastFocused() { assert.fail("automatic runs must not consult learner focus"); },
      async update() { assert.fail("automatic runs must not focus any window"); },
    },
  };
  async function boot() {
    listeners = {};
    runInNewContext((await bundle).outputFiles[0]!.text, {
      chrome, URL, AbortSignal, crypto, console,
      Date: class extends Date { static now() { return Date.now() + skipped; } },
      setTimeout: (callback: () => void, ms: number) => { if (!skipWaits) return setTimeout(callback, ms); skipped += ms; return setImmediate(callback); },
      fetch: async (url: string, init: RequestInit) => {
        if (url === base + "build.json") { if (diskBuild === undefined) throw new Error("File not found"); return Response.json({ id: diskBuild }); }
        assert.ok(url.startsWith("http://127.0.0.1:47615/v1/"), "all fetches must target the paired loopback API");
        assert.equal(new Headers(init.headers).get("Authorization"), "Bearer private-fixture-token");
        const path = url.split("/v1/")[1]!;
        calls.push(path);
        if (appOffline) throw new Error("App not running yet");
        if (path === "ping") return Response.json({ ok: true, app: "learnharness", apiVersion: 1, authenticated: true });
        // Like the app, only queued and asked questions are offered.
        if (path === "queue") return Response.json({ ok: true, items: queue.filter((q) => q.status === "queued" || q.status === "asked") });
        if (path === "status") {
          const body = JSON.parse(String(init.body));
          reports.push(body);
          commands = commands.filter((c) => !(body.handled ?? []).includes(c.id));
          return Response.json({ ok: true, commands });
        }
        if (path.endsWith("/aside")) {
          if (asideRefused) throw new Error("App not reachable");
          const found = queue.find((q) => q.id === path.split("/")[1]);
          if (found) (found as { status: string }).status = "aside";
          asides.push({ id: path.split("/")[1]!, ...JSON.parse(String(init.body)) });
          return Response.json({ ok: true });
        }
        const key = path.split("/")[1];
        if (path.endsWith("/asked")) queue.find((q) => q.id === key)!.status = "asked";
        if (path.endsWith("/answer")) {
          if (returnFails) throw new Error("Local app offline");
          returns.push(JSON.parse(String(init.body)));
          queue.splice(queue.findIndex((q) => q.id === key), 1);
          return Response.json({ ok: true, next: queue.find((q) => q.status === "queued") ?? null });
        }
        return Response.json({ ok: true });
      },
    });
    await new Promise((resolve) => setImmediate(resolve));
  }
  async function until(check: () => boolean) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (check()) return;
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    assert.fail(`fixture did not settle: ${JSON.stringify(session.state)}`);
  }
  await boot();
  return {
    session, local, queue, calls, submissions, returns, tabs, boot, until, send,
    tick: () => listeners.alarm!({ name: "expert-ai-queue" }),
    ready: () => { completed = true; },
    badge: () => badge,
    alarm: () => alarm,
    signIn: () => { signedOut = false; },
    fixReturn: () => { returnFails = false; },
    startApp: () => { appOffline = false; },
    loseBinding: () => { bound = undefined; },
    navigations, reports, asides, closedTabs,
    /** An app update rebuilt the extension's files on disk (undefined: an older build with no fingerprint file). */
    rebuild: (build: string | undefined) => { diskBuild = build; },
    reloads: () => reloads,
    /** The learner pressed something in the app; it arrives with the reply to the next status report. */
    press: (command: { id: string; type: "resume" | "skip"; itemId?: string }) => { commands.push(command); },
    /** Every command the app still considers unconfirmed. */
    unconfirmed: () => commands,
    /** The page reports this kind of problem the next time a question is filled in. */
    pageProblem: (kind: string | undefined, text = "The page said so.") => { pageKind = kind; pageKindText = text; },
    /** The app cannot be told about set-aside questions. */
    appRefusesAside: (refuse: boolean) => { asideRefused = refuse; },
    /** The managed window landed on a site the extension cannot see (such as the sign-in page Expert AI redirects to). */
    foreignSite: (on: boolean) => {
      foreignSite = on;
      if (on) { const tab = tabs.get(99); if (tab) { delete (tab as { url?: string }).url; (tab as { status?: string }).status = "complete"; } }
    },
    /** Let time pass without waiting for it. */
    advance: (ms: number) => { skipped += ms; },
    /** The time as the extension sees it. */
    now: () => Date.now() + skipped,
    health: () => (local as unknown as { health?: Record<string, any> }).health ?? {},
    /** The managed page drifted to a sign-in address, as after an expired session. */
    drift: (needed: boolean) => { signInRequired = needed; tabs.get(99)!.url = "https://www.example.org/login"; },
    expire: () => { skipWaits = true; },
    probes, injected: () => injected,
    probeSays: (verdict: typeof probeVerdict) => { probeVerdict = verdict; },
    needInjection: () => { needsInjection = true; },
    pageFails: (error: string | undefined) => { askFails = error; },
    /** Only questions whose prompt contains this text fail (undefined: every question does). */
    failOnlyFor: (text: string | undefined) => { failOnly = text; },
    pageDiesBeforeSend: (times: number) => { pageDies = times; },
    /** The state an extension reload leaves: local storage keeps the guard, session storage is gone. */
    leftBehind: (phase: "starting" | "manual" | "uncertain" | "asked", cause?: string, send?: { tracked?: boolean; marked?: boolean }) => {
      tabs.set(99, { id: 99, windowId: 2, active: true, url: DEFAULT_CONFIG.expertUrl });
      local.attempt = { item: queue[0], requestId: "old-request", tabId: 99, automatic: true, startedAt: Date.now() - 600_000, phase, ...(cause ? { cause } : {}), ...(send?.tracked ? { sendTracked: true } : {}) };
      if (send?.marked) (local as Record<string, unknown>).sendMark = { requestId: "old-request", state: "pressing" };
      session.state = undefined;
    },
  };
}

