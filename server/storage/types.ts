// The storage plug point. This interface is the only way the rest of the server touches the database.
// The Grafeo implementation lives in ./grafeo.ts; another engine means another file implementing this.
import type {
  Actor, ApplyResult, Change, ChangeRequest, Digest, GraphNode, Meta, NodeDetail, PathResult,
  SearchHit, Series, Source, SourceSummary, Status, Subgraph, TimelineEntry,
} from '../../shared/types.ts';

export class StorageError extends Error {
  code: 'not_found' | 'invalid' | 'conflict' | 'internal';
  constructor(code: StorageError['code'], message: string) {
    super(message);
    this.name = 'StorageError';
    this.code = code;
  }
}

export interface QueryResult {
  columns: string[];
  /** Plain JSON values only: no BigInt, no engine objects. */
  rows: Record<string, unknown>[];
  /** True when the row limit cut the result short. */
  truncated: boolean;
}

export interface Storage {
  /** Opens the database, creates indexes, and seeds the starting areas on first run. */
  init(): Promise<void>;
  close(): Promise<void>;

  // ---- reads -------------------------------------------------------------
  getNode(id: string): Promise<NodeDetail | null>;
  getNodes(ids: string[]): Promise<GraphNode[]>;
  listNodes(filter?: { kind?: string; status?: Status | 'none'; areaId?: string; unlinked?: boolean; limit?: number; offset?: number }): Promise<GraphNode[]>;
  /** Keyword and meaning search over node titles, notes, and log entries. A hit on an entry returns its node. */
  search(query: string, opts?: { limit?: number; mode?: 'hybrid' | 'keyword' | 'meaning'; kinds?: string[] }): Promise<SearchHit[]>;
  /** Nodes within `depth` hops (1 to 3) over user links only, plus the links among them. Includes the start node. */
  neighbours(id: string, depth?: number, opts?: { limit?: number; throughAreas?: boolean }): Promise<Subgraph>;
  /** Shortest chain of user links. By default it does not pass through area nodes, since "both are in Work" explains nothing. */
  findPath(fromId: string, toId: string, opts?: { maxHops?: number; throughAreas?: boolean }): Promise<PathResult | null>;
  /** Log entries, newest first. */
  timeline(filter?: { from?: string; to?: string; nodeId?: string; areaId?: string; kind?: string; limit?: number; offset?: number }): Promise<TimelineEntry[]>;
  /** What the map loads first: every area plus the most connected nodes, and the links among them. */
  overview(opts?: { limit?: number }): Promise<Subgraph>;
  meta(): Promise<Meta>;
  /**
   * The meaning vectors the engine already keeps for these nodes, by id. A node without one (the search model
   * was unavailable when it was saved) is left out. Optional: an engine without vectors leaves it undefined.
   */
  nodeVectors?(ids: string[]): Promise<Map<string, number[]>>;
  /**
   * The ids of the nodes each change created, edited, linked or removed, by change id. Optional: without it,
   * other AI tools are not shown change summaries, since there is no way to tell what they are about.
   */
  changeNodes?(changeIds: string[]): Promise<Map<string, string[]>>;
  /**
   * Every passage any node or log entry quotes from one source, with the node it belongs to. Optional:
   * without it, other AI tools get quotes without the text around them.
   */
  sourceQuotes?(sourceId: string): Promise<{ nodeId: string; quote: string }[]>;
  /** Numbers over time from a node's log, one series per unit. */
  series(nodeId: string): Promise<Series[]>;
  digest(from: string, to: string): Promise<Digest>;
  /**
   * Runs a Cypher query in a read-only session that the engine itself enforces.
   * Throws StorageError('invalid') for a write attempt, a syntax error, or a timeout.
   */
  query(cypher: string, opts?: { timeoutMs?: number; maxRows?: number }): Promise<QueryResult>;
  /** A short plain-text description of labels, properties and link types, given to the AI before it writes a query. */
  describeSchema(): Promise<string>;

  // ---- sources -----------------------------------------------------------
  /** Stores text verbatim. If the same text is already stored, returns that source with duplicate = true. */
  addSource(input: { title: string; text: string; kind: Source['kind']; filename?: string | null }): Promise<{ source: Source; duplicate: boolean }>;
  getSource(id: string): Promise<Source | null>;
  listSources(): Promise<SourceSummary[]>;

  // ---- writes ------------------------------------------------------------
  /** Applies every op or none. Records what is needed to reverse it. */
  applyChange(request: ChangeRequest): Promise<ApplyResult>;
  /** Reverses a whole change. Throws StorageError('conflict') if later edits make that impossible. */
  undo(changeId: string): Promise<Change>;
  listChanges(opts?: { actor?: Actor; q?: string; limit?: number; offset?: number }): Promise<Change[]>;

  // ---- small JSON documents (proposals, chat threads) ---------------------
  // Not part of the graph and not part of history.
  putDoc<T>(collection: string, id: string, value: T): Promise<void>;
  getDoc<T>(collection: string, id: string): Promise<T | null>;
  /** Newest first by the time each doc was last put. */
  listDocs<T>(collection: string, opts?: { limit?: number }): Promise<T[]>;
  deleteDoc(collection: string, id: string): Promise<void>;

  // ---- safety ------------------------------------------------------------
  /** Engine backup plus a plain-text export of everything, into a dated folder. Prunes folders older than the keep window. */
  backup(): Promise<{ dir: string; files: string[] }>;
  /** Clears stored meaning vectors and rebuilds vector indexes for `dims` after an embedding change. */
  resetVectors?(dims: number): Promise<void>;
}
