// The HTTP API the page calls. Type-only file.
// All bodies are JSON. Failures return ApiError (see types.ts) with a 4xx/5xx status.
// The server listens on 127.0.0.1 only.
import type {
  Actor, AiProfile, AiSettings, DuplicateDismissal, DuplicateList, AiSettingsView, ApplyResult, Change, ChatMode, ChatThread, CheckinRun, Digest, DueList, EmbedSettings, EmbedSettingsView, ExtractedFile, ExtractedPage, GraphNode, MemoryNote, Meta, OnThisDay, PrivacySettings,
  NodeDetail, Op, PathResult, Proposal, ProposalSummary, PushDevice, ScheduleSettings, ScheduleView, SearchHit, Series,
  Source, SourceSummary, StaleList, StaleSnooze, StarterQuestions, Status, Subgraph, TimelineEntry, AuthStatus, TokenScope, TokenView, ExportFormat, ExportFormatInfo,
} from './types.ts';

// ============================================================ sign-in routes
// Implemented in server/api/auth.ts. Everything except status and login needs a session (or, while sign-in is off, nothing).

export interface AuthApi {
  'GET /api/auth/status': { response: AuthStatus };
  'POST /api/auth/login': { body: { password: string }; response: AuthStatus };
  'POST /api/auth/logout': { response: AuthStatus };
  /** Sets the first password, or changes it (then `current` is required). Signs every other device out. */
  'PUT /api/auth/password': { body: { current?: string; next: string }; response: AuthStatus };
  /** Turns sign-in off again. Needs the current password. */
  'DELETE /api/auth/password': { body: { current: string }; response: AuthStatus };
  'POST /api/auth/signout-all': { response: AuthStatus };
  'GET /api/auth/tokens': { response: TokenView[] };
  /** The token is in the response once and cannot be read again. */
  'POST /api/auth/tokens': { body: { name: string; scope: TokenScope }; response: { token: string; view: TokenView } };
  'DELETE /api/auth/tokens/:id': { response: { ok: true } };
}

// ============================================================ graph routes
// Implemented in server/api/graph.ts

export interface GraphApi {
  /** Map's first load: areas, most connected nodes, links among them. */
  'GET /api/overview': { query: { limit?: number }; response: Subgraph };
  'GET /api/meta': { response: Meta };
  'GET /api/nodes': { query: { kind?: string; status?: Status | 'none'; areaId?: string; unlinked?: '1' | '0'; limit?: number; offset?: number }; response: GraphNode[] };
  'GET /api/nodes/:id': { response: NodeDetail };
  'GET /api/nodes/:id/neighbours': { query: { depth?: number; limit?: number }; response: Subgraph };
  'GET /api/nodes/:id/series': { response: Series[] };
  'GET /api/path': { query: { from: string; to: string }; response: PathResult | null };
  'GET /api/search': { query: { q: string; limit?: number; mode?: 'hybrid' | 'keyword' | 'meaning' }; response: SearchHit[] };
  'GET /api/timeline': { query: { from?: string; to?: string; nodeId?: string; areaId?: string; kind?: string; limit?: number; offset?: number }; response: TimelineEntry[] };
  /**
   * Log entries and new nodes from the same date 1 to 3 weeks, 1 to 11 months and 1 to 10 years before `date`
   * (default: today on this machine). Only dates with something on them; at most 8 entries and 8 nodes each.
   */
  'GET /api/on-this-day': { query: { date?: string }; response: OnThisDay };

  /**
   * Open tasks and issues with a due date that has passed or is within `days` days (default 7, at most 3650)
   * of `date` (default: today on this machine), soonest first, at most 100.
   */
  'GET /api/due': { query: { date?: string; days?: number }; response: DueList };

  /**
   * Open tasks and issues (status none or active) with no edit, log entry or link for 14 days, longest
   * untouched first, at most 50. Snoozed ones are left out.
   */
  'GET /api/stale': { response: StaleList };
  /** Leaves a node out of the stale list for `days` days (default 14, at most 365). Not a graph change. */
  'POST /api/stale/:id/snooze': { body: { days?: number }; response: StaleSnooze };
  /** Ends a snooze early. */
  'DELETE /api/stale/:id/snooze': { response: { ok: true } };

  /**
   * Pairs of nodes that look like the same thing saved twice (same name, or a word order, plural or
   * one-letter difference), at most 20, the suggested one to keep first. Three or more that all look alike come
   * as one group. With `meaning=1` it also reads notes by meaning, a slice at a time (see `meaning` in the answer: call again until
   * `checked` reaches `of`). Areas are never listed, and
   * pairs marked "not the same" are left out. Merging is the ordinary mergeNodes op.
   */
  'GET /api/duplicates': { query: { meaning?: '1' }; response: DuplicateList };
  /** Marks every pair among a group's nodes (2 to 12 ids) as "not the same". Not a graph change. */
  'POST /api/duplicates/not-same-group': { body: { ids: string[] }; response: { count: number; at: string } };
  /** Takes that back. */
  'POST /api/duplicates/not-same-group/undo': { body: { ids: string[] }; response: { ok: true } };
  /** Marks two nodes as "not the same". Not a graph change. */
  'POST /api/duplicates/:a/:b/not-same': { response: DuplicateDismissal };
  /** Takes the mark back. */
  'DELETE /api/duplicates/:a/:b/not-same': { response: { ok: true } };

  /** Every edit the page makes itself goes through here, with actor 'user'. */
  'POST /api/changes': { body: { summary: string; ops: Op[] }; response: ApplyResult };
  'GET /api/changes': { query: { actor?: Actor; q?: string; limit?: number; offset?: number }; response: Change[] };
  'POST /api/changes/:id/undo': { response: Change };
  /** Undoes the most recent change that is not already undone. 404 when there is none. */
  'POST /api/undo': { response: Change };

  'GET /api/sources': { response: SourceSummary[] };
  'GET /api/sources/:id': { response: Source };

  'GET /api/digest': { query: { from?: string; to?: string }; response: Digest }; // defaults to the last 7 days, summary = null
  'POST /api/backup': { response: { dir: string; files: string[] } };
  'GET /api/export/formats': { response: ExportFormatInfo[] };
  /**
   * Downloads one area or group (`node`), or the whole graph, as a file. `format` defaults to markdown. Private
   * nodes are included unless `private` is "leave-out".
   */
  'GET /api/export': { query: { node?: string; format?: ExportFormat; private?: 'include' | 'leave-out' }; response: 'a file in the requested export format' };
}

// ============================================================ AI routes
// Implemented in server/api/ai.ts

export interface AiApi {
  'GET /api/ai/settings': { response: AiSettingsView };
  /** Replaces profiles, use and limits. Keys are not part of this. */
  'PUT /api/ai/settings': { body: AiSettings; response: AiSettingsView };
  /** Writes one key into .env. The value is never returned by any route. An empty value removes it. */
  'PUT /api/ai/keys': { body: { keyEnv: string; value: string }; response: { ok: true } };
  /** Sends one tiny request, including a tool call, to check the profile works. */
  'POST /api/ai/profiles/:name/test': { response: { ok: boolean; message: string } };
  /** Starting points for the "add profile" form. */
  'GET /api/ai/presets': { response: AiProfile[] };

  'GET /api/embed/settings': { response: EmbedSettingsView };
  /** Replaces the embedding settings. Keys are written via PUT /api/ai/keys. */
  'PUT /api/embed/settings': { body: EmbedSettings; response: EmbedSettingsView };
  /** Embeds one tiny test sentence to check the endpoint, model, key and vector size. */
  'POST /api/embed/test': { body: Partial<EmbedSettings>; response: { ok: boolean; message: string } };

  /**
   * Stores the text as a source and starts reading it in the background.
   * Poll GET /api/proposals/:id until status is 'questions', 'ready' or 'failed'.
   * If the same text was ingested before, `duplicate` is true and the run still starts,
   * so the AI can propose only what is new.
   */
  'POST /api/ingest': { body: { text: string; title?: string; filename?: string | null }; response: { proposalId: string; sourceId: string; duplicate: boolean } };
  /**
   * Turns an uploaded file into text. The body is multipart/form-data with one field, "file".
   * Nothing is stored or sent to the AI: the page shows the text, and ingests it with POST /api/ingest
   * (passing the same filename). PDF, Word (.docx, .doc), web pages, CSV/TSV, JSON/JSONL, emails (.eml), plain text and Markdown.
   */
  'POST /api/extract': { body: 'multipart/form-data with a "file" field'; response: ExtractedFile };
  /**
   * Fetches a public web page (or a PDF or text file) and gives back its text. Like POST /api/extract,
   * nothing is stored or sent to the AI. Addresses on this machine or a private network are refused.
   */
  'POST /api/extract/page': { body: { url: string }; response: ExtractedPage };
  /** The file types the readers accept, lower case with the dot, e.g. [".docx", ".md", ".pdf"]. */
  'GET /api/ingest/formats': { response: { extensions: string[] } };
  /** Quick capture: one line in, normally one log entry proposed. Same polling. */
  'POST /api/capture': { body: { text: string }; response: { proposalId: string; sourceId: string } };
  /** Sorts the nodes filed straight under an area or group into sub-groups, as a checklist. Same polling. */
  'POST /api/nodes/:id/organise': { response: { proposalId: string } };

  'GET /api/proposals': { query: { status?: string; limit?: number }; response: ProposalSummary[] };
  'GET /api/proposals/:id': { response: Proposal };
  /** Answers the AI's questions and continues the run. Status goes back to 'running'. */
  'POST /api/proposals/:id/answers': { body: { answers: Record<string, string> }; response: Proposal };
  /**
   * Writes the chosen items as one change with actor 'ai'.
   * `edits` replaces the op of an item the user changed before accepting.
   */
  'POST /api/proposals/:id/accept': { body: { itemIds: string[]; edits?: Record<string, Op> }; response: { proposal: Proposal; result: ApplyResult } };
  'POST /api/proposals/:id/discard': { response: Proposal };

  /**
   * Answers a question from the graph. The response is a text/event-stream;
   * each event is `data: <AskEvent JSON>\n\n`. Omit threadId to start a new thread.
   */
  'POST /api/ask': { body: { question: string; threadId?: string }; response: 'text/event-stream of AskEvent' };
  /**
   * One turn of a talk: a conversation in which the AI also asks, and proposes changes from what the
   * person says. Same event stream as /api/ask.
   * - `message` with `threadId`: the person's next message in that talk.
   * - `message` alone: starts a new talk with that message.
   * - `opening` alone: starts a new talk immediately with a cached opening question from the AI.
   * - no `message`: the AI opens a new talk. With `runId` it opens the due check-in (its focus is
   *   the subject, and the run becomes 'started'); without, a general "what's new" opening.
   * When talk.autoApply is on, changes arrive as 'applied' events; otherwise as 'proposal' events.
   */
  'POST /api/talk': { body: { message?: string; threadId?: string; runId?: string; opening?: string }; response: 'text/event-stream of AskEvent' };
  /** Cached conversation starters built from least-logged entries, quiet areas, and most-connected nodes. */
  'GET /api/talk/starters': { response: StarterQuestions };
  /** Recomputes and caches fresh conversation starters (rotating among candidates). */
  'POST /api/talk/starters/refresh': { response: StarterQuestions };
  /** Newest first. `mode` filters; a thread with no mode counts as 'ask'. */
  'GET /api/threads': { query: { mode?: ChatMode }; response: Omit<ChatThread, 'messages'>[] };
  'GET /api/threads/:id': { response: ChatThread };
  'DELETE /api/threads/:id': { response: { ok: true } };

  /** The digest from the graph routes, plus a few sentences written by the AI. */
  'POST /api/digest/summary': { body: { from?: string; to?: string }; response: Digest };

  /** Standing notes the AI keeps in mind in every talk, newest first. */
  'GET /api/memory': { response: MemoryNote[] };
  /** Adds one note. The text is trimmed; the newest notes are kept when the list is full. */
  'POST /api/memory': { body: { text: string }; response: MemoryNote };
  'DELETE /api/memory/:id': { response: { ok: true } };
}

// ---------------------------------------------------------------- schedule and notifications
// Implemented in server/api/schedule.ts

/** Implemented in server/api/ai.ts. */
export interface PrivacyApi {
  'GET /api/privacy': { response: PrivacySettings & { hiddenFromAi: number } };
  'PUT /api/privacy': { body: PrivacySettings; response: PrivacySettings & { hiddenFromAi: number } };
}

export interface ScheduleApi {
  'GET /api/schedule': { response: ScheduleView };
  /** Replaces paused, talk and checkins. A check-in sent without an id gets one. */
  'PUT /api/schedule': { body: ScheduleSettings; response: ScheduleView };

  /** Runs waiting for the person (status 'due'), newest first. The page polls this. */
  'GET /api/runs': { query: { status?: CheckinRun['status']; limit?: number }; response: CheckinRun[] };
  /** Makes a check-in due right now, whatever its time and whether or not it is enabled. `:id` is the check-in id. */
  'POST /api/checkins/:id/run': { response: CheckinRun };
  /** Dismisses a due run. */
  'POST /api/runs/:id/skip': { response: CheckinRun };

  /** The public key the browser needs to subscribe to notifications. Created on first use. */
  'GET /api/push/key': { response: { publicKey: string } };
  /** `subscription` is the browser's PushSubscription.toJSON(). Subscribing the same endpoint twice keeps one device. */
  'POST /api/push/subscribe': { body: { subscription: { endpoint: string; keys: { p256dh: string; auth: string } }; label?: string }; response: PushDevice };
  /** By device id, or by endpoint when the browser unsubscribes itself. */
  'POST /api/push/unsubscribe': { body: { id?: string; endpoint?: string }; response: { ok: true } };
  /** Sends a test notification to every device. */
  'POST /api/push/test': { response: { sent: number; failed: number } };
}

/**
 * What a notification carries. The service worker shows `title` and `body`, and opens `url` when
 * tapped. It never contains anything from the graph beyond the check-in's own name.
 */
export interface PushPayload {
  title: string;
  body: string;
  /** Path to open, e.g. "/?run=r_ab12cd34". */
  url: string;
  /** Notifications with the same tag replace each other. */
  tag: string;
}
