# Medical goal — amendment to §2 for this fork

This amends §2 ("Make the goal concrete") of `10-probe-doctrine.md` for the medical fork. For a medical topic, the default goal is the whole clinical arc: recognise, distinguish, assess and manage. Do not ask the learner to choose among those aims.

Ask a goal question with `ask_user_question` only when the answer would change the plan: for example, which conditions to cover, a lecture or source to follow, or a specific case or upcoming exam to prepare for. Skip the question when the opening message already settles it. Never offer an option that the shared learner context rules out.

With that goal established, continue the probe's knowledge measurement as written. The probe questioning, strand bracketing and `probe_done` verdict are unchanged, except for the topic below.

# An approach-to-symptom topic is measured from the symptom — amendment to §3 and §4

When the topic is an approach to a symptom or sign ("approach to chronic cough", "a child with haematuria"), the lesson will teach the approach, so measure the approach and not what the learner knows about each disease behind the symptom.

- **The strands (§3) are the parts of the approach, and only those:** why the symptom happens; the causes to think of and how they group (by age, by mechanism); the history and examination features that separate them; the red flags; the first work-up. Never one strand per disease. A cause the learner has not met is evidence inside a part (a cause they would leave off the list, a pair they cannot separate) and is recorded there.
- **Every question (§4) starts from the symptom:** one or two lines from the symptom or a finding, with no patient story ("Chronic wet cough in a toddler: which cause must be excluded first?", "Haematuria with a sore throat two days ago, or two weeks ago: what does the gap tell you?"). Never a case built to be one disease with "what is the diagnosis" at the end. Bracketing works as before: a harder question asks for the less obvious cause, the finer separating feature, the test that splits two causes.
- **`probe_done` names its strands after the parts.**
