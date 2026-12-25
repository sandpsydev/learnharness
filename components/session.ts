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
import { COMPOSER, forgetBox, note, openChat, returnOrphans, sendFrom, settleArrived, unconfirmed } from "@/components/unsent-text";

/** A live channel that opens this soon after the page has nothing to catch up on. */
const FRESH_MS = 5_000;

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

	// UNSENT TEXT COMES BACK (unsent-text.ts): a typed message the server never
	// confirmed goes back to its box, also when the learner has left. If only
	// the confirmation was lost, the record shows the message: then the returned
	// copy and the error go away.
	const mountedRef = useRef(true);
	useEffect(() => {
		mountedRef.current = true;
		return () => { mountedRef.current = false; };
	}, []);
	const settle = useCallback((messages: readonly unknown[]): boolean => {
		if (!settleArrived(chatId, messages)) return false;
		if (unconfirmed(chatId).length === 0) model.clearError();
		return true;
	}, [chatId, model]);

	/** Ask the server where this chat stands. A message that arrived without its confirmation is adopted here. */
	const readChat = useCallback(async () => {
		const res = await fetch(`/api/chats/${encodeURIComponent(chatId)}`, { cache: "no-store" });
		if (!res.ok) return null;
		const now = (await res.json()) as { messages?: LhMessage[]; turnInFlight?: boolean; compacting?: boolean };
		if (!mountedRef.current) return null;
		const { status } = model.getState();
		if (status !== "submitted" && status !== "streaming" && Array.isArray(now.messages) && settle(now.messages)) {
			model.setMessages(now.messages);
			if (now.turnInFlight) void model.resumeStream(false);
		}
		return now;
	}, [chatId, model, settle]);

	useEffect(() => openChat(chatId, () => void readChat().catch(() => { /* still offline: the reconnect asks */ })), [chatId, readChat]);
	useEffect(() => {
		// What the page was read with counts first: a message in it is not given back.
		settle(model.getState().nativeMessages);
		returnOrphans(chatId);
	}, [chatId, model, settle]);
	useEffect(() => void settle(model.getState().nativeMessages), [state.nativeMessages, model, settle]);

	const deliver = useCallback(
		(box: string, text: string, attempt: () => Promise<boolean>) => sendFrom(chatId, box, text, model.getState().nativeMessages, attempt),
		[model, chatId],
	);

	const send = useCallback(
		async (input: ChatInput, onAccepted?: () => void) => {
			if (input.type === "thinking") return deliver(input.problemCallId, input.text, () => model.send(input));
			if (input.type !== "text") return model.send(input, onAccepted);
			if (!onAccepted) return deliver(COMPOSER, input.text, () => model.send(input));
			// The opening message has its own way back (chat.tsx); only note that it may have arrived.
			forgetBox(chatId, COMPOSER);
			const accepted = await model.send(input, onAccepted);
			if (!accepted) note(chatId, COMPOSER, input.text, 0, true);
			return accepted;
		},
		[model, chatId, deliver],
	);

	// MISSED WHILE AWAY: turn events are not replayed, so after the channel
	// reconnects (phone slept, tab was hidden, app restarted) ask once where
	// this chat stands and announce it as the event that was missed. The
	// chat's own turn handlers then attach or sync under their usual guards.
	const hub = useNotifyHub();
	const openedRef = useRef(hub?.opened() ?? false); // a chat opened later mounts on a live channel
	const readAt = useRef(Date.now());
	const openedHidden = useRef(typeof document !== "undefined" && document.visibilityState === "hidden");
	useServerResync(() => {
		const first = !openedRef.current;
		openedRef.current = true;
		// Just opened: the page has only now read the record. A tab opened in the
		// background connects when it is first shown, which can be much later.
		if (first && !openedHidden.current && Date.now() - readAt.current < FRESH_MS) return;
		void readChat()
			.then((now) => {
				if (!now) return;
				hub?.dispatch("compaction-changed", JSON.stringify({ chatId, running: now.compacting === true }));
				// The dropped view's error is over once the server answers again; a
				// message still waiting in its box keeps the reason it came back.
				if (model.getState().status === "error" && unconfirmed(chatId).length === 0) model.clearError();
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
		(problemCallId: string) => void model.dismissProblem(problemCallId).then((skipped) => {
			if (skipped) forgetBox(chatId, problemCallId); // an answer that failed to send no longer waits
		}),
		[model, chatId],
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
