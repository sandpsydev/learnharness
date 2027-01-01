import { VerifyApi } from "./api";
import { httpUrl } from "./config";
import { VERIFY_LIMITS, cleanVerifyReferences, formatVerifyReference, verifyPromptProblems } from "../src/core/contracts/verify";
import { errorMessage, STOP_KINDS } from "./types";
import type { ActiveQuestion, Answer, Command, Health, Highlight, ProblemKind, QueueItem, SessionState, StopKind } from "./types";
import { EXPERT_AI_STOP_ACTIONS, EXPERT_AI_STOP_REASONS, EXPERT_QUESTION_MAX_AGE_DAYS } from "../src/core/contracts/verify";
import { MAX_TRIES, PACING, dayKey, nextMidnight, recheckDelay, retryDelay } from "./pacing";
import { PageProblem, problemKind } from "./problems";

/** `untouched` means it is certain nothing was filled or submitted. */
export interface PageResult { ok: boolean; /** What kind of problem the page hit, when it failed. */ kind?: ProblemKind; submitted: boolean; untouched?: boolean; error?: string; /** The page was hidden from the browser, which is not a sign-in problem. */ hidden?: boolean; /** The page is really showing a sign-in screen rather than Expert AI. */ signedOut?: boolean }
/** What the managed tab proves about a question whose outcome was lost. */
export interface Evidence { verdict: "sent" | "not-sent" | "busy" | "unknown"; why: string; tabId?: number }
export interface ControllerPorts {
  api(): Promise<VerifyApi>;
  read(): Promise<SessionState>;
  write(state: SessionState): Promise<void>;
  focusExpert(automatic?: boolean): Promise<number>;
  collect?(active: ActiveQuestion): Promise<Answer | undefined>;
  completed?(active: ActiveQuestion): Promise<void>;
  submit(tabId: number, item: QueueItem, requestId: string, automatic?: boolean): Promise<PageResult>;
  clipboard(text: string): Promise<void>;
  /** True only when the page provably never began filling this request. */
  closeAttempt(requestId: string): Promise<boolean>;
  /** Look at the question's tab for proof that its prompt was, or was not, sent. */
  probe?(active: ActiveQuestion): Promise<Evidence>;
  /**
   * True when the durable "Send is about to be pressed" marker was never written for this
   * request, so Send was provably never pressed. In the same step it refuses any later marker,
   * so the decision cannot be overtaken by a page script that is still running.
   */
  fenceUnsent?(requestId: string): Promise<boolean>;
  /** What the unattended mode remembers between checks (durable). */
  health?: { get(): Promise<Health>; set(health: Health): Promise<void> };
  /** How many times a queued question was cut off before Send; bounds the automatic retry. */
  interruptions?: { get(itemId: string): Promise<number>; set(itemId: string, count: number): Promise<void>; reset(): Promise<void> };
}
function validateAnswer(answer: Answer) {
  if (!answer || typeof answer.text !== "string" || !answer.text.trim() || answer.text.length > VERIFY_LIMITS.answerChars) {
    throw new Error("Paste an answer of 1–60,000 characters.");
  }
  if (!Array.isArray(answer.references) || answer.references.length > VERIFY_LIMITS.maxReferences ||
      !cleanVerifyReferences(answer.references) ||
      (answer.sourceUrl !== undefined && !httpUrl(answer.sourceUrl))) throw new Error("Use sources with a title or HTTP/HTTPS URL (at most 100).");
}
export function validateHighlight(highlight: Highlight) {
  if (!highlight || typeof highlight.text !== "string" || !highlight.text.trim() || highlight.text.length > VERIFY_LIMITS.highlightChars) throw new Error("Select or paste 1–20,000 characters.");
  if (!httpUrl(highlight.url)) throw new Error("Use the original HTTP or HTTPS page/PDF URL. Paste it in the extension for local files or restricted viewers.");
}

class QueueUnavailable extends Error {}
/** The same temporary problem came back too often to keep trying at the usual pace. */
class RepeatedFailure extends Error { constructor(public kind: ProblemKind, message: string) { super(message); } }
/** What the extension tells the app every minute (POST /v1/status). */
export interface StatusReport {
  automatic: boolean; state?: "working" | "retrying" | "stopped" | "limit"; kind?: string; reason?: string; action?: string; detail?: string;
  /** The stop reason, for an app that only knows this older field. */
  paused?: string; nextAt?: string; lastAnswerAt?: string; askedToday?: number; dailyCap?: number; asideCount?: number;
}

/** All mutations share a lock. An active question also survives MV3 worker sleep. */
export class ExtensionController {
  private busy = false;
  constructor(private ports: ControllerPorts) {}
  private async exclusive<T>(action: () => Promise<T>): Promise<T> {
    if (this.busy) throw new Error("One action is already in progress. Wait for it to finish.");
    this.busy = true;
    try { return await action(); } finally { this.busy = false; }
  }
  private async copy(text: string): Promise<string> {
    try { await this.ports.clipboard(text); return "Copied to clipboard."; }
    catch { return "Clipboard unavailable; use Copy in the extension popup."; }
  }
  ask(id?: string) { return this.exclusive(() => this.askOne(id)); }
  private async askOne(id?: string, automatic = false): Promise<void> {
    const state = await this.ports.read();
    if (state.active?.phase === "starting") {
      // The lock proves no attempt is running now, so a saved "starting" was cut off
      // (for example by a worker restart). It may have sent the question.
      state.active.phase = "uncertain";
      state.active.cause ??= "An earlier attempt was cut off before it finished.";
      const notice = "An earlier attempt was cut off. Check the Expert AI tab, then return its answer or release the question in the popup.";
      await this.ports.write({ ...state, notice });
      throw new Error(notice);
    }
    if (state.active && !(state.active.phase === "manual" && state.active.item.id === id)) {
      throw new Error("Return the current answer first, or release the current question in the popup before asking another.");
    }
    const api = await this.ports.api();
    let items: QueueItem[];
    try { await api.ping(); items = await api.queue(); }
    catch (error) {
      if (automatic) throw new QueueUnavailable(errorMessage(error));
      throw error;
    }
    // A question set aside is never chosen again, even if the app was not told yet. One that waited
    // too long is never asked on its own either, whatever the app's version lists: a backlog must not fire.
    const health = await this.loadHealth();
    const aside = health.aside ?? {};
    const oldest = Date.now() - EXPERT_QUESTION_MAX_AGE_DAYS * 24 * 60 * 60_000;
    const waiting = items.filter((q) => q.status === "queued" && !aside[q.id] && !(Date.parse(q.createdAt) < oldest));
    const passedOver = health.suspect && !health.suspect.last ? health.suspect.id : undefined;
    const item = id ? items.find((q) => q.id === id) : waiting.find((q) => q.id !== passedOver);
    if (!item) {
      if (automatic && passedOver && waiting.some((q) => q.id === passedOver)) {
        // The question that used up its tries is the only one waiting, so nothing can tell a bad
        // question from a bad page. Keep it queued and fall back to quiet rechecks.
        throw new RepeatedFailure(health.suspect!.kind, health.suspect!.reason);
      }
      if (automatic) return;
      throw new Error("No queued question is available. Refresh the queue.");
    }
    if (automatic && verifyPromptProblems(item.prompt).length) {
      throw new PageProblem("prompt", "The queued prompt failed the identifier check, so it was not sent. The teacher can ask it again, worded generically.", item.id);
    }
    const active: ActiveQuestion = { item, requestId: crypto.randomUUID(), phase: "starting", automatic, startedAt: Date.now(), sendTracked: true };
    await this.ports.write({ ...state, active, notice: automatic ? "Asking Expert AI in its own window…" : "Opening your visible Expert AI tab…" });
    let result: PageResult;
    let tabId: number;
    try {
      tabId = active.tabId = await this.ports.focusExpert(automatic);
      const managed = await this.ports.read();
      state.managedTabId = managed.managedTabId;
      state.managedWindowId = managed.managedWindowId;
      await this.ports.write({ ...state, active });
    } catch (error) {
      result = { ok: false, submitted: false, untouched: true, kind: problemKind(error) ?? "tab", error: errorMessage(error) };
      return this.stopCleanly(state, result, false, item.id, automatic);
    }
    try { result = await this.ports.submit(tabId, item, active.requestId, automatic); }
    catch (cut) {
      // A lost message could mean the submit already happened. Only the page
      // never having asked to begin proves otherwise. Never retry the submit.
      const untouched = await this.ports.closeAttempt(active.requestId).catch(() => false);
      if (!untouched && automatic && await this.neverPressedSend(active)) {
        await this.interruptedBeforeSend(state, active, `the Expert AI page stopped responding or reloaded while the question was being filled in: ${errorMessage(cut)}`);
        return this.askOne(undefined, true);
      }
      result = untouched
        ? { ok: false, submitted: false, untouched: true, kind: "tab", error: "The Expert AI tab stopped responding before anything was sent." }
        : { ok: false, submitted: true, error: "The tab did not confirm submission. Check it before manually pasting or retrying." };
    }
    if (!result.ok && result.untouched && !result.submitted) return this.stopCleanly(state, result, false, item.id, automatic);
    // Automatic runs have no learner to finish a half-done attempt. The page set `submitted`
    // only just before pressing Send, so `false` proves nothing was sent; the draft is cleared.
    if (!result.ok && automatic && !result.submitted) return this.stopCleanly(state, result, true, item.id, automatic);
    if (!result.ok && automatic && await this.neverPressedSend(active)) {
      await this.interruptedBeforeSend(state, active, result.error ?? "the page stopped before pressing Send");
      return this.askOne(undefined, true);
    }
    if (!result.ok) {
      active.phase = result.submitted ? "uncertain" : "manual";
      active.cause = result.error ?? "Page controls unavailable.";
      if (automatic) {
        // Send may have been pressed. Never ask it again, and do not stop the queue for it.
        await this.setAside(state, { id: item.id, tabId: active.tabId }, "uncertain", `It may have been sent, but the page did not confirm it (${active.cause}).`);
        return;
      }
      const copied = await this.copy(item.prompt);
      const notice = `${result.error ?? "Page controls unavailable."} ${copied} Use manual paste-back in the extension.`;
      await this.ports.write({ ...state, active, notice });
      throw new Error(notice);
    }
    active.phase = "asked";
    await this.ports.write({ ...state, active });
    await this.ports.interruptions?.set(item.id, 0).catch(() => {});
    if (automatic) await this.noteAsked(item.id);
    try { await api.asked(item.id); }
    catch (error) {
      if (automatic) {
        // The question really was sent. Its answer is accepted whether or not the app heard it
        // was asked, so keep collecting it rather than stopping.
        await this.ports.write({ ...state, active, notice: "Question submitted, but the app did not confirm its status. Its answer will still return automatically." });
        return;
      }
      active.phase = "uncertain";
      active.cause = `The question was submitted, but the app did not confirm its status (${errorMessage(error)}).`;
      await this.ports.write({ ...state, active, notice: "Question submitted, but the app did not confirm its status. Return its answer manually; do not submit it again." });
      throw error;
    }
    await this.ports.write({ ...state, active, notice: automatic ? "Question submitted. Its finished answer will return automatically." : "Question submitted. Read the answer, then choose Send to LearnHarness." });
  }
  /** Nothing reached Expert AI: go back to how things were and leave the item queued. */
  private async stopCleanly(before: SessionState, result: PageResult, filled = false, itemId?: string, automatic = true): Promise<never> {
    const what = filled ? "The question was filled in but never submitted (the draft was cleared)" : "Nothing was sent to Expert AI";
    const kind: ProblemKind = result.kind ?? (result.signedOut ? "signed-out" : result.hidden ? "hidden" : filled ? "page-step" : "slow");
    const resume = automatic ? "" : ", then click Resume in the extension popup";
    const next = kind === "signed-out" ? `Sign in in the separate Expert AI window the extension opened (leave it open; the extension never signs in for you)${automatic ? "." : resume + "."}`
      : kind === "hidden" ? `Un-minimize or uncover the separate Expert AI window the extension opened (leave it open)${automatic ? "." : resume + "."}`
      : kind === "popup" ? "Accept the pop-up in the Expert AI window yourself; the extension never clicks it."
      : !automatic ? (filled ? "Fix what the page reported, then click Resume in the extension popup." : "If Expert AI asks you to sign in, sign in there, then click Ask in Expert AI again.")
      : "It will try again by itself.";
    const notice = `${what} and the question is still queued. ${next} (${result.error ?? "The page was not ready."})`;
    await this.ports.write({ ...before, notice });
    throw new PageProblem(kind, notice, itemId);
  }
  manual(id: string) { return this.exclusive(async () => {
    const state = await this.ports.read();
    if (state.active && state.active.item.id !== id) throw new Error("Release the current question before choosing another.");
    const item = (await (await this.ports.api()).queue()).find((q) => q.id === id);
    if (!item) throw new Error("That question is no longer in the queue.");
    const active: ActiveQuestion = state.active ?? { item, requestId: crypto.randomUUID(), phase: "manual" as const };
    active.automatic = false; // A manual takeover owns this question until return/release.
    active.startedAt = Date.now();
    const copied = await this.copy(item.prompt);
    await this.ports.write({ ...state, active, notice: `${copied} Start a new conversation, keep Standard mode, paste the prompt, then paste the answer back here.` });
  }); }
  release() { return this.exclusive(async () => {
    const state = await this.ports.read();
    await this.ports.interruptions?.reset().catch(() => {});
    await this.ports.write({ ...state, active: undefined, recovery: undefined, automaticPaused: undefined, notice: "Local question released. Its app queue entry is unchanged; it can be selected again." });
  }); }
  answer(answer: Answer, next: boolean, source?: { tabId: number; requestId: string }) {
    return this.exclusive(() => this.answerOne(answer, next, source));
  }
  private async answerOne(answer: Answer, next: boolean, source?: { tabId: number; requestId: string }) {
    const state = await this.ports.read();
    const active = state.active;
    if (!active) throw new Error("Choose the question in the extension before returning its answer.");
    if (source && (active.tabId !== source.tabId || active.requestId !== source.requestId || active.phase === "manual")) {
      throw new Error("This answer belongs to an older question. Use the current question's manual paste-back.");
    }
    validateAnswer(answer);
    // Save before network I/O, so a closed popup or worker sleep loses nothing.
    await this.ports.write({ ...state, recovery: { kind: "answer", answer } });
    let following: QueueItem | null;
    try { following = (await (await this.ports.api()).answer(active.item.id, answer)).next; }
    catch (error) {
      const copied = active.automatic ? "" : await this.copy([answer.text, ...answer.references.map(formatVerifyReference)].join("\n\n"));
      await this.ports.write({ ...state, recovery: { kind: "answer", answer }, notice: `Answer kept for retry. ${copied}` });
      throw error;
    }
    await this.ports.write({ ...state, active: undefined, recovery: undefined, notice: "Answer sent to LearnHarness." });
    await this.noteAnswered();
    await this.ports.completed?.(active).catch(() => {});
    // Manual chaining remains an explicit learner action; automatic polling is separate.
    if (next && following) {
      try { await this.askOne(following.id); }
      catch (error) {
        // Returning the old answer succeeded. Never offer it again as the
        // next question's answer just because opening that question failed.
        const nextError = errorMessage(error);
        await this.ports.write({ ...await this.ports.read(), notice: `Answer sent. Next question: ${nextError}` });
        return { hasNext: true, nextError };
      }
    }
    return { hasNext: Boolean(following) };
  }
  settingsChanged(save: (state: SessionState) => Promise<boolean>) {
    return this.exclusive(async () => {
      const state = await this.ports.read();
      const enabled = await save(state);
      await this.ports.interruptions?.reset().catch(() => {});
      await this.updateHealth((h) => { delete h.stop; delete h.retry; delete h.nextAskAt; delete h.suspect; h.tries = {}; });
      await this.ports.write({ ...state, automaticPaused: undefined, notice: enabled ? "Automatic Expert AI enabled. Uncertain submissions still need manual review." : "Automatic Expert AI is off. Manual controls remain available." });
    });
  }
  /**
   * True when it is proved that Send was never pressed for this attempt. Only attempts that were
   * made with the durable marker can be proved; an older saved attempt stays uncertain.
   */
  private async neverPressedSend(active: ActiveQuestion): Promise<boolean> {
    if (!active.sendTracked || !this.ports.fenceUnsent) return false;
    try { return await this.ports.fenceUnsent(active.requestId); } catch { return false; }
  }
  /**
   * An automatic attempt was cut off (extension reload, page reload or redirect) before Send was
   * pressed. Nothing was sent, so drop the attempt and keep the question queued. The first time
   * per question this lets automatic mode go on; if the same question is cut off again, stop with
   * an honest message instead of looping.
   */
  private async interruptedBeforeSend(state: SessionState, active: ActiveQuestion, why: string): Promise<void> {
    const count = (await this.ports.interruptions?.get(active.item.id).catch(() => 0) ?? 0) + 1;
    await this.ports.interruptions?.set(active.item.id, count).catch(() => {});
    const tab = active.tabId ?? state.managedTabId;
    const base: SessionState = { ...state, active: undefined, managedTabId: tab };
    if (count >= 2) {
      await this.ports.write(base);
      throw new PageProblem("tab", `Nothing was sent to Expert AI: this question was cut off before Send was pressed a second time in a row (${why}). It is still queued and will be tried again after a wait.`, active.item.id);
    }
    await this.ports.write({ ...base, notice: `An attempt was cut off before Send was pressed (${why}), so nothing was sent. The question is back in the queue and is being asked again.` });
  }
  /**
   * An automatic question whose outcome was lost (worker cut off, extension reloaded, failed
   * fill). Ask its tab for proof instead of stopping: a prompt seen in the conversation was
   * sent, so collect its answer; a prompt still unsent in the composer goes back to the queue.
   * Without proof either way it is set aside for the learner, never asked again.
   */
  private async settle(state: SessionState, active: ActiveQuestion): Promise<"collect" | "released" | "waiting" | "aside"> {
    active.cause ??= "An earlier attempt was cut off before it finished.";
    if (active.phase !== "asked" && await this.neverPressedSend(active)) {
      await this.interruptedBeforeSend(state, active, active.cause);
      return "released";
    }
    let evidence: Evidence;
    try { evidence = await this.ports.probe?.(active) ?? { verdict: "unknown", why: "No page check is available." }; }
    catch (error) { evidence = { verdict: "unknown", why: errorMessage(error) }; }
    if (evidence.verdict === "busy" && Date.now() - (active.startedAt ?? 0) <= 120_000) return "waiting";
    if (evidence.verdict === "sent") {
      active.phase = "asked";
      active.startedAt = Date.now();
      if (evidence.tabId !== undefined) active.tabId = evidence.tabId;
      active.cause = undefined;
      await this.ports.write({ ...state, active, managedTabId: active.tabId ?? state.managedTabId, notice: "The earlier question was found already sent. Collecting its answer…" });
      // The app may still list it as queued; the answer is accepted either way.
      await (await this.ports.api()).asked(active.item.id).catch(() => {});
      return "collect";
    }
    if (evidence.verdict === "not-sent") {
      await this.ports.write({ ...state, active: undefined, managedTabId: evidence.tabId ?? state.managedTabId, notice: "The earlier question was proven never sent. It is back in the queue and will be asked again." });
      return "released";
    }
    if (active.phase === "starting") active.phase = "uncertain";
    await this.setAside(state, { id: active.item.id, tabId: active.tabId }, "uncertain", `It may have been sent, but its window could not prove it (${evidence.why}). What went wrong first: ${active.cause}`);
    return "aside";
  }

  // ─── unattended mode: what it remembers, and what it does when something goes wrong ──────

  private memory: Health = {};
  private async loadHealth(): Promise<Health> {
    if (!this.ports.health) return this.memory;
    return await this.ports.health.get().catch(() => this.memory);
  }
  private async saveHealth(health: Health): Promise<void> {
    this.memory = health;
    await this.ports.health?.set(health).catch(() => {});
  }
  /** Change the remembered state in one step. */
  private async updateHealth(change: (health: Health) => void): Promise<Health> {
    const health = JSON.parse(JSON.stringify(await this.loadHealth())) as Health;
    change(health);
    await this.saveHealth(health);
    return health;
  }
  /**
   * Remember durably that a question is set aside (so it can never be chosen again), then tell
   * the app. Touches nothing else, so it is safe while another question is out.
   */
  private async markAside(id: string, kind: "uncertain" | "failed" | "no-answer" | "prompt", reason: string, also?: (health: Health) => void): Promise<void> {
    await this.updateHealth((h) => {
      h.aside = { ...h.aside, [id]: { kind, reason, at: Date.now() } };
      delete h.tries?.[id];
      if (h.suspect?.id === id) delete h.suspect;
      also?.(h);
    });
    await this.ports.interruptions?.set(id, 0).catch(() => {});
  }
  /**
   * Set the question that is out aside for the learner, and let the queue go on with the next one
   * after the usual gap.
   */
  private async setAside(state: SessionState, target: { id: string; tabId?: number }, kind: "uncertain" | "failed" | "no-answer" | "prompt", reason: string): Promise<void> {
    await this.markAside(target.id, kind, reason, (h) => { h.nextAskAt = Date.now() + PACING.gapMs; delete h.retry; });
    await this.ports.write({ ...state, active: undefined, recovery: undefined, managedTabId: target.tabId ?? state.managedTabId,
      notice: `A question was set aside for you (${reason}) and the next one will go on its own.` });
    await this.tellAside();
  }
  /** Tell the app about every question set aside that it has not heard of yet. */
  async tellAside(): Promise<void> {
    const health = await this.loadHealth();
    const all = Object.entries(health.aside ?? {});
    // Once the app knows, it no longer offers the question; the note here can go after a while.
    const stale = all.filter(([, a]) => a.told && Date.now() - a.at > PACING.asideMemoryMs).map(([id]) => id);
    if (stale.length) await this.updateHealth((h) => { for (const id of stale) delete h.aside?.[id]; });
    const pending = all.filter(([, a]) => !a.told);
    if (!pending.length) return;
    let api: VerifyApi;
    try { api = await this.ports.api(); } catch { return; }
    for (const [id, a] of pending) {
      try { await api.aside(id, { kind: a.kind, reason: a.reason }); } catch (error) {
        // An unknown or finished question needs no telling; anything else is tried again next time.
        if (!/no queued question|already answered/i.test(errorMessage(error))) continue;
      }
      await this.updateHealth((h) => { if (h.aside?.[id]) h.aside[id]!.told = true; });
    }
  }
  private async noteAsked(itemId: string): Promise<void> {
    const now = Date.now();
    await this.updateHealth((h) => {
      const today = dayKey(now);
      h.day = { date: today, count: (h.day?.date === today ? h.day.count : 0) + 1 };
      delete h.stop;
      delete h.retry;
      delete h.tries?.[itemId];
      // Another question went out, so the page works: the one that used up its tries gets one last go.
      if (h.suspect) { if (h.suspect.id === itemId) delete h.suspect; else h.suspect.last = true; }
    });
  }
  private async noteAnswered(): Promise<void> {
    await this.updateHealth((h) => { h.lastAnswerAt = Date.now(); h.nextAskAt = Date.now() + PACING.gapMs; delete h.stop; delete h.retry; });
  }
  private startedToday(health: Health, now: number) { return health.day?.date === dayKey(now) ? health.day.count : 0; }

  /** A question the learner took over by hand, left open long enough that it is holding the queue. */
  private heldByHand(state: SessionState, now: number): boolean {
    const active = state.active;
    return Boolean(active && !active.automatic && (state.automaticPaused || now - (active.startedAt ?? 0) > PACING.manualGraceMs));
  }
  /** What to tell the app each minute, in the words the learner will read. */
  async report(automatic: boolean): Promise<StatusReport> {
    const health = await this.loadHealth();
    const state = await this.ports.read();
    const now = Date.now();
    const base = {
      automatic,
      ...(health.lastAnswerAt ? { lastAnswerAt: new Date(health.lastAnswerAt).toISOString() } : {}),
      askedToday: this.startedToday(health, now),
      dailyCap: PACING.dailyCap,
      asideCount: Object.keys(health.aside ?? {}).length,
    };
    if (!automatic) return base;
    if (this.heldByHand(state, now)) {
      const reason = "A question that was started by hand in the extension is still open, so automatic asking is waiting for it.";
      return { ...base, state: "stopped", kind: "manual", reason, paused: reason,
        action: "Finish it in the extension popup on the Mac, or press Try again here: it goes back in the queue if nothing was sent, and is set aside for you if it may have been sent." };
    }
    if (health.stop) {
      return { ...base, state: "stopped", kind: health.stop.kind, reason: health.stop.reason, action: health.stop.action, ...(health.stop.detail ? { detail: health.stop.detail } : {}), paused: health.stop.reason, nextAt: new Date(health.stop.nextCheckAt).toISOString() };
    }
    if (state.automaticPaused) return { ...base, state: "stopped", reason: state.automaticPaused, paused: state.automaticPaused };
    if (health.retry && health.retry.nextAt > now) return { ...base, state: "retrying", reason: health.retry.reason, nextAt: new Date(health.retry.nextAt).toISOString() };
    if (this.startedToday(health, now) >= PACING.dailyCap) return { ...base, state: "limit", nextAt: new Date(nextMidnight(now)).toISOString() };
    return { ...base, state: "working", ...(health.nextAskAt && health.nextAskAt > now ? { nextAt: new Date(health.nextAskAt).toISOString() } : {}) };
  }

  /** A press the learner made in the app. Each is safe to receive twice. */
  async command(command: Command): Promise<void> {
    const health = await this.loadHealth();
    if (health.handled?.includes(command.id)) return;
    await this.exclusive(async () => {
      if (command.type === "resume") {
        await this.ports.interruptions?.reset().catch(() => {});
        await this.updateHealth((h) => { delete h.stop; delete h.retry; delete h.nextAskAt; delete h.suspect; h.tries = {}; });
        await this.releaseByHand();
        const state = await this.ports.read();
        await this.ports.write({ ...state, automaticPaused: undefined, notice: "Trying again, as asked from the app." });
      } else if (command.type === "skip" && command.itemId) {
        const id = command.itemId;
        const state = await this.ports.read();
        if (state.active?.item.id === id) {
          await this.ports.write({ ...state, active: undefined, recovery: undefined, automaticPaused: undefined, notice: "A question was skipped from the app. The next one will go on its own." });
          await this.updateHealth((h) => { h.nextAskAt = Date.now() + PACING.gapMs; });
        }
        await this.updateHealth((h) => { delete h.tries?.[id]; delete h.aside?.[id]; if (h.suspect?.id === id) delete h.suspect; });
      }
      await this.updateHealth((h) => { h.handled = [...(h.handled ?? []), command.id].slice(-50); });
    });
  }
  /**
   * Try again, pressed in the app while a question taken over by hand is holding the queue. With
   * nobody at the Mac it cannot be finished there, so: a pasted answer that is still waiting is
   * sent; a question nothing was sent for goes back in the queue; one that may have been sent is
   * set aside for the learner, never asked again.
   */
  private async releaseByHand(): Promise<void> {
    const state = await this.ports.read();
    const active = state.active;
    if (!active || active.automatic) return;
    if (state.recovery?.kind === "answer") {
      try { await this.answerOne(state.recovery.answer, false); } catch { /* Kept; the learner can still send it from the popup. */ }
      return;
    }
    if (active.phase === "manual") {
      await this.ports.write({ ...state, active: undefined, notice: "The question that was open by hand was put back in the queue, as asked from the app." });
      return;
    }
    await this.setAside(state, { id: active.item.id }, "uncertain", "it was started by hand in the extension and may have been sent; it was released from the app");
  }
  /** The ids to confirm to the app, so it stops sending them. */
  async handledCommands(): Promise<string[]> { return (await this.loadHealth()).handled ?? []; }

  /**
   * Alarm-driven: every decision is recovered from storage after worker sleep. It never stops for
   * good on its own: a temporary problem is retried after a growing wait, a question that keeps
   * failing is set aside, and only a screen that needs a person stops new questions, which are
   * then rechecked quietly now and then.
   */
  async automaticTick() {
    if (this.busy) return;
    return this.exclusive(async () => {
      const state = await this.ports.read();
      const health = await this.loadHealth();
      const now = Date.now();
      // A manual question left behind by a restart still belongs to the learner.
      if (state.automaticPaused && !health.stop) { await this.ports.write(state); return; }
      if (health.stop && state.automaticPaused !== health.stop.reason) state.automaticPaused = health.stop.reason;
      await this.tellAside();
      try {
        const active = state.active;
        if (active) {
          if (!active.automatic) return;
          await this.continueActive(state, active);
          return;
        }
        if (health.stop && now < health.stop.nextCheckAt) { await this.ports.write(state); return; }
        if (health.retry && now < health.retry.nextAt) { await this.ports.write(state); return; }
        if (health.nextAskAt && now < health.nextAskAt) { await this.ports.write(state); return; }
        if (this.startedToday(health, now) >= PACING.dailyCap) { await this.ports.write(state); return; }
        await this.askOne(undefined, true);
        // Something went through: whatever was wrong is over.
        const after = await this.ports.read();
        if (after.automaticPaused && !(await this.loadHealth()).stop) await this.ports.write({ ...after, automaticPaused: undefined });
      } catch (error) { await this.problem(error); }
    });
  }
  /** Carry on with the question that is out: return its saved answer, settle a lost attempt, or collect. */
  private async continueActive(state: SessionState, active: ActiveQuestion): Promise<void> {
    if (state.recovery?.kind === "answer") {
      await this.returnAnswer(state, state.recovery.answer, active);
      return;
    }
    if (active.phase !== "asked") {
      const outcome = await this.settle(state, active);
      if (outcome === "released") { await this.askOne(undefined, true); return; }
      if (outcome === "waiting" || outcome === "aside") return;
    }
    let answer: Answer | undefined;
    try { answer = await this.ports.collect?.(active); }
    catch (error) {
      const kind = problemKind(error);
      if (kind && STOP_KINDS.includes(kind)) await this.stopForPerson(kind as StopKind, errorMessage(error));
      // Anything else (the page busy, its script not answering) is waited out below.
      else {
        // A reloaded page forgets which question it was answering; showing it the prompt lets it pick the answer up again.
        await this.ports.probe?.(active).catch(() => undefined);
        await this.ports.write({ ...await this.ports.read(), notice: `Waiting for the answer: ${errorMessage(error)}` });
      }
    }
    if (answer) {
      try { validateAnswer(answer); }
      catch (error) { await this.setAside(await this.ports.read(), { id: active.item.id, tabId: active.tabId }, "failed", `the answer could not be read (${errorMessage(error)})`); return; }
      await this.returnAnswer(state, answer, active, true);
      return;
    }
    if (Date.now() - (active.startedAt ?? 0) > PACING.answerWaitMs) {
      await this.setAside(await this.ports.read(), { id: active.item.id, tabId: active.tabId }, "no-answer", "no finished answer was seen in time");
    }
  }
  /** Send the answer to the app. If the app cannot take it now, keep it and try again at the next check. */
  private async returnAnswer(state: SessionState, answer: Answer, active: ActiveQuestion, fromPage = false): Promise<void> {
    try { await this.answerOne(answer, false, fromPage ? { tabId: active.tabId!, requestId: active.requestId } : undefined); }
    catch (error) {
      const current = await this.ports.read();
      if (Date.now() - (active.startedAt ?? 0) > PACING.returnGiveUpMs) {
        await this.setAside(current, { id: active.item.id, tabId: active.tabId }, "failed", `the app kept refusing its answer (${errorMessage(error)})`);
        return;
      }
      await this.ports.write({ ...current, notice: `The answer is kept and will be sent again when the app is reachable. ${errorMessage(error)}` });
    }
  }
  /** Stop new questions and fall back to quiet rechecks. `detail` is what the page actually showed. */
  private async stopForPerson(kind: StopKind, detail: string): Promise<void> {
    const now = Date.now();
    const health = await this.updateHealth((h) => {
      const same = h.stop?.kind === kind;
      const checks = (same ? h.stop!.checks : 0) + 1;
      h.stop = { kind, reason: EXPERT_AI_STOP_REASONS[kind], action: EXPERT_AI_STOP_ACTIONS[kind], detail, since: same ? h.stop!.since : now, checks, nextCheckAt: now + recheckDelay(checks) };
      delete h.retry;
    });
    const state = await this.ports.read();
    await this.ports.write({ ...state, automaticPaused: health.stop!.reason,
      notice: `Automatic Expert AI is stopped. ${health.stop!.reason} ${health.stop!.action} (${detail})` });
  }
  /** Decide what a failed attempt means. */
  private async problem(error: unknown): Promise<void> {
    const reason = errorMessage(error);
    const current = await this.ports.read();
    if (error instanceof QueueUnavailable) {
      // The app can start after Chrome. Keep discovering its queue without
      // requiring the learner to open the popup; no site work has begun.
      await this.ports.write({ ...current, notice: `Automatic Expert AI is waiting for LearnHarness. ${reason} The local queue will be checked again automatically.` });
      return;
    }
    if (error instanceof RepeatedFailure) { await this.giveUp(error.kind, reason, false); return; }
    const kind: ProblemKind = problemKind(error) ?? "page-step";
    const itemId = error instanceof PageProblem ? error.itemId : undefined;
    if (STOP_KINDS.includes(kind)) { await this.stopForPerson(kind as StopKind, reason); return; }
    if (kind === "prompt" && itemId) {
      // One question that cannot be sent; the rest are fine.
      await this.setAside(current, { id: itemId }, "prompt", reason);
      return;
    }
    const health = await this.loadHealth();
    // A quiet recheck that failed: stay stopped as before and wait longer.
    if (health.stop) { await this.recheckFailed(reason); return; }
    if (itemId && health.suspect && health.suspect.id !== itemId) {
      // The next question failed as well, so the fault is not the first question's.
      await this.giveUp(kind, reason, true);
      return;
    }
    if (itemId && health.suspect?.id === itemId && health.suspect.last) {
      await this.setAside(current, { id: itemId }, "failed", `it failed ${MAX_TRIES} times and once more after another question had gone through (${reason})`);
      return;
    }
    // A temporary problem. Count it against the question and wait longer each time.
    const now = Date.now();
    let usedUp = false;
    await this.updateHealth((h) => {
      const tries = itemId ? (h.tries?.[itemId] ?? 0) + 1 : (h.retry?.attempts ?? 0) + 1;
      if (itemId) h.tries = { ...h.tries, [itemId]: tries };
      if (itemId && tries >= MAX_TRIES) {
        // Is it this question or the page? Let the next question have one go to find out.
        usedUp = true;
        h.suspect = { id: itemId, kind, reason };
        h.retry = { reason, attempts: tries, nextAt: now + retryDelay(1) };
        return;
      }
      h.retry = { reason, attempts: tries, nextAt: now + retryDelay(tries) };
    });
    await this.ports.write({ ...current, notice: usedUp
      ? `Expert AI did not go through ${MAX_TRIES} times for one question (${reason}). The next question gets a go, to tell a bad question from a bad page.`
      : `Expert AI did not go through (${reason}). It will try again shortly.` });
  }
  /**
   * The same trouble keeps coming back whichever question is tried. Stop the usual pace and fall
   * back to quiet, growing rechecks. Every question stays queued: nothing is set aside for this.
   */
  private async giveUp(kind: ProblemKind, reason: string, several: boolean): Promise<void> {
    const which = several ? "for more than one question" : "for the only question waiting";
    if (kind === "page-step") await this.stopForPerson("layout", `Expert AI's page did not behave as expected ${MAX_TRIES} times in a row ${which}, so its layout may have changed. Last problem: ${reason}`);
    else await this.stopForPerson("unreachable", `Expert AI's page could not be opened or did not respond ${MAX_TRIES} times in a row ${which}. Last problem: ${reason}`);
    await this.updateHealth((h) => { delete h.suspect; h.tries = {}; });
  }
  /** A recheck while stopped did not get through for a passing reason: keep the stop and its words, wait longer. */
  private async recheckFailed(reason: string): Promise<void> {
    const now = Date.now();
    await this.updateHealth((h) => {
      if (!h.stop) return;
      h.stop.checks += 1;
      h.stop.nextCheckAt = now + recheckDelay(h.stop.checks);
    });
    const state = await this.ports.read();
    await this.ports.write({ ...state, notice: `Automatic Expert AI is still stopped. A quiet check did not get through (${reason}). It checks again by itself now and then.` });
  }
  highlight(highlight: Highlight) { return this.exclusive(async () => {
    validateHighlight(highlight);
    const state = await this.ports.read();
    // Do not overwrite an unsent Expert AI answer with an unrelated highlight.
    if (state.recovery?.kind === "answer") throw new Error("Return or copy the saved answer before sending another highlight.");
    await this.ports.write({ ...state, recovery: { kind: "highlight", highlight } });
    try { await (await this.ports.api()).highlight(highlight); }
    catch (error) {
      const copied = await this.copy(`${highlight.text}\n\n${highlight.url}`);
      await this.ports.write({ ...state, recovery: { kind: "highlight", highlight }, notice: `Highlight kept for retry. ${copied}` });
      throw error;
    }
    await this.ports.write({ ...state, recovery: undefined, notice: "Highlight sent to the most recently active teaching session." });
  }); }
}
