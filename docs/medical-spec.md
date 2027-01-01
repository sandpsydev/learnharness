# LearnHarness Medical — fork spec

Status: **approved by owner** (through Phase 9, 2026-10-30). The build plan is implemented through Phase 9 on the fork.

This is a **build plan**: what to change in the LearnHarness code and prompts to make the medical version. The running app never reads this file.

## Learner profile (design target)

- Clinical-year medical student. The aim is broad, deep medical understanding: becoming a better doctor with less friction and time spent. Exams are checkpoints along the way, not the goal: Thai NL 1/2/3 and USMLE. Practice questions follow the shared NL/USMLE single-best-answer vignette style.
- Studies from PDF lecture slides and PDF textbooks. Long-term spacing lives in Anki.
- Teaching language: **English only**. Prompts address the learner as **"you"**.

## Phase 1 — Prompt changes (no code)

### 1.1 Pronoun rewrite
All prompt fragments (`src/agent/system-prompt.md`, `src/agent/prompts/**`) and tool descriptions: "he/his/him" → "you/your".

### 1.2 Medical accuracy tiers — replaces `shared/15-accuracy.md`
| Tier | Covers | Rule |
|---|---|---|
| Settled | anatomy, physiology, pathophysiology, classic signs, drug mechanisms | Learner's PDFs are ground truth. No citations. Existing "verify on doubt" rule applies. |
| Changing | management, first-line drugs, doses, guideline thresholds, screening schedules | Must be grounded in a source and cited inline (short tag: guideline + year, or book + page). Source order: current international guidelines / UpToDate-level evidence → learner's PDFs → textbooks. Unsourced management facts are explicitly flagged "unverified". |
| Conflict | learner's PDF disagrees with current international guidance on management | Teach the international answer; note the PDF's version and that local/exam answers may differ. |

Cost guard: citations only on Changing-tier facts — never on settled science.

### 1.3 Arbitrary facts — new teacher fragment `teacher/06-medical-facts.md`
Amends the method (`05-method.md`) for medicine:
1. **Derive everything that has a "why"** — first principles as now.
2. **Real rationale when one exists** for non-derivable facts (why a cutoff sits where it does: the trial, the statistic, the history). **Never invent a rationale.**
3. If still arbitrary: state it plainly, mark it **[memorise]**, and suggest it for Anki export.
4. **Mnemonic policy:** no first-letter acronyms ("I WATCH DEATH" style). Memory hooks are reserved for *discriminating look-alikes*: disease A vs B, drug X vs Y — built on the one or two high-yield differentiating features, ideally mechanistic. *Widened on 2026-12-19 (see "Teaching that stays"): still no acronyms, but a hook may also be a mechanism chain that regenerates a list, or a pattern that orders scattered facts; at most one a step.*

### 1.4 Bedside endpoint — added to `teacher/20-teaching.md`
Every mechanism chain ends at its clinical consequence: the sign, lab finding, imaging finding, drug effect or exam buzzword it produces.

### 1.5 Practice vignettes — added to `practice/10-doctrine.md`
- Two new demand formats, mapped onto existing modes:
  - **Single-best-answer MCQ** (NL style: stem + 5 options) — natural fit for *discrimination*; distractors are the live confusables.
  - **Free-response next-step** (diagnosis / next best investigation / management in own words) — *recall* or *composition*.
- Out of scope (owner): lab/ECG/image interpretation, long-case MEQ, separate interactive case mode.

## Phase 3 — Clickable MCQ (code)

- `problem` tool schema (`src/agent/tools/practice.ts`): optional `options` (exactly 5, A–E) + `correctOption` + per-option `optionRationale` (hidden until conclude, like `modelSolution`).
- Practice UI (`components/`): A–E options alongside the existing thinking field. **Select, then Submit** (owner decision): clicking picks an option and it can be changed; a Submit button sends the chosen option plus the thinking text as a claimed answer.
- On conclude: reveal correct option and why each distractor is wrong.
- Grading stays the agent's (hint ladder, miss classification unchanged).

## Phase 4 — Knowledge graph tags (code)

The existing graph (propositions + reasoning chains, linked to their sessions) is kept as is; two optional fields are added to each node.

- **Organ system** (one or more): Cardiovascular, Respiratory, Renal/Urinary, GI/Hepatobiliary, Endocrine, Reproductive/Obstetrics, Neurology, Psychiatry, Musculoskeletal, Dermatology, Haematology/Oncology, Infectious disease/Immunology, General principles (pharmacology, biochemistry, genetics, biostatistics). Multi-system facts carry several (e.g. diabetic nephropathy → Endocrine + Renal).
- **Fact type** (one): mechanism, clinical feature, diagnosis/investigation, management, memorise.
- **Assigned by** the extraction step (`src/agent/subagents/extraction.ts`) when it saves propositions, and by notes import. First assignment sticks, like the node name; the learner can edit both on the node's detail card.
- **Graph view:** current layout unchanged (owner decision); add filter chips for system and fact type.
- **Downstream:** Anki uses the system tag to pick the deck (`LearnHarness::Cardio`, …); practice can target "management facts in Renal", etc.
- Existing nodes without tags stay valid (fields optional); a one-off "tag existing nodes" action back-fills them.

## Phase 5 — Anki export (code)

- **Trigger:** on demand only — a "Make Anki cards" action on (a) a session, (b) selected graph nodes, (c) a library PDF section.
- **Generation:** a background sub-agent (Workbench job) drafts cards; learner reviews/edits/deletes in a review panel before push.
- **Card types:** Cloze; Basic Q/A; Mechanism "why" (chain on back); Mini-vignette (2–3 line stem → diagnosis/next step). Content kinds: mechanism, DDx, labs, approach, management, [memorise] facts.
- Same mnemonic policy as 1.3. Management cards carry their source tag.
- **Delivery:** AnkiConnect (`http://127.0.0.1:8765`) — push to a running Anki desktop. Clear error when Anki/AnkiConnect isn't running.
- **Organisation:** deck per system (`LearnHarness::Cardio`, `::Renal`, …, chosen by the agent, overridable on export); tags: `lh::topic::…`, `lh::type::{ddx,labs,approach,mechanism,management,memorise}`, `lh::session::<id>`.
- Duplicate guard: skip cards whose front already exists in the target deck (AnkiConnect `canAddNotes`).

## Phase 6 — PDF library (code)

- **Import once:** Settings → Library: add PDFs (slides, textbooks). **Copied into the app's data dir** (owner decision), so moving or renaming the originals never breaks citations; one index per book.
- **Image-heavy pages, asked per PDF** (owner decision): at import, choose "text only" (fast, free) or "ChatGPT vision describes image-heavy pages" (slower, uses Plus quota). Textbooks are usually text-rich; slides are the main case.
- **SlideScribe lectures (manual import, owner decision):** the learner's SlideScribe project (`~/work/firstmate/projects/slidescribe`) writes one Markdown note per lecture into its vault (`vault/SlideScribe/<course>/<lecture>.md`). Frontmatter includes `title`, `course`, `source_pdf`, `slide_count`; the body has one `## Slide N: [title]` section per PDF page with *Takeaway*, *On the slide* (vision description), *Explained*, *Key terms* and *Links*, plus ▶ timestamps, ⭐ lecturer-stressed and ⚠ / "(AI read — verify)" marks.
  - Settings → Library → "Import SlideScribe note": pick the `.md`; the app finds its PDF via `source_pdf` (or asks), copies both, and indexes **per slide section** (no vision pass needed; SlideScribe already did it).
  - Citations read "<lecture title>, slide N".
  - **Trust:** the whole note counts as the learner's material, ground truth for the settled tier (owner decision). The note's own ⚠ / "(AI read — verify)" marks are kept and shown when that passage is cited.
  - SlideScribe notes never feed the knowledge graph (owner decision); library search only.
- **Indexing:** page text via existing `pdf-ops`; chunk by page/section; keyword index + embeddings from a small embedding model that runs locally on the Mac (free, offline, no API key; upstream removed its provider embedder). TOC/outline captured where the PDF has one.
- **Agent tool:** `library_search(query)` → ranked passages with `book + page`; `library_read(book, pages)`. Available to prober, teacher, practice, and Anki generator.
- Teacher grounds settled-tier teaching on the learner's books when relevant and cites `book p.N` when it does.
- Indexing a large textbook takes a few minutes once, with a progress bar; no money cost.

## Phase 7 — Explain my miss (owner-approved 2026-10-29)

You bring in a question-bank question you got wrong (UWorld, AMBOSS, NL past papers). The tutor finds the one gap behind the miss, teaches only that gap, and checks it with a twin question.

- **Entry:** an "Explain my miss" action on the new-session screen starts a teaching session (kind `teach`, so graph extraction runs as normal) in the miss flow. **One missed question per session** (owner decision).
- **Input (owner decision: both):** paste the question text, or paste a screenshot straight into the chat box with Cmd+V. A pasted image is saved into the data dir and attached through upstream's file-attachment and image path, so the model sees it. Dragging a screenshot file in also works. The learner says which option they chose. The correct answer and the bank's explanation are optional. A pasted explanation is just another source: management claims in it still follow the accuracy tiers (1.2).
- **Flow:**
  1. Read the question, then ask why you picked your answer: one short question, with a follow-up only if needed. Never explain before hearing your reasoning.
  2. Name the root gap in one line, using the practice miss classes in plain words: missed a clue in the stem (cue), confused look-alikes (discrimination), knew it but slipped in the steps (execution), careless, or missing underlying knowledge (structural).
  3. Teach only that gap, with the normal teacher method: derive, end at the bedside, a look-alike hook for discrimination misses, accuracy tiers and citations for management, and the library first where it's relevant.
  4. **Twin question (owner decision):** one fresh single-best-answer vignette testing the same concept from a different angle, clickable A–E as in Phase 3. If it's missed, reteach once from the new angle.
- **The bank's content:** it is never copied word for word into graph nodes, session titles or cards. Concepts are written in the tutor's own words. Question text and screenshots stay in the local data dir.
- **Not included (owner decisions):** no batch mode, no automatic Anki offer (the existing session "Make Anki cards" action still works), no miss log.

## Phase 8 — Pocket mode (owner-approved 2026-10-29)

The learner uses LearnHarness from their phone on the ward, while the Mac at home does the work. The quick parts are on the phone; the heavy parts stay on the Mac.

- **Connection:** one command on the Mac turns phone access on. It runs the app in browser mode, listening on 127.0.0.1 only and never 0.0.0.0, on a fixed port. It keeps the Mac awake while phone access is on and prints the phone link. The phone reaches it through **Tailscale Serve** (tailnet-only HTTPS) on its own port, 4443 by default (`--share-port` changes it), so it can sit next to another app that uses the normal HTTPS address; never **Funnel** (public). It refuses only if Funnel is on for its own port or something else already uses that port, and on Ctrl+C it switches off only its own port. Browser mode has no login, so tailnet-only is the security boundary. The desktop app's per-window API lock stays as it is.
- **One graph:** phone and Mac share the same data. While pocket mode is on, the Mac also uses the browser-mode link instead of the desktop app. Two servers never write the same data dir at once.
- **On the phone:**
  1. **Capture inbox (build first):** type a question or topic in seconds (the phone keyboard's dictation works). Text only: no photo or file attachments (owner decision, patient privacy), and a "no patient identifiers" reminder on the box. Captures show on the Mac's home screen as "Tonight's questions". One tap starts a teaching session on one; captures can be marked done or deleted. A capture can also be started right away from the phone.
  2. **Quick practice:** a short tap-to-answer A–E round from the learner's graph, filterable by organ system (e.g. the current rotation).
  3. **Short sessions:** start or continue a teaching session, laid out for a phone screen (including Explain my miss).
  4. **Expert AI queue:** see the waiting questions and what automatic asking is doing; asking stays at the Mac. *Since 2027-01-01 it also has three presses (Try again, Skip this question, Clear old questions); see "Unattended Expert AI".*
- **Stays on the Mac:** asking Expert AI (Chrome extension), the Anki review panel, PDF and SlideScribe import, the graph view, and settings.
- **Cost:** none. Tailscale's free personal plan; the models still run on ChatGPT Plus.

Undecided details are the crew's call, listed in the PR. For example: the port, how the launcher finds and reuses the desktop app's data folder, how it refuses to start while the desktop app is running, the capture storage format, and the phone breakpoints.

## Phase 9 — Faster, deeper teaching (owner-approved 2026-10-30)

Goal: harder and faster. Time goes where the learner's understanding is thin, and every question sits at the edge of what they can do. Kept deliberately simple, with one planning procedure and one pacing principle, so the tutor adapts by judgment rather than by tuned settings. Probing is unchanged.

- **Probe verdict:** `probe_done` records a status for each area: **hold**, **shaky** or **gap**. The plan is built from it.
- **Planning procedure:** every plan is presented in the same short shape:
  1. **Goal:** one sentence on what the learner will be able to do at the end, framed at the bedside (recognise, explain, decide).
  2. **Already yours:** what the probe shows the learner holds. Never re-taught; at most one test-out question each. Taught only if that question is missed.
  3. **To build:** the gaps on the path to the goal, ordered by clinical weight (danger and first move first), each with a one-line reason it matters at the bedside.
  4. **Optional deeper:** worthwhile off-path items, listed but not taught unless the learner picks them.
  5. **Rough time** for the plan.
  An emphasis request picks from Optional or reshapes the goal; it never stacks extra steps on top. If it clashes with the probe ("you're already strong there"), the tutor says so in one line before changing the plan.
- **Sources at planning time:** when the library covers the topic, the tutor checks the learner's lecture slides and books for what their faculty emphasises, and may add a To-build item the probe missed. A book's chapter outline never becomes the plan: books set accuracy and emphasis, not scope.
- **Depth matches scope:** a broad topic (for example a lecture covering many conditions) gets a solid overview: the shared framework that ties the conditions together, and for each condition the must-know points, core pathophysiology and basic management. It is never a vague list. Conditions that deserve more are offered as deep dives, which the learner can send to Tonight's questions. A single-condition topic goes all the way down. The tutor judges which kind a topic is.
- **Symptomatology, not just vignettes (owner, 2026-12-19):** an "approach to <symptom or sign>" topic is built around the symptom: what it is and why it happens, the causes to think of (by age group where that matters), the history and examination features that separate them, the red flags, and the first work-up. A disease lesson also covers how the disease presents and how to tell it from its look-alikes at the symptom level. Pre-tests and checks mix symptom-first questions (from a symptom or finding: the likely causes, the feature that separates two, the red flag, what to ask or examine next) with clinical vignettes; the mix widens, the number of questions and the lesson length do not change. *Taken further on 2026-12-19 (see "Teaching that stays"): on an approach-to-symptom topic the warm-up, the plan and the questions all work from the symptom.*
- **Pacing principle — every answer moves the edge:**
  - **Right and confident:** the next question goes up the ladder, harder and more real-world. Apply it to a new case; then a case with a twist (a comorbidity, a drug, a misleading clue); then a real ward decision (what you do now, what you watch for, when you call your senior). A right answer earns a harder question, not more of the same.
  - **Wrong or unsure:** step back, build in smaller steps, then climb again.
  - A pre-test (formerly "prediction") opens the lesson's first To-build step, and a later step only when it starts a new area with several must-know points. Never for material the learner holds. It is a select-all-that-apply question whose correct options are the step's must-know points, so the learner sees what to focus on; its reveal lists every correct option with a one-line why (owner, 2026-12-18).
- **"I know this — test me":** a button on the current step (and the same phrase in chat). It skips the explanation and asks one hard applied question; right moves on, wrong teaches the step.
- **Plan view:** the map shows which nodes are Already yours, To build and Optional.

### Lessons that connect, and move on (owner decisions 2026-11-18)

A scout report (lessons feel like "small pieces of everything", and time goes on waiting) led to four prompt changes. The owner declined a fifth (hard-first, one-turn check sets): the check set, its question count and order, and one question per turn stay exactly as above, because cutting the check step makes guessing and misunderstanding more likely, and the owner would rather spend the time than not fully understand.

- **A plain summary sentence at each step**, in the owner's own style: what was just covered and what comes next ("You've now covered the basic symptoms of hematuria. Next, the most common labs for a patient with gross hematuria."). Headings name the topic plainly ("Labs in gross hematuria"), never an abstract framing. No "X does not establish…, Y does" contrasts for common-sense points; a contrast stays only for two things that are truly confusable (the discriminator move is for real look-alikes). This replaces the "don't announce the choreography" clause in `teacher/20-teaching.md`.
- **No dead "ok" turns.** After the learner's last answer the teacher reacts in one or two sentences that add something the explanation did not, then carries straight on into the next step in the same reply. It stops only for the plan go-ahead, the end of a section, a missed question (so the learner can ask), a choice the learner must make, or a figure or lookup still loading. The learner can type a question at any time.
- **Look-alikes side by side, sections wrapped up.** A look-alike or sibling condition, test or drug goes in the same comparison table as the earlier one, with the same rows (extending the earlier table when it is in the chat). At the end of each plan section the teacher gives a 2-4 line plain summary of what it covered and its key takeaways, not because/so chains. *Replaced on 2026-12-19 by the per-step Remember list (see "Teaching that stays").*
- **The Session recap gains three parts** (below): How it fits together, High-yield to remember, Understand before continuing.
- Out of scope, not decided: letting the teacher read earlier facts from the graph, hard-first test-outs, labelled plan-map edges.

Undecided details are the crew's call, listed in the PR, as usual: for example, the shape of the probe-status field, how the map shows the three groups, and where the button sits.

### Teaching that stays (owner direction 2026-12-19)

The owner's verdict on the lessons so far: the learning experience is good, retention and recall are bad, and revision happens from the session recap and the illness scripts in Obsidian. So the teaching changes in what it leaves behind and in what its checks ask for. Lessons are no longer and the question count is no higher. All of it is guidance in the teacher's and the warm-up's instructions, applied with judgement; nothing is counted or enforced in code. The owner lifted the limit on instruction length the same day ("as long as it's not hard coded").

- **A Remember list ends each step.** One to three lines, nothing new: the points of the step worth carrying out of the lesson, each readable on its own weeks later, cue first and answer second. A mechanism is kept as its chain, a look-alike pair as the one feature that separates them, an arbitrary number or name as itself, marked [memorise]. In a disease lesson each line starts with the illness-script heading it belongs under, so every condition is filed in the same frame as the illness-script notes. The session recap is written from these lines (the recap writer is unchanged; it carries the points over in its own layout). They replace the 2-4 line summary at the end of each plan section, and the prose does not repeat them.
- **One check looks back.** From the second step on, one question of each check set, in place of one of the others, asks for something from an earlier step with nothing in the current step restating it. It is answered from memory instead of from the paragraph just read. This replaces "periodic integration". There is still no recall of earlier lessons at the start of a lesson (owner: "sessions took long enough").
- **Differentials are checked as differentials.** Once a condition's look-alikes have been taught, one question of its sets is a differential question: the answer is the look-alike, or one feature of the case changes and the learner says what the diagnosis now is. The must-know checklist for a condition names "what it is confused with and what tells them apart", matching the Differentials section of an illness script. Past papers stay out of lessons (owner: learning and past-paper practice are separate, to avoid over-fitting).
- **Symptomatology, properly.** On an approach-to-symptom topic the warm-up measures the parts of the approach (why the symptom happens, the causes and how they group, the separating history and examination features, the red flags, the first work-up) and asks from the symptom, not about named diseases; those parts are the plan's To-build items; and every check question of a set but the last is symptom-first: no patient in it, only the symptom or one finding in one or two lines, with the difficulty still rising. Only the last question of a set may be a patient case. In a disease lesson the easy question and one other are symptom-first. This replaces the "about half" share of #64, which only moved the mix from about 10% to about 15%.
- **Memory hooks where they carry weight.** Still no first-letter acronyms. A hook may be a mechanism chain that regenerates a list, the feature that separates look-alikes, or a pattern that orders scattered facts; at most one a step, made from true features, none when nothing true fits.
- **Unchanged:** the check set, its size and one-question-at-a-time order; pre-tests; the plan shape; Expert AI; the recap and illness-script writers.

## Automatic Expert AI (owner-approved 2026-10-30)

The owner chose fully automatic asking and return, removing the earlier click-only and autonomous-browser exclusions after the institutional-access risk and loss of prompt review were explained. `verify_queue` remains the tutor's trigger for management questions it should not answer from memory. The extension polls the paired local queue using Chrome alarms, survives service-worker sleep, and processes one screened prompt at a time in its own background tab without focusing the learner's window. Each question starts a fresh Standard-mode conversation; the dropdown is never changed. Only the queued prompt is sent.

Automatic mode defaults on and has an off switch in extension settings. Sign-in, pop-ups, page failures and uncertain submissions pause it with a toolbar badge and a plain popup notice; it never signs in or resubmits an uncertain question. An untouched question stays queued. Finished answers return with sources through the existing hand-off and notice; manual asking, copy/paste return, Send and highlights stay available. Live checks belong to the owner; development uses generic fixtures only.

### Unattended Expert AI (owner request 2027-01-01)

The learner studies away from the Mac, and a single hiccup used to pause automatic asking until someone clicked Resume there. It now runs with nobody at the Mac:

- **Passing trouble mends itself.** A slow page, a closed tab, a network drop or an app restart is retried after 2, 5 and 15 minutes. If the same question still fails, the next question gets one go: if that fails too the fault is the page or the network, nothing is set aside, and the extension falls back to quiet checks (after 10, 30, 60 and 120 minutes, then every 4 hours); if it goes out, the first question gets one last go and only then is set aside. A question whose sending is uncertain is never sent twice: it is set aside for the learner and the queue goes on. So is one that was sent but got no answer within 30 minutes.
- **Only a real human need stops it:** a sign-in or no-access screen, a pop-up to accept, a hidden window, or a page it no longer recognises. It says which, checks again quietly at the same growing intervals, and carries on by itself once the page works. It never signs in, never clicks a consent, CAPTCHA or security prompt, and never works around an access limit. A sign-in page on another site (where Expert AI sends a signed-out browser) is recognised without any new permission. A notice with Accept and Decline, which can come back after a sign-in, and any other pop-up the site opens, count as needing the learner at the Mac and are never clicked. Sign-in pages expire, so every check and Try again opens a fresh one.
- **Seen and steered from any device.** The Expert AI queue screen says in plain words what is happening (working, last answer, or stopped because of what and what to do) and has Try again, Skip this question and Clear old questions; what the extension actually saw on the page is folded away underneath. On a laptop the screen is opened from the sidebar (Expert AI queue). The controls go through the app's own routes (tailnet-only on the phone link); the extension picks them up at its next check, within about a minute. The extension's loopback API is unchanged in who may call it. Try again also releases a question that was left open by hand in the popup.
- **No backlog.** A question that waited more than 7 days is marked expired and kept, not asked (the extension refuses by itself as well); one sent more than 48 hours ago with no answer is set aside. Nothing is deleted.
- **Gentle.** One question at a time, 5 minutes between questions, at most 20 a day. Only the page itself is used: no private interface, no cookies or sessions moved anywhere.
- **Updates itself.** Every build carries a fingerprint. When an app update rebuilds the extension's folder, the running extension notices and reloads itself between questions, so Chrome never keeps an old worker next to new page scripts.
- **Still needed at the Mac (over remote desktop is fine):** Chrome open with the profile that holds the extension, and the learner's own sign-in when UpToDate asks for it.

## Knowledge organizer (owner request 2026-11-04)

An agent on the graph page that arranges the learner's graph as they ask: create nodes, rename them, edit a node's statement, change its tags, and add, remove or change connections. Open it with **Organize** in the graph's top-right row.

- **Careful by construction.** The learner stays in control. The agent only *proposes*: it looks at the graph with read tools (`graph_overview`, `find_nodes`, `list_nodes`, `get_node`) and hands over a set of changes with `propose_changes`. The panel shows each change as before → after. Nothing is written until the learner presses **Accept**; **Reject** discards it. An applied set can be **undone** while it is the newest one.
- **All or nothing.** A set is checked as a whole, at proposal time and again at Accept against the graph as it is then. Any problem rejects the entire set with the reasons; nothing is half-applied. Rules enforced: ids are minted by the store (the agent refers to a new node by a short `ref`); a connection has at least one premise, existing nodes at both ends, no node as its own premise, no duplicate of an existing connection, no loop, and is not one the graph's own simplification pass would drop as redundant; tags come from the fixed organ-system and fact-type lists (an unknown tag is a rejection, not a silent drop); names are short (80 characters) and statements one sentence (600); a statement the graph already holds is refused as a duplicate. Accept and Undo return 409 while an extraction run is in flight, like deleting a node.
- **Not offered:** deleting or merging nodes (not asked for; a possible follow-up). Moving a fact to another place in the outline (`set_placement`) was added with the outline; see "Textbook outline placement".
- **Prompt** (`src/agent/prompts/organizer/`, same fragment style): organize into the existing structure; use the existing tags, never invent near-duplicates; prefer the learner's wording; look for duplicates before creating; keep medical content unchanged unless asked and never add facts; ask one short question when an instruction is ambiguous.
- **Engine.** A new model role, `organizer`, on the strong slot, run on the existing pi engine and the ChatGPT sign-in; no new provider or key. The learner's request is a foreground request, not a background one.
- **How edits land.** A new node has no session (the learner made it) and its tags are marked learner-edited, so extraction never overrides them; deleting an unrelated session no longer takes such a node with it. A rename or statement edit changes the node's defining ledger line (the old statement stays as an alias). Tag changes append a learner-edit line, as the detail card does. Connections are added, removed or replaced in the chain ledger. Each applied set is journalled as a line-level diff (`data/graph/organizer-history.json`, last 20), so Undo restores the exact lines. Undo refuses, changing nothing, if something else has since edited those lines or built on a node the set created.
- **Files:** `src/core/graph-organizer.ts` (checks, apply, undo), `src/agent/tools/graph-organizer.ts` and `src/agent/subagents/organizer.ts` (agent), `src/server/graph-organizer.ts` and `app/api/graph/organizer/` (service, routes), `components/graph-organizer.tsx` (panel).

## Textbook outline placement (owner request 2026-11-09)

The graph was hard to navigate: the facts were not duplicated, just messy. The owner asked for the order textbooks, courses and Anki decks use: **by system, then disease, then aspect**. Approved design (1–5), with the owner's rule that placing is AI work and automatic: *never ask the owner to place a node*.

- **A place for every fact.** Each node has one primary placement: organ system → topic (a disease or subject) → aspect. Systems are the fixed organ-system list (the same one the Systems index notes use). Aspects are the illness-script slots — risk factors, how it develops, presentation, workup, management, complications — plus **General / other** for facts that fit none. Placement is separate from the Phase 4 tags: tags stay as they are (multi-system, fact type) and are the placer's hints.
- **Canonical topics.** Topics are one app-owned, de-duplicated list. A topic belongs to exactly one organ system. The placer is shown the list and must reuse a topic that means the same thing; on top of that the app itself resolves a new name to an existing topic when it is the same name in any spelling ("small bowel obstruction"), or an unambiguous acronym of one in the same system ("SBO"). Only a genuinely new name mints a topic.
- **Its own ledger.** `data/graph/placements.jsonl`, append-only, beside the graph ledgers; node and chain records are never rewritten. Three line kinds: `topic`, `place` (latest line for a node wins; carries source `placer`/`learner` and confidence), `clear` (a withdrawn placement). Everything shown is derived from it. A node that is deleted just stops being listed. The graph revision includes this file, so the page and the Obsidian copy follow it.
- **Fully automatic, no approval.** `src/server/placement.ts` watches the graph and places whatever is unplaced, in batches of 25, on the new model role `placer` (cheap slot, ChatGPT sign-in, background engine). New facts land after each extraction run; on first start the same pass is the one-time back-fill of the existing facts. "Unplaced" is derived from the ledger and every batch is appended as it returns, so the back-fill is resumable and idempotent, and a placement the learner made in the meantime is never overridden. A best-guess placement is applied like any other and only marked with a small "?" in the outline. A fact the model keeps skipping is parked after two tries in an "Unsorted – <system>" topic, marked low confidence, so a pass always finishes. A missing model or sign-in just waits and a failing model backs off; nothing is ever a modal or a to-do.
- **Revertable.** Every pass is journalled (`data/graph/placer-runs.json`, last 20). Reverting a run appends lines that put each fact back to what it had before (or withdraw it); a fact the learner has moved since is left alone. Withdrawn facts stay out of the automatic pass until "Place again".
- **Organize mode.** Keeps every existing feature and adds the reviewed op `set_placement` (facts, topic, aspect; system only for a new topic): "move all the ileus facts under GI › Small-bowel obstruction › How it develops". The change card shows each fact's place before → after; accept/reject, all-or-nothing validation and undo work as before (the undo journal records the placement lines too). The organizer also gets a `get_outline` tool, and every fact it looks at shows its place.
- **Outline on the graph page.** An **Outline** button opens a contents panel: system → topic → aspect with counts, a search box, and facts. Clicking a branch narrows the graph to those facts (like a filter chip) and frames them, with "Show all" to clear; clicking a fact opens it as a click on its node does. The reasoning lines stay underneath. On a phone the panel is a bottom sheet with thumb-sized rows. A quiet footer says what the placer is doing and offers **Undo** for its last run.
- **Obsidian.** Fact notes live at `LearnHarness/<System>/<Topic>/<fact>.md` (system folder named like the Systems notes, e.g. `GI-Hepatobiliary`); the fact's aspect is in its note and on the topic note. Each topic has an index note `Topic - <name>` listing its facts by aspect in illness-script order; the `Systems/` notes remain maps of content (topics with counts, then facts not yet placed). A fact that is not placed yet stays in `Nodes/` and moves when placed. Moves use the existing rewrite/move logic, so My notes travel verbatim; only app-written notes are moved or removed, a learner's file at a target path is never overwritten, and an emptied topic folder is tidied up (never the app folder, never a folder that still holds a learner file).
- **Not included.** Merging or deleting facts, typed link labels, renaming or merging topics (a topic can be created and used by the organizer; reshaping the topic list is a possible follow-up), and any other navigation feature.
- **Files:** `src/core/contracts/placement.ts`, `src/core/placement.ts`, `src/store/placements.ts`, `src/agent/subagents/placer.ts`, `src/server/placement.ts`, `app/api/graph/placements/route.ts`, `components/graph-outline.tsx`; changes in `src/core/graph-organizer.ts` (+ tool and prompt `organizer/25-placement.md`) and `src/core/obsidian.ts`.

## Finding your way around the graph (owner request 2026-11-09)

The owner's words: the graph shows no duplicated facts, just messy organisation that is hard to navigate. Three aids on top of the outline, chosen from a list of suggestions. All of it is on the graph page, reads the placement data the outline already uses, and calls no model.

- **Topic bubbles (default view).** The graph opens as one bubble per topic, grouped under a faint labelled frame for its organ system, each bubble sized by its fact count with the count inside and the name below. Facts with no place sit in an **Unplaced** bubble. Click a bubble to open it: its facts appear in place (a dashed ring with a header pill, "− Topic · 5"), laid out in aspect order, and the camera frames it. Click the header to close it again; **Collapse all** closes every one. An edge between two closed topics is one edge, drawn heavier when it stands for several; an edge inside a closed topic is not drawn. A chain is drawn in full, junction included, only when every fact in it is visible; otherwise it shows as premise → conclusion between whatever stands for those facts. The layout is computed from the placement (systems packed together, topics packed within each system) and is the same for the same graph, so searching and filtering hide bubbles without moving the rest. It is a fixed layout: nothing drags. A switch at the top of the Outline panel flips between **Topics** and **All facts**, the original graph and layout exactly as before; the choice is remembered on this device. Without placement data the page simply shows All facts.
- **Works with the filters.** Search, tag chips and the outline all still apply: a bubble shows how many of its facts match and disappears when none do. Choosing a topic or aspect in the outline opens that topic; choosing a system frames its bubbles.
- **Focus mode.** Clicking a fact opens its card as before and puts the graph in focus on it: the fact, every fact one edge away and, where that edge runs through a chain, the chain's junction and its other premises and conclusion stay at full strength; everything else fades to a ghost (and its labels go). Facts two steps away fade. A **Focused on … Exit focus** chip sits under the top-right buttons; Esc also leaves; clicking another fact moves the focus; focus ends by itself if a filter hides the fact or its topic is closed. Closing the card or panning does not end it. In the bubble view a neighbour inside a closed topic keeps its bubble at full strength.
- **Breadcrumbs.** A fact's card shows **System › Topic › Aspect** (or "Not placed yet"). Each part is a button that jumps to that branch: it opens the Outline panel with that branch chosen, so the graph narrows and frames it (opening the topic in the bubble view).
- **Recents.** The last eight facts opened (from the graph, the outline or the list itself) are listed under **Recent** at the top of the Outline panel, newest first, to jump back to. Kept per device in the browser (local storage); a fact that has since been deleted drops out.
- **Not included.** Colouring by aspect, a path finder, a lecture filter, merging or deleting facts, link labels.
- **Files:** `components/graph-navigation.ts` (focus neighbourhood, topic grouping, edge merging, layout, breadcrumb and recents helpers — pure), `components/graph-trail.tsx` (breadcrumb, recents list, focus chip, view switch), `components/graph-canvas.ts` (topic bubbles, group frames, focus fade), `components/graph-view.tsx` (wiring), `components/graph-outline.tsx` (switch and recents in the panel).

## Obsidian copy and Review mode (owner request 2026-11-05)

Two linked parts. LearnHarness stays the source of truth; Obsidian is a copy to read and add to. Nothing written in Obsidian ever flows back into the graph, except that the learner's own text under **My notes** is kept.

### A. The live copy of the graph

- **Setting.** Settings → **Obsidian** has one field, the vault folder. The copy is off until it is set. A suggested folder (`~/SlideScribe/vault`, if it exists) is offered with one click and never applied on its own; the app does not guess a vault or create one.
- **Where it writes.** Only inside one app-owned folder, `<vault>/LearnHarness/`. Every other file in the vault is never created, changed or deleted. The write layer (`src/store/obsidian-vault.ts`) refuses any path that leaves the folder, including `..`, absolute paths and a symlink inside the folder that points out. Layout: the outline folders `<System>/<Topic>/` (see "Textbook outline placement"), `Nodes/` (facts not placed yet), `Systems/`, `Illness scripts/`, `Attachments/` (images). Notes the learner adds to that folder are theirs: left alone, and their names are never reused.
- **A note per node.** The node's name is the file name (made safe: no `\ / : * ? " < > | # ^ [ ]`, no hidden or reserved names, at most 90 characters). Two nodes with one name never share a file: the older keeps the plain name, the other gets its id tail, `Preload (0001)`; links show the real name. The statement is the body; older wordings are Obsidian `aliases`; organ systems and the fact type are tags (`system/renal`, `fact/management`); **Because** lists the premises of each chain that concludes at the node and **Leads to** lists what it helps conclude (with its co-premises); a node that came from an imported notes file links back to that lecture note by name (`[[Lecture 4 - AKI]]`). One map-of-content note per organ system (`System - Renal-Urinary`: its topics, then facts not placed yet), plus `System - Untagged` when an unplaced node has no system.
- **App-written notes are marked.** Frontmatter carries `lh_managed: true`, `lh_kind` and `lh_id`. Only such notes are ever rewritten, moved or removed.
- **My notes.** Every note ends with a marker line and a `## My notes` heading. Everything under the marker is the learner's and is carried over verbatim on every rewrite and every rename. If the learner deletes the marker, that note is left untouched from then on (the app can no longer tell their text from its own).
- **Live, no button.** The server watches the graph's revision (the newest ledger write, which moves on extraction, organizer accept/undo, deletion and tag edits alike) and the Settings record. A change schedules a **debounced** sync: 3 seconds after the last change, and at most 20 seconds of waiting under a steady stream. A sync rebuilds the desired notes, compares them with the vault, and writes only what differs, so renaming a node moves its note (keeping My notes) and fixes the links in every note that mentions it. A node that no longer exists has its note removed, but only a note the app wrote. If the learner had written under My notes in it, that text is kept as an ordinary note in `Removed nodes/` instead of being deleted. A sync also runs once at start-up to catch up. Settings shows what the copy is doing, what the last run changed, and a plain error when the folder is missing; "Update notes now" skips the wait.
- **Files:** `src/core/obsidian.ts` (naming, note rendering, My notes, the reconciler), `src/store/obsidian-vault.ts` (the confined vault), `src/server/obsidian.ts` (debounced live sync), `app/api/obsidian/route.ts`, `components/settings/obsidian-section.tsx`.

### B. Review mode: illness scripts

- **A third mode** beside Teach and Practice on the home composer. The learner types one illness ("acute pancreatitis") and sends it: that writes the script, with no session. The panel above the composer lists the scripts written, each marked up to date or out of date, with the **Write scripts for every illness** button, progress, and **Stop**.
- **Do-all.** One script at a time. First the illnesses in the graph are listed (a model pass over the graph in batches of 220 nodes by organ system, each illness with the nodes that belong to it; the list is kept and reused until the graph changes). Scripts that are already up to date are skipped. Progress shows the current illness, a bar, and written / already-current / failed counts. Stop cancels the script in progress (nothing of it is saved) and starts no more. Three failures in a row end the run with the error (a lost sign-in fails every script). Only one run at a time.
- **What a script is.** One long note per illness, organised by illness and not by lecture, in illness-script order: definition; who gets it (epidemiology, risk factors); pathophysiology; presentation (symptoms, signs); differentials; investigations; management; complications and prognosis; high-yield pearls. A mechanism map (a Mermaid flowchart of the learner's own connections among the script's graph notes) sits in the pathophysiology section.
- **Sources, each fact cited.** The scriptwriter reads the graph (`find_nodes`, `get_node`), the library (the existing `library_search` / `library_read`) and the Expert AI answers the learner collected (`expert_search`, `expert_read`). Each claim carries its sources: graph notes as `[[links]]`, library passages as "<lecture>, slide N" or "<book> p.N", Expert AI answers as "UpToDate Expert AI, <date>". The check is mechanical: a citation to a node, page or answer the writer was not shown in that run is refused and the writer must fix it, so a citation cannot be invented.
- **Accuracy tiers carry over.** Management (always) and anything the writer marks as changing-tier needs a library page or Expert AI answer; one resting only on a graph note is allowed but rendered "unverified"; one with no source at all is refused. Settled science may be stated from general knowledge only when plainly marked "general knowledge, not from your sources", never for the changing tier. Where the learner's sources do not cover something, the section carries a **Not in your sources** note instead of filling from memory. Same mnemonic rule as teaching (no first-letter acronyms).
- **Images, only the learner's own.** A script may embed pages or slides of library PDFs that the writer read (at most ten), rendered from the library's own PDF copy at 100 dpi, and at most two app-drawn diagrams made by the existing visual-maker (skipped when no vision model is set or the SVG is not clean). Nothing from UpToDate or the web is ever copied. Images are stored in `LearnHarness/Attachments/` and embedded with `![[file|560]]`.
- **Out of date, never automatic.** A script is marked out of date when a node it was built from changed or was removed, the connections among its nodes changed, or a new node appeared that is plainly about the same illness (named in it, or connected to its nodes). The Review panel says why and offers **Refresh**; the vault note gains an "Out of date" banner. A script is only ever written when asked or by the do-all button, because writing one spends the owner's ChatGPT allowance. Refreshing keeps the learner's My notes. Script notes are never removed by the sync.
- **Engine.** A new model role, `scriptwriter`, on the strong slot, run on the existing pi engine and the ChatGPT sign-in; no new provider, no paid key, no Google or Gemini login. Run as a foreground request (the learner just asked).
- **Where it lives.** LearnHarness keeps its own copy of each script (`data/review/`: the script, its images, the illness list) and renders the vault note from it, so a moved or emptied vault is rebuilt by the next sync without spending anything. Writing scripts needs the vault folder to be set.
- **Files:** `src/core/illness-script.ts` (checks, freshness, rendering), `src/core/contracts/review.ts`, `src/agent/subagents/scriptwriter.ts` and `src/agent/tools/review-sources.ts` (agent), `src/agent/prompts/scriptwriter/`, `src/store/review.ts`, `src/server/review.ts` (runs), `app/api/review/route.ts`, `components/review-panel.tsx`.

## Session recap (owner request 2026-11-16)

A button on a teaching session that writes **one review note for that session** into the Obsidian vault, built only from what the chat covered. It is for revising what a session taught, not one disease (that is an illness script). New name, new folder: nothing here writes to `Illness scripts/` or `SlideScribe/`.

- **The button.** A **Recap** button in the session's top bar, at every width (icon only on a phone). Usable any time, mid-session or after it ends. It opens a small panel: **Write recap** (or **Refresh recap** once one exists), progress while it runs, **Stop**, and a plain error if it fails. When it is done the panel offers **Open in Obsidian** (an `obsidian://open?path=…` link) and shows the note's path. Without a vault folder set it points to Settings → Obsidian, like Review mode. Teaching sessions only (practice sessions have no recap). A session that has taught nothing yet is refused before any model call.
- **Two ways to start one (owner decision 2026-12-20; before this, "Never automatic", decided 2026-11-16).** The learner's own **Recap button**, and the learner's own **done tick** on a lesson (desktop and phone). Nothing else starts a recap: not the automatic conversion of "[Done]" title tags into ticks, not un-ticking, not moving a lesson between folders, not starting the app, and lessons already ticked are not back-filled. One start is one writer call (plus one short search per new picture) on the owner's ChatGPT sign-in (a new model role, `recapWriter`, on the strong slot, run as a foreground request with the existing pi engine). One recap runs at a time; the writer's call is cut off after ten minutes and each picture search after four.
- **The done tick writes the recap (owner, 2026-12-20: "i want it").** The tick itself stays instant and is never refused, delayed or undone because of the recap; the recap is asked for just after the answer goes out. It is the same recap the button writes (same service, writer, pictures, note, vault sync, My notes kept); no second path. It runs only when there is something to write: the lesson has no recap yet, or has gained messages since its last recap (then it refreshes, as a button press would). A recap that is already up to date costs nothing, no model call. Practice sessions have no recap, and a lesson that has taught nothing yet is skipped quietly. **One at a time:** a lesson ticked while another recap runs waits its turn (never refused); ticking the same lesson twice does not queue it twice; un-ticking a waiting lesson takes it out of the line; a recap already running is left to finish (Stop still works). The line of waiting lessons is held in memory only, so a restart drops it: those lessons stay ticked with no recap and the Recap button writes them. **What the learner sees:** under the lesson's title in the session list, a small plain line, "Writing the recap…", "Recap waiting for another one to finish", or "Recap not written: <why>"; the Recap panel keeps its progress, Stop, finished note and Open in Obsidian, and says the run was started by the tick, that the lesson is waiting, or why no recap was written (no vault folder set, no model set, the session too long, a model error) with the Write recap button as the retry. A failure never blocks anything and is never silent. **A switch** in Settings → Obsidian, on by default: "Write the recap when I tick a lesson done" (`obsidian.recapOnDone`); off gives back the button-only behaviour, and lessons still waiting when it goes off are dropped.
- **Only from the chat.** The writer is shown one thing: the session transcript. That is the teacher's explanations, the learner's messages, every check-in and quiz with the learner's answer, the result and the explanation the learner was shown, the real figures and drawn diagrams that appeared, and the Markdown tables, each with a turn number (`[T12]`). It is not shown the graph, the library or the Expert AI answers, and its prompt forbids adding any fact the session did not teach. The check is mechanical, as for illness scripts: every point, miss and self-test question must name turns that exist in the session, and a table or figure must be one the session showed (`K1`, `F1`), or the draft is refused and the writer must fix it. Tables are copied from the record by id, never retyped; a figure's picture, caption and credit come from the record, never from the writer.
- **Pictures (owner addition 2026-11-16).** A recap shows its visual points (anatomy and vascular anatomy, stone or lesion morphology, imaging findings, histology) instead of only describing them. Order: (1) figures that already appeared in the chat are reused; (2) where the chat taught a visual point without a picture, the writer asks for one (at most five new pictures per recap, each naming the turns that taught the point), and the app looks for a real figure through the same finder the lesson uses (the learner's own slides first, then Radiopaedia and the other open sources, with the same credit rules; a picture from any listed source, a journal included, may be shown whatever its licence — see the next point); (3) if no real figure fits and the writer gave a brief, the app draws a simple diagram with the visual maker (skipped when no vision model is set or the SVG is not clean). All of it happens inside the one button press, and the panel shows which picture is being looked for. A lookup that fails or finds nothing only leaves that picture out (the panel says how many were left out); a stop keeps nothing. A found picture's **caption is the writer's**, built from what the session said, never the finder's description, so a caption adds no new fact; its credit line (author, source, licence, or "<lecture>, slide N" for the learner's own slide) comes from the figure record. Images go to `Attachments/` like illness-script images.
- **Pictures show whatever their licence (owner decision 2026-11-18, personal-study use).** The picture finder (lessons and this recap alike) no longer asks for a reusable licence. An outside picture that the finder has looked at and is confident shows the concept is shown from every listed source — NEJM, Lancet, JAMA, BMJ and the other journals, Libre Pathology, PathologyOutlines and the rest — with or without a licence on record. A licence that is found is kept in the credit line; when none is found the credit line still names the author or title, the source and the page, so the original can be found. The credit line is never dropped. Unchanged: the finder looks before it shows and turns a doubtful match into a link; only ids a tool returned are used; only the listed sites are contacted; the learner's own slides come first; and a site that blocks the automated read or download is still given as a link with its one-line note. No new sources.
- **Three review parts (owner decision 2026-11-18).** Right after the Summary the note carries: **How it fits together**, a short paragraph built only from links the session itself stated (left out when it stated none); **High-yield to remember**, the must-remember facts of the session; and **Understand before continuing**, the concepts the session showed must be understood before moving on, including the points behind questions the learner missed or was unsure about. They come only from the chat like everything else: each entry names the turns it comes from and is refused, like a topic point, if a turn is not in the session. Each part is left out of the note when empty, and recaps written before this change simply lack them (a refresh adds them). Same single writer call; the existing sections (topics, misses, self-test, fact notes, My notes) are unchanged.
- **The note.** `<vault>/LearnHarness/Session recaps/<date> <session title>.md`, the date being the day the session started (so the name stays put on a refresh) and the name made safe by the usual rules. English. Frontmatter: `lh_managed`, `lh_kind: recap`, `lh_id` (the session id), `date`, `session` (the title), `tags` (`session-recap` plus the organ systems of the facts the graph holds from this session), `lh_written`. Body: **Summary**; **How it fits together**; **High-yield to remember**; **Understand before continuing**; one section per **topic** the session covered (key points, then the session's tables as the teacher wrote them, then its figures with their credit, images stored in `Attachments/` like illness-script images); **Where you went wrong or were unsure** (the question, what the learner said, the answer as the session gave it); a **Self-test** built from the session's own questions, each answer folded away in a callout; **Fact notes from this session** (links to the graph's own notes for this session, when it has any); then the same My notes marker as every other note.
- **One note per session.** Clicking again rewrites the generated part from the whole chat as it now stands and keeps the learner's My notes; renaming the session and refreshing moves the note, My notes included. The Recap panel says how many messages the session has gained since the last recap.
- **The app's own copy.** `data/recaps/` holds each recap (and its pictures); the vault note is rendered from it by the same live sync, so a moved or emptied vault is rebuilt without spending anything. **The sync never removes a recap note**, even if the session is deleted. The vault write layer's confinement rules are unchanged.
- **Files:** `src/core/contracts/recap.ts`, `src/core/session-recap.ts` (transcript, check, note), `src/agent/subagents/recapwriter.ts` and `src/agent/prompts/recap/` (the writer), `src/store/recaps.ts`, `src/server/recap.ts` (the run), `src/server/obsidian.ts` (the recap notes in the sync), `app/api/chats/[id]/recap/route.ts`, `app/api/chats/[id]/done/route.ts` (the tick), `components/session-recap.tsx`, `components/recap-note-line.tsx` (the list row's line), `components/settings/obsidian-section.tsx` (the switch).

## Figure links (owner request 2026-11-22)

When the teacher's text names a figure that is shown as a figure card in the same chat, the mention is a blue link. Tapping it pops that picture up over the chat — larger, with its caption, "Look for", credit line and source link — so the learner does not scroll back to find it. Closing (X, Esc, or a tap outside) returns to exactly the place they were reading, and focus goes back to the link. The pop-up has a small **Show in chat** action that closes it, scrolls to that card and flashes it. Code only: no prompt and no change to the picture finder.

- **What counts as a mention.** A page, slide or figure number the teacher writes (`p.597`, `library p.708`, `slide 12`, `Fig. 17-21`, `Figure 35.7B`, `panel C`), joined when they sit together (`*Schwartz* 2019, p.597, Fig. 17-21, panel C`). The book's name (italic or plain) must stand just before a page. A figure card's own title also counts for pictures from outside the library. The link covers the whole citation, the italic book name and year included.
- **Which card it names.** Only cards actually in this chat. The book and page must be those on the card's credit title (`<book> p.N`, `<lecture>, slide N`); the figure number and panel letter come from the finder's caption. If the mention states a figure number or panel, a card that states a different one is ruled out. Of the cards left, the best match wins (figure number, then panel/letter); when nothing tells them apart (`*Sabiston* p.857` with three panels on that page) the pop-up shows all of them.
- **What stays plain.** A page with no card in the chat, a different book, a figure number no card shows, a page with no book named, a bare figure number without chapter style (`Figure 3`), a bare number two books share, code, math and existing links.
- **Old chats.** Cards are read from the saved chat, so old chats link too. A card is identified by its delivery message, not by the picture file: the finder caches one picture per page, so several cards of a page can share one file.

## Figure finder: a library miss goes on to the web (owner request 2026-11-22)

The owner asked for a labelled picture of one structure (the lactiferous sinus) and got a textbook card whose own note said the sinus is not labelled, with no web source tried. The point is that the finder picks the most fitting picture for the teaching: a picture already in the chat is fine to show again when it does show what was asked; when it does not, a picture from the internet is wanted. There is no "never show the same picture twice" rule. The rule is held in code (`src/agent/subagents/figure-finder.ts`); the finder's own instructions and the teacher prompts are unchanged.

- **Library first stays the default.** A library picture with nothing lacking is shown straight away, with no web request.
- **A library picture that lacks the main thing goes on to the web first.** When the finder itself marks a library picture as lacking something asked for (`not_shown`) or as doubtful (`confident: false`), and no web source has been tried yet, the app holds it back once and tells the finder to search the web sources it already has (Commons, Europe PMC, site-limited search for Radiopaedia, atlases and journals) for a picture that shows it, and to prefer one that does.
- **Fallback.** If the finder judges the missing part minor it confirms by calling show_image again and the library picture is shown. If the web finds nothing better, or the finder runs out of steps, the held-back library picture is shown as the closest match with what it lacks said plainly.
- Unchanged: look before show, the crop, the credit line, a doubtful match becomes a link, the step budget (16), a partial outside picture is shown as before, and the recap's picture lookups.

## Chat folders and the done tick (owner request 2026-12-18)

A way to browse the teaching list by rotation, with no effect on teaching.

- **Browse only.** Subject, then Topic inside a subject (for example Surgery, then Uro), then chats. Folder names, where a chat sits and the done tick are never sent to the teacher or any other model call, and no instruction text changed. Nothing in `src/agent` reads them (a test pins this).
- **One small file.** Subjects, topics, each chat's place and the done ticks live in `chat-folders.json` in the data folder, never inside the chat records. A folder move or a tick therefore never rewrites a chat file, so it cannot race a running reply (or a reply running in another server process) or lose chat content. A data folder without the file reads as no folders.
- **Nothing disappears.** Chats with no folder, or whose folder was deleted, show under Unfiled. Deleting a subject or topic moves its chats to Unfiled and deletes no chat.
- **Where.** The sidebar's session list (Teaching and All views, not while searching) and the phone home's Browse section. Practice sessions are not filed. Newest first inside every group; groups collapse.
- **New chat in a folder.** The `+` on a subject or topic opens the normal new-lesson draft and files the new chat there.
- **Done tick.** A click marks a chat done or not done; done chats are dimmed, and a toggle hides them. The first list read after upgrading converts a "[done]" tag at the start or end of a title (any case, also "[Done}") into the tick and removes it from the title. The original title stays in the chat file as `titleBeforeDoneTag`. A chat with a running reply is skipped and converted on a later read.
- **Routes** (the UI's own): `GET/POST /api/chat-folders`, `PUT/DELETE /api/chat-folders/[id]`, `PUT /api/chats/[id]/folder`, `PUT /api/chats/[id]/done`; `GET /api/chats` also returns `folders`, and `POST /api/chats` accepts `folder`.

## Lesson quiz (owner request 2026-12-19)

A quiz the owner opens whenever they like, made from the questions a lesson already stored. No schedule: no intervals, due dates, streaks or notifications.

- **What it asks.** The answered teach-phase checks and pre-tests saved in the lesson files (the `quiz` tool's answer record, `QuestionAnswerData`), with their options, right answers and explanations. Not asked: warm-up probes (the `probe` tool, or a quiz answered before the probe concluded), free-recall and teacher questions, skipped or failed calls, practice sessions, past papers. A question asked twice in one lesson (same wording and options) counts once, with its newest answer. Older records are read tolerantly: a missing tool name, role, verdict or option values never stops a question being read, and an unreadable one is skipped.
- **No model.** A round is built from the saved lessons and graded in the browser. Nothing about quizzes reaches the teacher or any model call (a test pins this for `src/agent`), and lesson files are never written (a test compares them byte for byte).
- **A round.** The owner picks 10, 20 or all. Questions last missed or answered "I don't know" come first (the lesson answer or a later quiz answer, whichever is newer; a later right answer clears it), then the rest, each group shuffled. Options are shuffled (a lettered A to E question keeps its order). The question shows first with its options hidden behind "Show options", and "I don't know" works either way. A multi-answer question needs the whole right set, as in a lesson. After each answer: right or wrong and the stored explanation. The end screen gives the score, the missed questions with their explanations, and "Redo missed", which asks exactly those again.
- **Where.** A Quiz button on each teaching lesson, and on each Subject and Topic folder that holds lessons (a mix from its lessons), in the sidebar and the phone home; also "Quiz this lesson" in the lesson's right-click menu and "Quiz" in a folder's options menu. The screen is `/quiz?chat=`, `?topic=` or `?subject=`.
- **What it remembers.** Each answer, in its own small file `lesson-quiz.json` in the data folder (never in a chat file). It is written under a short lock file, re-reading the file inside the lock, then a temp file and rename, so two server processes can write at once without losing an answer. Only the newest 200 rounds are kept. A lesson's row shows plain information such as "last quiz 14/20 - 3 days ago" (the newest full round that touched it; a "Redo missed" round does not replace it, and a round left unfinished counts the questions answered so far). Deleting a lesson drops its quiz answers.
- **Routes** (the UI's own): `GET /api/quiz`, `POST /api/quiz/rounds`, `POST /api/quiz/answers`; `GET /api/chats` also returns each lesson's `lastQuiz`.

## Repo / workflow

- Public GitHub fork of `amosblomqvist/learnharness` under the owner's account; work on branch `medical` (the fork's default branch); `main` mirrors upstream and is merged into `medical` periodically.
- **This spec is the approved plan.** It overrides the repo's "get the plan approved first" rule for anything it covers; workers do not re-ask for approval of what is decided here.
- **Built with Firstmate** (owner's crew system, `~/work/firstmate`): the first mate dispatches each task below to a crewmate in its own worktree.
  - **Delivery: direct-PR into `medical`, auto-merge (`+yolo`)** once checks pass (owner decision). Every PR description says in plain English what it changed and lists every design choice the worker made that this spec didn't settle.
  - **Undecided details:** the worker picks the sensible default, records it in the PR, and doesn't block (owner decision; the owner is mostly away). Only escalate what can't be undone or breaks a decision in this spec.
  - **Gate per PR:** `npm run lint`, `npm run typecheck`, `npm test` green.
  - **Routing:** per the owner's Firstmate dispatch rules (planning → Opus, hard implementation → Sonnet, routine → Codex).

### Task breakdown

| Task id | Scope | Depends on | Notes |
|---|---|---|---|
| `med-prompts` | Phase 1 (1.1–1.5) | none | Prompt files only. |
| `med-graph-tags` | Phase 4 | none | Graph contracts, extraction, notes import, node card, filter chips. |
| `med-practice-filter` | Phase 4 downstream practice: add all shown filtered nodes to the selection; pass system/fact-type context and favour next-step vignettes for management. | `med-graph-tags` | Additive selection in practice-select mode. |
| `med-library` | Phase 6 incl. SlideScribe import | none | New store + tools + Settings UI; local embedding model. |
| `med-verify-app` | Phase 2, app side | none | Evidence routing in prompts/tools; verify queue + provisional marks; local API the extension talks to; PubMed / Europe PMC tools. |
| `med-extension` | Phase 2, Chrome extension | `med-verify-app` | Skeleton, app link, highlight-to-send. **Expert AI page selectors need the owner present** (inspect the logged-in page once). |
| `med-mcq` | Phase 3 | `med-prompts` | Both touch the practice doctrine. |
| `med-anki` | Phase 5 | `med-graph-tags` | Deck per system tag. Owner must have Anki desktop + AnkiConnect (add-on `2055492159`) for the live test. |

Wave A (parallel): `med-prompts`, `med-graph-tags`, `med-library`, `med-verify-app`. Wave B: `med-mcq`, `med-anki`, `med-extension`.

## Evidence sources for the Changing tier

### Routing — the tutor picks the source by question type

| Question type | Source | Run by |
|---|---|---|
| A must-know or good-to-know management or work-up point a current-guidance check would help ("approach to", first-line choice and why) | **UpToDate Expert AI** | extension, automatic by default; manual controls available |
| Exact guideline text, thresholds, dosing tables, recent changes, Thai guidelines | Web search (Tavily free tier; the app's search backend) over open guidelines (NICE, ESC, AHA/ACC, IDSA, KDIGO, GOLD, GINA, WHO, Thai societies) | agent, automatic |
| Primary evidence, trial results, references cited in Expert AI answers | PubMed / Europe PMC official APIs | agent, automatic |

### UpToDate Expert AI loop (Phase 2 — Chrome extension)

- **Queued in moderation (owner, 2026-12-18, then loosened 2026-12-19):** the teacher queues a question when a current-guidance check would help a must-know or good-to-know management or work-up point, and early in a lesson for its main management question, without having to be unsure first; never for regimens, doses or trial data. A lesson heavy on management gets about one to three in all, one with no management none; the app queues at most two per learner message. Prompts are well-formed with patient context and ask for the approach and why, briefly.
- **Non-blocking (owner decision):** teaching continues meanwhile. Management claims taught before their check are marked *provisional* and corrected automatically when the answer arrives.
- **Ask:** automatic mode asks queued questions one at a time in an extension-managed background tab. Manual queue clicks and the shortcut still focus Expert AI and submit a fresh question.
- **Return:** automatic mode returns the finished answer and its sources without a click. "Send to LearnHarness", "Send & ask next" and manual paste-back remain available.
- **After return (automatic):** the tutor compares the answer with what it taught, corrects anything that differs and cites "UpToDate Expert AI, [date]". PMIDs/DOIs in the answer are fetched from PubMed for cross-checking, and key points are offered for Anki.
- **Any page:** highlight text, then "Send to LearnHarness", for guidelines, papers or PDFs open in the browser.
- **Target:** Chrome (Manifest V3; also runs in Edge, Brave, Arc).
- **Access (owner's setup):** Mahidol network (campus ethernet/wifi) plus the learner's own UpToDate sign-in, which stays logged in. Expert AI lives at `https://ai.uptodate.com/?dpRedirect=false`; when logged in, the page opens straight onto the question box. The extension matches `https://ai.uptodate.com/*` only.
- **Page layout (owner screenshot, 2026-10-29):** "Ask a medical question…" box, a response-mode dropdown (default "Standard"), mic button, submit arrow, and a "New conversation" button; the sidebar lists past conversations. The page warns "Do not input any personal data, including PHI", so generated prompts are always generic: never names, hospital numbers or other identifiers, even if the learner mentions a real patient. Expert AI is labelled an experimental Gen-AI pilot, so its answers are still cross-checked against the PubMed references they cite.
- **Conversations (owner decision):** every question starts a fresh conversation ("New conversation" first), so each answer is independent. Each prompt is therefore fully self-contained.
- **Mode (owner decision):** always "Standard"; the extension never touches the dropdown.
- **Not logged in / off network:** if the page shows a sign-in or access screen instead of the question box, the extension does nothing and tells the learner to sign in (or use the uni network); the question stays queued. It checks again by itself now and then (see "Unattended Expert AI").
- **Config:** Expert AI URL (default above); local app address.
- **Maintenance risk:** UpToDate UI changes can break fill/send. Fallback: prompt on the clipboard, manual paste-back.
- OpenEvidence: not integrated (no confirmed public API / eligibility outside US HCPs).

## Models

Owner constraint: **no paid API keys**; run on existing subscriptions (Claude Pro, ChatGPT Plus, Google AI Pro).

- **ChatGPT Plus → every model role inside the app** (teacher, prober, practice, extraction, researcher, vision, organizer, scriptwriter), via the app's native ChatGPT sign-in. Usage counts against the Plus plan's limits.
- **Claude Max → building, and every model role inside the app when there is no ChatGPT sign-in**, through the installed Claude Code CLI signed in with the owner's own Claude account (Settings → Providers → Claude Code). The app has no Claude sign-in of its own and never touches Claude Code's stored login.
- **Google AI Pro → not used by the app** (no API access; the app's Google provider needs a Gemini API key).
- **Embeddings:** local model (Phase 6); the graph itself needs none.
- **Free, no-payment services:** Tavily free-tier key for web search; PubMed / Europe PMC need no key.
- **Google AI Pro must never be connected to pi or this app:** Google suspends accounts whose Gemini CLI/Antigravity logins are used in third-party tools.

### Engine decision (owner, 2026-10-29)

Stay on the existing **pi engine with ChatGPT**. Possible future migration to the Claude Agent SDK only if needed. Known constraints for that day:
- Anthropic requires an API key for third-party apps (no claude.ai login), so a migration does not by itself unlock Claude Pro.
- pi is what provides ChatGPT sign-in and the other providers; dropping it loses them unless both engines are kept.
- The swap seam is the agent layer + `src/server/pi/` bridge; see the upstream precedent in `docs/pi-engine-swap.md`.
- Every medical feature here is built against the engine-neutral seams (tools, prompts, stores), so it carries over unchanged.

## Open items

- Set the Obsidian vault folder, then try the live copy on the real graph, and write the first illness script in Review mode (check the slide images, the "unverified" and "Not in your sources" marks, and that My notes survive a refresh).
- Try Phase 9 in a real teaching session: confirm the probe verdict shifts time toward gaps, an emphasis request reshapes scope, and test-out works on both Mac and phone.

- Complete the first ChatGPT sign-in in the app.
- Add a free Tavily key for web search.
- Push the first reviewed cards to Anki with Anki desktop and AnkiConnect running.
- Check the first live automatic Expert AI run in a background or unfocused tab. The owner has confirmed that Send appears only after the answer finishes in the manual loop.
- Import the first PDF or SlideScribe note into the library.
