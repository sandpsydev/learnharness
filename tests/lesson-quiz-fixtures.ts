/**
 * Made-up lessons in every stored shape the lesson quiz has to read: the two
 * providers that saved real lessons (ChatGPT's responses format and the Claude
 * CLI), an older record that lacks the newer fields, and the kinds of
 * question that must never become quiz questions. Synthetic text only: no
 * real titles, questions or answers.
 */

type Json = Record<string, unknown>;

let counter = 0;
const nid = () => `m${++counter}`;
const ts = (n: number) => Date.UTC(2026, 11, 1, 9, n, 0);
const iso = (n: number) => new Date(ts(n)).toISOString();

/** A tool call made by the teacher (assistant message). */
export function callMessage(provider: "chatgpt" | "claude-code", callId: string, name: string, args: Json, n: number): Json {
	return {
		id: nid(),
		role: "assistant",
		content: [{ type: "toolCall", id: callId, name, arguments: args }],
		api: provider === "chatgpt" ? "openai-responses" : "claude-code-cli",
		provider,
		model: "test-model",
		usage: {},
		stopReason: "toolUse",
		timestamp: ts(n),
	};
}

/** The learner's answer, stored as the call's tool result. */
export function answerMessage(callId: string, toolName: string, details: Json | null, n: number, isError = false): Json {
	return {
		id: nid(),
		role: "toolResult",
		toolCallId: callId,
		toolName,
		content: [{ type: "text", text: "{}" }],
		details,
		isError,
		timestamp: ts(n),
	};
}

export interface QuizSpec {
	callId: string;
	question: string;
	/** Option labels in the order the learner saw them. */
	options: string[];
	/** 1-based indices of the right options in the order the learner saw them. */
	correct: number[];
	explanation: string;
	/** What the learner picked (1-based), or "dont-know". */
	picked: number[] | "dont-know";
	tool?: "quiz" | "probe";
	type?: "predict" | "check" | null;
	multiSelect?: boolean;
	nodeId?: string | null;
	n: number;
	/** Leave the `correct` verdict out of the stored answer (older records). */
	omitVerdict?: boolean;
	/** Store `correctIndices` as strings (a hand-edited or foreign record). */
	stringIndices?: boolean;
	/** The details line on the call. */
	details?: string;
	/** Lettered A to E single best answer (values A..E, never shuffled). */
	lettered?: boolean;
}

const LETTERS = ["A", "B", "C", "D", "E"];

/** The two messages one answered question leaves in a lesson. */
export function quizPair(provider: "chatgpt" | "claude-code", spec: QuizSpec): Json[] {
	const tool = spec.tool ?? "quiz";
	const values = spec.options.map((o, i) => (spec.lettered ? LETTERS[i]! : `v${i + 1}`));
	const args: Json = {
		...(spec.type === null ? {} : tool === "quiz" ? { type: spec.type ?? "check" } : {}),
		...(spec.nodeId === null || tool === "probe" ? {} : { nodeId: spec.nodeId ?? "node-a" }),
		question: spec.question,
		options: spec.options.map((label, i) => ({ label, value: values[i] })),
		...(spec.multiSelect ? { multiSelect: true } : {}),
		explanation: spec.explanation,
		correctAnswer: spec.correct.length === 1 ? values[spec.correct[0]! - 1] : spec.correct.map((i) => values[i - 1]),
		...(spec.details ? { details: spec.details } : {}),
	};
	const dontKnow = spec.picked === "dont-know";
	const picked = dontKnow ? [] : (spec.picked as number[]);
	const right = !dontKnow && picked.length === spec.correct.length && picked.every((p) => spec.correct.includes(p));
	const details: Json = {
		kind: "quiz",
		tool,
		...(tool === "quiz" && spec.type !== null ? { questionType: spec.type ?? "check" } : {}),
		questionText: spec.question,
		options: spec.options.map((label, i) => ({ index: i + 1, label })),
		dontKnow,
		answers: picked.map((index) => ({ label: spec.options[index - 1], value: values[index - 1], index })),
		answeredAt: iso(spec.n + 1),
		correctIndices: spec.stringIndices ? spec.correct.map(String) : spec.correct,
		explanation: spec.explanation,
		...(spec.omitVerdict ? {} : { correct: right }),
	};
	return [
		callMessage(provider, spec.callId, tool, args, spec.n),
		answerMessage(spec.callId, tool, details, spec.n + 1),
	];
}

/** The probe concluding (warm-up over, teaching starts). */
export function probeDonePair(provider: "chatgpt" | "claude-code", callId: string, n: number): Json[] {
	return [
		callMessage(provider, callId, "probe_done", { assessment: "made-up" }, n),
		answerMessage(callId, "probe_done", { ok: true }, n + 1),
	];
}

export interface LessonSpec {
	id: string;
	title: string;
	kind?: "practice";
	messages: Json[];
}

export function chatRecord(lesson: LessonSpec): Json {
	return {
		id: lesson.id,
		title: lesson.title,
		createdAt: iso(0),
		updatedAt: iso(500),
		...(lesson.kind ? { kind: lesson.kind } : {}),
		messages: lesson.messages,
		settings: {},
		turns: [],
		tree: { nodes: [], edges: [] },
		version: 1,
	};
}

// ─── The lessons ─────────────────────────────────────────────────────────────

/** ChatGPT-shaped (openai-responses, long call ids): a warm-up probe, then a
 *  pre-test with two right answers, checks (right, wrong, "I don't know"), and
 *  everything that must NOT be a quiz question. */
export function chatgptLesson(id = "chat_gpt1", title = "Alpha lesson"): LessonSpec {
	const p = "chatgpt" as const;
	const callId = (k: string) => `call_${k}|fc_${k}0000000000`;
	return {
		id,
		title,
		messages: [
			// Warm-up probe: never a quiz question.
			...quizPair(p, { callId: callId("probe1"), tool: "probe", question: "Probe question one?", options: ["Probe A", "Probe B"], correct: [1], explanation: "Probe why.", picked: [1], n: 1 }),
			...probeDonePair(p, callId("done"), 5),
			// Pre-test, two right answers, learner got both.
			...quizPair(p, { callId: callId("pre1"), type: "predict", multiSelect: true, question: "Which two are true of alpha?", options: ["Alpha one", "Alpha two", "Alpha three", "Alpha four"], correct: [1, 3], explanation: "One and three hold because of made-up reasons.", picked: [1, 3], n: 10 }),
			// Check, learner right.
			...quizPair(p, { callId: callId("chk1"), question: "What does alpha do first?", options: ["Opens", "Closes", "Waits"], correct: [2], explanation: "It closes first.", picked: [2], n: 20 }),
			// Check, learner wrong.
			...quizPair(p, { callId: callId("chk2"), question: "Where does alpha end?", options: ["North", "South", "East", "West"], correct: [3], explanation: "East is where alpha ends.", picked: [1], n: 30, details: "Pick one place." }),
			// Check, learner did not know.
			...quizPair(p, { callId: callId("chk3"), question: "How many parts has alpha?", options: ["Two", "Three", "Four"], correct: [3], explanation: "Four parts.", picked: "dont-know", n: 40 }),
			// Lettered single best answer.
			...quizPair(p, { callId: callId("let1"), lettered: true, question: "Best next step for the alpha case?", options: ["Wait", "Treat", "Refer", "Observe", "Discharge"], correct: [3], explanation: "C is the best next step, because of made-up reasons.", picked: [3], n: 50 }),
			// ---- never quiz questions ----
			// Free recall (no options).
			callMessage(p, callId("exp1"), "explain", { question: "Explain alpha.", correctAnswer: "It is alpha." }, 60),
			answerMessage(callId("exp1"), "explain", { kind: "explain", tool: "explain", questionText: "Explain alpha.", dontKnow: false, answers: [], text: "My words", committed: "It is alpha.", answeredAt: iso(61) }, 61),
			// The teacher's free question.
			callMessage(p, callId("ask1"), "ask_user_question", { question: "Which topic next?", options: [{ label: "A" }, { label: "B" }] }, 62),
			answerMessage(callId("ask1"), "ask_user_question", { kind: "ask", tool: "ask_user_question", questionText: "Which topic next?", options: [{ index: 1, label: "A" }, { index: 2, label: "B" }], dontKnow: false, answers: [{ label: "A", value: "A", index: 1 }], answeredAt: iso(63) }, 63),
			// Skipped.
			callMessage(p, callId("skip1"), "quiz", { type: "check", nodeId: "node-a", question: "Skipped one?", options: [{ label: "X", value: "x" }, { label: "Y", value: "y" }], explanation: "Why.", correctAnswer: "x" }, 64),
			answerMessage(callId("skip1"), "quiz", { kind: "quiz", dismissed: true, questionText: "Skipped one?", dontKnow: false, answers: [], answeredAt: iso(65) }, 65),
			// A call the app refused (error result, no details).
			callMessage(p, callId("bad1"), "quiz", { question: "Broken?" }, 66),
			answerMessage(callId("bad1"), "quiz", null, 67, true),
		],
	};
}

/** Claude-CLI-shaped (toolu_ call ids): a probe, then teach checks, one of
 *  them the same question as in the other lesson's family but asked twice. */
export function claudeCodeLesson(id = "chat_cc1", title = "Beta lesson"): LessonSpec {
	const p = "claude-code" as const;
	const callId = (k: string) => `toolu_01${k}AbCdEfGhIjKl`;
	return {
		id,
		title,
		messages: [
			...quizPair(p, { callId: callId("pr1"), tool: "probe", question: "Probe two?", options: ["P", "Q"], correct: [2], explanation: "Because.", picked: [2], n: 1 }),
			...probeDonePair(p, callId("dn"), 5),
			...quizPair(p, { callId: callId("a1"), type: "predict", multiSelect: true, question: "Which are parts of beta?", options: ["Beta one", "Beta two", "Beta three"], correct: [2, 3], explanation: "Two and three.", picked: [2], n: 10 }),
			...quizPair(p, { callId: callId("a2"), question: "Beta is mostly what?", options: ["Wet", "Dry"], correct: [2], explanation: "Dry, by a made-up rule.", picked: [1], n: 20 }),
			// The same question asked again later and answered right: one question, newest answer.
			...quizPair(p, { callId: callId("a3"), question: "Beta is mostly what?", options: ["Dry", "Wet"], correct: [1], explanation: "Dry, by a made-up rule.", picked: [1], n: 30 }),
			...quizPair(p, { callId: callId("a4"), question: "Beta rises when?", options: ["Early", "Late", "Never"], correct: [2], explanation: "Late.", picked: [2], n: 40 }),
		],
	};
}

/** An older record: no `tool` or question type on the answers, no verdict, no
 *  node tags, string indices, and the pre-rename thinking key. A quiz before the
 *  probe concluded is a warm-up; after it, a check. */
export function legacyLesson(id = "chat_old1", title = "Gamma lesson"): LessonSpec {
	const p = "chatgpt" as const;
	const callId = (k: string) => `call_old${k}`;
	const warm = quizPair(p, { callId: callId("w1"), type: null, nodeId: null, question: "Warm-up gamma?", options: ["One", "Two"], correct: [1], explanation: "One.", picked: [1], n: 1, omitVerdict: true });
	const later = quizPair(p, { callId: callId("c1"), type: null, nodeId: null, question: "Gamma check one?", options: ["Red", "Green", "Blue"], correct: [2], explanation: "Green.", picked: [3], n: 20, omitVerdict: true, stringIndices: true });
	const later2 = quizPair(p, { callId: callId("c2"), type: null, nodeId: null, question: "Gamma check two?", options: ["Up", "Down"], correct: [1], explanation: "Up.", picked: [1], n: 30, omitVerdict: true });
	// Strip the fields an older provider did not write.
	for (const m of [...warm, ...later, ...later2]) {
		if (m.role === "toolResult") delete (m.details as Json).tool;
	}
	((later[1] as Json).details as Json).note = "made-up old thinking";
	return {
		id,
		title,
		messages: [...warm, ...probeDonePair(p, callId("done"), 10), ...later, ...later2],
	};
}

/** A practice session carrying a quiz-shaped answer: never part of a folder quiz. */
export function practiceLesson(id = "chat_prac1", title = "Practice one"): LessonSpec {
	const p = "chatgpt" as const;
	return {
		id,
		title,
		kind: "practice",
		messages: quizPair(p, { callId: "call_prac1", question: "Practice question?", options: ["A1", "B1"], correct: [1], explanation: "Because.", picked: [2], n: 1 }),
	};
}
