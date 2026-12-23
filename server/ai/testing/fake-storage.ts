// A small in-memory Storage for tests of the AI module. It implements the methods the AI code calls,
// with no Cypher and no embeddings: search is substring matching, query returns a canned result.
import { createHash } from 'node:crypto';
import type {
  Actor, ApplyResult, Audience, Change, ChangeRequest, Citation, Digest, GraphLink, GraphNode, LinkView, LogEntry, Meta, NodeDetail, Op,
  PathResult, SearchHit, Series, Source, SourceSummary, Status, Subgraph, TimelineEntry,
} from '../../../shared/types.ts';
import { effectiveHidden } from '../../privacy.ts';
import { StorageError } from '../../storage/types.ts';
import { TASK_KINDS, whatMoved } from '../../storage/moved.ts';
import { localDate, normDue, normHiddenFrom } from '../../storage/util.ts';
import type { QueryResult, Storage } from '../../storage/types.ts';

let counter = 0;
const b36 = 'abcdefghijklmnopqrstuvwxyz0123456789';
function rid(prefix: string): string {
  counter++;
  let out = '';
  let x = counter * 2654435761 + Math.floor(Math.random() * 1e9);
  for (let i = 0; i < 8; i++) { out += b36[Math.abs(x) % 36]; x = Math.floor(x / 36) + i * 7919; }
  return prefix + out;
}

interface State {
  nodes: Map<string, GraphNode>;
  links: GraphLink[];
  entries: LogEntry[];
  cites: Map<string, Citation[]>;
}

function cloneState(s: State): State {
  return {
    nodes: new Map([...s.nodes].map(([k, v]) => [k, { ...v }])),
    links: s.links.map((l) => ({ ...l })),
    entries: s.entries.map((e) => ({ ...e })),
    cites: new Map([...s.cites].map(([k, v]) => [k, v.map((c) => ({ ...c }))])),
  };
}

const norm = (t: string) => t.trim().replace(/\s+/g, ' ').toLowerCase();

export class FakeStorage implements Storage {
  state: State = { nodes: new Map(), links: [], entries: [], cites: new Map() };
  sources = new Map<string, Source>();
  changes: Change[] = [];
  private touchedBy = new Map<string, string[]>();
  snapshots = new Map<string, State>();
  docs = new Map<string, Map<string, { v: unknown; t: number }>>();
  clock = 0;
  /** Every ChangeRequest passed to applyChange, so tests can inspect what would be written. */
  applied: ChangeRequest[] = [];
  /** Canned answer for graph_query. */
  queryHandler: (cypher: string) => QueryResult = () => ({ columns: ['id'], rows: [], truncated: false });
  /** Set to make every storage.search throw, for failure tests. */
  failSearch: Error | null = null;

  constructor(areas: string[] = ['Health', 'Mind', 'Work', 'Growth']) {
    for (const a of areas) this.addNode({ title: a, kind: 'area' });
  }

  // ---- seeding helpers (not part of Storage)
  addNode(n: { id?: string; title: string; kind?: string; notes?: string; status?: Status | null; due?: string | null; hiddenFrom?: Audience[] }): GraphNode {
    const now = new Date().toISOString();
    const node: GraphNode = {
      id: n.id ?? rid('n_'), title: n.title, kind: n.kind ?? 'note', notes: n.notes ?? '', status: n.status ?? null,
      due: normDue(n.due), createdAt: now, updatedAt: now, areaId: null, degree: 0,
      hiddenFrom: n.hiddenFrom ? normHiddenFrom(n.hiddenFrom) : [], hiddenEffective: [],
    };
    this.state.nodes.set(node.id, node);
    return node;
  }
  addLink(from: string, to: string, type: string, note = ''): GraphLink {
    const l: GraphLink = { id: rid('l_'), from, to, type, note, createdAt: new Date().toISOString() };
    this.state.links.push(l);
    return l;
  }
  addEntry(nodeId: string, date: string, text: string, value: number | null = null, unit: string | null = null): LogEntry {
    const e: LogEntry = { id: rid('e_'), nodeId, date, text, value, unit, createdAt: new Date().toISOString() };
    this.state.entries.push(e);
    return e;
  }
  byTitle(title: string): GraphNode | undefined {
    return [...this.state.nodes.values()].find((n) => norm(n.title) === norm(title));
  }
  count() {
    const nodes = [...this.state.nodes.values()].filter((n) => n.kind !== 'area').length;
    return { nodes, links: this.state.links.length, entries: this.state.entries.length };
  }

  // ---- lifecycle
  async init() {}
  async close() {}

  // ---- reads
  private withDegree(n: GraphNode): GraphNode {
    const degree = this.state.links.filter((l) => l.from === n.id || l.to === n.id).length;
    const area = this.areaNodeOf(n);
    return { ...n, degree, areaId: area?.id ?? null, hiddenEffective: effectiveHidden(n, area) };
  }
  /** The nearest area node over links (the node itself when it is one). */
  private areaNodeOf(n: GraphNode): GraphNode | null {
    if (n.kind === 'area') return n;
    const seen = new Set([n.id]);
    let frontier = [n.id];
    while (frontier.length) {
      const next: string[] = [];
      for (const f of frontier) {
        for (const l of this.state.links) {
          const o = l.from === f ? l.to : l.to === f ? l.from : null;
          const on = o ? this.state.nodes.get(o) : undefined;
          if (!o || !on || seen.has(o)) continue;
          if (on.kind === 'area') return on;
          seen.add(o);
          next.push(o);
        }
      }
      frontier = next;
    }
    return null;
  }
  private ref(id: string) {
    const n = this.state.nodes.get(id)!;
    return { id: n.id, title: n.title, kind: n.kind, status: n.status };
  }

  async getNode(id: string): Promise<NodeDetail | null> {
    const n = this.state.nodes.get(id);
    if (!n) return null;
    const links: LinkView[] = [];
    for (const l of this.state.links) {
      if (l.from === id && this.state.nodes.has(l.to)) links.push({ ...l, direction: 'out', other: this.ref(l.to) });
      else if (l.to === id && this.state.nodes.has(l.from)) links.push({ ...l, direction: 'in', other: this.ref(l.from) });
    }
    const entries = this.state.entries.filter((e) => e.nodeId === id).sort((a, b) => (a.date < b.date ? 1 : -1));
    return { node: this.withDegree(n), links, entries, citations: (this.state.cites.get(id) ?? []).map((c) => ({ ...c })) };
  }
  async getNodes(ids: string[]): Promise<GraphNode[]> {
    return ids.map((i) => this.state.nodes.get(i)).filter((n): n is GraphNode => !!n).map((n) => this.withDegree(n));
  }
  async listNodes(filter: { kind?: string; status?: Status | 'none'; areaId?: string; unlinked?: boolean; limit?: number; offset?: number } = {}): Promise<GraphNode[]> {
    const kind = filter.kind ? filter.kind.trim().toLowerCase() : null;
    let all = [...this.state.nodes.values()].map((n) => this.withDegree(n));
    if (kind) all = all.filter((n) => n.kind === kind);
    if (filter.status) {
      all = all.filter((n) => (filter.status === 'none' ? n.status === null : n.status === filter.status));
    }
    if (filter.areaId) {
      all = all.filter((n) => (filter.areaId === 'none' ? n.areaId === null : n.areaId === filter.areaId));
    }
    if (filter.unlinked) all = all.filter((n) => n.degree === 0);
    all.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : a.title.localeCompare(b.title)));
    return all.slice(filter.offset ?? 0, (filter.offset ?? 0) + (filter.limit ?? 100));
  }
  async search(query: string, opts: { limit?: number; kinds?: string[] } = {}): Promise<SearchHit[]> {
    if (this.failSearch) throw this.failSearch;
    const q = norm(query);
    const tokens = q.split(' ').filter((t) => t.length > 2);
    const hits: SearchHit[] = [];
    for (const n of this.state.nodes.values()) {
      if (opts.kinds?.length && !opts.kinds.includes(n.kind)) continue;
      const title = norm(n.title);
      const notes = norm(n.notes);
      let score = 0;
      let matched: SearchHit['matched'] = 'title';
      let snippet = n.title;
      let entry: LogEntry | undefined;
      if (title.includes(q)) score = title === q ? 1 : 0.8;
      else if (tokens.some((t) => title.includes(t))) score = 0.5;
      else if (notes.includes(q) || tokens.some((t) => notes.includes(t))) { score = 0.4; matched = 'notes'; snippet = n.notes; }
      else {
        const e = this.state.entries.find((x) => x.nodeId === n.id && (norm(x.text).includes(q) || tokens.some((t) => norm(x.text).includes(t))));
        if (e) { score = 0.3; matched = 'entry'; snippet = e.text; entry = e; }
      }
      if (score > 0) hits.push({ node: this.withDegree(n), score, matched, snippet, ...(entry ? { entry } : {}) });
    }
    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, opts.limit ?? 10);
  }
  async neighbours(id: string, depth = 1, opts: { limit?: number } = {}): Promise<Subgraph> {
    const seen = new Set([id]);
    let frontier = [id];
    for (let d = 0; d < depth; d++) {
      const next: string[] = [];
      for (const f of frontier) {
        for (const l of this.state.links) {
          const other = l.from === f ? l.to : l.to === f ? l.from : null;
          if (other && !seen.has(other) && this.state.nodes.has(other)) { seen.add(other); next.push(other); }
        }
      }
      frontier = next;
    }
    const ids = [...seen].slice(0, opts.limit ?? 50);
    const set = new Set(ids);
    return {
      nodes: ids.map((i) => this.withDegree(this.state.nodes.get(i)!)),
      links: this.state.links.filter((l) => set.has(l.from) && set.has(l.to)),
    };
  }
  async findPath(fromId: string, toId: string, opts: { maxHops?: number } = {}): Promise<PathResult | null> {
    const max = opts.maxHops ?? 6;
    const prev = new Map<string, { id: string; link: GraphLink }>();
    const seen = new Set([fromId]);
    let frontier = [fromId];
    for (let d = 0; d < max && frontier.length && !seen.has(toId); d++) {
      const next: string[] = [];
      for (const f of frontier) {
        for (const l of this.state.links) {
          const other = l.from === f ? l.to : l.to === f ? l.from : null;
          if (other && !seen.has(other) && this.state.nodes.get(other)?.kind !== 'area') { seen.add(other); prev.set(other, { id: f, link: l }); next.push(other); }
        }
      }
      frontier = next;
    }
    if (!seen.has(toId)) return null;
    const nodes: GraphNode[] = [];
    const links: GraphLink[] = [];
    let cur = toId;
    while (cur !== fromId) {
      nodes.unshift(this.withDegree(this.state.nodes.get(cur)!));
      const p = prev.get(cur)!;
      links.unshift(p.link);
      cur = p.id;
    }
    nodes.unshift(this.withDegree(this.state.nodes.get(fromId)!));
    return { nodes, links };
  }
  async timeline(filter: { from?: string; to?: string; nodeId?: string; areaId?: string; kind?: string; limit?: number; offset?: number } = {}): Promise<TimelineEntry[]> {
    const kind = filter.kind ? filter.kind.trim().toLowerCase() : undefined;
    const areaId = filter.areaId || undefined;
    const offset = Math.max(0, filter.offset ?? 0);
    const limit = filter.limit ?? 50;
    return this.state.entries
      .filter((e) => {
        if (filter.from && e.date < filter.from) return false;
        if (filter.to && e.date > filter.to) return false;
        if (filter.nodeId && e.nodeId !== filter.nodeId) return false;
        const n = this.state.nodes.get(e.nodeId);
        if (!n) return false;
        if (kind && n.kind !== kind) return false;
        if (areaId) {
          const a = this.areaNodeOf(n)?.id ?? null;
          if (areaId === 'none' ? a !== null : a !== areaId) return false;
        }
        return true;
      })
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
      .slice(offset, offset + limit)
      .map((e) => ({ ...e, nodeTitle: this.state.nodes.get(e.nodeId)?.title ?? '', nodeKind: this.state.nodes.get(e.nodeId)?.kind ?? '' }));
  }
  async overview(): Promise<Subgraph> {
    return { nodes: [...this.state.nodes.values()].map((n) => this.withDegree(n)), links: [...this.state.links] };
  }
  async meta(): Promise<Meta> {
    const kinds = new Map<string, number>();
    for (const n of this.state.nodes.values()) kinds.set(n.kind, (kinds.get(n.kind) ?? 0) + 1);
    const types = new Map<string, number>();
    for (const l of this.state.links) types.set(l.type, (types.get(l.type) ?? 0) + 1);
    return {
      kinds: [...kinds].map(([kind, count]) => ({ kind, count })),
      linkTypes: [...types].map(([type, count]) => ({ type, count })),
      areas: [...this.state.nodes.values()].filter((n) => n.kind === 'area').map((n) => this.withDegree(n)),
      groups: [...this.state.nodes.values()].filter((n) => n.kind === 'group').map((n) => this.withDegree(n)),
      stats: { nodes: this.state.nodes.size, links: this.state.links.length, entries: this.state.entries.length, sources: this.sources.size, changes: this.changes.length },
    };
  }
  async series(): Promise<Series[]> { return []; }
  async digest(from: string, to: string): Promise<Digest> {
    const entries = await this.timeline({ from, to, limit: 200 });
    const within = (at: string) => localDate(new Date(at)) >= from && localDate(new Date(at)) <= to;
    const areas = [...this.state.nodes.values()].filter((n) => n.kind === 'area').map((n) => this.ref(n.id));
    const nodesCreated = [...this.state.nodes.values()].filter((n) => n.kind !== 'area' && within(n.createdAt)).map((n) => this.ref(n.id));
    // Finished: touched by a change in the period, done now, and not done before it.
    const finished = new Set<string>();
    for (const c of this.changes) {
      if (c.undone || !within(c.createdAt)) continue;
      for (const id of this.touchedBy.get(c.id) ?? []) {
        const before = this.snapshots.get(c.id)?.nodes.get(id);
        const now = this.state.nodes.get(id);
        if (before && before.status !== 'done' && now?.status === 'done' && TASK_KINDS.includes(now.kind)) finished.add(id);
      }
    }
    const links = this.state.links
      .filter((l) => within(l.createdAt) && this.state.nodes.has(l.from) && this.state.nodes.has(l.to))
      .map((l) => ({ id: l.id, type: l.type, from: this.ref(l.from), to: this.ref(l.to) }));
    const moved = whatMoved({
      added: nodesCreated, closed: [...finished].map((id) => this.ref(id)), links, areas,
      areaOf: (id) => this.areaNodeOf(this.state.nodes.get(id)!)?.id,
    });
    return { from, to, changes: this.changes.length, nodesCreated, entries, byArea: [], neglected: areas, moved, linksMade: links.length, summary: null };
  }
  async query(cypher: string): Promise<QueryResult> {
    if (/\b(CREATE|DELETE|SET|MERGE|REMOVE|DROP)\b/i.test(cypher)) throw new StorageError('invalid', 'This session is read-only: write queries are refused.');
    return this.queryHandler(cypher);
  }
  async describeSchema(): Promise<string> {
    return 'Node(id, title, kind, notes, status). Edge LINK(type, note) between nodes. Entry(date, text, value, unit) attached to a node.';
  }

  // ---- sources
  async addSource(input: { title: string; text: string; kind: Source['kind']; filename?: string | null }) {
    const hash = createHash('sha256').update(input.text.replace(/\s+/g, ' ').trim()).digest('hex');
    for (const s of this.sources.values()) if (s.hash === hash) return { source: s, duplicate: true };
    const source: Source = { id: rid('s_'), title: input.title, kind: input.kind, filename: input.filename ?? null, text: input.text, hash, createdAt: new Date().toISOString() };
    this.sources.set(source.id, source);
    return { source, duplicate: false };
  }
  async getSource(id: string) { return this.sources.get(id) ?? null; }
  async listSources(): Promise<SourceSummary[]> {
    return [...this.sources.values()].map(({ text, ...s }) => ({ ...s, chars: text.length, nodeCount: 0, entryCount: 0 }));
  }

  // ---- writes
  async applyChange(request: ChangeRequest): Promise<ApplyResult> {
    this.applied.push(structuredClone(request));
    const before = cloneState(this.state);
    const idMap: Record<string, string> = {};
    const touched = new Set<string>();
    const counts = { nodes: 0, links: 0, entries: 0 };
    const real = (r: string) => idMap[r] ?? r;
    const need = (id: string) => {
      if (!this.state.nodes.has(id)) throw new StorageError('not_found', `No node ${id}.`);
      return id;
    };
    const cite = (nodeId: string, c?: { sourceId: string; quote: string }) => {
      if (!c) return;
      const s = this.sources.get(c.sourceId);
      if (!s) throw new StorageError('not_found', `No source ${c.sourceId}.`);
      const list = this.state.cites.get(nodeId) ?? [];
      list.push({ sourceId: s.id, sourceTitle: s.title, quote: c.quote });
      this.state.cites.set(nodeId, list);
    };
    try {
      for (const op of request.ops as Op[]) {
        switch (op.op) {
          case 'createNode': {
            const n = this.addNode({ title: op.title, kind: op.kind, notes: op.notes, status: op.status ?? null, due: op.due });
            if (op.tempId) idMap[op.tempId] = n.id;
            cite(n.id, op.cite);
            counts.nodes++; touched.add(n.id);
            break;
          }
          case 'updateNode': {
            const n = this.state.nodes.get(need(real(op.id)))!;
            if (request.actor === 'ai' && 'hiddenFrom' in op.patch) throw new StorageError('invalid', 'The AI cannot change who may read a node.');
            const patch = { ...op.patch } as Record<string, unknown>;
            if (patch.due !== undefined) patch.due = normDue(patch.due);
            if (patch.hiddenFrom !== undefined) patch.hiddenFrom = normHiddenFrom(patch.hiddenFrom);
            Object.assign(n, patch, { updatedAt: new Date().toISOString() });
            touched.add(n.id);
            break;
          }
          case 'createLink': {
            const l = this.addLink(need(real(op.from)), need(real(op.to)), op.type, op.note);
            counts.links++; touched.add(l.from); touched.add(l.to);
            break;
          }
          case 'addEntry': {
            const id = need(real(op.nodeId));
            this.addEntry(id, op.date, op.text, op.value ?? null, op.unit ?? null);
            cite(id, op.cite);
            counts.entries++; touched.add(id);
            break;
          }
          case 'addCitation': cite(need(real(op.nodeId)), op.cite); touched.add(real(op.nodeId)); break;
          case 'deleteLink': {
            const i = this.state.links.findIndex((l) => l.id === op.id);
            if (i < 0) throw new StorageError('not_found', `There is no link with id ${op.id}.`);
            const [l] = this.state.links.splice(i, 1);
            touched.add(l.from); touched.add(l.to);
            break;
          }
          default: throw new StorageError('invalid', `The fake storage does not support ${op.op}.`);
        }
      }
    } catch (e) {
      this.state = before;
      throw e;
    }
    const change: Change = {
      id: rid('c_'), actor: request.actor, summary: request.summary, createdAt: new Date().toISOString(), undone: false, undoneAt: null,
      sourceId: request.sourceId ?? null, counts,
    };
    this.changes.push(change);
    this.snapshots.set(change.id, before);
    this.touchedBy.set(change.id, [...touched]);
    return { change, idMap, touched: [...touched] };
  }
  async undo(changeId: string): Promise<Change> {
    const change = this.changes.find((c) => c.id === changeId);
    if (!change) throw new StorageError('not_found', 'No such change.');
    const later = this.changes.slice(this.changes.indexOf(change) + 1).some((c) => !c.undone);
    if (later) throw new StorageError('conflict', 'Later changes depend on this one.');
    this.state = this.snapshots.get(changeId)!;
    change.undone = true;
    change.undoneAt = new Date().toISOString();
    return change;
  }
  async listChanges(opts: { actor?: Actor; q?: string; limit?: number; offset?: number } = {}): Promise<Change[]> {
    const query = opts.q?.trim().toLowerCase() ?? '';
    const offset = Math.max(0, opts.offset ?? 0);
    const limit = opts.limit ?? 50;
    return [...this.changes]
      .reverse()
      .filter((c) => (!opts.actor || c.actor === opts.actor) && (!query || c.summary.toLowerCase().includes(query)))
      .slice(offset, offset + limit);
  }
  async changeNodes(changeIds: string[]): Promise<Map<string, string[]>> {
    return new Map(changeIds.flatMap((id) => (this.touchedBy.has(id) ? [[id, this.touchedBy.get(id)!] as const] : [])));
  }
  async sourceQuotes(sourceId: string): Promise<{ nodeId: string; quote: string }[]> {
    return [...this.state.cites].flatMap(([nodeId, list]) => list.filter((c) => c.sourceId === sourceId).map((c) => ({ nodeId, quote: c.quote })));
  }

  // ---- docs
  async putDoc<T>(collection: string, id: string, value: T) {
    const c = this.docs.get(collection) ?? new Map();
    c.set(id, { v: JSON.parse(JSON.stringify(value)), t: ++this.clock });
    this.docs.set(collection, c);
  }
  async getDoc<T>(collection: string, id: string): Promise<T | null> {
    const d = this.docs.get(collection)?.get(id);
    return d ? (JSON.parse(JSON.stringify(d.v)) as T) : null;
  }
  async listDocs<T>(collection: string, opts: { limit?: number } = {}): Promise<T[]> {
    const all = [...(this.docs.get(collection)?.values() ?? [])].sort((a, b) => b.t - a.t);
    return all.slice(0, opts.limit ?? 100).map((d) => JSON.parse(JSON.stringify(d.v)) as T);
  }
  async deleteDoc(collection: string, id: string) { this.docs.get(collection)?.delete(id); }

  async backup() { return { dir: '', files: [] as string[] }; }
}
