/**
 * Storage ports (the hexagonal seams — vision §1 "storage stays swappable").
 *
 * One port per ENTITY, with domain operations — never one generic
 * key/value interface. Core and the service layer that orbits it code
 * against these types only; concrete adapters live in src/store/ (fs
 * JSON/JSONL today, SQLite drop-in later) and are wired exactly once, in
 * the composition root (src/server/stores.ts). Dependencies point one way:
 * adapters may import core; core NEVER imports an adapter.
 */

import type { LhMessage } from "./native-messages.ts";
import type {
	ChatRecord,
	ChatSettings,
	ChatSummary,
	GraphChain,
	GraphNode,
	JobKind,
	JobRecord,
	ExtractionRunUsage,
	PlanTree,
	Position,
	CoverageEntry,
	SessionCheckpoint,
	TurnUsage,
	NotesSource,
	LibraryBook,
	LibraryChunk,
	CaptureItem,
	PlacementLine,
	PlacerRun,
	CaptureStatus,
	VerifyHighlight,
	VerifyItem,
	VerifyStatus,
	IllnessScript,
	SessionRecap,
	IllnessCatalogue,
} from "./contracts.ts";
import type { UserSettings } from "./settings.ts";
import type {
	ChatFolderSnapshot,
	ChatFolderSubject,
	ChatFolderTopic,
	ChatPlacement,
	FolderResult,
} from "./chat-folders.ts";
import type { LastQuiz, QuizHistoryEntry, QuizOutcome } from "./lesson-quiz.ts";

// ─── ChatStore — the session record's home (data/chats) ─────────────────────

export interface ChatStore {
	/** Create a session record (persisted immediately). */
	/** Create a session record; kind "practice" marks a practice session
	 *  (absent = teach, the default). */
	createChat(title: string, kind?: "practice"): ChatRecord;
	/** The full record, or null if unknown id / corrupt file. */
	getChat(id: string): ChatRecord | null;
	/** All sessions, newest activity first (the sidebar's list view). */
	listChats(): ChatSummary[];
	/** Persist the full native message list (the record IS the agent
	 * state — Wave B, owner-approved 2026-09-26). */
	saveMessages(id: string, messages: LhMessage[]): void;
	/** Persist the session plan tree (plan tools call this in execute). */
	saveTree(id: string, tree: PlanTree): void;
	/** Append one usage entry to the record's turn log (the money channel,
	 * 2026-09): idempotent per turn id — each request carries its own, so
	 * a turn persisted twice appends once while continuation turns (which
	 * share a response message id) each keep their usage. */
	appendTurnUsage(id: string, entry: TurnUsage): void;
	/** Append one extraction-run usage entry — idempotent per startedAt. */
	appendExtractionUsage(id: string, entry: ExtractionRunUsage): void;
	/** Persist the per-chat model/thinking settings (the model control).
	 *  Replace-whole: the picker sends the complete settings object. */
	saveSettings(id: string, settings: ChatSettings): void;
	/** Rename a session (the header's click-to-edit title, 2026-09-17).
	 * Like saveSettings: a rename is NOT conversation activity — updatedAt
	 * stays put, so sidebar order never churns on a rename. */
	renameChat(id: string, title: string): ChatRecord;
	/** Delete the session record entirely (session-deletion wave 6, owner
	 *  2026-09-22). False when the id is unknown. The graph-ledger purge and
	 *  job cleanup are the caller's choreography (core/graph-deletion.ts +
	 *  the DELETE route), not the store's. */
	deleteChat(id: string): boolean;
	/** The one-time "[Done]" conversion's title half: when the stored title
	 *  still carries a done tag at its start or end, remove the tag and keep
	 *  the original in titleBeforeDoneTag. True when the title changed. Like a
	 *  rename it does not bump updatedAt. */
	stripDoneTag(id: string): boolean;
}

// ─── ChatFolderStore — the browse-only folders and done ticks ────────────────

/** Subjects, topics, each chat's place and its done tick, in ONE small file
 *  beside the chats (data/chat-folders.json) so a folder or done change never
 *  rewrites a chat record a running reply is saving. Browse-only: nothing here
 *  ever reaches a model call. */
export interface ChatFolderStore {
	snapshot(): ChatFolderSnapshot;
	createSubject(name: string): FolderResult<{ subject: ChatFolderSubject }>;
	createTopic(subjectId: string, name: string): FolderResult<{ topic: ChatFolderTopic; subjectId: string }>;
	/** Rename a subject or a topic (ids are unique across both). */
	renameFolder(id: string, name: string): FolderResult<{ id: string; name: string }>;
	/** Delete a subject (and its topics) or a topic. Its chats become Unfiled;
	 *  no chat is touched. False when the id is unknown. */
	deleteFolder(id: string): boolean;
	/** File a chat (null = Unfiled). Validates the folder, not the chat id. */
	placeChat(chatId: string, placement: ChatPlacement | null): FolderResult<{ placement: ChatPlacement | null }>;
	setDone(chatId: string, done: boolean): void;
	/** Drop everything remembered about a deleted chat. */
	forgetChat(chatId: string): void;
	/** The one-time "[Done]" title conversion has finished. */
	doneTagsConverted(): boolean;
	markDoneTagsConverted(): void;
}

// ─── QuizResultStore — what the lesson quiz remembers ────────────────────────

/** How each lesson-quiz answer went, in ONE small file beside the chats
 *  (data/lesson-quiz.json). Never inside a chat record (lessons are never
 *  written by a quiz) and never read by a model call. */
export interface QuizResultStore {
	/** The newest quiz answer for each question id. */
	history(): Record<string, QuizHistoryEntry>;
	/** The newest full quiz touching each lesson: right and asked, as plain
	 *  counts. A "Redo missed" round teaches the ordering but is not a quiz of
	 *  its own, so it never replaces this note. */
	lastQuizByChat(): Record<string, LastQuiz>;
	/** Record one answer in a round (the round is created by its first answer;
	 *  answering the same question again in the same round replaces it). */
	record(answer: { roundId: string; scope: string; questionId: string; chatId: string; outcome: QuizOutcome; redo?: boolean }): void;
	/** Drop everything remembered about a deleted lesson. */
	forgetChat(chatId: string): void;
}

// ─── GraphStore — the append-only evidence ledgers (data/graph) ──────────────
// Chains are the stored truth (owner, 2026-09-30): nodes + reasoning
// chains; edges are a DERIVED view (core/graph.ts) and never touch this
// seam. Reads return the raw append-order lines; merging chain assertions
// by (premises, conclusion) is DERIVED in core/graph.ts — the store never
// decides. The extraction pipeline is the sole writer; this read surface
// stays.

export interface GraphStore {
	/** Append one GraphNode (ids are unique — no merging needed). */
	appendNode(node: GraphNode): void;
	/** Raw node lines in append order. */
	readNodes(): GraphNode[];

	/** Append one chain ASSERTION (a second session asserting the same
	 *  (premises, conclusion) appends another line; readers merge). */
	appendChain(assertion: GraphChain): void;
	readChains(): GraphChain[];

	/** Append one emission checkpoint. */
	appendCheckpoint(checkpoint: SessionCheckpoint): void;
	readCheckpoints(): SessionCheckpoint[];
	/** Message-granular extraction coverage (vision-extraction-coverage.md):
	 *  append-only; one line per covered message. The chat-extraction
	 *  checkpoint — "uncovered" is derived from these, never tracked. */
	appendCoverage(entry: CoverageEntry): void;
	readCoverage(): CoverageEntry[];

	/** Append one cluster-naming run's usage (graph-global money channel) —
	 *  idempotent per startedAt. */

	/** Upsert one imported-notes source record (config.SOURCES_FILE — a
	 *  JSON map, not a ledger; an upsert keeps the existing usage log). */
	upsertSource(source: NotesSource): void;
	/** Every notes source record, by id order-insensitive. */
	readSources(): NotesSource[];
	/** Append one run's usage to a source record — idempotent per
	 *  startedAt, mirroring ChatRecord.extractions. */
	appendSourceUsage(id: string, entry: ExtractionRunUsage): void;

	/** The layout ledger (config.POSITIONS_FILE): nodeId → resting {x,y}.
	 *  WRITTEN ONLY by the incremental settle after a merge (core/layout.ts
	 *  settleGraphLayout) — read-only for everything else. */
	readPositions(): Record<string, Position>;
	/** Replace the whole ledger (the settle is a full-graph computation). */
	writePositions(positions: Record<string, Position>): void;

	/** THE DESTRUCTIVE SEAM (session-deletion wave 6, owner 2026-09-22 —
	 *  the first non-append operation on these ledgers): atomically
	 *  replace the full contents of any subset of the six rewritable
	 *  ledgers. Each provided array is written to a temp file and renamed
	 *  over the ledger (crash-safe: a torn write never replaces the
	 *  original); absent keys leave their ledger untouched. The pure
	 *  computation is core/graph-deletion.ts — the store only makes the
	 *  replacement atomic. */
	rewriteLedgers(next: {
		nodes?: GraphNode[];
		chains?: GraphChain[];
		coverage?: CoverageEntry[];
		checkpoints?: SessionCheckpoint[];
	}): void;
}

// ─── JobStore — background sub-agent jobs (data/jobs) ─────────────────────────

export interface CreateJobInit {
	kind: JobKind;
	chatId: string;
	toolCallId: string;
	/** First activity line (defaults to "starting"). */
	activity?: string;
	/** Saved on the job before its worker is spawned. */
	input?: unknown;
}

/** Mergeable fields — identity (id, kind, chatId, toolCallId, createdAt) is immutable. */
export type JobPatch = Partial<Omit<JobRecord, "id" | "kind" | "chatId" | "toolCallId" | "createdAt">>;

export interface JobStore {
	/** Create a running job (keyed by toolCallId for spawn dedup). */
	createJob(init: CreateJobInit): JobRecord;
	getJob(id: string): JobRecord | null;
	/** Merge a patch into the record; null if unknown id. */
	updateJob(id: string, patch: JobPatch): JobRecord | null;
	/** All jobs for a chat, newest activity first. */
	listJobs(chatId: string): JobRecord[];
	/** The job fulfilling a given tool part, if any (spawn-hook dedup). */
	findJobByToolCallId(chatId: string, toolCallId: string): JobRecord | null;
	/** Delete every job record for a chat — running or finished (session-
	 *  deletion wave 6). Returns how many files were removed. The deletion
	 *  route refuses while jobs are still running, so by the time this
	 *  fires every record is terminal. */
	deleteJobsForChat(chatId: string): number;
}

// ─── VerifyStore — the Expert AI question queue + highlights (data/verify) ────

export interface NewVerifyItem {
	prompt: string;
	provisionalClaim?: string;
}

/** Mergeable fields — identity (id, chatId, createdAt) is immutable. */
export type VerifyItemPatch = Partial<Omit<VerifyItem, "id" | "chatId" | "createdAt">>;

export interface VerifyStore {
	/** Queue questions for a chat. A prompt already queued/asked in the same
	 *  chat is returned as-is instead of duplicated (idempotent re-adds). */
	addItems(chatId: string, inits: readonly NewVerifyItem[]): VerifyItem[];
	getItem(id: string): VerifyItem | null;
	/** Oldest first. Filters are ANDed; absent = no filter. */
	listItems(filter?: { chatId?: string; status?: readonly VerifyStatus[] }): VerifyItem[];
	/** Merge a patch; null if unknown id. */
	updateItem(id: string, patch: VerifyItemPatch): VerifyItem | null;
	/** Save a highlight the learner sent (id and receivedAt are minted here). */
	addHighlight(h: Omit<VerifyHighlight, "id" | "receivedAt"> & { receivedAt?: string }): VerifyHighlight;
	getHighlight(id: string): VerifyHighlight | null;
	updateHighlight(id: string, patch: Partial<Omit<VerifyHighlight, "id">>): VerifyHighlight | null;
	/** Drop every queue item and highlight of a chat (session deletion).
	 *  Returns how many records were removed. */
	deleteForChat(chatId: string): number;
}

// ─── CaptureStore — the capture inbox (data/captures) ─────────────────────────

export interface CaptureStore {
	/** Save a new open capture (text already validated by parseCaptureBody). */
	add(text: string): CaptureItem;
	/** Save many open items under one list name in a single write, keeping their
	 *  order. An item whose text is already in that list (open or done) is
	 *  skipped, so sending the same list twice adds nothing new. */
	addMany(list: string, entries: readonly { text: string; section?: string }[]): { added: CaptureItem[]; skipped: number };
	get(id: string): CaptureItem | null;
	/** Newest first. Absent status = every capture. */
	list(status?: CaptureStatus): CaptureItem[];
	/** Mark open/done (optionally linking the session started from it); null if unknown id. */
	update(id: string, patch: { status?: CaptureStatus; chatId?: string }): CaptureItem | null;
	/** True when something was removed. */
	remove(id: string): boolean;
}

// ─── SettingsStore — THE user settings record (settings-storage wave, 2026-09-19) ──

/**
 * The one record for every non-secret product preference (core/settings.ts
 * UserSettings — delta semantics, see that module's doc). The store is
 * replace-whole on the RECORD; per-section scoping is a server-band concern
 * (single process, no stale-client hazard to defend against at this seam).
 * Schema-version lazy migration happens inside readSettings, never in
 * the callers. (The legacy default-settings.json fold died with the chat
 * section — per-session models, owner 2026-09-28.)
 */
export interface SettingsStore {
	/** The sanitized record, or null when none exists yet (first boot). */
	readSettings(): UserSettings | null;
	/** Persist the record (replace-whole). Callers pass a SANITIZED record. */
	writeSettings(settings: UserSettings): void;
}

// ─── PromptOverrideStore — per-segment system-prompt overrides (2026-09-19) ──

/**
 * User text overriding ONE source prompt segment (the shared base or one
 * numeric fragment), stored at the data-dir seam mirroring the source
 * layout (config.PROMPTS_OVERRIDE_DIR). File presence is NOT the override:
 * the settings record's agent.prompts switch is the explicit on/off, so a
 * user can keep a customized file on disk while running the source default.
 * The segment LIST is always derived from source at runtime — see the
 * adapter (src/store/prompt-overrides.ts) for the loader rules.
 */
export interface PromptOverrideStore {
	/** Every override path currently on disk ("system-prompt.md",
	 *  "teacher/20-teaching.md", ...), POSIX-relative, sorted. */
	listOverrides(): string[];
	/** The override text, or null when the path has no file. */
	readOverride(segmentPath: string): string | null;
	/** Persist override text for a segment path (creates parents). */
	writeOverride(segmentPath: string, text: string): void;
	/** Remove the override file, if present (switches are untouched — an
	 *  on-switch with no file composes the source default, inert). */
	deleteOverride(segmentPath: string): void;
}

// ─── AuthStore — BYOK provider keys (auth-keys wave, 2026-09-19) ────────────

/**
 * The long-standing flat {VAR: value} auth.json map (config.AUTH_FILE) —
 * the same file the Electron app has always hand-edited, now first-class
 * server-managed. Values are opaque strings: shape validation is a
 * server-band concern (core/auth-keys.ts validateKeyShape — the store
 * persists what it is given); env precedence is a server-band concern
 * too (src/server/keys.ts). Unknown vars ride along verbatim.
 */
export interface AuthStore {
	/** The whole map — absent or corrupt file = {} ("no keys yet", the
	 *  documented first-boot state). Never throws. */
	authVars(): Record<string, string>;
	/** Set one VAR (atomic write, mode 0600 always, other vars preserved). */
	setAuthVar(name: string, value: string): void;
	/** Remove one VAR if present (absent = no-op, still a silent success). */
	deleteAuthVar(name: string): void;
}


// ─── LibraryStore — the PDF library (data/library, medical fork Phase 6) ────

/** What a new book needs from the importer; the store allocates the id and
 *  fills the index-state fields (status "indexing", no chunks yet). */
export type NewLibraryBook = Pick<
	LibraryBook,
	"kind" | "title" | "fileName" | "pageCount" | "mode" | "toc" | "visionPages"
> &
	Partial<Pick<LibraryBook, "course" | "note">>;

/**
 * One directory per book: the copied PDF (so moving or renaming the original
 * never breaks a citation), the SlideScribe note when there is one, the
 * chunks, and the vectors. Reader-side ranking (keyword + meaning) lives in
 * core/library.ts — the store only persists.
 */
export interface LibraryStore {
	/** Every book, newest import first. */
	listBooks(): LibraryBook[];
	getBook(id: string): LibraryBook | null;
	/** Copy the PDF (and note) into the library and create the record. */
	createBook(init: NewLibraryBook, files: { pdf: Uint8Array; note?: string }): LibraryBook;
	/** Merge a patch (identity fields are immutable); null for an unknown id. */
	updateBook(id: string, patch: Partial<Omit<LibraryBook, "id" | "kind" | "importedAt">>): LibraryBook | null;
	/** Absolute path of the library's own copy of the PDF. */
	pdfPath(id: string): string;
	/** The copied SlideScribe note's Markdown, or null. */
	readNote(id: string): string | null;
	readChunks(id: string): LibraryChunk[];
	writeChunks(id: string, chunks: readonly LibraryChunk[]): void;
	/** Row-major unit vectors, one row per chunk; null removes them. */
	writeVectors(id: string, vectors: Float32Array | null): void;
	readVectors(id: string, dim: number): { vectors: Float32Array; dim: number } | null;
	/** Changes whenever the book's chunks or vectors change — the search cache key. */
	fingerprint(id: string): string;
	/** Remove the book and every file of it. */
	deleteBook(id: string): boolean;
}

// ─── ReviewStore — illness scripts, their images, the illness list (data/review) ───

export interface ReviewStore {
	/** Every script, newest first. */
	listScripts(): IllnessScript[];
	getScript(slug: string): IllnessScript | null;
	/** Save a script with the image files it embeds (file name → bytes), replacing any earlier version. */
	putScript(script: IllnessScript, assets: ReadonlyArray<{ file: string; bytes: Uint8Array }>): void;
	/** An image file's bytes, or null when absent. */
	readAsset(file: string): Uint8Array | null;
	assetSize(file: string): number | null;
	readCatalogue(): IllnessCatalogue | null;
	writeCatalogue(catalogue: IllnessCatalogue): void;
}

// ─── RecapStore — session recaps and the pictures they embed (data/recaps) ───

export interface RecapStore {
	/** Every recap, newest first. */
	list(): SessionRecap[];
	get(chatId: string): SessionRecap | null;
	/** Save a recap with the image files it embeds (file name → bytes), replacing any earlier version. */
	put(recap: SessionRecap, assets: ReadonlyArray<{ file: string; bytes: Uint8Array }>): void;
	/** An image file's bytes, or null when absent. */
	readAsset(file: string): Uint8Array | null;
	assetSize(file: string): number | null;
}

// ─── PlacementStore — where each fact sits in the outline (data/graph/placements.jsonl) ───
// Append-only like the graph ledgers: topics, places and withdrawn places
// (contracts/placement.ts). The organizer's undo is the one caller that
// rewrites it (to take its own appended lines back out).

export interface PlacementStore {
	/** Every line, in append order. */
	read(): PlacementLine[];
	/** Append lines in one write. */
	append(lines: readonly PlacementLine[]): void;
	/** Replace the whole ledger atomically (organizer undo only). */
	rewrite(lines: readonly PlacementLine[]): void;
}

/** The placer's run journal (data/graph/placer-runs.json): newest last, capped. */
export interface PlacerJournalStore {
	read(): PlacerRun[];
	write(runs: PlacerRun[]): void;
}
