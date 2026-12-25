"use client";

/**
 * THE SESSION HOOK (Wave D, owner-approved 2026-09-26): the React adapter
 * over the pure SessionModel (components/session-core.ts — the state
 * machine, testable without a renderer). All mechanics live in the model;
 * this hook re-renders on change and derives the view (core/view.ts
 * projectView — the golden-master grouping, client-side).
 *
 * Every turn is a server-side background process (owner ruling
 * 2026-09-25); the hook is a view. Sends are ONE explicit input event
 * each ({chatId, input}); the turn stream is the VERBATIM AgentEvent
 * passthrough. Status vocabulary (pre-Wave-D parity): ready | submitted
 * | streaming | error.
 */

import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import type { ChatInput, LhMessage, QuestionAnswerData } from "@/src/core";
import { SessionModel, type SessionState } from "@/components/session-core";
import { useNotifyHub, useServerResync } from "@/components/server-events";
import { readDraft, saveDraft } from "@/components/draft-storage";
import { COMPOSER, countSent, unsentText, withUnsent } from "@/components/unsent-text";

export interface UseChatSessionOptions {
	chatId: string;
	/** The native record seed (server-rendered page or a full sync). */
	initialMessages: LhMessage[];
	/** Transient settlement failure retained by the server, not the transcript. */
	initialError?: string;
	/** Reattach on mount: a turn is running server-side with no live view. */
	initiallyInFlight?: boolean;
}

export function useChatSession({ chatId, initialMessages, initialError, initiallyInFlight }: UseChatSessionOptions) {
	// The model is per-mount (chatId-keyed component); onChange forces the
	// re-render. The ref pattern keeps it stable across renders.
	const modelRef = useRef<SessionModel | null>(null);
	if (modelRef.current === null) {
		modelRef.current = new SessionModel({ chatId, initialMessages, initialError });
	}
	const model = modelRef.current;
	// The render VERSION — bumped by every model change, so the state memo
	// below recomputes exactly when the model actually changed. (Using the
	// reducer's dispatch as the memo dep was a freeze bug: dispatch is
	// STABLE by contract, so the memo computed once per mount and the view
	// never saw a single model update — no optimistic bubble, no stream, no
	// error banner. The empty-session bug, 2026-09-26.)
	const [version, bump] = useReducer((n: number) => n + 1, 0);
	useEffect(() => {
		model.onChange = bump;
		return () => {
			model.onChange = undefined;
		};
	}, [model, bump]);

	// Reattach on mount (StrictMode-safe: a newer resume cancels the older).
	// ATTACH-FIRST (owner, reattach round 2026-10-02): the page render just
	// read the record — the blocking record refetch only added handshake
	// latency before the instant replay, so a fresh mount attaches
	// directly. This hook's effect is the SINGLE mount-reattach owner
	// (chat.tsx's duplicate was deleted with the same round).
	//
	// CONNECTION DIET A (owner, 2026-10-10 — parallel-session freeze
	// postmortem): unmount RELEASES the stream connection. The turn is a
	// server-side process — it runs on with zero views; this page's open
	// GET stream (or, pre-diet-B, its POST stream) used to survive
	// navigation, silently pinning one of the browser's 6-per-origin
	// connection slots until the turn settled, streaming into a dead
	// component. Enough leaked views starved every NEW request (navigation
	// RSC fetches included) — the multi-session navigation freeze. Aborting
	// costs nothing: navigating back replays the compacted log + live tail.
	useEffect(() => {
		if (initiallyInFlight) void model.resumeStream(false);
		return () => {
			model.stop();
		};
	}, [initiallyInFlight, model]);

	// The view + state, derived per model change from the model.
	const state = useMemo<SessionState>(() => model.getState(), [model, version] as const);

	// THE TURN-STATE BROADCAST (owner, sidebar round 2026-10-02): the same
	// optimistic machine, propagated — the instant a turn starts locally
	// (submitted: send, answer, session start, reattach, wake attach) the
	// sidebar learns it without waiting for its 2.5s poll; at settle the
	// event clears the row and triggers one immediate refetch. The model
	// stays pure; this adapter owns the window seam (the lh:chat-renamed
	// pattern).
	const prevStatusRef = useRef(state.status);
	useEffect(() => {
		const was = prevStatusRef.current;
		prevStatusRef.current = state.status;
		if (was === state.status) return;
		const running = state.status === "submitted" || state.status === "streaming";
		const wasRunning = was === "submitted" || was === "streaming";
		if (running === wasRunning) return; // submitted→streaming: still running; error↔ready: not
		window.dispatchEvent(new CustomEvent("lh:turn-state", { detail: { id: chatId, running } }));
	}, [state.status, chatId]);

	// MISSED WHILE AWAY: turn events are not replayed, so after the channel
	// reconnects (phone slept, tab was hidden, app restarted) ask once where
	// this chat stands and announce it as the event that was missed. The
	// chat's own turn handlers then attach or sync under their usual guards.
	const hub = useNotifyHub();
	const openedRef = useRef(hub?.opened() ?? false); // a chat opened later mounts on a live channel
	useServerResync(() => {
		if (!openedRef.current) {
			openedRef.current = true; // the first open: the page has just read the record
			return;
		}
		void fetch(`/api/chats/${encodeURIComponent(chatId)}`, { cache: "no-store" })
			.then((r) => (r.ok ? (r.json() as Promise<{ turnInFlight?: boolean; compacting?: boolean }>) : null))
			.then((now) => {
				if (!now || !mountedRef.current) return;
				hub?.dispatch("compaction-changed", JSON.stringify({ chatId, running: now.compacting === true }));
				// The dropped view's error is over once the server answers again; a
				// message still waiting in its box keeps the reason it came back.
				if (model.getState().status === "error" && !unsentRef.current) model.clearError();
				hub?.dispatch(now.turnInFlight ? "turn-started" : "turn-settled", JSON.stringify({ chatId }));
			})
			.catch(() => { /* gone again: the next reconnect asks */ });
	});

	// The reattach settled terminal → the sync-and-continue seam (chat.tsx).
	const setReattachSettled = useCallback(
		(fn: () => void) => {
			model.setReattachSettled(fn);
		},
		[model],
	);

	// UNSENT TEXT COMES BACK: a typed message the server never confirmed goes
	// back to the composer. If only the confirmation was lost, the message
	// shows up in the record later: then the returned copy and the error
	// banner go away. The opening prompt (onAccepted) has its own restore path.
	// Practice thinking goes back to its problem's box the same way.
	const unsentRef = useRef<{ box: string; text: string; seen: number } | null>(null);
	const mountedRef = useRef(true);
	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
			unsentText.clear(COMPOSER);
		};
	}, []);
	const deliver = useCallback(async (box: string, text: string, attempt: () => Promise<boolean>) => {
		const seen = countSent(model.getState().nativeMessages, box, text);
		unsentRef.current = null;
		const delivered = await attempt();
		if (!delivered && mountedRef.current) {
			unsentRef.current = { box, text, seen };
			unsentText.giveBack(box, text);
		} else if (!delivered) {
			// The learner left before the send failed: it waits as that box's draft.
			const key = box === COMPOSER ? `chat:${chatId}` : `practice:${box}`;
			saveDraft(key, withUnsent(readDraft(key), text));
		}
		return delivered;
	}, [model, chatId]);
	useEffect(() => {
		const unsent = unsentRef.current;
		if (!unsent || countSent(state.nativeMessages, unsent.box, unsent.text) <= unsent.seen) return;
		unsentRef.current = null;
		unsentText.arrived(unsent.box, unsent.text);
		model.clearError();
	}, [state.nativeMessages, model]);

	const send = useCallback(
		(input: ChatInput, onAccepted?: () => void) =>
			input.type === "text" && !onAccepted ? deliver(COMPOSER, input.text, () => model.send(input))
			: input.type === "thinking" ? deliver(input.problemCallId, input.text, () => model.send(input))
			: model.send(input, onAccepted),
		[model, deliver],
	);
	const continueIfOwed = useCallback((record: readonly LhMessage[]) => void model.continueIfOwed(record), [model]);
	const steer = useCallback((text: string) => void deliver(COMPOSER, text.trim(), () => model.steer(text)), [model, deliver]);
	const submitAnswer = useCallback(
		(tool: string, toolCallId: string, output: QuestionAnswerData, questionKey?: string) =>
			void model.submitAnswer(tool, toolCallId, output, questionKey),
		[model],
	);
	const dismissQuestion = useCallback(
		(toolCallId: string, answer: QuestionAnswerData, questionKey?: string) => void model.dismissQuestion(toolCallId, answer, questionKey),
		[model],
	);
	const dismissProblem = useCallback(
		(problemCallId: string) => void model.dismissProblem(problemCallId),
		[model],
	);
	const questionDraft = useCallback((questionKey: string) => model.questionDraft(questionKey), [model]);
	const saveQuestionDraft = useCallback((questionKey: string, draft: Parameters<SessionModel["saveQuestionDraft"]>[1]) => model.saveQuestionDraft(questionKey, draft), [model]);
	const setMessages = useCallback((record: LhMessage[], turnError?: string) => model.setMessages(record, turnError), [model]);
	const adoptRecord = useCallback((record: LhMessage[]) => model.adoptRecord(record), [model]);
	const stop = useCallback(() => model.stop(), [model]);
	const clearError = useCallback(() => model.clearError(), [model]);
	const resumeStream = useCallback(() => void model.resumeStream(), [model]);

	return {
		messages: state.messages,
		nativeMessages: state.nativeMessages,
		hasConfirmedConversation: state.hasConfirmedConversation,
		contextTokens: state.contextTokens,
		status: state.status,
		error: state.error,
		steerQueue: state.steerQueue,
		send,
		continueIfOwed,
		steer,
		submitAnswer,
		dismissQuestion,
		dismissProblem,
		questionDraft,
		saveQuestionDraft,
		setMessages,
		adoptRecord,
		stop,
		clearError,
		resumeStream,
		setReattachSettled,
	};
}
