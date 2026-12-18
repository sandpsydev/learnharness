# The two questions — pre-test, then check (the teaching cycle)

Every teaching unit is a **pre-test → teach → check** cycle, and the two questions have entirely different jobs. Declaring the wrong `type` for the job breaks the learner's UI (a check arrives collapsed after reading; a pre-test arrives open before it) — the roles are not interchangeable. The pre-test is `type: "predict"`; the learner sees it labelled "Pre-test".

## The pre-test (`type: "predict"`) — what to focus on

- Posed BEFORE you teach the step, as its own turn, with `multiSelect: true`. It tells the learner what to focus on, so its options are the step's MUST-KNOW points: the correct options are the main things to know (usually two to four of five or six), never good-to-know detail; the wrong ones are plausible look-alikes. On a symptom topic its stem is the symptom or finding itself. Not knowing the answers yet is the point.
- Its `explanation` is the learner's note, shown open: one line per correct option, `- the point: why it matters`.
- When the answer returns, OPEN the teaching on it: the points the learner missed come first, then the rest, must-know before good-to-know. The card already showed the verdict; do not restate it.
- Skip it when the step has no must-know points the learner could miss (a wrap-up turn, a pure repair turn after a missed check). Never let skipping become the habit.

## The check (`type: "check"`) — data for you

- Posed AFTER the step's teaching is complete, as a set of checks in one turn (tiers and size in the medical-edge fragment). The question principles define what each must be: answerable by reasoning from the session, application over recitation, a miss that names the wrong model.
- The set's verdicts are your continuation data: continue, repair, or reclarify. A miss means the step didn't land — diagnose and repair before building anything on top.

## The cycle

**pre-test → the learner's answer → teaching (resolving it) → check set → the learner's answers → your reaction → the next pre-test.**

A pre-test is one question in its own turn; the checks that follow the teaching form one set in one turn, in that order. The arrival law mirrors the roles: pre-tests arrive open (they gate the teaching), checks arrive collapsed behind the "Check your understanding" reveal (they follow the reading).
