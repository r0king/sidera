// The contract shared by storage, the AI module, the API and the page.
// Type-only file: it must stay free of runtime code so both Node and Vite can import it.
//
// Ids are short strings with a prefix so models and logs can tell them apart:
//   n_ node, l_ link, e_ log entry, s_ source, c_ change, p_ proposal, t_ chat thread,
//   mem_ chat memory note.
// A "tmp:" id refers to a node created earlier in the same change (see Op).

export type Status = 'active' | 'paused' | 'done' | 'rejected';

/**
 * Who, besides the owner, may read a node. The owner always sees everything.
 * - 'ai': the AI provider, in talk, ask, ingest, capture and the digest summary.
 * - 'share': people the graph is shared with. Sharing is not built yet; the mark is stored now so a
 *   future share honours it from day one.
 * A node hidden from an audience hides its notes, log entries, sources and quotes too. Marking an
 * area hides everything in that area (see GraphNode.hiddenFrom and the effective rule in
 * server/privacy.ts).
 */
export type Audience = 'ai' | 'share';

/** Settings for the privacy marks. */
export interface PrivacySettings {
  /**
   * "Claude sees everything": while true, private marks are ignored for the 'ai' audience and every
   * node is sent to the AI in full. The marks themselves are kept, so turning it off restores them.
   */
  aiSeesAll: boolean;
}
export type Actor = 'user' | 'ai' | 'setup';

// ---------------------------------------------------------------- graph

export interface GraphNode {
  id: string;
  title: string;
  /** Open-ended, lower case. Starting kinds: area, goal, habit, project, person, event, trait, pattern, insight, practice, playbook, note. */
  kind: string;
  notes: string;
  status: Status | null;
  /** The day it is due, YYYY-MM-DD, or null. Meant for tasks and issues. */
  due: string | null;
  createdAt: string; // ISO timestamp
  updatedAt: string;
  /** The nearest area node, used for colour. An area's areaId is its own id. Null when no area is reachable. */
  areaId: string | null;
  /** Number of links to other nodes. */
  degree: number;
  /** Audiences this node itself is hidden from. Empty (the default) means nobody is kept out. */
  hiddenFrom: Audience[];
  /**
   * Audiences the node is kept from in effect: its own marks plus those of its area. Computed by the
   * server, never written.
   */
  hiddenEffective: Audience[];
}

export interface GraphLink {
  id: string;
  from: string;
  to: string;
  /** Open-ended, UPPER_SNAKE. Starting vocabulary: PART_OF, SUPPORTS, BLOCKS, EXPLAINS, ADDRESSES, REPLACES, APPLIES, TRIGGERS, PREPARED_WITH, RELATES_TO. */
  type: string;
  note: string;
  createdAt: string;
}

export interface LogEntry {
  id: string;
  nodeId: string;
  /** YYYY-MM-DD */
  date: string;
  text: string;
  value: number | null;
  unit: string | null;
  createdAt: string;
}

export interface Source {
  id: string;
  title: string;
  /** 'talk' holds the person's own words from a conversation, so what came out of it traces back. */
  kind: 'paste' | 'file' | 'capture' | 'talk';
  filename: string | null;
  text: string;
  /** sha256 of the normalised text, used to recognise the same text ingested twice. */
  hash: string;
  createdAt: string;
}

/** What POST /api/extract gives back for an uploaded file. */
export interface ExtractedFile {
  filename: string;
  /** The file's text, ready to show, trim and ingest. */
  text: string;
  chars: number;
  /** The reader that handled it, e.g. "PDF", "Word". */
  reader: string;
}

/** What POST /api/extract/page gives back for a web address. */
export interface ExtractedPage {
  /** Where the text came from, after any redirects. */
  url: string;
  title: string;
  /** The page's text, ready to show, trim and ingest. */
  text: string;
  chars: number;
  /** The reader that handled it, e.g. "Web page", "PDF". */
  reader: string;
}

export interface SourceSummary extends Omit<Source, 'text'> {
  chars: number;
  nodeCount: number;
  entryCount: number;
}

/** A quote tying a node or entry back to the source it came from. */
export interface Citation {
  sourceId: string;
  sourceTitle: string;
  quote: string;
}

export interface NodeRef {
  id: string;
  title: string;
  kind: string;
  status: Status | null;
}

export interface LinkView extends GraphLink {
  direction: 'out' | 'in';
  other: NodeRef;
}

export interface NodeDetail {
  node: GraphNode;
  links: LinkView[];
  /** Newest first. */
  entries: LogEntry[];
  citations: Citation[];
}

export interface Subgraph {
  nodes: GraphNode[];
  links: GraphLink[];
}

export interface SearchHit {
  node: GraphNode;
  /** 0..1, higher is better. */
  score: number;
  matched: 'title' | 'notes' | 'entry';
  snippet: string;
  entry?: LogEntry;
}

export interface PathResult {
  /** In order from start to end. */
  nodes: GraphNode[];
  /** links[i] joins nodes[i] and nodes[i+1], in either direction. */
  links: GraphLink[];
}

export interface TimelineEntry extends LogEntry {
  nodeTitle: string;
  nodeKind: string;
}

/** One earlier date with what happened on it: log entries dated that day, and nodes added that day. */
export interface OnThisDayGroup {
  /** YYYY-MM-DD */
  date: string;
  /** "A week ago", "3 months ago", "2 years ago". */
  label: string;
  entries: TimelineEntry[];
  /** Areas and groups are left out. */
  nodes: GraphNode[];
  /** True when there was more that day than is listed. */
  more: boolean;
}

export interface OnThisDay {
  /** The day it was asked for. */
  date: string;
  /** Only dates with something on them, nearest first. */
  groups: OnThisDayGroup[];
}

/** An open task or issue with nothing new for a while. */
export interface StaleThing {
  node: GraphNode;
  /** ISO timestamp of the last edit, log entry or link. */
  lastTouched: string;
  /** Whole days since then. */
  idleDays: number;
}

export interface StaleList {
  /** Days without a change that make something stale. */
  days: number;
  /** How many are stale in all; `items` may hold fewer. */
  total: number;
  /** How many are snoozed right now, and so left out. */
  snoozed: number;
  /** Longest untouched first. */
  items: StaleThing[];
}

/** An open task or issue with a due date. */
export interface DueThing {
  node: GraphNode;
  /** YYYY-MM-DD */
  due: string;
  /** Days from `today` to the due date: 0 is today, below 0 is overdue. */
  daysLeft: number;
}

export interface DueList {
  /** The day the list was made for, YYYY-MM-DD. */
  today: string;
  /** How many days ahead were looked at. */
  days: number;
  /** How many there are in all; `items` may hold fewer. */
  total: number;
  /** Soonest first, so overdue ones lead. */
  items: DueThing[];
}

/** One node of a likely-duplicate pair, with how much hangs off it. */
export interface DuplicateSide {
  node: GraphNode;
  /** Log entries on the node. Links are `node.degree`. */
  entries: number;
}

/** Why notes were offered as alike: how close they are, and the words both texts use. */
export interface DuplicateDetail {
  /** How alike the two texts are, as a whole number from 0 to 100. For a group, the weakest link in it. */
  closeness: number;
  /** Words that appear in both texts (in every one, for a group), for the card to show. Empty when it matched on meaning alone. */
  shared: string[];
}

/** Two nodes that look like the same thing saved twice. */
export interface DuplicatePair {
  /** The two node ids, sorted, joined with "~". Stable, so a pair can be marked "not the same". */
  id: string;
  /**
   * "same": the names match once case, accents and punctuation are ignored. "similar": a word order, plural or
   * one-letter difference. "meaning": the notes say much the same thing, in other words.
   */
  why: 'same' | 'similar' | 'meaning';
  /** Present when `why` is "meaning": how close the notes are and which words they share. */
  detail?: DuplicateDetail;
  /** The suggested one to keep comes first: more links and log entries, then the older one. */
  nodes: [DuplicateSide, DuplicateSide];
}

/** Three or more nodes that all look like one thing (ten copies of "Untitled"), so they can be merged in one tap. */
export interface DuplicateGroup {
  /** The node ids, sorted, joined with "~". */
  id: string;
  why: DuplicatePair['why'];
  detail?: DuplicateDetail;
  /** The suggested one to keep comes first, like a pair. */
  nodes: DuplicateSide[];
}

/** How far the meaning check has got. Only present when it was asked for. */
export interface DuplicateMeaning {
  /** Nodes whose notes have been read so far, and how many there are to read. */
  checked: number;
  of: number;
  /** The local search model could not be used, so the check stopped. */
  failed?: boolean;
}

export interface DuplicateList {
  /** How many pairs and groups there are in all; `pairs` and `groups` together may hold fewer. */
  total: number;
  /** How many pairs were marked "not the same", and so are left out. */
  dismissed: number;
  pairs: DuplicatePair[];
  groups: DuplicateGroup[];
  meaning?: DuplicateMeaning;
}

/** A pair marked "not the same". Not part of the graph or History. */
export interface DuplicateDismissal {
  id: string;
  at: string;
}

/** Hides one node from the stale list until `until` (ISO timestamp). Not part of the graph or History. */
export interface StaleSnooze {
  nodeId: string;
  until: string;
}

export type ExportFormat = 'markdown' | 'json' | 'csv' | (string & {});

export interface ExportFormatInfo {
  id: ExportFormat;
  label: string;
  hint: string;
}

/** One node in an export, with its log and the passages it came from. */
export interface ExportedNode {
  id: string;
  title: string;
  kind: string;
  status: Status | null;
  due: string | null;
  notes: string;
  areaId: string | null;
  /** Hidden from the AI or from sharing, by its own mark or its area's. */
  private: boolean;
  hiddenFrom: Audience[];
  createdAt: string;
  updatedAt: string;
  /** Oldest first. */
  log: { date: string; text: string; value: number | null; unit: string | null }[];
  quotes: { source: string; quote: string }[];
}

/** What GET /api/export gives back as JSON. The Markdown export says the same in words. */
export interface GraphExport {
  app: 'Sidera';
  version: 1;
  exportedAt: string;
  /** The area or group asked for, or null for the whole graph. */
  scope: NodeRef | null;
  /** True when private nodes were left out. */
  privateLeftOut: boolean;
  /** The areas the exported nodes belong to. */
  areas: NodeRef[];
  nodes: ExportedNode[];
  links: { from: string; to: string; type: string; note: string }[];
  /** Nodes that are not in the export but that a link points to, so every link can be read. */
  outside: NodeRef[];
}

export interface Meta {
  kinds: { kind: string; count: number }[];
  linkTypes: { type: string; count: number }[];
  areas: GraphNode[];
  /** Sub-categories: nodes of kind "group", which sit inside an area (or inside another group) and hold related nodes. */
  groups: GraphNode[];
  stats: { nodes: number; links: number; entries: number; sources: number; changes: number };
}

// ---------------------------------------------------------------- writes

/**
 * Every write is a list of ops applied as one atomic, undoable change.
 * Node references (`from`, `to`, `nodeId`, `keepId` ...) may be a real id, or the `tempId`
 * of a createNode earlier in the same list.
 */
export type Op =
  | { op: 'createNode'; tempId?: string; title: string; kind: string; notes?: string; status?: Status | null; due?: string | null; cite?: CiteRef }
  | { op: 'updateNode'; id: string; patch: { title?: string; kind?: string; notes?: string; status?: Status | null; due?: string | null; hiddenFrom?: Audience[] } }
  | { op: 'deleteNode'; id: string }
  | { op: 'createLink'; from: string; to: string; type: string; note?: string }
  | { op: 'updateLink'; id: string; patch: { type?: string; note?: string } }
  | { op: 'deleteLink'; id: string }
  | { op: 'addEntry'; nodeId: string; date: string; text: string; value?: number | null; unit?: string | null; cite?: CiteRef }
  | { op: 'updateEntry'; id: string; patch: { date?: string; text?: string; value?: number | null; unit?: string | null } }
  | { op: 'deleteEntry'; id: string }
  | { op: 'addCitation'; nodeId: string; cite: CiteRef }
  /** Moves removeId's links, entries and citations onto keepId, appends its notes, then deletes it. */
  | { op: 'mergeNodes'; keepId: string; removeId: string };

export interface CiteRef {
  sourceId: string;
  quote: string;
}

export interface ChangeRequest {
  actor: Actor;
  summary: string;
  ops: Op[];
  /** Set when the change came from an ingested source. */
  sourceId?: string | null;
}

export interface Change {
  id: string;
  actor: Actor;
  summary: string;
  createdAt: string;
  undone: boolean;
  undoneAt: string | null;
  sourceId: string | null;
  counts: { nodes: number; links: number; entries: number };
}

export interface ApplyResult {
  change: Change;
  /** tempId -> real id, for every createNode that had a tempId. */
  idMap: Record<string, string>;
  /** Ids of nodes created or changed, so the page can refresh them. */
  touched: string[];
}

// ---------------------------------------------------------------- AI: proposals

export interface ProposalItem {
  id: string;
  group: 'node' | 'edit' | 'link' | 'entry';
  op: Op;
  /** Verbatim passage from the source this item is based on. */
  quote: string | null;
  /** The model's one-line reason, shown small under the item. */
  reason: string | null;
  /** A human-readable line built by the server, e.g. "Fail-fast loop —ADDRESSES→ Thought-to-body handoff". */
  label: string;
  selected: boolean;
  /**
   * Links this item makes redundant, removed in the same change when the item is accepted. Used when a node
   * moves into a group: its direct link to the area goes, and comes back if the change is undone.
   */
  replacesLinkIds?: string[];
}

export interface ProposalQuestion {
  id: string;
  question: string;
  answer: string | null;
}

export type ProposalStatus = 'running' | 'questions' | 'ready' | 'accepted' | 'discarded' | 'failed';

export interface Proposal {
  id: string;
  /** 'organise' sorts the nodes filed straight under an area or group into sub-groups. 'external' was sent by another program over MCP. */
  kind: 'ingest' | 'capture' | 'ask' | 'talk' | 'organise' | 'external';
  sourceId: string | null;
  sourceTitle: string;
  status: ProposalStatus;
  progress: { step: string; done: number; total: number } | null;
  questions: ProposalQuestion[];
  items: ProposalItem[];
  error: string | null;
  /** Name of the AI profile that produced it. */
  profile: string;
  usage: { inputTokens: number; outputTokens: number; steps: number } | null;
  /** Set once accepted. */
  changeId: string | null;
  createdAt: string;
  updatedAt: string;
}

export type ProposalSummary = Omit<Proposal, 'items' | 'questions'> & { itemCount: number; questionCount: number };

// ---------------------------------------------------------------- AI: ask

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  /** Assistant text cites nodes inline as [[n_xxxxxxxx]]. */
  text: string;
  /** Every node cited in `text`, resolved so the page can draw chips without extra requests. */
  citations: NodeRef[];
  /** Every node the AI read while answering, in order, for "show path". */
  visited: string[];
  /** Proposals raised by this answer, if any. */
  proposalIds: string[];
  /** Changes already written by this message (talk with auto-apply on). Missing on older messages. */
  applied?: AppliedChange[];
  createdAt: string;
}

/**
 * 'ask' answers a question from the graph. 'talk' is a conversation in which the AI also asks
 * questions, and proposes graph changes from what the person tells it.
 */
export type ChatMode = 'ask' | 'talk';

export interface ChatThread {
  id: string;
  title: string;
  /** Threads saved before talk existed have no mode; read a missing value as 'ask'. */
  mode?: ChatMode;
  /** The check-in run that started this conversation, if one did. */
  runId?: string | null;
  messages: ChatMessage[];
  createdAt: string;
  updatedAt: string;
}

/** A change written during a talk because auto-apply is on. The page shows it with an Undo button. */
export interface AppliedChange {
  changeId: string;
  proposalId: string;
  /** One line, e.g. "Added 2 nodes, 1 link, 1 log entry". */
  summary: string;
}

/** Sent over the /api/ask and /api/talk event streams, one JSON object per `data:` line. */
export type AskEvent =
  /** `userMessage` is null when the AI opens the conversation (a talk started without a message). */
  | { type: 'thread'; threadId: string; userMessage: ChatMessage | null }
  | { type: 'text'; delta: string }
  | { type: 'tool'; name: string; summary: string; nodeIds: string[] }
  /** Changes are waiting as a checklist (auto-apply off). */
  | { type: 'proposal'; proposalId: string }
  /** Changes were written at once (talk with auto-apply on). */
  | { type: 'applied'; applied: AppliedChange }
  | { type: 'done'; message: ChatMessage }
  | { type: 'error'; message: string };

// ---------------------------------------------------------------- talk, schedule, notifications

export interface TalkSettings {
  /**
   * When true, what the AI proposes during a talk is written at once, as one undoable change per
   * proposal. When false (the default) it waits as a checklist, like every other AI proposal.
   */
  autoApply: boolean;
  /** Standing guidance for every talk, in the person's own words. May be empty. */
  about: string;
}

/**
 * One standing note the person wants the AI to keep in mind across every talk, such as a preference
 * ("keep it short") or an instruction not to ask about something. The AI can add these itself when
 * told to remember something; the person can add or remove them in the Graph tab.
 */
export interface MemoryNote {
  id: string; // mem_xxxxxxxx
  text: string;
  createdAt: string;
}

/** One cached conversation starter shown when opening Talk, grounded in the graph. */
export interface TalkStarter {
  id: string;
  question: string;
  kind: 'least_entries' | 'quiet_area' | 'most_connected' | 'general';
  /** Short pill label explaining why Sidera picked it, e.g. "No entries yet", "Most connected". */
  reason: string;
  nodeId?: string;
}

/** Cached questions for opening Talk or Ask without waiting on a model call. */
export interface StarterQuestions {
  talk: TalkStarter[];
  ask: string[];
  generatedAt: string;
}

/** Something that happens on a schedule. */
export interface Checkin {
  id: string; // k_xxxxxxxx
  name: string;
  /**
   * 'talk': the AI opens a conversation about `focus`.
   * 'digest': the weekly summary is written and offered.
   */
  kind: 'talk' | 'digest';
  enabled: boolean;
  /** Local time of the machine Sidera runs on, 24-hour "HH:MM". */
  time: string;
  /** Days it runs: 0 = Sunday ... 6 = Saturday. */
  days: number[];
  /** For 'talk': what the AI should ask about. Ignored for 'digest'. */
  focus: string;
  /** Send a notification to this person's subscribed devices when it comes due. */
  notify: boolean;
}

export interface ScheduleSettings {
  /** Master switch. While true nothing comes due and nothing is notified. */
  paused: boolean;
  talk: TalkSettings;
  checkins: Checkin[];
}

/** One device that asked for notifications. The push endpoint itself never leaves the server. */
export interface PushDevice {
  id: string; // d_xxxxxxxx
  label: string;
  createdAt: string;
}

export interface ScheduleView extends ScheduleSettings {
  devices: PushDevice[];
  /** IANA name of the server's time zone, so the page can say which clock the times use. */
  timezone: string;
  /** The server's current local time, "HH:MM". */
  now: string;
}

/** One occasion on which a check-in came due. */
export interface CheckinRun {
  id: string; // r_xxxxxxxx
  checkinId: string;
  kind: Checkin['kind'];
  name: string;
  focus: string;
  dueAt: string; // ISO
  /** 'due': waiting for the person. 'started': they opened it. 'skipped': they dismissed it. */
  status: 'due' | 'started' | 'skipped';
  /** The talk thread, once started. */
  threadId: string | null;
}

// ---------------------------------------------------------------- AI: providers

export type AiApiStyle = 'messages' | 'responses' | 'chat-completions';

export interface AiProfile {
  /** Unique name shown in settings, e.g. "claude", "gpt", "local". */
  name: string;
  /** 'anthropic' | 'openai' | 'openai-compatible', or any provider registered in server/ai/providers.ts. */
  provider: string;
  api: AiApiStyle;
  model: string;
  /** Only for openai-compatible endpoints (local model servers, gateways). */
  baseURL?: string;
  /** Name of the variable in .env that holds the key. The key itself never leaves the server. */
  keyEnv?: string;
  /** Passed through as the provider's own options, e.g. { thinking: { type: 'adaptive' } }. */
  options?: Record<string, unknown>;
}

export interface AiProfileView extends AiProfile {
  hasKey: boolean;
  /** Result of the last connection test, if one was run. */
  lastTest: { ok: boolean; message: string; at: string } | null;
}

export interface AiSettings {
  profiles: AiProfile[];
  /** Which profile each job uses. Empty string means "not set up yet". Talk uses the 'ask' profile. */
  use: { ingest: string; ask: string; capture: string; digest: string };
  limits: {
    /** Tool-loop steps per request. */
    maxSteps: number;
    maxOutputTokens: number;
    /** Characters of source text handled per ingest piece. Smaller pieces are read more closely. */
    chunkChars: number;
    /** How many times the AI re-checks each ingest piece for things it left out. 0 turns it off. */
    secondLooks: number;
    queryTimeoutMs: number;
    queryMaxRows: number;
  };
}

export interface AiSettingsView {
  profiles: AiProfileView[];
  use: AiSettings['use'];
  limits: AiSettings['limits'];
}

// ---------------------------------------------------------------- embeddings

export interface EmbedSettings {
  /** 'local' | 'hash' | 'openai-compatible', or any provider registered in server/embed/index.ts. */
  provider: string;
  model: string;
  dims: number;
  /** Only for HTTP endpoints such as openai-compatible (for example http://localhost:11434/v1). */
  baseURL?: string;
  /** Name of the variable in .env that holds the key. Optional for local servers. */
  keyEnv?: string;
  /** Extra options passed through to the provider, e.g. { dimensions: 384 }. */
  options?: Record<string, unknown>;
}

export interface EmbedProviderInfo {
  name: string;
  label: string;
  hint: string;
  needsBaseURL: boolean;
  needsModel: boolean;
  keyRequired: boolean;
}

export interface EmbedPreset {
  name: string;
  label: string;
  config: EmbedSettings;
}

export interface EmbedSettingsView extends EmbedSettings {
  hasKey: boolean;
  providers: EmbedProviderInfo[];
  presets: EmbedPreset[];
}

// ---------------------------------------------------------------- tracking

export interface Series {
  nodeId: string;
  unit: string | null;
  points: { date: string; value: number; entryId: string; text: string }[];
}

/** A link as the digest lists it, with both ends named. */
export interface DigestLink {
  id: string;
  type: string;
  from: NodeRef;
  to: NodeRef;
}

/** What moved in one area during a digest period. */
export interface DigestMove {
  /** Null for things not connected to any area. */
  area: NodeRef | null;
  /** Nodes added in the period, oldest first. */
  added: NodeRef[];
  /** Tasks and issues marked done in the period that are still done. */
  closed: NodeRef[];
  /** Links made in the period that still exist, oldest first. A very long list is cut; `linkCount` is not. */
  links: DigestLink[];
  linkCount: number;
}

export interface Digest {
  from: string; // YYYY-MM-DD, inclusive
  to: string; // YYYY-MM-DD, inclusive
  changes: number;
  nodesCreated: NodeRef[];
  entries: TimelineEntry[];
  byArea: { area: NodeRef; entries: number; nodesTouched: number }[];
  /** Areas with no new entries and no touched nodes in the period. */
  neglected: NodeRef[];
  /** Area by area, busiest first. Only areas where something was added, finished or linked. */
  moved: DigestMove[];
  /** Links made in the period, each counted once. */
  linksMade: number;
  /** Written by the AI when a digest profile is set up, otherwise null. */
  summary: string | null;
}

// ---------------------------------------------------------------- sign-in and tokens

/** 'read' tokens can only read; 'write' tokens can also hand over proposals and make changes, but never touch settings, keys or sign-in. */
export type TokenScope = 'read' | 'write';

/** An API token as the page sees it. The token itself is shown once, when it is made. */
export interface TokenView {
  id: string; // k_xxxxxxxx
  name: string;
  scope: TokenScope;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface AuthStatus {
  /** True once a password is set: every API call then needs a session or a token. */
  enabled: boolean;
  /** Whether this browser may use the API right now. Always true while sign-in is off. */
  authed: boolean;
  /** How long a session lasts, in days. */
  sessionDays: number;
  minPassword: number;
}

// ---------------------------------------------------------------- errors

/** Every failed API call returns this body with a 4xx or 5xx status. */
export interface ApiError {
  error: string;
  /** 'not_found' | 'invalid' | 'conflict' | 'no_provider' | 'provider_error' | 'unauthorized' | 'forbidden' | 'rate_limited' | 'internal' */
  code: string;
}
