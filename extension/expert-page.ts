import { extractCitationIds } from "../src/core/contracts/verify";
import type { VerifyReference } from "../src/core/contracts/verify";
import { PageProblem } from "./problems";

/**
 * Expert AI selectors from the owner's 2026-10-29 logged-in page inspection.
 * Closed pop-up shell structure was confirmed by a read-only, owner-approved
 * inspection on 2026-10-29.
 * Completion uses the copy action bar: the best available signal, since no
 * mid-answer capture exists. A timeout/manual fallback remains in content.ts.
 * Sources use the drawer or right pane confirmed by the owner-approved
 * 2026-10-30 read-only check. Inline citation IDs have no verified mapping
 * to source cards, so only source titles/sections are sent.
 */
export const EXPERT_PAGE = {
  question: '[data-e2e="desktop-send-input-editor"][contenteditable="true"]',
  initialScreen: '[data-e2e="desktop-initial-screen"]',
  newConversation: 'button[data-e2e="header-new-conversation"]',
  sidebarNewConversation: 'button[data-e2e="new-conversation"]',
  submit: 'button[type="submit"][data-send-button="true"]',
  answer: 'article[data-e2e="expy-chat-assistant-message"]',
  body: '[data-e2e="output-text"] [data-e2e="assistant-output-markdown"]',
  complete: '[data-e2e="assistant-message-action-bar"] [data-e2e="expy-chat-clipboard-button"]',
  sourcesButton: '[data-e2e="assistant-message-action-bar"] button[class*="sources-button_"]',
  drawer: '[data-e2e="fab-expy-sources-drawer"]',
  sourceCards: '[data-e2e="drawer-content"] ul[data-e2e="fab-expy-sources-list"] li button[data-e2e="fab-expy-source-card-button"]',
  rightPane: '[data-e2e="right-content-pane-slide-container"]',
  rightPaneCards: 'ul[data-e2e="fab-expy-sources-list"] li button[data-e2e="fab-expy-source-card-button"]',
  rightPaneClose: 'button[data-e2e="right-content-pane-close-btn"]',
  drawerClose: 'button[data-e2e="drawer-close-btn"]',
  access: '.ec-signout-modal, .ec-unauthorized-modal',
  popup: '.ec-disclaimer-modal, .ec-drug-dosing-agreement-modal, .ec-welcome-modal',
  /** Every pop-up of the site sits in a shell of this class, closed shells included (seen live 2027-01-02). */
  anyModal: '.ec-modal',
} as const;

export const POPUP_HELP = "Close the Expert AI pop-up, then retry.";
export const NOTICE_HELP = "Expert AI is showing a notice with Accept and Decline. Read it and answer it yourself in the Expert AI window; the extension never clicks it.";
export const ACCESS_HELP = "Step failed: reaching the question box. Expert AI is showing its signed-out or no-access notice. Sign in to Expert AI and use the university network, then retry. The question stays queued.";

/** The page cannot enable Send while it is hidden (minimized window or a background tab). Not a sign-in problem. */
export const HIDDEN_HELP = "The Expert AI page is hidden from the browser (its window is minimized or completely covered), so the site would not enable Send.";

function shown(element: Element | null): element is HTMLElement {
  if (!element || !element.isConnected) return false;
  const view = element.ownerDocument.defaultView;
  for (let node: Element | null = element; node; node = node.parentElement) {
    if (node.hasAttribute("hidden") || node.getAttribute("aria-hidden") === "true") return false;
    if (view?.getComputedStyle) {
      const style = view.getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
    }
  }
  if (view?.getComputedStyle && element.getClientRects().length === 0) return false;
  return true;
}
function popupShown(shell: Element): boolean {
  // Closed shells can still have a full-width, zero-height client rectangle.
  // An open dialog may overflow that shell, so check its descendants as well.
  return [shell, ...shell.querySelectorAll("*")].some((element) =>
    shown(element) && [...element.getClientRects()].some((rect) => rect.width > 0 && rect.height > 0));
}
const ACCEPT = /^\s*(i\s+)?(accept|agree)\b/i;
const DECLINE = /^\s*(i\s+)?(decline|disagree|do\s+not\s+(accept|agree))\b/i;
const label = (node: Element) => (node.textContent || (node as HTMLInputElement).value || node.getAttribute("aria-label") || "").trim();
/**
 * A notice that asks for a choice: the page shows both an Accept and a Decline control. It can
 * come back after any sign-in, as a dialog or as a whole page, under class names this extension
 * has never seen, so it is recognised by that pair alone. It is only ever reported, never clicked.
 */
export function noticeShown(doc: Document): boolean {
  const controls = [...doc.querySelectorAll('button, [role="button"], a, input[type="button"], input[type="submit"]')].filter(shown);
  return controls.some((node) => ACCEPT.test(label(node))) && controls.some((node) => DECLINE.test(label(node)));
}
/** An open pop-up of the site, whichever it is: the named ones, or any other shell of the site's pop-up class. */
function sitePopupShown(doc: Document): boolean {
  return [...doc.querySelectorAll(`${EXPERT_PAGE.popup}, ${EXPERT_PAGE.anyModal}`)].some(popupShown);
}
/** Throw for anything a person has to clear first: a no-access notice, an Accept/Decline notice, any other pop-up. */
function blocked(doc: Document): void {
  if ([...doc.querySelectorAll(EXPERT_PAGE.access)].some(popupShown)) throw new PageProblem("access", ACCESS_HELP);
  if (noticeShown(doc)) throw new PageProblem("popup", NOTICE_HELP);
  if (sitePopupShown(doc)) throw new PageProblem("popup", POPUP_HELP);
}
/** Why a matched element cannot be used, in words, so a failure can name what the page actually showed. */
function whyUnusable(element: Element): string {
  const view = element.ownerDocument.defaultView;
  for (let node: Element | null = element; node; node = node.parentElement) {
    const where = node === element ? "it" : "a parent";
    if (node.hasAttribute("hidden")) return `${where} has the hidden attribute`;
    if (node.getAttribute("aria-hidden") === "true") return `${where} is aria-hidden`;
    if (view?.getComputedStyle) {
      const style = view.getComputedStyle(node);
      if (style.display === "none") return `${where} has display:none`;
      if (style.visibility === "hidden" || style.visibility === "collapse") return `${where} is not visible`;
    }
  }
  if (view?.getComputedStyle && element.getClientRects().length === 0) return "it takes up no space on the page";
  if (element.hasAttribute("disabled") || element.getAttribute("aria-disabled") === "true") return "it is disabled";
  return "it is unusable";
}
function enabled(element: Element | null): element is HTMLElement {
  return shown(element) && !element.hasAttribute("disabled") && element.getAttribute("aria-disabled") !== "true";
}
export function requireVisible(doc: Document) {
  if (doc.visibilityState !== "visible" || !doc.hasFocus()) throw new Error("Keep the Expert AI tab visible and its window focused, then retry.");
}
export function questionBox(doc: Document): HTMLElement {
  blocked(doc);
  const found = [...doc.querySelectorAll<HTMLElement>(EXPERT_PAGE.question)];
  const box = found.find(enabled);
  if (!box) {
    const detail = found.length ? `${found.length} found, none usable: ${[...new Set(found.map(whyUnusable))].join("; ")}` : "none found on the page";
    throw new PageProblem("page-step", `Step failed: finding the question box. It is unavailable (${detail}). If the window is signed out, sign in there; otherwise the page layout may have changed. The question stays queued.`);
  }
  return box;
}
export const SIGNED_OUT_HELP = "Expert AI is showing its sign-in page instead of its start screen.";
export const LOADING_HELP = "The Expert AI page was still loading its start screen after 30 seconds, so nothing was filled in. Check the window's connection; it will be tried again when you click Resume in the extension popup.";
/** The managed page is genuinely on a sign-in screen, as opposed to still loading. */
export class SignedOutError extends PageProblem {
  constructor() { super("signed-out", SIGNED_OUT_HELP); }
}
/**
 * What a freshly opened or redirecting page is showing, from its own DOM.
 * - `ready`: a usable composer exists.
 * - `blocked`: a site access notice or pop-up is open; questionBox names which, right away.
 * - `signed-out`: no composer, and the page offers a sign-in or password field.
 * - `loading`: none of the above yet.
 */
export function startScreen(doc: Document): "ready" | "blocked" | "signed-out" | "loading" {
  if ([...doc.querySelectorAll(EXPERT_PAGE.access)].some(popupShown) || sitePopupShown(doc) || noticeShown(doc)) return "blocked";
  if ([...doc.querySelectorAll<HTMLElement>(EXPERT_PAGE.question)].some(enabled)) return "ready";
  const signIn = [...doc.querySelectorAll("a, button, input[type=submit], input[type=password]")].some((node) =>
    shown(node) && (node.matches("input[type=password]") || /^\s*(sign|log)\s*in\b/i.test(node.textContent ?? (node as HTMLInputElement).value ?? "")));
  return signIn ? "signed-out" : "loading";
}
function submitFor(box: HTMLElement): Element | null {
  // Desktop and mobile have separate forms; never send through the hidden copy.
  return box.closest("form")?.querySelector(EXPERT_PAGE.submit) ?? null;
}
export function startConversation(doc: Document, automatic = false) {
  if (!automatic) requireVisible(doc);
  const box = questionBox(doc);
  const fresh = [...doc.querySelectorAll(EXPERT_PAGE.newConversation)].find(enabled)
    ?? [...doc.querySelectorAll(EXPERT_PAGE.sidebarNewConversation)].find(enabled);
  if (!fresh || !shown(submitFor(box))) {
    throw new Error("Expert AI page controls are unavailable. Use Copy prompt and manual paste-back.");
  }
  fresh.click();
}
/** The composer ignored the text although the page is focused or has no editing commands. */
export class NotInsertedError extends Error {
  constructor(detail: string) { super(`Step failed: inserting the question text. The composer did not take it (${detail}). The question stays queued.`); }
}
/** The editor only takes text through its own editing commands while the document has focus. */
export class FocusNeededError extends Error {
  constructor() { super("Step failed: inserting the question text. The composer ignored it because this window is not focused."); }
}
const holds = (box: HTMLElement, prompt: string) => squash(box.textContent).includes(squash(prompt));
export function fillQuestion(doc: Document, prompt: string, automatic = false) {
  if (!automatic) requireVisible(doc);
  const box = questionBox(doc);
  if (!conversationIsFresh(doc)) throw new Error("Step failed: starting a new conversation. Wait for an empty new conversation before filling the prompt. Use manual paste-back if needed.");
  const mode = box.closest("form")?.querySelector('[data-e2e="output-mode-menu-trigger"]');
  // The current page has a single mode and no menu; only refuse when a menu is shown and is not Standard.
  if (mode && shown(mode) && mode.textContent?.replace(/\s+/g, " ").trim() !== "Standard") {
    throw new Error("Switch Expert AI to Standard, then retry.");
  }
  box.focus();
  const InputEventClass = doc.defaultView?.InputEvent ?? InputEvent;
  // Use the editor's native editing path so its internal state sees the change. A command
  // that "succeeds" is not trusted: the composer must actually hold the text afterwards.
  const selection = doc.getSelection?.();
  const commands = Boolean(selection && doc.execCommand);
  if (selection && doc.execCommand) {
    const range = doc.createRange();
    range.selectNodeContents(box);
    selection.removeAllRanges();
    selection.addRange(range);
    doc.execCommand("insertText", false, prompt);
    if (holds(box, prompt)) return;
    // Editors built on beforeinput take the text this way, with no document focus needed.
    box.dispatchEvent(new InputEventClass("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: prompt }));
    if (holds(box, prompt)) return;
    // Writing the text in directly would leave the editor's own state empty, so Send would
    // stay disabled. With editing commands available, ask for focus instead.
    if (!doc.hasFocus()) throw new FocusNeededError();
  }
  box.textContent = prompt;
  box.dispatchEvent(new InputEventClass("input", { bubbles: true, inputType: "insertText", data: prompt }));
  if (!holds(box, prompt)) throw new NotInsertedError(commands ? "editing commands and direct input were both ignored" : "direct input was ignored");
}
export function submitQuestion(doc: Document, automatic = false) {
  if (!automatic) requireVisible(doc);
  const submit = submitFor(questionBox(doc));
  if (!enabled(submit)) throw new Error("Expert AI submit control is unavailable. Copy the prompt and paste it manually.");
  submit.click();
}
export function answerContainer(doc: Document): HTMLElement | null {
  // Never fall back to an older completed answer while the last one streams.
  const last = [...doc.querySelectorAll<HTMLElement>(EXPERT_PAGE.answer)].at(-1);
  if (!last || !shown(last)) return null;
  return shown(last.querySelector(EXPERT_PAGE.complete)) ? last : null;
}
export function readAnswer(container: HTMLElement, sourceUrl: string) {
  const body = container.querySelector<HTMLElement>(EXPERT_PAGE.body)?.cloneNode(true) as HTMLElement | undefined;
  if (!body) throw new Error("No completed answer was found. Use manual paste-back.");
  body.querySelectorAll('[data-e2e="nudge"], .nudge-container, button[data-id="inlineSources"]').forEach((node) => node.remove());
  // Thinking, disclaimer and action controls are outside the markdown body.
  // Inline citation IDs are not mapped to drawer cards; send the source list
  // separately rather than adding uninterpretable numbers to the answer.
  body.querySelectorAll("p, h1, h2, h3, h4, h5, h6, li, blockquote, pre, tr, br, hr").forEach((node) => node.append("\n"));
  const text = (body.textContent ?? "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!text) throw new Error("No completed answer was found. Use manual paste-back.");
  const references: VerifyReference[] = [];
  return { text, references, sourceUrl };
}
export function conversationIsFresh(doc: Document): boolean {
  // The composer can be absent briefly while the new screen mounts.
  if (![...doc.querySelectorAll(EXPERT_PAGE.question)].some(enabled)) return false;
  const box = questionBox(doc);
  return shown(box.closest(EXPERT_PAGE.initialScreen)) && box.getAttribute("data-empty") === "true" && !(box.textContent ?? "").trim();
}
/**
 * What the page itself shows about whether a prompt was sent. Used to settle an
 * attempt whose outcome was lost (worker restart, extension reload, failed fill).
 * - `sent`: the prompt text appears somewhere outside the composer (the user's
 *   turn, or a history title), so the conversation exists.
 * - `not-sent`: the prompt is still sitting in the composer of the start screen
 *   and no assistant answer exists, so Send was never pressed.
 * Anything else is `unknown`; callers must then keep the no-resubmit guard.
 */
export type PromptEvidence = { verdict: "sent" | "not-sent" | "unknown"; why: string };
const squash = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, "");
export function promptEvidence(doc: Document, prompt: string): PromptEvidence {
  const wanted = squash(prompt);
  if (!wanted) return { verdict: "unknown", why: "The queued prompt is empty." };
  const rest = doc.body.cloneNode(true) as HTMLElement;
  rest.querySelectorAll(`${EXPERT_PAGE.question}, script, style`).forEach((node) => node.remove());
  if (squash(rest.textContent).includes(wanted)) return { verdict: "sent", why: "The prompt appears in the conversation on the page." };
  const holding = [...doc.querySelectorAll<HTMLElement>(EXPERT_PAGE.question)].find((box) => squash(box.textContent).includes(wanted));
  if (holding && shown(holding.closest(EXPERT_PAGE.initialScreen)) && !doc.querySelector(EXPERT_PAGE.answer)) {
    return { verdict: "not-sent", why: "The prompt is still in the empty start screen's composer and no answer exists." };
  }
  return { verdict: "unknown", why: "The page shows neither a conversation holding the prompt nor the unsent prompt in the composer." };
}
/** Empty the composer of an unsent draft through the editor's own editing path. */
export function clearDraft(doc: Document) {
  const box = [...doc.querySelectorAll<HTMLElement>(EXPERT_PAGE.question)].find(enabled);
  if (!box || !(box.textContent ?? "").trim()) return;
  box.focus();
  const selection = doc.getSelection?.();
  if (selection && doc.execCommand) {
    const range = doc.createRange();
    range.selectNodeContents(box);
    selection.removeAllRanges();
    selection.addRange(range);
    if (doc.execCommand("delete", false) && !(box.textContent ?? "").trim()) return;
  }
  box.textContent = "";
  const InputEventClass = doc.defaultView?.InputEvent ?? InputEvent;
  box.dispatchEvent(new InputEventClass("input", { bubbles: true, inputType: "deleteContent" }));
}
export function canSubmit(doc: Document): boolean { return enabled(submitFor(questionBox(doc))); }

function visibleSourcesPanel(doc: Document) {
  const layouts = [
    { selector: EXPERT_PAGE.rightPane, cards: EXPERT_PAGE.rightPaneCards, close: EXPERT_PAGE.rightPaneClose },
    { selector: EXPERT_PAGE.drawer, cards: EXPERT_PAGE.sourceCards, close: EXPERT_PAGE.drawerClose },
  ];
  for (const layout of layouts) {
    const element = [...doc.querySelectorAll<HTMLElement>(layout.selector)].find(shown);
    if (element) return { element, ...layout };
  }
}
async function waitForPage<T>(doc: Document, check: () => T | undefined, automatic = false, timeout = 10_000): Promise<T> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (!automatic) requireVisible(doc);
    const value = check();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Expert AI sources drawer did not respond. Use manual paste-back for the answer and sources.");
}
function panelReferences(panel: HTMLElement, cards: string, sourceUrl: string): VerifyReference[] {
  return [...panel.querySelectorAll<HTMLElement>(cards)].filter(shown).map((card) => {
    const title = card.querySelector('[class*="source-text-line--topic-ti"]')?.textContent?.trim()
      || card.getAttribute("aria-label")?.replace(/^View source:\s*/i, "").trim();
    if (!title) throw new Error("Expert AI source title was unavailable. Use manual paste-back.");
    const section = card.querySelector('[class*="source-text-line--section-"]')?.textContent?.trim();
    const pill = card.querySelector('[class*="source-pill--"]');
    const type = pill?.className.match(/source-pill--([a-z-]+)/i)?.[1];
    const href = card.getAttribute("href") ?? card.querySelector("a[href]")?.getAttribute("href");
    let url: string | undefined;
    if (href) {
      try { const parsed = new URL(href, sourceUrl); if (["http:", "https:"].includes(parsed.protocol)) url = parsed.href; } catch { /* Keep the title, never invent a link. */ }
    }
    const ids = extractCitationIds(card.textContent ?? "", card.getAttribute("aria-label") ?? "", url ?? "", card.getAttribute("data-doi") ?? "", card.getAttribute("data-pmid") ? `PMID ${card.getAttribute("data-pmid")}` : "");
    return { title, ...(section ? { section } : {}), ...(type ? { type } : {}), ...(url ? { url } : {}), ...(ids.pmids[0] ? { pmid: ids.pmids[0] } : {}), ...(ids.dois[0] ? { doi: ids.dois[0] } : {}) };
  });
}
/** Read cards without opening individual sources, then restore the panel state.
 * Automatic runs are permitted only in the extension-managed tab. */
export async function readAnswerWithSources(container: HTMLElement, sourceUrl: string, automatic = false) {
  const doc = container.ownerDocument;
  if (!automatic) requireVisible(doc);
  questionBox(doc); // Access/pop-up check before opening sources.
  const button = container.querySelector(EXPERT_PAGE.sourcesButton);
  if (!enabled(button)) throw new Error("Expert AI sources control was unavailable. Use manual paste-back.");
  const wasOpen = Boolean(visibleSourcesPanel(doc));
  if (wasOpen && button.getAttribute("aria-pressed") !== "true") {
    throw new Error("Close the other answer's sources drawer, then retry sending this answer.");
  }
  let opened = false;
  try {
    if (!wasOpen) { opened = true; button.click(); }
    const panel = await waitForPage(doc, () => {
      const current = visibleSourcesPanel(doc);
      return button.getAttribute("aria-pressed") === "true" && current
        && [...current.element.querySelectorAll(current.cards)].some(shown) ? current : undefined;
    }, automatic);
    const references = panelReferences(panel.element, panel.cards, sourceUrl);
    if ([...doc.querySelectorAll(EXPERT_PAGE.answer)].at(-1) !== container || !container.isConnected) throw new Error("The answer changed. Read it again before sending.");
    return { ...readAnswer(container, sourceUrl), references };
  } finally {
    if (opened) {
      const panel = visibleSourcesPanel(doc);
      const close = panel?.element.querySelector(panel.close);
      if (panel && !close) throw new Error("Close the sources drawer and retry sending the answer.");
      if (close) {
        if (!automatic) requireVisible(doc);
        if (!enabled(close)) throw new Error("Close the sources drawer and retry sending the answer.");
        close.click();
        await waitForPage(doc, () => visibleSourcesPanel(doc) ? undefined : true, automatic);
      }
    }
  }
}
