import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildExtension } from "../scripts/build-extension.mjs";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { VerifyApi } from "../extension/api";
import { DEFAULT_CONFIG, isExpertUrl, validateConfig } from "../extension/config";
import { Attempts } from "../extension/attempts";
import { ExtensionController } from "../extension/controller";
import type { ControllerPorts, PageResult } from "../extension/controller";
import { ACCESS_HELP, NOTICE_HELP, EXPERT_PAGE, noticeShown, startScreen, answerContainer, canSubmit, clearDraft, promptEvidence, questionBox, readAnswerWithSources, conversationIsFresh, fillQuestion, readAnswer, startConversation, submitQuestion } from "../extension/expert-page";
import type { Answer, QueueItem, SessionState } from "../extension/types";
import { describePhase, referenceLines } from "../extension/ui";

function addModeMenu(box: HTMLElement, label: string) {
  const mode = box.ownerDocument.createElement("button");
  mode.setAttribute("data-e2e", "output-mode-menu-trigger"); mode.textContent = label;
  box.closest("form")!.insertBefore(mode, box.nextSibling);
  return mode;
}
const fixture = readFileSync(new URL("./fixtures/extension/expert-ai.html", import.meta.url), "utf8");
function page() {
  const { document, Event: FixtureEvent } = parseHTML(fixture);
  // linkedom has no rendering/window focus; supply only those browser signals.
  Object.defineProperty(document, "defaultView", { configurable: true, value: { Event: FixtureEvent } });
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  document.hasFocus = () => true;
  class FixtureInputEvent extends FixtureEvent {
    inputType: string; data: string | null;
    constructor(type: string, init: InputEventInit) { super(type, init); this.inputType = init.inputType ?? ""; this.data = init.data ?? null; }
  }
  Object.defineProperty(document, "defaultView", { configurable: true, value: { Event: FixtureEvent, InputEvent: FixtureInputEvent } });
  const box = document.querySelector<HTMLElement>(EXPERT_PAGE.question)!;
  for (const editor of document.querySelectorAll<HTMLElement>(EXPERT_PAGE.question)) {
    editor.addEventListener("input", () => {
      editor.setAttribute("data-empty", String(!editor.textContent));
      editor.closest("form")!.querySelector("button[type=submit]")!.toggleAttribute("disabled", !editor.textContent);
    });
  }
  // linkedom does not lay out elements. Model non-empty browser client rects,
  // including the zero-height rectangles returned for closed modal shells.
  for (const element of document.querySelectorAll<HTMLElement>("*")) {
    element.getClientRects = () => [{ width: 948, height: element.matches(".ec-modal") ? 0 : 20 }] as unknown as DOMRectList;
  }
  return { document, box };
}
const items: QueueItem[] = ["a", "b"].map((id) => ({ id, chatId: "chat_1", chatTitle: "Fixture lesson", prompt: `Generic question ${id}: explain the guideline basis.`, status: "queued", createdAt: "2026-10-29T00:00:00.000Z" }));
const answer: Answer = { text: "Fixture answer.", references: [{ title: "Fixture reference", url: "https://example.org/guideline" }], sourceUrl: "https://example.org/local-fixture" };
function harness(options: { pageResult?: PageResult; fail?: string; delaySubmit?: Promise<void>; neverBegan?: boolean } = {}) {
  let state: SessionState = {};
  const calls: Array<{ path: string; body?: unknown; auth: string | null; method: string }> = [];
  const submissions: Array<{ id: string; requestId: string }> = [];
  const copies: string[] = [];
  const waiting = structuredClone(items);
  const api = new VerifyApi({ ...DEFAULT_CONFIG, token: "fixture-token" }, (async (url, init) => {
    assert.ok(String(url).startsWith("http://127.0.0.1:47615/v1/"), "no external request is possible in this fixture");
    const path = String(url).split("/v1/")[1]!;
    const headers = new Headers(init?.headers);
    calls.push({ path, body: init?.body ? JSON.parse(String(init.body)) : undefined, auth: headers.get("Authorization"), method: init?.method ?? "GET" });
    if (init?.body) assert.equal(headers.get("Content-Type"), "application/json");
    assert.equal(init?.redirect, "error");
    assert.equal(init?.credentials, "omit");
    if (options.fail === path) throw new Error("fixture offline");
    let data: unknown = { ok: true };
    if (path === "ping") data = { ok: true, app: "learnharness", apiVersion: 1, authenticated: true };
    if (path === "queue") data = { ok: true, items: waiting };
    if (path.endsWith("/asked")) waiting.find((q) => path.includes(q.id))!.status = "asked";
    if (path.endsWith("/answer")) {
      const index = waiting.findIndex((q) => path === `queue/${q.id}/answer`);
      waiting.splice(index, 1);
      data = { ok: true, next: waiting.find((q) => q.status === "queued") ?? null };
    }
    return Response.json(data);
  }) as typeof fetch);
  const ports: ControllerPorts = {
    api: async () => api,
    read: async () => structuredClone(state),
    write: async (value) => { state = structuredClone(value); },
    focusExpert: async () => 7,
    submit: async (_tabId, item, requestId) => { submissions.push({ id: item.id, requestId }); await options.delaySubmit; return options.pageResult ?? { ok: true, submitted: true }; },
    clipboard: async (text) => { copies.push(text); },
    closeAttempt: async () => options.neverBegan === true,
  };
  return { controller: new ExtensionController(ports), ports, api, calls, submissions, copies, state: () => state };
}

const answerFixture = readFileSync(new URL("./fixtures/extension/expert-ai-answer.html", import.meta.url), "utf8");
describe("extension page adapter (local fixture only)", () => {
  it("starts fresh, registers rich-text input, waits for enabled send, and leaves Standard untouched", () => {
    const { document, box } = page();
    box.textContent = "Old question"; box.setAttribute("data-empty", "false");
    const order: string[] = [];
    document.querySelector(EXPERT_PAGE.newConversation)!.addEventListener("click", () => {
      order.push("new"); box.textContent = ""; box.setAttribute("data-empty", "true");
    });
    box.addEventListener("input", (event) => {
      assert.equal((event as InputEvent).inputType, "insertText");
      assert.equal((event as InputEvent).data, items[0]!.prompt);
      order.push("input");
    });
    box.closest("form")!.querySelector(EXPERT_PAGE.submit)!.addEventListener("click", () => {
      order.push("submit"); assert.equal(box.textContent, items[0]!.prompt);
    });
    document.querySelectorAll('[data-e2e="output-mode-menu-trigger"]').forEach((button) => button.addEventListener("click", () => assert.fail("mode must stay untouched")));
    assert.equal(canSubmit(document), false);
    assert.throws(() => submitQuestion(document), /unavailable/);
    startConversation(document);
    assert.equal(conversationIsFresh(document), true);
    fillQuestion(document, items[0]!.prompt);
    assert.equal(canSubmit(document), true);
    submitQuestion(document);
    assert.deepEqual(order, ["new", "input", "submit"]);
  });
  it("selects the visible desktop or mobile editor and its own send button", () => {
    const { document, box } = page();
    box.closest('[data-e2e="desktop-initial-screen-input-wrapper"]')!.setAttribute("hidden", "");
    const mobile = document.querySelector('[data-e2e="desktop-initial-screen-mobile-input"]')!;
    mobile.removeAttribute("hidden");
    const editor = mobile.querySelector<HTMLElement>(EXPERT_PAGE.question)!;
    assert.equal(questionBox(document), editor);
    let sent = false;
    mobile.querySelector(EXPERT_PAGE.submit)!.addEventListener("click", () => { sent = true; });
    fillQuestion(document, "Generic mobile question"); submitQuestion(document);
    assert.equal(sent, true); assert.equal(box.textContent, "");
  });
  it("uses native insertText when supported", () => {
    const { document, box } = page();
    const selection = { removeAllRanges() {}, addRange() {} };
    document.getSelection = () => selection as unknown as Selection;
    document.createRange = () => ({ selectNodeContents(node: Node) { assert.equal(node, box); } }) as Range;
    document.execCommand = (command, _ui, text) => {
      assert.equal(command, "insertText"); box.textContent = text!; return true;
    };
    fillQuestion(document, "Generic native edit");
    assert.equal(box.textContent, "Generic native edit");
  });
  it("fills when the page shows no output-mode menu, and when the menu says Standard", () => {
    const { document, box } = page();
    assert.equal(box.closest("form")!.querySelector('[data-e2e*="mode"]'), null);
    fillQuestion(document, "Generic question");
    assert.equal(box.textContent, "Generic question");
    box.textContent = ""; box.setAttribute("data-empty", "true");
    addModeMenu(box, " Standard ");
    fillQuestion(document, "Generic question", true);
    assert.equal(box.textContent, "Generic question");
  });
  it("refuses to fill in another mode without clicking its dropdown", () => {
    const { document, box } = page();
    const mode = addModeMenu(box, "Other mode");
    mode.addEventListener("click", () => assert.fail("must never click the mode dropdown"));
    assert.throws(() => fillQuestion(document, "Generic question"), /Switch Expert AI to Standard, then retry/);
    assert.equal(box.textContent, "");
  });
  it("ignores empty zero-height modal shells with client rects instead of throwing ACCESS_HELP", () => {
    const { document, box } = page();
    Object.defineProperty(document, "defaultView", { configurable: true, value: {
      getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }),
    } });
    const shells = [...document.querySelectorAll<HTMLElement>(".ec-modal")];
    assert.equal(shells.length, 5);
    for (const shell of shells) {
      assert.equal(shell.children.length, 0);
      assert.ok(shell.hasAttribute("tabindex"));
      assert.equal(shell.getClientRects().length, 1);
      assert.equal(shell.getClientRects()[0]!.height, 0);
    }
    assert.equal(questionBox(document), box);
    assert.doesNotThrow(() => startConversation(document));
  });
  it("keeps existing access and popup messages for visible dialog children in zero-height shells", () => {
    const dialogFixture = readFileSync(new URL("./fixtures/extension/expert-ai-open-popup.html", import.meta.url), "utf8");
    for (const selector of [...EXPERT_PAGE.access.split(", "), ...EXPERT_PAGE.popup.split(", ")]) {
      const { document, box } = page();
      const shell = document.querySelector<HTMLElement>(selector)!;
      shell.innerHTML = dialogFixture;
      const dialog = shell.firstElementChild as HTMLElement;
      dialog.getClientRects = () => [{ width: 320, height: 160 }] as unknown as DOMRectList;
      const message = selector.includes("signout") || selector.includes("unauthorized") ? ACCESS_HELP : "Close the Expert AI pop-up, then retry.";
      assert.throws(() => questionBox(document), { message });
      dialog.setAttribute("hidden", "");
      assert.equal(questionBox(document), box, "hidden dialog children must not block");
      dialog.removeAttribute("hidden");
      shell.setAttribute("hidden", "");
      assert.equal(questionBox(document), box, "a hidden shell hides its descendants");
    }
  });
  it("a notice with Accept and Decline needs a person: it is named, nothing is filled and nothing is clicked", () => {
    const notice = readFileSync(new URL("./fixtures/extension/expert-ai-notice.html", import.meta.url), "utf8");
    const { document, box } = page();
    const holder = document.createElement("div");
    holder.innerHTML = notice; // under class names the extension has never seen
    document.body.append(holder);
    for (const element of holder.querySelectorAll<HTMLElement>("*")) element.getClientRects = () => [{ width: 320, height: 40 }] as unknown as DOMRectList;
    let clicks = 0;
    document.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => clicks++));
    assert.equal(noticeShown(document), true);
    assert.equal(startScreen(document), "blocked", "not mistaken for a loading or a ready page");
    assert.throws(() => questionBox(document), (error: Error & { kind?: string }) => error.message === NOTICE_HELP && error.kind === "popup");
    assert.throws(() => startConversation(document), { message: NOTICE_HELP });
    assert.throws(() => fillQuestion(document, "Generic question."), { message: NOTICE_HELP });
    assert.equal(clicks, 0, "neither Accept nor Decline nor anything else was pressed");
    assert.equal(box.textContent, "", "nothing was typed");
    // Once a person has answered it, the page is usable again.
    holder.setAttribute("hidden", "");
    assert.equal(noticeShown(document), false);
    assert.equal(questionBox(document), box);
  });
  it("a pop-up the site adds later, under a name the extension has never seen, still stops asking; closed shells never do", () => {
    const { document, box } = page();
    const shell = document.createElement("div");
    shell.className = "ec-some-future-announcement-modal ec-modal";
    shell.getClientRects = () => [{ width: 948, height: 0 }] as unknown as DOMRectList; // closed: an empty, zero-height shell
    document.body.append(shell);
    assert.equal(questionBox(document), box, "a closed shell is not a pop-up");
    shell.innerHTML = readFileSync(new URL("./fixtures/extension/expert-ai-open-popup.html", import.meta.url), "utf8");
    (shell.firstElementChild as HTMLElement).getClientRects = () => [{ width: 320, height: 160 }] as unknown as DOMRectList;
    let clicks = 0;
    document.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => clicks++));
    assert.equal(startScreen(document), "blocked");
    assert.throws(() => questionBox(document), (error: Error & { kind?: string }) => error.kind === "popup" && /pop-up/.test(error.message));
    assert.equal(clicks, 0);
  });
  it("the same notice as a whole page, with no question box, is still a notice and not a sign-in or a slow page", () => {
    const notice = readFileSync(new URL("./fixtures/extension/expert-ai-notice.html", import.meta.url), "utf8");
    const { document } = parseHTML(`<html><body>${notice}</body></html>`);
    Object.defineProperty(document, "defaultView", { configurable: true, value: {} });
    for (const element of document.querySelectorAll<HTMLElement>("*")) element.getClientRects = () => [{ width: 320, height: 40 }] as unknown as DOMRectList;
    assert.equal(startScreen(document), "blocked");
    assert.throws(() => questionBox(document), { message: NOTICE_HELP });
  });
  it("one button alone is not a notice: Accept without Decline, or Decline without Accept, does not stop asking", () => {
    for (const keep of ["accept", "decline"]) {
      const { document, box } = page();
      const holder = document.createElement("div");
      holder.innerHTML = readFileSync(new URL("./fixtures/extension/expert-ai-notice.html", import.meta.url), "utf8");
      holder.querySelector(`[data-fixture="${keep === "accept" ? "decline" : "accept"}"]`)!.remove();
      document.body.append(holder);
      for (const element of holder.querySelectorAll<HTMLElement>("*")) element.getClientRects = () => [{ width: 320, height: 40 }] as unknown as DOMRectList;
      assert.equal(noticeShown(document), false, keep);
      assert.equal(questionBox(document), box);
    }
  });
  it("blocks a non-zero-size shell itself and ignores zero-width shells", () => {
    const { document, box } = page();
    const shell = document.querySelector<HTMLElement>(".ec-signout-modal")!;
    shell.getClientRects = () => [{ width: 320, height: 160 }] as unknown as DOMRectList;
    assert.throws(() => questionBox(document), { message: ACCESS_HELP });
    shell.getClientRects = () => [{ width: 0, height: 160 }] as unknown as DOMRectList;
    assert.equal(questionBox(document), box);
  });
  it("requires an initial screen and an empty editor after starting a conversation", () => {
    const { document, box } = page();
    box.closest(EXPERT_PAGE.initialScreen)!.removeAttribute("data-e2e");
    box.setAttribute("aria-label", "Continue conversation...");
    assert.equal(conversationIsFresh(document), false);
    assert.throws(() => fillQuestion(document, "question"), /empty new conversation/);
  });
  it("stops for visible access modals, missing controls, and invisible tabs before a click", () => {
    for (const scenario of ["sign-in", "missing-submit", "missing-new", "hidden", "unfocused", ...EXPERT_PAGE.access.split(", "), ...EXPERT_PAGE.popup.split(", ")]) {
      const { document } = page(); let clicks = 0;
      document.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => clicks++));
      if (scenario === "sign-in") document.querySelectorAll(EXPERT_PAGE.question).forEach((node) => node.remove());
      if (scenario.startsWith(".")) { const modal = document.createElement("div"); modal.className = scenario.slice(1); modal.getClientRects = () => [{ width: 320, height: 160 }] as unknown as DOMRectList; document.body.append(modal); }
      if (scenario === "missing-submit") document.querySelector(EXPERT_PAGE.submit)!.remove();
      if (scenario === "missing-new") document.querySelectorAll(`${EXPERT_PAGE.newConversation}, ${EXPERT_PAGE.sidebarNewConversation}`).forEach((node) => node.remove());
      if (scenario === "hidden") Object.defineProperty(document, "visibilityState", { value: "hidden" });
      if (scenario === "unfocused") document.hasFocus = () => false;
      assert.throws(() => startConversation(document), /Sign in|pop-up|unavailable|visible/);
      assert.equal(clicks, 0, scenario);
    }
  });
  it("automatic focus relaxation preserves Standard and popup checks", () => {
    const { document, box } = page();
    Object.defineProperty(document, "visibilityState", { value: "hidden" });
    document.hasFocus = () => false;
    const mode = addModeMenu(box, "Other mode");
    assert.throws(() => fillQuestion(document, "Generic question", true), /Standard/);
    assert.equal(box.textContent, "");
    const shell = document.querySelector<HTMLElement>(".ec-welcome-modal")!;
    shell.getClientRects = () => [{ width: 500, height: 200 }] as unknown as DOMRectList;
    assert.throws(() => startConversation(document, true), /pop-up/);
  });
  it("falls back to a visible sidebar new-conversation control", () => {
    const { document } = page(); let clicked = false;
    document.querySelector(EXPERT_PAGE.newConversation)!.setAttribute("hidden", "");
    document.querySelector(EXPERT_PAGE.sidebarNewConversation)!.addEventListener("click", () => { clicked = true; });
    startConversation(document); assert.equal(clicked, true);
  });
  it("uses only the last answer and waits for its copy action bar", () => {
    const { document } = page(); const answers = document.querySelector("#answers")!;
    answers.innerHTML = answerFixture;
    assert.ok(answerContainer(document));
    answers.innerHTML += answerFixture;
    const last = answers.lastElementChild!;
    last.querySelector(EXPERT_PAGE.complete)!.remove();
    assert.equal(answerContainer(document), null, "older completed answer must not be returned");
  });
  it("reads title/section sources outside the answer and restores the drawer's open state", async () => {
    const sourceFixture = readFileSync(new URL("./fixtures/extension/expert-ai-sources.html", import.meta.url), "utf8");
    for (const initiallyOpen of [false, true]) {
      const { document } = page(); document.querySelector("#answers")!.innerHTML = answerFixture;
      const container = answerContainer(document)!;
      const button = container.querySelector(EXPERT_PAGE.sourcesButton)!;
      let opened = 0; let closed = 0;
      function installDrawer() {
        document.body.insertAdjacentHTML("beforeend", sourceFixture);
        document.querySelector(EXPERT_PAGE.drawerClose)!.addEventListener("click", () => {
          closed++; document.querySelector(EXPERT_PAGE.drawer)!.remove(); button.setAttribute("aria-pressed", "false");
        });
        button.setAttribute("aria-pressed", "true");
      }
      button.addEventListener("click", () => { opened++; installDrawer(); });
      if (initiallyOpen) installDrawer();
      const result = await readAnswerWithSources(container, "https://example.org/local-fixture");
      assert.deepEqual(result.references, [
        { title: "Generic clinical topic", section: "Initial approach", type: "topic" },
        { title: "Generic clinical topic", section: "Follow-up", type: "topic" },
      ]);
      assert.equal(Boolean(document.querySelector(EXPERT_PAGE.drawer)), initiallyOpen);
      assert.equal(opened, initiallyOpen ? 0 : 1); assert.equal(closed, initiallyOpen ? 0 : 1);
      assert.doesNotMatch(result.text, /sources:|101|102,103/);
    }
  });
  function rightPanePage() {
    const { document } = page();
    document.querySelector("#answers")!.innerHTML = answerFixture;
    document.body.insertAdjacentHTML("beforeend", readFileSync(new URL("./fixtures/extension/expert-ai-right-pane.html", import.meta.url), "utf8"));
    Object.defineProperty(document, "defaultView", { configurable: true, value: {
      getComputedStyle: (element: HTMLElement) => ({ display: "block", visibility: element.style.visibility || "visible" }),
    } });
    for (const element of document.querySelectorAll<HTMLElement>("*")) {
      element.getClientRects = () => [{ width: 428, height: element.matches(".ec-modal") ? 0 : 20 }] as unknown as DOMRectList;
    }
    const container = answerContainer(document)!;
    const button = container.querySelector<HTMLElement>(EXPERT_PAGE.sourcesButton)!;
    const pane = document.querySelector<HTMLElement>('[data-e2e="right-content-pane-slide-container"]')!;
    let opened = 0; let closed = 0;
    function showPane() {
      pane.style.visibility = "visible";
      pane.classList.add("right-content-pane-slide-container--open_fixture");
      pane.querySelector('[class*="source-text-line--topic-ti"]')!.textContent = "Current generic topic";
      pane.querySelector('[class*="source-text-line--section-"]')!.textContent = "Current section";
      button.setAttribute("aria-pressed", "true");
    }
    button.addEventListener("click", () => { opened++; showPane(); });
    pane.querySelector('[data-e2e="right-content-pane-close-btn"]')!.addEventListener("click", () => {
      closed++; pane.style.visibility = "hidden";
      pane.classList.remove("right-content-pane-slide-container--open_fixture");
      button.setAttribute("aria-pressed", "false");
    });
    pane.querySelector('[data-e2e="fab-expy-source-card-button"]')!.addEventListener("click", () => assert.fail("must not open individual sources"));
    return { document, container, button, pane, showPane, clicks: () => ({ opened, closed }) };
  }
  for (const initiallyOpen of [false, true]) {
    it(`reads the right pane when initially ${initiallyOpen ? "open" : "closed"} and restores its state`, async () => {
      const h = rightPanePage();
      if (initiallyOpen) h.showPane();
      const result = await readAnswerWithSources(h.container, "https://example.org/local-fixture");
      assert.deepEqual(result.references, [{ title: "Current generic topic", section: "Current section", type: "topic" }]);
      assert.equal(h.pane.style.visibility, initiallyOpen ? "visible" : "hidden");
      assert.equal(h.button.getAttribute("aria-pressed"), String(initiallyOpen));
      assert.deepEqual(h.clicks(), { opened: initiallyOpen ? 0 : 1, closed: initiallyOpen ? 0 : 1 });
      assert.ok(h.pane.querySelector('[data-e2e="fab-expy-source-card-button"]'), "closing retains cards");
    });
  }
  it("ignores the closed right pane's stale cards while reading an open drawer", async () => {
    const h = rightPanePage();
    h.document.body.insertAdjacentHTML("beforeend", readFileSync(new URL("./fixtures/extension/expert-ai-sources.html", import.meta.url), "utf8"));
    for (const element of h.document.querySelectorAll<HTMLElement>("*")) {
      element.getClientRects = () => [{ width: 428, height: element.matches(".ec-modal") ? 0 : 20 }] as unknown as DOMRectList;
    }
    h.button.setAttribute("aria-pressed", "true");
    const result = await readAnswerWithSources(h.container, "https://example.org/local-fixture");
    assert.deepEqual(result.references.map((reference) => reference.title), ["Generic clinical topic", "Generic clinical topic"]);
    assert.equal(h.pane.style.visibility, "hidden");
    assert.deepEqual(h.clicks(), { opened: 0, closed: 0 });
  });
  it("refuses an open right pane belonging to another answer without changing it", async () => {
    const h = rightPanePage(); h.showPane(); h.button.setAttribute("aria-pressed", "false");
    await assert.rejects(readAnswerWithSources(h.container, "https://example.org/local-fixture"), /other answer/);
    assert.equal(h.pane.style.visibility, "visible");
    assert.deepEqual(h.clicks(), { opened: 0, closed: 0 });
  });
  it("rejects a changed answer and closes the right pane opened for Send", async () => {
    const h = rightPanePage();
    h.button.addEventListener("click", () => h.container.remove());
    await assert.rejects(readAnswerWithSources(h.container, "https://example.org/local-fixture"), /answer changed/);
    assert.equal(h.pane.style.visibility, "hidden");
    assert.deepEqual(h.clicks(), { opened: 1, closed: 1 });
  });
  it("preserves optional source IDs and safe links without opening the cards, and closes on parse failure", async () => {
    const sourceFixture = readFileSync(new URL("./fixtures/extension/expert-ai-sources.html", import.meta.url), "utf8");
    const { document } = page(); document.querySelector("#answers")!.innerHTML = answerFixture;
    const container = answerContainer(document)!; const button = container.querySelector(EXPERT_PAGE.sourcesButton)!;
    let malformed = false;
    button.addEventListener("click", () => {
      document.body.insertAdjacentHTML("beforeend", sourceFixture);
      button.setAttribute("aria-pressed", "true");
      const card = document.querySelector(EXPERT_PAGE.sourceCards)!;
      if (malformed) {
        card.removeAttribute("aria-label"); card.querySelector('[class*="topic-title"]')!.remove();
      } else {
        card.setAttribute("data-pmid", "12345"); card.setAttribute("data-doi", "10.1234/fixture");
        card.insertAdjacentHTML("beforeend", '<a href="https://example.org/source">Link</a>');
      }
      card.addEventListener("click", () => assert.fail("individual source cards must not be opened"));
      document.querySelector(EXPERT_PAGE.drawerClose)!.addEventListener("click", () => document.querySelector(EXPERT_PAGE.drawer)!.remove());
    });
    const result = await readAnswerWithSources(container, "https://example.org/local-fixture");
    assert.equal(result.references[0]!.url, "https://example.org/source");
    assert.equal(result.references[0]!.pmid, "12345"); assert.equal(result.references[0]!.doi, "10.1234/fixture");
    malformed = true;
    await assert.rejects(readAnswerWithSources(container, "https://example.org/local-fixture"), /source title/);
    assert.equal(document.querySelector(EXPERT_PAGE.drawer), null);
  });
  it("keeps drug names, drops nudges and chrome, and omits unmapped citation IDs", () => {
    const { document } = page(); document.querySelector("#answers")!.innerHTML = answerFixture;
    const container = answerContainer(document)!;
    const result = readAnswer(container, "https://example.org/local-fixture");
    assert.match(result.text, /Example medicine/);
    assert.doesNotMatch(result.text, /\[sources:|101|102,103/);
    assert.doesNotMatch(result.text, /Thinking|disclaimer|Suggested follow-up|Copy|Sources/);
    assert.deepEqual(result.references, []);
    assert.ok(container.querySelector('[data-e2e="nudge"]'), "reading must not mutate the page");
  });
});

describe("extension learner-action controller", () => {
  it("pairs, reads the queue, submits once, and only then marks asked; a second ask is refused", async () => {
    const h = harness();
    assert.equal(h.calls.length, 0, "construction never starts a query");
    await h.controller.ask("a");
    assert.deepEqual(h.calls.map((c) => c.path), ["ping", "queue", "queue/a/asked"]);
    assert.equal(h.submissions.length, 1);
    assert.equal(h.state().active?.phase, "asked");
    assert.ok(h.calls.every((c) => c.auth === "Bearer fixture-token"));
    await assert.rejects(h.controller.ask("b"), /current answer first/);
    assert.equal(h.submissions.length, 1);
  });
  it("keeps access failures queued, copies the prompt, and permits a learner retry of that item", async () => {
    const h = harness({ pageResult: { ok: false, submitted: false, error: "Sign in and use the university network." } });
    await assert.rejects(h.controller.ask("a"), /Sign in/);
    assert.equal(h.state().active?.phase, "manual");
    assert.equal(h.calls.some((c) => c.path.endsWith("/asked")), false);
    assert.deepEqual(h.copies, [items[0]!.prompt]);
    await assert.rejects(h.controller.ask("a"), /Sign in/);
    assert.equal(h.submissions.length, 2, "only a second explicit action retries");
  });
  it("never retries an uncertain submission and survives service worker restart", async () => {
    const h = harness();
    h.ports.submit = async () => { throw new Error("port closed after click"); };
    await assert.rejects(h.controller.ask("a"), /did not confirm/);
    const restarted = new ExtensionController(h.ports);
    assert.equal(h.state().active?.phase, "uncertain");
    await assert.rejects(restarted.ask("a"), /current answer first/);
    await restarted.answer(answer, false);
    assert.equal(h.state().active, undefined);
  });
  it("ends cleanly when the page proves nothing was filled, e.g. a sign-in screen: item stays queued and the next question can be asked", async () => {
    const h = harness({ pageResult: { ok: false, submitted: false, untouched: true, error: "Sign in to Expert AI and use the university network, then retry." } });
    await assert.rejects(h.controller.ask("a"), /Nothing was sent.*still queued.*sign in.*click Ask in Expert AI again/is);
    assert.equal(h.state().active, undefined, "no blocking current-question binding");
    assert.match(h.state().notice!, /sign in.*click Ask in Expert AI again/is);
    assert.equal(h.calls.some((c) => c.path.endsWith("/asked")), false);
    assert.deepEqual(h.copies, [], "the learner's clipboard is not touched");
    h.ports.submit = async (_tab, item) => { h.submissions.push({ id: item.id, requestId: "" }); return { ok: true, submitted: true }; };
    await h.controller.ask("b");
    assert.deepEqual(h.submissions.map((s) => s.id), ["a", "b"]);
    assert.equal(h.state().active?.phase, "asked");
  });
  it("a clean stop restores the manual question the learner had chosen before asking", async () => {
    const h = harness({ pageResult: { ok: false, submitted: false, untouched: true, error: "Sign in." } });
    await h.controller.manual("a");
    await assert.rejects(h.controller.ask("a"), /Nothing was sent/);
    assert.equal(h.state().active?.phase, "manual");
  });
  it("ends cleanly when the tab goes away before the page began filling", async () => {
    const h = harness({ neverBegan: true });
    h.ports.submit = async () => { throw new Error("The message port closed before a response was received."); };
    await assert.rejects(h.controller.ask("a"), /Nothing was sent.*still queued/);
    assert.equal(h.state().active, undefined);
    assert.equal(h.calls.some((c) => c.path.endsWith("/asked")), false);
    h.ports.submit = async () => ({ ok: true, submitted: true });
    await h.controller.ask("b");
    assert.equal(h.state().active?.phase, "asked");
  });
  it("ends cleanly when Expert AI cannot even be opened", async () => {
    const h = harness();
    h.ports.focusExpert = async () => { throw new Error("Could not open Expert AI. Copy the prompt instead."); };
    await assert.rejects(h.controller.ask("a"), /Nothing was sent.*Could not open/s);
    assert.equal(h.state().active, undefined);
    assert.equal(h.submissions.length, 0);
  });
  it("stays uncertain when the tab is lost after the page began, but release and a fresh pick still work", async () => {
    const h = harness();
    h.ports.submit = async () => { throw new Error("port closed after the page began"); };
    await assert.rejects(h.controller.ask("a"), /did not confirm/);
    assert.equal(h.state().active?.phase, "uncertain");
    await assert.rejects(h.controller.ask("a"), /current answer first/);
    assert.match(describePhase("uncertain"), /release/i);
    await h.controller.release();
    assert.equal(h.state().active, undefined);
    await h.controller.manual("a");
    assert.equal(h.copies.at(-1), items[0]!.prompt);
  });
  it("stays uncertain when the extension cannot tell whether the page began", async () => {
    const h = harness();
    h.ports.submit = async () => { throw new Error("port closed"); };
    h.ports.closeAttempt = async () => { throw new Error("worker restarted"); };
    await assert.rejects(h.controller.ask("a"), /did not confirm/);
    assert.equal(h.state().active?.phase, "uncertain");
  });
  it("turns a cut-off 'starting' binding into an uncertain one the learner can release", async () => {
    const h = harness();
    await h.ports.write({ active: { item: items[0]!, requestId: "old", phase: "starting", tabId: 7 } });
    await assert.rejects(h.controller.ask("b"), /cut off/);
    assert.equal(h.state().active?.phase, "uncertain");
    await h.controller.release();
    await h.controller.ask("b");
  });
  it("blocks overlapping actions, including while a page submit is pending", async () => {
    let resolve!: () => void;
    const h = harness({ delaySubmit: new Promise<void>((r) => { resolve = r; }) });
    const first = h.controller.ask("a");
    await assert.rejects(h.controller.ask("b"), /already in progress/);
    await assert.rejects(h.controller.release(), /already in progress/);
    resolve(); await first;
    assert.equal(h.submissions.length, 1);
  });
  it("returns text and reference links; only Send & ask next starts the next queued item", async () => {
    for (const next of [false, true]) {
      const h = harness();
      await h.controller.ask("a");
      const binding = h.state().active!;
      await h.controller.answer(answer, next, { tabId: 7, requestId: binding.requestId });
      assert.deepEqual(h.calls.find((c) => c.path === "queue/a/answer")?.body, answer);
      assert.deepEqual(h.submissions.map((q) => q.id), next ? ["a", "b"] : ["a"]);
      assert.equal(h.state().active?.item.id, next ? "b" : undefined);
    }
  });
  it("does not turn a successful answer return into a retry when opening the next question fails", async () => {
    const h = harness(); await h.controller.ask("a");
    h.ports.submit = async () => ({ ok: false, submitted: false, error: "unverified page" });
    const result = await h.controller.answer(answer, true);
    assert.match(result.nextError!, /unverified page/);
    assert.equal(h.state().active?.item.id, "b");
    assert.equal(h.state().recovery, undefined);
    assert.equal(h.calls.filter((c) => c.path === "queue/a/answer").length, 1);
  });
  it("rejects stale tab/question bindings before sending an answer or chaining", async () => {
    const h = harness(); await h.controller.ask("a");
    await assert.rejects(h.controller.answer(answer, true, { tabId: 8, requestId: h.state().active!.requestId }), /older question/);
    await assert.rejects(h.controller.answer(answer, true, { tabId: 7, requestId: "old" }), /older question/);
    assert.equal(h.calls.some((c) => c.path.endsWith("/answer")), false);
  });
  it("retains an offline answer and copies it; no next question runs until a successful return", async () => {
    const options = { fail: "queue/a/answer" };
    const h = harness(options); await h.controller.ask("a");
    await assert.rejects(h.controller.answer(answer, true), /not running/);
    assert.equal(h.state().recovery?.kind, "answer");
    assert.match(h.copies[0]!, /Fixture answer[\s\S]*https:\/\/example.org\/guideline/);
    assert.equal(h.submissions.length, 1);
    options.fail = "";
    await h.controller.answer(answer, false);
    assert.equal(h.state().recovery, undefined);
  });
  it("keeps title/section sources in offline recovery, clipboard and editable reference lines", async () => {
    const options = { fail: "queue/a/answer" }; const h = harness(options);
    const topicAnswer: Answer = { text: "Generic answer", references: [{ title: "Generic topic", section: "Initial approach", type: "topic" }] };
    await h.controller.ask("a");
    await assert.rejects(h.controller.answer(topicAnswer, false), /not running/);
    assert.deepEqual(h.state().recovery, { kind: "answer", answer: topicAnswer });
    assert.match(h.copies[0]!, /Generic topic — Initial approach/);
    assert.deepEqual(referenceLines("(topic) — Generic topic — Initial approach", topicAnswer.references), topicAnswer.references);
    options.fail = ""; await h.controller.answer(topicAnswer, false);
    assert.deepEqual(h.calls.at(-1)!.body, topicAnswer);
  });
  it("accepts manual copy/paste-back without submitting to any page", async () => {
    const h = harness(); await h.controller.manual("a");
    assert.equal(h.state().active?.phase, "manual");
    assert.equal(h.submissions.length, 0);
    assert.equal(h.copies[0], items[0]!.prompt);
    await h.controller.answer(answer, false);
    assert.equal(h.calls.some((c) => c.path === "queue/a/answer"), true);
  });
  it("sends highlights with page metadata and retains them when the app is offline", async () => {
    const options = { fail: "highlights" };
    const h = harness(options);
    const highlight = { text: "A selected guideline passage", title: "Guideline", url: "https://example.org/guideline.pdf" };
    await assert.rejects(h.controller.highlight(highlight), /not running/);
    assert.deepEqual(h.state().recovery, { kind: "highlight", highlight });
    options.fail = ""; await h.controller.highlight(highlight);
    assert.deepEqual(h.calls.at(-1)?.body, highlight);
    assert.equal(h.submissions.length, 0);
    assert.equal(h.state().recovery, undefined);
    await assert.rejects(h.controller.highlight({ text: "x", url: "file:///private/a.pdf" }), /HTTP/);
    await assert.rejects(h.controller.highlight({ text: "x".repeat(20001), url: "https://example.org" }), /20,000/);
  });
  it("release only clears local binding; app entries are never automatically dismissed", async () => {
    const h = harness(); await h.controller.manual("a"); await h.controller.release();
    assert.equal(h.state().active, undefined);
    assert.deepEqual(h.calls.map((c) => c.path), ["queue"]);
  });
});

describe("extension fill permission", () => {
  it("grants the page permission once, only to its own tab, and refuses after the attempt was closed", () => {
    const attempts = new Attempts();
    attempts.open("r1", 7);
    assert.equal(attempts.begin("r1", 8), false, "another tab");
    assert.equal(attempts.begin("nope", 7), false, "unknown request");
    assert.equal(attempts.begin("r1", 7), true);
    assert.equal(attempts.close("r1"), false, "once begun it can never be called untouched");
    attempts.open("r2", 7);
    assert.equal(attempts.close("r2"), true);
    assert.equal(attempts.begin("r2", 7), false, "a late page cannot start after the extension gave up");
    assert.equal(attempts.close("r1"), false, "an older request is forgotten, so it stays uncertain");
    assert.equal(new Attempts().close("r2"), false, "after a worker restart nothing is provable");
  });
});

describe("extension config and transport boundaries", () => {
  it("uses the default global fetch with a browser-compatible receiver", async (t) => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const ping = { ok: true, app: "learnharness", apiVersion: 1, authenticated: true };
    t.mock.method(globalThis, "fetch", function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
      if (this !== undefined && this !== globalThis) {
        throw new TypeError("Failed to execute 'fetch' on 'ServiceWorkerGlobalScope': Illegal invocation");
      }
      calls.push({ url: String(input), init });
      return Promise.resolve(Response.json(String(input).endsWith("/ping") ? ping : { ok: true }));
    });
    assert.throws(() => Reflect.apply(globalThis.fetch, {}, ["http://127.0.0.1:47615/v1/ping"]), /Illegal invocation/);
    const api = new VerifyApi({ ...DEFAULT_CONFIG, token: "fixture-token" });
    assert.deepEqual(await api.ping(), ping);
    const highlight = { text: "Fixture passage", url: "https://example.org/guideline" };
    await api.highlight(highlight);
    assert.deepEqual(calls.map(({ url, init }) => [url, init?.method]), [
      ["http://127.0.0.1:47615/v1/ping", "GET"],
      ["http://127.0.0.1:47615/v1/highlights", "POST"],
    ]);
    assert.ok(calls.every(({ init }) => new Headers(init?.headers).get("Authorization") === "Bearer fixture-token"));
    assert.equal(calls[1]!.init?.body, JSON.stringify(highlight));
  });
  it("accepts only HTTP loopback app addresses and the exact Expert AI HTTPS origin", () => {
    assert.equal(validateConfig({ ...DEFAULT_CONFIG, appUrl: "http://localhost:9999/" }).appUrl, "http://localhost:9999");
    for (const appUrl of ["https://127.0.0.1:47615", "http://example.org", "http://127.0.0.1:47615/api", "http://user:secret@localhost", "http://localhost/?token=x"]) {
      assert.throws(() => validateConfig({ ...DEFAULT_CONFIG, appUrl }));
    }
    for (const expertUrl of ["http://ai.uptodate.com", "https://ai.uptodate.com.evil.org", "https://example.org"]) {
      assert.equal(isExpertUrl(expertUrl), false); assert.throws(() => validateConfig({ ...DEFAULT_CONFIG, expertUrl }));
    }
  });
  it("surfaces API guard errors and incompatible or unpaired ping replies", async () => {
    for (const data of [{ ok: false, error: { message: "bad pairing token" } }, { ok: true, app: "learnharness", apiVersion: 2, authenticated: true }, { ok: true, app: "learnharness", apiVersion: 1, authenticated: false }]) {
      const api = new VerifyApi(DEFAULT_CONFIG, (async () => Response.json(data)) as typeof fetch);
      await assert.rejects(api.ping(), /pairing|version 1|token/i);
    }
    assert.deepEqual(referenceLines("https://example.org/a\n\n https://example.org/b "), [{ url: "https://example.org/a" }, { url: "https://example.org/b" }]);
  });
  it("manifest keeps content scripts exclusive to Expert AI; other pages use selection context menus", () => {
    const manifest = JSON.parse(readFileSync(new URL("../extension/manifest.json", import.meta.url), "utf8"));
    assert.equal(manifest.manifest_version, 3);
    assert.deepEqual(manifest.content_scripts[0].matches, ["https://ai.uptodate.com/*"]);
    assert.equal(manifest.content_scripts[0].all_frames, false);
    // `scripting` exists only so the worker can re-add its own content.js to an Expert AI tab that was
    // loaded before an extension reload. Host access stays limited to Expert AI and the loopback app.
    assert.equal(manifest.permissions.includes("scripting"), true);
    assert.deepEqual(manifest.host_permissions, ["https://ai.uptodate.com/*", "http://127.0.0.1/*", "http://localhost/*"]);
    assert.doesNotMatch(readFileSync(new URL("../extension/worker.ts", import.meta.url), "utf8"), /executeScript\([^)]*\b(func|code)\b/);
    assert.equal(manifest.permissions.includes("tabs"), false);
    assert.equal(manifest.externally_connectable, undefined);
    assert.equal(manifest.web_accessible_resources, undefined);
  });
});


it("builds a self-contained unpacked extension in a temporary folder", async () => {
  const out = mkdtempSync(path.join(tmpdir(), "lh-extension-build-"));
  try {
    await buildExtension(out);
    const manifest = JSON.parse(readFileSync(path.join(out, "manifest.json"), "utf8"));
    for (const file of [manifest.background.service_worker, manifest.action.default_popup, manifest.options_ui.page, ...manifest.content_scripts[0].js, "popup.js", "options.js", "clipboard.html", "clipboard.js", "style.css"]) {
      assert.equal(existsSync(path.join(out, file)), true, file);
    }
    for (const name of ["worker", "content", "popup", "options", "clipboard"]) {
      const code = readFileSync(path.join(out, `${name}.js`), "utf8");
      assert.doesNotMatch(code, /import\s.*from|require\(/, "bundles must not rely on Node or remote imports");
    }
    assert.doesNotMatch(readFileSync(path.join(out, "content.js"), "utf8"), /Bearer|fetch\(/, "content script cannot call the local API or access the pairing token");
  } finally { rmSync(out, { recursive: true, force: true }); }
});

describe("what the page proves about a prompt", () => {
  const prompt = "Generic question about\nmanagement of condition x.";
  it("treats the prompt in the conversation, in any whitespace, as sent", () => {
    const { document } = page();
    document.querySelector("#answers")!.innerHTML = `<section><p>Generic question about</p><p>management of condition x.</p></section>`;
    assert.equal(promptEvidence(document, prompt).verdict, "sent");
  });
  it("treats the prompt still in the start screen's composer, with no answer, as not sent", () => {
    const { document, box } = page();
    box.textContent = prompt; box.setAttribute("data-empty", "false");
    assert.equal(promptEvidence(document, prompt).verdict, "not-sent");
    clearDraft(document);
    assert.equal(box.textContent, "");
    assert.equal(promptEvidence(document, prompt).verdict, "unknown", "an empty page proves nothing either way");
  });
  it("will not call a prompt unsent once any answer exists, or when only part of it is there", () => {
    const { document, box } = page();
    box.textContent = prompt;
    document.querySelector("#answers")!.innerHTML = answerFixture;
    assert.equal(promptEvidence(document, prompt).verdict, "unknown");
    const other = page();
    other.box.textContent = "Generic question about";
    assert.equal(promptEvidence(other.document, prompt).verdict, "unknown");
    assert.equal(promptEvidence(other.document, "  ").verdict, "unknown");
  });
});
