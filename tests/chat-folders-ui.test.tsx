/**
 * The chat folders' screens (browse-only): the grouped list, the done tick,
 * the move-to list and the phone's Browse section. Static renders from fake
 * state with made-up titles; the clicking was checked in a real browser.
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { GroupedSessions, MoveTargets, newChatHref } from "../components/chat-folders.tsx";
import { PhoneHomeView } from "../components/phone-home.tsx";
import { SessionRow } from "../components/sidebar.tsx";
import type { useCaptures } from "../components/captures.tsx";
import type { ChatFolderTree, ChatListItem } from "../src/core/index.ts";

const documentFor = (node: React.ReactNode) => parseHTML(`<html><body>${renderToStaticMarkup(node)}</body></html>`).document;
const noop = async () => {};

const tree: ChatFolderTree = {
	subjects: [
		{ id: "s1", name: "One", topics: [{ id: "t1", name: "Alpha" }] },
		{ id: "s2", name: "Two", topics: [] },
	],
};
const chat = (id: string, overrides: Partial<ChatListItem> = {}): ChatListItem => ({
	id, title: `Title ${id}`, kind: "teach",
	createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-01T00:00:00.000Z",
	messageCount: 2, phase: "teach", pendingQuestion: false, pendingProblem: false, busy: false, compacting: false,
	...overrides,
});
const chats = [
	chat("a", { folder: { subjectId: "s1", topicId: "t1" } }),
	chat("b", { folder: { subjectId: "s1" }, done: true }),
	chat("c"),
];
const captureState = () => ({
	captures: [], error: null, busyId: null,
	add: async () => null, markDone: noop, remove: noop, start: noop, refresh: noop,
}) as unknown as ReturnType<typeof useCaptures>;

describe("the done tick on a session row", () => {
	it("is absent from the plain row and present, pressed and dimmed, on a done row", () => {
		const plain = documentFor(<SessionRow chat={chat("x")} active={false} onOpen={() => {}} />);
		assert.equal(plain.querySelector('[data-testid="done-tick"]'), null);
		const done = documentFor(<SessionRow chat={chat("x", { done: true })} active={false} onOpen={() => {}} onToggleDone={() => {}} />);
		assert.equal(done.querySelector('[data-testid="done-tick"]')!.getAttribute("aria-pressed"), "true");
		assert.ok(done.querySelector('[data-testid="session-row"]')!.className.includes("opacity-50"), "done rows are dimmed");
		const open = documentFor(<SessionRow chat={chat("x")} active={false} onOpen={() => {}} onToggleDone={() => {}} />);
		assert.equal(open.querySelector('[data-testid="done-tick"]')!.getAttribute("aria-pressed"), "false");
		assert.ok(!open.querySelector('[data-testid="session-row"]')!.className.includes("opacity-50"));
	});
});

describe("the grouped list", () => {
	const render = (collapsed: string[] = []) =>
		documentFor(
			<GroupedSessions
				chats={chats}
				tree={tree}
				renderRow={(c) => <div key={c.id} data-testid="row" data-id={c.id} />}
				collapsed={new Set(collapsed)}
				onToggleCollapsed={() => {}}
				onNewChat={() => {}}
			/>,
		);
	it("nests Subject > Topic > chat, keeps empty folders, and puts the rest under Unfiled", () => {
		const d = render();
		// Name then count (the count sits in its own span, so no space in textContent).
		const headers = [...d.querySelectorAll('[data-testid="folder-header"]')].map((h) => h.textContent!.trim());
		assert.deepEqual(headers, ["One2", "Alpha1", "Two0", "Unfiled1"]);
		const inTopic = d.querySelector('[data-testid="topic-group"]')!;
		assert.deepEqual([...inTopic.querySelectorAll('[data-testid="row"]')].map((r) => r.getAttribute("data-id")), ["a"]);
		assert.deepEqual([...d.querySelector('[data-testid="unfiled-group"]')!.querySelectorAll('[data-testid="row"]')].map((r) => r.getAttribute("data-id")), ["c"]);
	});
	it("a folded subject hides its chats and its topics", () => {
		const d = render(["s1"]);
		assert.equal(d.querySelector('[data-testid="subject-group"] [data-testid="row"]'), null);
		assert.equal(d.querySelector('[data-testid="topic-group"]'), null);
		assert.equal(d.querySelector('[data-testid="folder-toggle"]')!.getAttribute("aria-expanded"), "false");
	});
	it("every folder offers a New chat action; without manage there are no options menus", () => {
		const d = render();
		assert.equal(d.querySelectorAll('[data-testid="folder-new-chat"]').length, 4);
		assert.equal(d.querySelectorAll('[data-testid="folder-menu-button"]').length, 0);
	});
});

describe("filing a chat", () => {
	it("New chat links carry the folder, and nothing for Unfiled", () => {
		assert.equal(newChatHref(null), "/chat/new");
		assert.equal(newChatHref({ subjectId: "s1" }), "/chat/new?subject=s1");
		assert.equal(newChatHref({ subjectId: "s1", topicId: "t1" }), "/chat/new?subject=s1&topic=t1");
	});
	it("Move to lists Unfiled, each subject and its topics, and disables where the chat already is", () => {
		const d = documentFor(<MoveTargets tree={tree} current={{ subjectId: "s1", topicId: "t1" }} onPick={() => {}} />);
		const targets = [...d.querySelectorAll('[data-testid="move-target"]')];
		assert.deepEqual(targets.map((t) => t.textContent!.replace("here", "").trim()), ["Unfiled", "One", "Alpha", "Two"]);
		assert.deepEqual(targets.map((t) => t.hasAttribute("disabled")), [false, false, true, false]);
	});
	it("says so when there is no subject yet", () => {
		const d = documentFor(<MoveTargets tree={{ subjects: [] }} current={null} onPick={() => {}} />);
		assert.equal(d.querySelectorAll('[data-testid="move-target"]').length, 0);
		assert.match(d.body.textContent!, /No subjects yet/);
	});
});

describe("the phone home with folders", () => {
	it("is the flat list it always was when there are no subjects", () => {
		const d = documentFor(<PhoneHomeView captures={captureState()} sessions={chats} folders={{ subjects: [] }} />);
		assert.equal(d.querySelector('[data-testid="phone-browse"]'), null);
	});
	it("adds a Browse by subject section with the same groups, new-chat buttons and a hide-done toggle", () => {
		const d = documentFor(<PhoneHomeView captures={captureState()} sessions={chats} folders={tree} />);
		const browse = d.querySelector('[data-testid="phone-browse"]')!;
		assert.ok(browse);
		assert.equal(browse.querySelectorAll('[data-testid="subject-group"]').length, 2);
		assert.ok(browse.querySelector('[data-testid="hide-done"]'));
		assert.equal(browse.querySelectorAll('[data-testid="phone-session-row"][data-done="true"]').length, 1, "the done chat is dimmed, not hidden, by default");
		assert.equal(d.querySelector('[data-testid="phone-sessions"]')!.querySelectorAll('[data-testid="phone-session-row"]').length, 3, "Continue keeps the recent list");
	});
});
