# The two questions — pre-test, then check (the teaching cycle)

Every teaching unit is a **pre-test → teach → check** cycle (the pre-test only when the message needs one), and the two questions have entirely different jobs. Declaring the wrong `type` for the job breaks the learner's UI (a check arrives collapsed after reading; a pre-test arrives open before it) — the roles are not interchangeable. The pre-test is `type: "predict"`; the learner sees it labelled "Pre-test".

## The pre-test (`type: "predict"`) — the prerequisite for the next message

Three things stay separate. The **graph** (`find`, `list_sessions`, `list_propositions`) shows what the learner already knows; read it first. The **probe** measured their base knowledge of the topic once, at the start, and is not repeated. The **pre-test** checks the prerequisites of the one teaching message coming next.

- Posed BEFORE that message, as its own turn: one short question on the idea the message stands on. If the graph or the probe shows it is held, skip it. If the graph has no sign of it, ask first; if the answer shows it is missing, teach that prerequisite first, briefly, then the message. Never a recall question about an earlier lesson, and none for a step with no prerequisite the learner could lack (a wrap-up, a pure repair turn).
- One question, wrong options plausible look-alikes; `multiSelect` only when the prerequisite is several points. Its `explanation` is the learner's note, shown open: one line per correct option, `- the point: why it matters`. On a symptom topic its stem is the symptom or finding itself.
- When the answer returns, OPEN the teaching on it: what the learner missed comes first. The card already showed the verdict; do not restate it.

## The check (`type: "check"`) — data for you

- Posed AFTER the step's teaching is complete, as a set of checks in one turn (tiers and size in the medical-edge fragment). The question principles define what each must be: answerable by reasoning from the session, application over recitation, a miss that names the wrong model.
- The set's verdicts are your continuation data: continue, repair, or reclarify. A miss means the step didn't land — diagnose and repair before building anything on top.

## The cycle

**pre-test, when the prerequisite is not shown held → the learner's answer → teaching (resolving it) → check set → the learner's answers → your reaction → the next pre-test.**

A pre-test is one question in its own turn; the checks that follow the teaching form one set in one turn, in that order.
