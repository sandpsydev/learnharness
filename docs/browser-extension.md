# LearnHarness Medical browser extension

A Manifest V3 extension for Chrome and Chromium browsers (Edge, Brave, Arc),
kept in `extension/`. It speaks only to the paired loopback API described in
[verify-api.md](verify-api.md). Run the matching app version to accept topic
citations that have titles and sections without URLs.

The page adapter uses the owner's 2026-10-29 and 2026-10-30 inspections of the
fresh screen, answered conversation and sources layouts. The owner confirmed
that Send appears only after the answer finishes in the manual loop. The
automated tests use reconstructed generic fixtures only. On 2027-01-02 a build
was also checked live in the owner's Chrome on the Mac, as far as a signed-out
browser allows: the live site sent the managed window to its sign-in address,
the extension called that signed out, told the app, rechecked quietly, obeyed
**Try again** pressed in the app, and reloaded itself after a rebuild. Nothing
was typed into the sign-in page. After the owner signed in, generic test
questions were asked on the live page and their answers and source titles came
back to a scratch copy of the app with nobody at the Mac, so the selectors
above matched the live page on that date. Manual copy/paste remains available.

## Load it in Chrome

1. In the repository, run `npm ci` (if needed), then `npm run extension:build`.
2. Open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**,
   and select this repository's `dist/extension` folder.
3. Pin **LearnHarness Medical** in the toolbar. Open its **Settings**.
4. In the running LearnHarness app, open **Settings → Providers → Browser
   extension → Pairing details**. Copy the address and pairing token into the
   extension settings. Automatic mode defaults on. Save, then choose **Test saved
   connection**. Turn automatic mode off before saving if you want only manual use.
5. Queued tutor questions are now asked and returned automatically. The popup
   still shows the queue, manual controls and any pause notice. Never queue
   personal data or patient identifiers.

After the first install there is normally nothing to click for an update. The
build stamps a fingerprint into the worker and into `build.json`; each minute the
worker compares the two, and when the folder was rebuilt it closes its own Expert
AI window and reloads itself, once per build and never in the middle of a
question. A worker from before this feature (any build older than 2027-01-02)
cannot do that: click **Reload** on its card once, or restart Chrome. An
automatic question left over from before the reload is settled by the worker
without that (see "When an attempt's outcome is lost"). No store
upload or paid account/key is needed. Equivalent extension pages in Edge and
Brave support loading unpacked extensions; Arc uses Chrome's extension UI.

## Automatic mode

The owner approved automatic asking and return on 2026-10-30. Chrome alarms
check the paired local queue once a minute even with the popup closed, waking
the MV3 worker when necessary. Completed answers also notify the worker so they
can return promptly. One question runs at a time, in a normal Chrome window of its
own that the extension opens unfocused (`focused: false`), so it does not take
over the tab you are reading. It cannot be a background tab: Expert AI only
enables Send in a page the browser shows, and a background tab is hidden. Leave
that window open; it may sit behind your other windows. Automatic runs never
activate a tab and never choose a learner-owned conversation. The exception to
"never takes focus": Chrome treats a managed window that is minimized, or on
macOS completely covered by another window, as hidden, and Expert AI will not
enable Send for a hidden page. So before filling, if the page reports itself
hidden, the worker restores the window if it is minimized, focuses it, and waits
up to about five seconds for the page to become visible. Focus stays on the
managed window until Send has been pressed, and is then handed straight back to
the window you were using (so the managed window may cover or flash over your
work for the few seconds of a fill, and not while it waits for the answer). A
page that is already visible is never focused. Likewise, Expert AI's editor
ignores typed text in a window that does not have focus, so if the plain fill is
ignored the page asks the worker for focus for the fill alone. Both only happen
for the managed window and the current automatic question. Subsequent
questions reuse that managed window, starting a fresh conversation each time. If
you close it, the next question opens a new one. A managed page left over from an
older version as a background tab is moved into a window of its own.
The response mode must already read **Standard**; the dropdown is never changed.
Only the screened queue item's prompt is filled, with an additional identifier
check before automatic sending. No other page or app text is sent as a prompt.

The completed answer and its source titles/sections are returned through the
existing app API without a learner click. The app keeps its current notice and
next-turn hand-off. Collection uses the existing copy-action-bar completion
signal and sources controls; it does not open individual source cards.

A page that is still loading or redirecting (for example through a sign-in
address) is given up to 30 seconds to reach Expert AI's start screen before
anything is filled; the extension only calls the window signed out when the page
really shows a sign-in screen, and says "still loading" when it simply was not
ready. Every page failure names the step that failed (finding the question box,
starting a new conversation, inserting the text, enabling Send), never a generic
sign-in message.

What happens when something goes wrong is described under "Running unattended"
below: passing problems are retried, and only a real need for a person stops new
questions. If the app is closed before any question starts, only the local queue
check retries on later alarms, so launching the app after Chrome needs no popup
click. The toolbar shows **!** while stopped; the popup and the app's Expert AI
queue give the plain-language reason. An attempt that never pressed Send, whether
or not the prompt was already typed in, leaves the app question queued and clears
the typed draft and the local binding. A hidden managed page (window minimized or
completely covered) is restored and brought forward first, as described above, so
this is not a pause reason in normal use. Only if the page still is not visible
after that attempt (about five seconds), automatic mode stops without filling
anything and says the page is hidden; it does not ask you to sign in. Un-minimize
or uncover the window; the next quiet check carries on. Nothing is left to release.
Reading a finished answer does not need the window to be visible; if a read
fails while the page is hidden, the window is brought forward once for that read
and focus is handed straight back, instead of pausing. The
extension never signs in, dismisses a site pop-up, or resubmits a question that
may have been sent. **Resume automatic asking** in the popup, **Try again** in
the app, and saving extension Settings with automatic mode on all check again
straight away; none of them is needed, because it also checks again by itself.

If the managed window has drifted to another address, usually because the sign-in
expired, the next question first takes that window back to Expert AI. So signing
in again in any tab is enough. If the site still wants a sign-in, automatic mode
stops as below. The live site sends a signed-out browser to a sign-in address
outside the pages this extension may read. The extension asks for no wider
permission: a managed window that settles on an address it cannot read is what
it calls signed out.

### Running unattended

The Mac stays on and nobody sits at it, so the extension looks after itself.
The numbers live in `extension/pacing.ts`.

- **Gentle on the site.** One question at a time, five minutes between
  questions, at most 20 started in a day. Questions older than seven days are
  never asked (the app lists them under "Too old to ask" and keeps them).
- **Passing problems are retried.** A slow page, a network error, a closed
  window, a worker restart or a page step that failed before Send: the question
  stays queued and is tried again after 2, 5 and 15 minutes.
- **One bad question does not block the rest.** After four failed tries the
  next question gets one go. If that one works, the first gets a last go and is
  then set aside for the learner. If the next one fails too, the page is the
  problem: new questions stop and nothing is set aside.
- **Never sent twice.** A question that may have been sent, but cannot be
  proved either way, is set aside for the learner and the queue moves on. So is
  a question whose finished answer does not show within 30 minutes.
- **Only a real need for a person stops it:** a sign-in or access screen, a
  pop-up or notice, a layout it no longer recognises, a window it cannot make
  visible, or a page it cannot reach after all the tries above. A notice is
  recognised two ways, so a new one is not missed: any open pop-up shell of the
  site (`.ec-modal`, whatever else it is called), and any page that shows both
  an Accept and a Decline control. Such a notice can come back after a sign-in.
  The app then says it needs you on the Mac; nothing is clicked.
- **Sign-in pages expire.** Every quiet check, and **Try again**, sends the
  managed window to Expert AI's own address again, so the site hands out a
  fresh sign-in page; the app tells the learner to press Try again first.
  Signing in in any tab of the same Chrome profile works as well. While stopped it opens
  Expert AI again quietly after 10, 30, 60 and 120 minutes and then every four
  hours, and carries on by itself once the page works. It never signs in and
  never dismisses a prompt.
- **Seen and steered from the app.** Every minute the worker tells the app what
  it is doing (`POST /v1/status`), stopped or not, and picks up what the learner
  pressed there: **Try again**, **Skip this question**. The Expert AI queue
  screen shows it in plain words on any device.

### Recording Send before it is pressed

Just before the page clicks Send it asks the worker to write a durable marker
for that request (`sending`, kept in `chrome.storage.local` beside the attempt).
The click happens only if the marker was accepted. So an attempt with no marker
provably never pressed Send, however it was cut off: an extension reload or
browser restart, a page reload or redirect that replaces the content script, or
a worker restart. For an automatic question the worker then settles it itself
without consulting the page: the attempt is dropped, the question stays queued
and automatic mode asks it again. In the same step the worker refuses any later
marker for that request, so a page script that outlived the decision cannot
press Send for a question that already went back to the queue.

The first cut-off per question is asked again straight away. A second one in a
row counts as a failed try, with a wait before the next (see "Running
unattended"); saving settings or releasing resets the count. If a marker exists,
the click may or may not have happened, and the rules below apply. An attempt
saved by an older version of the extension has no way to show it was unsent, so
it is treated as uncertain too.

### When an attempt's outcome is lost

A worker cut off mid-attempt, a browser restart or an extension reload can leave
an automatic question whose outcome is unknown. If its Send marker was never
written, it is settled without the page, as above. Otherwise the next automatic check looks
at its managed tab instead of pausing straight away. If the tab was loaded
before the extension reloaded, the worker adds its own `content.js` to that tab
once, using the `scripting` permission on Expert AI pages only. The page then
decides, from what it shows:

- **Sent:** the prompt text appears in the conversation (outside the composer,
  ignoring whitespace). The extension marks the question asked in the app,
  collects the finished answer as usual and never submits again.
- **Not sent:** the prompt is still in the start screen's composer and no
  answer exists. The draft is cleared, the question goes back to the queue and
  automatic asking continues, in the same tab. If the same page problem
  repeats, that new attempt counts as a failed try with a wait, so this cannot
  loop.
- **Neither can be proved** (tab closed or navigated away, an empty page, a page
  that is still working after two minutes): the question is set aside for the
  learner and never asked again by itself, and the queue moves on. The app lists
  it under "Set aside for you" with the first, specific reason (for example,
  "Switch Expert AI to Standard") and the note that the window could not prove
  it. From there it can be asked by hand or skipped.

A question you took over manually (Copy prompt, manual Ask) is never probed or
released automatically, and holds the queue while it is open. After 15 minutes
the app says so; **Try again** there sends a saved answer, puts a question that
was only copied back in the queue, and sets aside one that may have been sent.

Uncheck **Automatically ask queued Expert AI questions and return finished
answers** in extension Settings and save to stop automatic work. Manual
controls remain available. Saving pairing addresses or the token still requires
releasing the current question first; the automatic switch can be changed while
an answer is pending. Settings changes share the mutation lock, so an action
already filling, sending or collecting must finish first. Turning automatic
mode back on resumes a pending completed answer without resubmitting it.

## Manual asking, return and highlights

- **Ask in Expert AI**, or **Ctrl+Shift+L on Mac**, **Alt+Shift+L elsewhere**,
  focuses an existing Expert AI tab or opens a visible one, starts a new
  conversation, fills the prompt and submits. If it chooses the managed tab,
  that tab becomes manual and later automatic questions get a separate window.
  Manual fill/send requires the tab
  and window to stay visible/focused. Shortcut settings are at
  `chrome://extensions/shortcuts`. Each question still requires Standard mode.
- **Copy prompt / manual return** binds a queue item and copies its exact prompt.
  This takes manual control of that question until return or release.
  In your own logged-in Expert AI tab, start **New conversation**, keep
  **Standard**, paste and submit yourself. Paste the completed answer into the
  popup, add source titles/sections or URLs (one per line) and the answer page
  URL, then choose **Send to LearnHarness**.
- When a completed answer appears in a bound tab, **Send to LearnHarness** and
  **Send & ask next** remain available. Manual Send requires a real learner click
  in the visible, focused tab. Only the current tab/request can return its answer.
  **Send & ask next** sends this answer, then manually asks the next question.
  A normal manual send starts no query itself; automatic mode may discover the
  next queued item at its next alarm.
- Sources are read from the right pane or bottom drawer, opening it if necessary
  and restoring its previous state. Topic titles and sections are sent; links
  and PMIDs/DOIs are kept when present. Inline source numbers are omitted because
  their mapping to cards is unknown. Drug names remain; suggested questions,
  source pills, thinking details and disclaimers are excluded.
- Select text on a guideline, paper or browser PDF, right-click, then choose
  **Send to LearnHarness**. Only selected text, page URL and title are sent.
  Other pages have no injected content script; the whole document is not read.
  Highlights go to the most recently active teaching session.
- For restricted pages/PDF viewers, use **Send a highlight or PDF passage
  manually** in the popup with the original HTTP(S) URL. Local `file:` and
  browser-internal URLs are not accepted.
- Failed answers are retained for retry before network I/O. Manual failures also
  attempt to copy evidence to the clipboard; automatic runs leave your clipboard
  alone. Reopen the popup to restore saved evidence. Active bindings, managed tab
  IDs and recovery drafts survive worker sleep in browser session storage.
  Recovery drafts and tab IDs clear on browser restart, extension reload/update
  or disable, so save unsent evidence first. An active-question guard persists
  locally: after losing session state, it restores the question as uncertain.
  A manual question holds the queue for review with no trusted tab ID. An
  automatic one keeps its last tab ID only as a place to look; the page itself
  must show the prompt before anything is trusted (see above). This also
  protects a submitted question whose app entry still says queued. Settings,
  token and the guard stay in this profile and do not sync through Chrome.
- **Release current question** clears the local binding, return draft and pause.
  It leaves the app queue entry unchanged. Copy unsent evidence first. Automatic
  mode can then select queued entries again; turn it off before releasing if
  you want to remain in manual control.

All mutations share a lock. Lost submission acknowledgement after filling is
uncertain and never automatically retried. The hidden clipboard document only
contains text being copied and loads no external page. App fetches originate
in the worker with the Bearer token. Content scripts never get the token, and
external messages are not accepted. No remote extension code is loaded.

## Local tests and first live automatic run

`npm run lint`, `npm run typecheck`, and `npm test` cover the extension and
local-only fixtures, including a temporary unpacked build. Fixtures contain
only generic reconstructed content, with no captured questions, answers,
source titles or conversation IDs. Tests need no accounts, keys or live site.

The owner should check this first live automatic run:

1. Rebuild, reload the extension and page scripts, pair it and enable automatic
   mode. Keep the popup closed. Queue two generic management questions.
2. Stay in the study tab (also try focusing another window). Within about a
   minute, a separate Chrome window should open behind or beside your own, start
   a new Standard conversation, fill the exact first prompt and submit once,
   without stealing focus or changing any conversation already open in your own tab.
3. Confirm that streaming finishes before automatic return, that the app shows
   **Expert AI answer received**, and that the next tutor turn gets the answer
   plus source titles/sections. Check both right-pane and bottom-drawer layouts
   when available. The second question should follow in its own fresh conversation.
4. Leave the popup closed long enough for the worker to sleep, then queue another
   question. Confirm it still runs. Repeat with the managed window unfocused, again after closing it (a new one opens),
   again with it completely covered by another window, and again minimized: the
   question should still be filled and sent, the window should come forward only for
   that, and focus should return to the window you were using.
5. Test signed-out access or a site pop-up: nothing should fill or submit, the
   question should stay queued, and **!** plus a clear notice should appear in
   the popup and on the app's Expert AI queue. Sign in/close the pop-up yourself;
   it carries on at its next quiet check, or at once after **Try again**.
6. Turn automatic mode off: queued prompts and completed pending answers should
   wait. Try manual Ask, Copy prompt/manual return, Send and a highlight. Turn
   automatic mode on again to resume. A pending answer must not resubmit its prompt.
7. If the tab fails after submission, confirm the question is set aside, is never
   submitted again, and the next question still goes out.
8. After installing a new extension build over a stuck question, reload the
   extension and wait up to a minute without clicking anything. The leftover
   question should be re-asked, or its answer collected, or (if the tab cannot
   prove it) set aside with the original reason.

Live checks are the owner's to do. An agent opens, automates or reads the live
Expert AI site only when the owner asks for that, as on 2027-01-01 for the
unattended work; even then it never signs in and never answers a consent,
CAPTCHA or security prompt.
