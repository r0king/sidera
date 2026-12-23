// The Grafeo implementation of Storage. Everything that talks to the database lives in this
// folder; the rest of the server only sees the Storage interface.
//
// How it fits together:
//  - The graph lives in Grafeo. A copy of the nodes and user links is kept in memory (state.ts)
//    so traversal, degree and area lookups stay fast. Writes go through one queue, run inside a
//    database transaction, and reach the in-memory copy only after the commit.
//  - Every change is a list of small steps (prims.ts). The reversing steps are stored with the
//    change, which is all undo needs.
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { GrafeoDB } from '@grafeo-db/js';
import type {
  Actor, ApplyResult, Change, ChangeRequest, Citation, Digest, GraphNode, LinkView, LogEntry, Meta, NodeDetail, PathResult,
  SearchHit, Series, Source, SourceSummary, Status, Subgraph, TimelineEntry,
} from '../../shared/types.ts';
import { getSettings, paths } from '../config.ts';
import { createEmbedder } from '../embed/index.ts';
import type { Embedder } from '../embed/index.ts';
import { runBackup } from './backup.ts';
import { movedToDone, TASK_KINDS, whatMoved } from './moved.ts';
import { planOp } from './ops.ts';
import type { PlanCtx } from './ops.ts';
import { entriesOf, exec, getEntry, rows, toEntry } from './prims.ts';
import type { ExecCtx, Prim, Tx } from './prims.ts';
import { schemaText } from './schema.ts';
import { byTitle, GraphState } from './state.ts';
import { StorageError } from './types.ts';
import type { QueryResult, Storage } from './types.ts';
import {
  addDays, checkDate, hashText, invalid, localDate, newId, normKind, nowIso, plain, readHiddenFrom,
} from './util.ts';

type Db = InstanceType<typeof GrafeoDB>;

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const ENTRY_COLS = 'e.id AS id, e.nodeId AS nodeId, e.date AS date, e.text AS text, e.value AS value, e.unit AS unit, e.createdAt AS createdAt';
const CHANGE_COLS = 'c.id AS id, c.actor AS actor, c.summary AS summary, c.createdAt AS createdAt, c.undone AS undone, c.undoneAt AS undoneAt, c.sourceId AS sourceId, c.nodes AS nodes, c.links AS links, c.entries AS entries';

const INDEXES: [string, string][] = [
  ['Thing', 'id'], ['Entry', 'id'], ['Entry', 'nodeId'], ['Source', 'id'], ['Source', 'hash'], ['Change', 'id'], ['Doc', 'key'],
];

function engineMessage(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return m.replace(/^Query error: /, '').replace(/^Database error: /, '').trim();
}

function toChange(r: Record<string, unknown>): Change {
  return {
    id: r.id as string,
    actor: r.actor as Change['actor'],
    summary: r.summary as string,
    createdAt: r.createdAt as string,
    undone: r.undone === true,
    undoneAt: r.undoneAt ? (r.undoneAt as string) : null,
    sourceId: r.sourceId ? (r.sourceId as string) : null,
    counts: { nodes: Number(r.nodes ?? 0), links: Number(r.links ?? 0), entries: Number(r.entries ?? 0) },
  };
}

interface Evidence {
  title: number;
  notes: number;
  entry: number;
  entryId: string | null;
  semNode: number;
  semEntry: number;
  semEntryId: string | null;
}

export class GrafeoStorage implements Storage {
  private db!: Db;
  private dbx!: Tx;
  private root = new GraphState();
  private fixedEmbedder?: Embedder;
  private cachedEmbedder: { key: string; embedder: Embedder } | null = null;
  private tail: Promise<unknown> = Promise.resolve();
  private seq = 0;
  private lastTs = 0;
  private opened = false;

  constructor(embedder?: Embedder) {
    this.fixedEmbedder = embedder;
  }

  private getEmbedder(): Embedder {
    if (this.fixedEmbedder) return this.fixedEmbedder;
    const cfg = getSettings().embed;
    const key = JSON.stringify(cfg);
    if (!this.cachedEmbedder || this.cachedEmbedder.key !== key) {
      this.cachedEmbedder = { key, embedder: createEmbedder() };
    }
    return this.cachedEmbedder.embedder;
  }

  // ================================================================ lifecycle

  async init(): Promise<void> {
    if (this.opened) return;
    const file = resolve(paths.data, 'sidera.grafeo');
    mkdirSync(dirname(file), { recursive: true });
    // Queries are stopped after 20 seconds; the AI's read-only queries are held to a shorter limit in query().
    this.db = GrafeoDB.create(file, { queryTimeout: 20_000 });
    this.dbx = { execute: (q, p) => (this.db as any).executeCypher(q, p) };
    this.opened = true;

    for (const [label, prop] of INDEXES) {
      try {
        await this.dbx.execute(`CREATE INDEX ix_${label.toLowerCase()}_${prop} FOR (n:${label}) ON (n.${prop})`);
      } catch (e) {
        if (!/already exists/i.test(String(e))) throw e;
      }
    }
    const dims = getSettings().embed.dims;
    // Opening a database restores its search indexes, and creating one again rebuilds it (seconds at a few
    // thousand nodes), so an index is only created when a probe says it is missing.
    const probe = new Array<number>(dims).fill(0.1);
    for (const [label, prop] of [['Thing', 'title'], ['Thing', 'notes'], ['Entry', 'text']] as const) {
      try { await this.db.textSearch(label, prop, 'probe', 1); } catch { await this.db.createTextIndex(label, prop); }
    }
    for (const label of ['Thing', 'Entry'] as const) {
      try {
        await this.db.vectorSearch(label, 'embedding', probe, 1);
      } catch (e) {
        if (/dimension|expects \d+/i.test(String(e))) {
          await this.db.dropVectorIndex(label, 'embedding').catch(() => {});
          await this.dbx.execute(`MATCH (n:${label}) WHERE n.embedding IS NOT NULL REMOVE n.embedding`);
        }
        await this.db.createVectorIndex(label, 'embedding', dims, 'cosine');
      }
    }

    await this.loadRoot();
    const [m] = await rows(this.dbx, 'MATCH (c:Change) RETURN max(c.seq) AS m');
    this.seq = Number(m?.m ?? 0);

    if (this.root.nodeCount === 0 && this.seq === 0) {
      await this.applyChange({
        actor: 'setup',
        summary: 'Create the starting areas',
        ops: getSettings().areas.map((name) => ({ op: 'createNode' as const, title: name, kind: 'area' })),
      });
    }
  }

  async close(): Promise<void> {
    if (!this.opened) return;
    await this.tail.catch(() => {});
    this.opened = false;
    this.db.close();
  }

  private async loadRoot() {
    const root = new GraphState();
    const nodes = await rows(
      this.dbx,
      'MATCH (n:Thing) RETURN n.id AS id, n.title AS title, n.kind AS kind, n.notes AS notes, n.status AS status, n.due AS due, n.createdAt AS createdAt, n.updatedAt AS updatedAt, n.hiddenFrom AS hiddenFrom',
    );
    for (const r of nodes) {
      root.putNode({
        id: r.id as string, title: r.title as string, kind: r.kind as string, notes: (r.notes as string) ?? '',
        status: (r.status as Status) || null, due: (r.due as string) || null, createdAt: r.createdAt as string, updatedAt: r.updatedAt as string,
        hiddenFrom: readHiddenFrom(r.hiddenFrom),
      });
    }
    const links = await rows(
      this.dbx,
      'MATCH (a:Thing)-[r]->(b:Thing) RETURN r.id AS id, a.id AS src, b.id AS dst, type(r) AS type, r.note AS note, r.createdAt AS createdAt',
    );
    for (const r of links) {
      root.putLink({ id: r.id as string, from: r.src as string, to: r.dst as string, type: r.type as string, note: (r.note as string) ?? '', createdAt: r.createdAt as string });
    }
    this.root = root;
  }

  /** Writes run one at a time, in the order they were asked for. */
  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.tail.then(fn, fn);
    this.tail = run.catch(() => {});
    return run;
  }

  private nextTs(): number {
    this.lastTs = Math.max(Date.now(), this.lastTs + 1);
    return this.lastTs;
  }

  // ================================================================ reads

  async getNode(id: string): Promise<NodeDetail | null> {
    const n = this.root.getNode(id);
    if (!n) return null;
    const links: LinkView[] = this.root.linksOf(id).flatMap((l) => {
      const outgoing = l.from === id;
      const other = this.root.getNode(outgoing ? l.to : l.from);
      return other ? [{ ...l, direction: outgoing ? ('out' as const) : ('in' as const), other: this.root.ref(other) }] : [];
    });
    links.sort((a, b) => (a.type < b.type ? -1 : a.type > b.type ? 1 : byTitle(a.other, b.other)));
    const entries = await entriesOf(this.dbx, id);
    const cites = await rows(
      this.dbx,
      'MATCH (n:Thing {id: $id})-[c:FROM_SOURCE]->(s:Source) RETURN s.id AS sourceId, s.title AS sourceTitle, c.quote AS quote',
      { id },
    );
    const citations: Citation[] = cites.map((c) => ({ sourceId: c.sourceId as string, sourceTitle: c.sourceTitle as string, quote: (c.quote as string) ?? '' }));
    return { node: this.root.view(n), links, entries, citations };
  }

  async getNodes(ids: string[]): Promise<GraphNode[]> {
    const out: GraphNode[] = [];
    for (const id of ids) {
      const v = this.root.viewById(id);
      if (v) out.push(v);
    }
    return out;
  }

  async nodeVectors(ids: string[]): Promise<Map<string, number[]>> {
    const out = new Map<string, number[]>();
    for (let i = 0; i < ids.length; i += 200) {
      const part = ids.slice(i, i + 200);
      for (const r of await rows(this.dbx, 'MATCH (n:Thing) WHERE n.id IN $ids AND n.embedding IS NOT NULL RETURN n.id AS id, n.embedding AS e', { ids: part })) {
        if (Array.isArray(r.e) && r.e.length > 0) out.set(r.id as string, r.e as number[]);
      }
    }
    return out;
  }

  async changeNodes(changeIds: string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    for (let i = 0; i < changeIds.length; i += 200) {
      const part = changeIds.slice(i, i + 200);
      for (const r of await rows(this.dbx, 'MATCH (c:Change) WHERE c.id IN $ids RETURN c.id AS id, c.touched AS touched', { ids: part })) {
        out.set(r.id as string, JSON.parse((r.touched as string) || '[]') as string[]);
      }
    }
    return out;
  }

  async sourceQuotes(sourceId: string): Promise<{ nodeId: string; quote: string }[]> {
    const held = async (match: string, nodeId: string) =>
      (await rows(this.dbx, `MATCH (h:${match})-[c:FROM_SOURCE]->(s:Source {id: $id}) RETURN ${nodeId} AS nodeId, c.quote AS quote`, { id: sourceId }))
        .map((r) => ({ nodeId: r.nodeId as string, quote: (r.quote as string) ?? '' }));
    return [...(await held('Thing', 'h.id')), ...(await held('Entry', 'h.nodeId'))];
  }

  async listNodes(filter: { kind?: string; status?: Status | 'none'; areaId?: string; unlinked?: boolean; limit?: number; offset?: number } = {}): Promise<GraphNode[]> {
    const kind = filter.kind ? filter.kind.trim().toLowerCase() : null;
    const limit = clamp(filter.limit ?? 200, 1, 5000);
    const offset = Math.max(0, filter.offset ?? 0);
    const picked = [];
    for (const n of this.root.allNodes()) {
      if (kind && n.kind !== kind) continue;
      if (filter.status) {
        if (filter.status === 'none' ? n.status !== null : n.status !== filter.status) continue;
      }
      if (filter.areaId) {
        const a = this.root.areaOf(n.id);
        if (filter.areaId === 'none' ? a !== null : a !== filter.areaId) continue;
      }
      if (filter.unlinked && this.root.degree(n.id) !== 0) continue;
      picked.push(n);
    }
    picked.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : byTitle(a, b)));
    return picked.slice(offset, offset + limit).map((n) => this.root.view(n));
  }

  async neighbours(id: string, depth = 1, opts: { limit?: number; throughAreas?: boolean } = {}): Promise<Subgraph> {
    if (!this.root.getNode(id)) throw new StorageError('not_found', `There is no node with id ${id}.`);
    return this.root.neighbours(id, clamp(Math.floor(depth), 1, 3), clamp(opts.limit ?? 200, 1, 2000), !!opts.throughAreas);
  }

  async findPath(fromId: string, toId: string, opts: { maxHops?: number; throughAreas?: boolean } = {}): Promise<PathResult | null> {
    for (const id of [fromId, toId]) if (!this.root.getNode(id)) throw new StorageError('not_found', `There is no node with id ${id}.`);
    return this.root.findPath(fromId, toId, clamp(opts.maxHops ?? 6, 1, 12), !!opts.throughAreas);
  }

  async overview(opts: { limit?: number } = {}): Promise<Subgraph> {
    return this.root.overview(clamp(opts.limit ?? 150, 0, 2000));
  }

  async meta(): Promise<Meta> {
    const kinds = new Map<string, number>();
    for (const n of this.root.allNodes()) kinds.set(n.kind, (kinds.get(n.kind) ?? 0) + 1);
    const types = new Map<string, number>();
    for (const l of this.root.allLinks()) types.set(l.type, (types.get(l.type) ?? 0) + 1);
    const count = async (label: string) => Number(((await rows(this.dbx, `MATCH (n:${label}) RETURN count(n) AS c`))[0]?.c as number) ?? 0);
    const sorted = <T extends { count: number }>(a: T[]) => a.sort((x, y) => y.count - x.count);
    return {
      kinds: sorted([...kinds].map(([kind, count]) => ({ kind, count }))),
      linkTypes: sorted([...types].map(([type, count]) => ({ type, count }))),
      areas: this.root.areaNodeIds().map((id) => this.root.viewById(id)!),
      groups: [...this.root.allNodes()].filter((n) => n.kind === 'group').map((n) => this.root.view(n)).sort((a, b) => a.title.localeCompare(b.title)),
      stats: {
        nodes: this.root.nodeCount,
        links: this.root.linkCount,
        entries: await count('Entry'),
        sources: await count('Source'),
        changes: await count('Change'),
      },
    };
  }

  async timeline(filter: { from?: string; to?: string; nodeId?: string; areaId?: string; kind?: string; limit?: number; offset?: number } = {}): Promise<TimelineEntry[]> {
    const limit = clamp(filter.limit ?? 100, 1, 2000);
    const offset = Math.max(0, filter.offset ?? 0);
    const kind = filter.kind ? filter.kind.trim().toLowerCase() : undefined;
    const areaId = filter.areaId || undefined;
    const where: string[] = [];
    const params: Record<string, unknown> = {};
    if (filter.from) { params.from = checkDate(filter.from, 'From'); where.push('e.date >= $from'); }
    if (filter.to) { params.to = checkDate(filter.to, 'To'); where.push('e.date <= $to'); }
    let pattern = '(e:Entry)';
    if (filter.nodeId) { params.nodeId = filter.nodeId; pattern = '(e:Entry {nodeId: $nodeId})'; }

    let allowed: Set<string> | null = null;
    if (areaId || kind) {
      allowed = new Set<string>();
      for (const n of this.root.allNodes()) {
        if (kind && n.kind !== kind) continue;
        if (areaId) {
          const a = this.root.areaOf(n.id);
          if (areaId === 'none' ? a !== null : a !== areaId) continue;
        }
        allowed.add(n.id);
      }
      if (filter.nodeId) {
        if (!allowed.has(filter.nodeId)) return [];
      } else if (allowed.size === 0) {
        return [];
      }
    }

    if (!allowed || filter.nodeId) {
      const r = await rows(
        this.dbx,
        `MATCH ${pattern} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} RETURN ${ENTRY_COLS} ORDER BY e.date DESC, e.createdAt DESC SKIP $offset LIMIT $limit`,
        { ...params, offset, limit },
      );
      return this.withNodeInfo(r.map(toEntry));
    }

    if (allowed.size <= 200) {
      where.push('e.nodeId IN $nodeIds');
      const r = await rows(
        this.dbx,
        `MATCH ${pattern} WHERE ${where.join(' AND ')} RETURN ${ENTRY_COLS} ORDER BY e.date DESC, e.createdAt DESC SKIP $offset LIMIT $limit`,
        { ...params, nodeIds: [...allowed], offset, limit },
      );
      return this.withNodeInfo(r.map(toEntry));
    }

    const matched: LogEntry[] = [];
    const take = 500;
    for (let skip = 0; matched.length < offset + limit; skip += take) {
      const batch = await rows(
        this.dbx,
        `MATCH ${pattern} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} RETURN ${ENTRY_COLS} ORDER BY e.date DESC, e.createdAt DESC SKIP $skip LIMIT $take`,
        { ...params, skip, take },
      );
      for (const row of batch) {
        const entry = toEntry(row);
        if (allowed.has(entry.nodeId)) matched.push(entry);
        if (matched.length >= offset + limit) break;
      }
      if (batch.length < take) break;
    }
    return this.withNodeInfo(matched.slice(offset, offset + limit));
  }

  private withNodeInfo(entries: LogEntry[]): TimelineEntry[] {
    const out: TimelineEntry[] = [];
    for (const e of entries) {
      const n = this.root.getNode(e.nodeId);
      if (n) out.push({ ...e, nodeTitle: n.title, nodeKind: n.kind });
    }
    return out;
  }

  async series(nodeId: string): Promise<Series[]> {
    if (!this.root.getNode(nodeId)) throw new StorageError('not_found', `There is no node with id ${nodeId}.`);
    const r = await rows(
      this.dbx,
      `MATCH (e:Entry {nodeId: $id}) WHERE e.value IS NOT NULL RETURN ${ENTRY_COLS} ORDER BY e.date ASC, e.createdAt ASC`,
      { id: nodeId },
    );
    const byUnit = new Map<string, Series>();
    for (const e of r.map(toEntry)) {
      const key = e.unit ?? '';
      let s = byUnit.get(key);
      if (!s) byUnit.set(key, (s = { nodeId, unit: e.unit, points: [] }));
      s.points.push({ date: e.date, value: e.value as number, entryId: e.id, text: e.text });
    }
    return [...byUnit.values()];
  }

  async digest(from: string, to: string): Promise<Digest> {
    checkDate(from, 'From');
    checkDate(to, 'To');
    if (from > to) invalid('The digest start date is after its end date.');
    const changes = await rows(
      this.dbx,
      "MATCH (c:Change) WHERE c.day >= $from AND c.day <= $to AND c.undone = false AND c.actor <> 'setup' RETURN c.touched AS touched, c.inverse AS inverse",
      { from, to },
    );
    const entries = this.withNodeInfo(
      (await rows(this.dbx, `MATCH (e:Entry) WHERE e.date >= $from AND e.date <= $to RETURN ${ENTRY_COLS} ORDER BY e.date DESC, e.createdAt DESC`, { from, to })).map(toEntry),
    );
    const [seed] = await rows(this.dbx, "MATCH (c:Change {actor: 'setup'}) RETURN c.createdAt AS at");
    const nodesCreated = [];
    for (const n of this.root.allNodes()) {
      const d = localDate(n.createdAt);
      if (d >= from && d <= to && n.createdAt !== seed?.at) nodesCreated.push(n);
    }
    nodesCreated.sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));

    const touched = new Set<string>();
    for (const c of changes) for (const id of JSON.parse((c.touched as string) || '[]') as string[]) if (this.root.getNode(id)) touched.add(id);
    for (const e of entries) touched.add(e.nodeId);
    const perArea = new Map<string, { entries: number; nodesTouched: number }>();
    const slot = (areaId: string) => {
      let s = perArea.get(areaId);
      if (!s) perArea.set(areaId, (s = { entries: 0, nodesTouched: 0 }));
      return s;
    };
    for (const e of entries) {
      const a = this.root.areaOf(e.nodeId);
      if (a) slot(a).entries++;
    }
    for (const id of touched) {
      const a = this.root.areaOf(id);
      if (a) slot(a).nodesTouched++;
    }
    const byArea: Digest['byArea'] = [];
    const neglected = [];
    for (const id of this.root.areaNodeIds()) {
      const area = this.root.ref(this.root.getNode(id)!);
      const s = perArea.get(id);
      if (s && (s.entries > 0 || s.nodesTouched > 0)) byArea.push({ area, ...s });
      else neglected.push(area);
    }
    byArea.sort((a, b) => b.entries + b.nodesTouched - (a.entries + a.nodesTouched));

    const finished = new Set(changes.flatMap((c) => movedToDone(JSON.parse((c.inverse as string) || '[]') as Prim[][])));
    const closed = [...finished].flatMap((id) => {
      const n = this.root.getNode(id);
      return n && n.status === 'done' && TASK_KINDS.includes(n.kind) ? [this.root.ref(n)] : [];
    }).sort(byTitle);
    const links = [...this.root.allLinks()]
      .filter((l) => {
        const d = localDate(l.createdAt);
        return d >= from && d <= to;
      })
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
      .map((l) => ({ id: l.id, type: l.type, from: this.root.ref(this.root.getNode(l.from)!), to: this.root.ref(this.root.getNode(l.to)!) }));
    const added = nodesCreated.map((n) => this.root.ref(n));
    const moved = whatMoved({
      added, closed, links,
      areaOf: (id) => this.root.areaOf(id),
      areas: this.root.areaNodeIds().map((id) => this.root.ref(this.root.getNode(id)!)),
    });
    return {
      from, to, changes: changes.length,
      nodesCreated: added,
      entries: entries.slice(0, 1000), byArea, neglected, moved, linksMade: links.length, summary: null,
    };
  }

  // ================================================================ search

  async search(query: string, opts: { limit?: number; mode?: 'hybrid' | 'keyword' | 'meaning'; kinds?: string[] } = {}): Promise<SearchHit[]> {
    const q = (query ?? '').trim();
    if (!q) return [];
    const limit = clamp(opts.limit ?? 20, 1, 100);
    const mode = opts.mode ?? 'hybrid';
    const k = Math.min(300, limit * 5 + 20);
    const kinds = opts.kinds?.length ? new Set(opts.kinds.map((x) => x.trim().toLowerCase())) : null;
    const ev = new Map<string, Evidence>();
    const slot = (id: string) => {
      let e = ev.get(id);
      if (!e) ev.set(id, (e = { title: 0, notes: 0, entry: 0, entryId: null, semNode: 0, semEntry: 0, semEntryId: null }));
      return e;
    };
    const appProps = (internalId: number): Record<string, unknown> | null => {
      const n = this.db.getNode(internalId);
      return n ? (n.properties() as Record<string, unknown>) : null;
    };

    if (mode !== 'meaning') {
      const words = q.match(/[\p{L}\p{N}]+/gu);
      if (words) {
        const text = words.join(' ');
        const lists: ['Thing' | 'Entry', string][] = [['Thing', 'title'], ['Thing', 'notes'], ['Entry', 'text']];
        for (const [label, prop] of lists) {
          let hits: number[][] = [];
          try { hits = await this.db.textSearch(label, prop, text, k); } catch { hits = []; }
          const top = Math.max(0, ...hits.map((h) => Number(h[1])));
          for (const [iid, raw] of hits) {
            const p = appProps(Number(iid));
            if (!p) continue;
            const score = top > 0 ? Number(raw) / top : 0;
            if (label === 'Thing') {
              const e = slot(p.id as string);
              if (prop === 'title') e.title = Math.max(e.title, score);
              else e.notes = Math.max(e.notes, score);
            } else {
              const e = slot(p.nodeId as string);
              if (score > e.entry) { e.entry = score; e.entryId = p.id as string; }
            }
          }
        }
      }
    }

    if (mode !== 'keyword') {
      let qv: number[] | null = null;
      try { qv = (await this.getEmbedder().embed([q]))[0]; } catch (e) { console.warn('Meaning search skipped:', engineMessage(e)); }
      if (qv) {
        for (const label of ['Thing', 'Entry'] as const) {
          let hits: number[][] = [];
          try { hits = await this.db.vectorSearch(label, 'embedding', qv, k); } catch { hits = []; }
          for (const [iid, dist] of hits) {
            const adj = clamp((1 - Number(dist) - 0.3) / 0.5, 0, 1);
            if (adj <= 0.05) continue;
            const p = appProps(Number(iid));
            if (!p) continue;
            if (label === 'Thing') {
              const e = slot(p.id as string);
              e.semNode = Math.max(e.semNode, adj);
            } else {
              const e = slot(p.nodeId as string);
              if (adj > e.semEntry) { e.semEntry = adj; e.semEntryId = p.id as string; }
            }
          }
        }
      }
    }

    const scored: { id: string; score: number; matched: SearchHit['matched']; entryId: string | null }[] = [];
    for (const [id, e] of ev) {
      const node = this.root.getNode(id);
      if (!node || (kinds && !kinds.has(node.kind))) continue;
      const kw = Math.max(e.title, 0.6 * e.notes, 0.75 * e.entry);
      const sem = Math.max(e.semNode, 0.85 * e.semEntry);
      const score = mode === 'keyword' ? kw : mode === 'meaning' ? sem : 1 - (1 - kw) * (1 - sem);
      if (score <= 0.001) continue;
      const entryBest = Math.max(0.75 * e.entry, 0.85 * e.semEntry);
      const nodeBest = Math.max(e.title, 0.6 * e.notes, e.semNode);
      const wantEntry = mode === 'keyword' ? e.entry > 0 : mode === 'meaning' ? e.semEntry > 0 : true;
      let matched: SearchHit['matched'];
      let entryId: string | null = null;
      if (wantEntry && entryBest > nodeBest) {
        matched = 'entry';
        entryId = (0.75 * e.entry >= 0.85 * e.semEntry ? e.entryId : e.semEntryId) ?? e.entryId ?? e.semEntryId;
      } else if (e.title >= 0.6 * e.notes || (e.notes === 0 && e.title === 0)) matched = 'title';
      else matched = 'notes';
      scored.push({ id, score: Math.min(1, score), matched, entryId });
    }
    scored.sort((a, b) => b.score - a.score || byTitle(this.root.getNode(a.id)!, this.root.getNode(b.id)!));
    const top = scored.slice(0, limit);

    const entryIds = top.map((t) => t.entryId).filter((x): x is string => !!x);
    const entryRows = new Map<string, LogEntry>();
    if (entryIds.length) {
      for (const r of await rows(this.dbx, `MATCH (e:Entry) WHERE e.id IN $ids RETURN ${ENTRY_COLS}`, { ids: entryIds })) entryRows.set(r.id as string, toEntry(r));
    }
    const words = (q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length > 1);
    const hits: SearchHit[] = [];
    for (const t of top) {
      const node = this.root.getNode(t.id)!;
      const entry = t.entryId ? entryRows.get(t.entryId) : undefined;
      const matched = entry || t.matched !== 'entry' ? t.matched : 'title';
      const snippet = matched === 'entry' && entry ? clip(entry.text, words) : matched === 'notes' ? clip(node.notes, words) : node.title;
      hits.push({ node: this.root.view(node), score: Math.round(t.score * 10000) / 10000, matched: entry ? 'entry' : matched === 'entry' ? 'title' : matched, snippet, ...(entry && matched === 'entry' ? { entry } : {}) });
    }
    return hits;
  }

  // ================================================================ read-only queries

  async query(cypher: string, opts: { timeoutMs?: number; maxRows?: number } = {}): Promise<QueryResult> {
    const limits = getSettings().ai.limits;
    const timeoutMs = opts.timeoutMs ?? limits.queryTimeoutMs;
    const maxRows = opts.maxRows ?? limits.queryMaxRows;
    if (typeof cypher !== 'string' || !cypher.trim()) invalid('The query is empty.');
    const session = this.db.session({ readOnly: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const work = session.executeLanguage('cypher', cypher);
      work.catch(() => {});
      const res = await Promise.race([
        work,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new StorageError('invalid', `The query took longer than ${Math.round(timeoutMs / 100) / 10} seconds and was stopped. Make it narrower, or add a LIMIT.`)), timeoutMs);
        }),
      ]);
      const total = res.length;
      const take = Math.min(total, maxRows);
      const dims = getSettings().embed.dims;
      const out: Record<string, unknown>[] = [];
      const dropped = new Set<string>();
      for (let i = 0; i < take; i++) {
        const row = res.get(i) as Record<string, unknown>;
        const clean: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(row)) {
          const tail = key.split('.').pop() ?? key;
          if (tail === 'embedding' || tail === 'searchText') { dropped.add(key); continue; }
          const v = flatten(value, dims);
          if (v === undefined) { dropped.add(key); continue; }
          clean[key] = v;
        }
        out.push(clean);
      }
      return { columns: res.columns.filter((c) => !dropped.has(c)), rows: out, truncated: total > take };
    } catch (e) {
      if (e instanceof StorageError) throw e;
      throw new StorageError('invalid', engineMessage(e));
    } finally {
      if (timer) clearTimeout(timer);
      try { session.close(); } catch { /* already closed */ }
    }
  }

  async describeSchema(): Promise<string> {
    const m = await this.meta();
    return schemaText(m);
  }

  // ================================================================ sources

  async addSource(input: { title: string; text: string; kind: Source['kind']; filename?: string | null }): Promise<{ source: Source; duplicate: boolean }> {
    if (typeof input.text !== 'string' || !input.text.trim()) invalid('There is no text to save.');
    if (!['paste', 'file', 'capture', 'talk'].includes(input.kind)) invalid('A source is a paste, a file, a capture or a talk.');
    const hash = hashText(input.text);
    return this.enqueue(async () => {
      const [found] = await rows(this.dbx, `MATCH (s:Source {hash: $hash}) RETURN ${SOURCE_COLS}`, { hash });
      if (found) return { source: toSource(found), duplicate: true };
      const source: Source = {
        id: newId('s_'),
        title: (input.title ?? '').trim().slice(0, 300) || 'Untitled',
        kind: input.kind,
        filename: input.filename ? String(input.filename) : null,
        text: input.text,
        hash,
        createdAt: nowIso(),
      };
      await this.dbx.execute(
        'CREATE (s:Source {id: $id, title: $title, kind: $kind, filename: $filename, text: $text, hash: $hash, createdAt: $createdAt})',
        { ...source, filename: source.filename ?? '' },
      );
      return { source, duplicate: false };
    });
  }

  async getSource(id: string): Promise<Source | null> {
    const [r] = await rows(this.dbx, `MATCH (s:Source {id: $id}) RETURN ${SOURCE_COLS}`, { id });
    return r ? toSource(r) : null;
  }

  async listSources(): Promise<SourceSummary[]> {
    const src = await rows(this.dbx, 'MATCH (s:Source) RETURN s.id AS id, s.title AS title, s.kind AS kind, s.filename AS filename, s.hash AS hash, s.createdAt AS createdAt, size(s.text) AS chars ORDER BY s.createdAt DESC');
    const count = async (label: string) => {
      const m = new Map<string, number>();
      for (const r of await rows(this.dbx, `MATCH (h:${label})-[:FROM_SOURCE]->(s:Source) RETURN s.id AS id, count(DISTINCT h) AS c`)) m.set(r.id as string, Number(r.c));
      return m;
    };
    const nodes = await count('Thing');
    const entries = await count('Entry');
    return src.map((r) => ({
      id: r.id as string, title: r.title as string, kind: r.kind as Source['kind'], filename: (r.filename as string) || null,
      hash: r.hash as string, createdAt: r.createdAt as string, chars: Number(r.chars ?? 0),
      nodeCount: nodes.get(r.id as string) ?? 0, entryCount: entries.get(r.id as string) ?? 0,
    }));
  }

  // ================================================================ writes

  async applyChange(request: ChangeRequest): Promise<ApplyResult> {
    if (!request || typeof request !== 'object') invalid('A change needs a summary and a list of steps.');
    if (!['user', 'ai', 'setup'].includes(request.actor)) invalid('A change must say who made it: user, ai or setup.');
    const summary = typeof request.summary === 'string' ? request.summary.trim() : '';
    if (!summary) invalid('A change needs a one-line summary.');
    if (!Array.isArray(request.ops) || request.ops.length === 0) invalid('A change needs at least one step.');
    return await this.enqueue(async () => {
      const tx = this.db.beginTransaction();
      const ctx = this.newCtx(tx);
      try {
        if (request.sourceId && !(await this.getSource(request.sourceId))) throw new StorageError('not_found', `There is no source with id ${request.sourceId}.`);
        for (const op of request.ops) {
          // The AI can never change who may read a node.
          if (request.actor === 'ai' && op && op.op === 'updateNode' && op.patch && 'hiddenFrom' in op.patch) invalid('The AI cannot change who may read a node.');
          await planOp(ctx, op);
        }
        await this.embedDirty(ctx);
        const id = newId('c_');
        const seq = this.seq + 1;
        const now = ctx.now;
        await tx.execute(
          'CREATE (c:Change {id: $id, seq: $seq, actor: $actor, summary: $summary, createdAt: $now, day: $day, undone: false, undoneAt: $empty, sourceId: $sourceId, nodes: $nodes, links: $links, entries: $entries, ops: $ops, inverse: $inverse, touched: $touched})',
          {
            id, seq, actor: request.actor, summary, now, day: localDate(now), empty: '', sourceId: request.sourceId ?? '',
            nodes: ctx.counts.nodes, links: ctx.counts.links, entries: ctx.counts.entries,
            ops: JSON.stringify({ ops: request.ops, idMap: ctx.idMap }), inverse: JSON.stringify(ctx.inverse), touched: JSON.stringify([...ctx.touched]),
          },
        );
        tx.commit();
        ctx.state.commit();
        this.seq = seq;
        const change: Change = {
          id, actor: request.actor, summary, createdAt: now, undone: false, undoneAt: null, sourceId: request.sourceId ?? null, counts: ctx.counts,
        };
        return { change, idMap: ctx.idMap, touched: [...ctx.touched] };
      } catch (e) {
        try { tx.rollback(); } catch { /* the transaction already ended */ }
        throw e instanceof StorageError ? e : new StorageError('internal', engineMessage(e));
      }
    });
  }

  undo(changeId: string): Promise<Change> {
    return this.enqueue(async () => {
      const [row] = await rows(this.dbx, `MATCH (c:Change {id: $id}) RETURN ${CHANGE_COLS}, c.inverse AS inverse`, { id: changeId });
      if (!row) throw new StorageError('not_found', `There is no change with id ${changeId}.`);
      const change = toChange(row);
      if (change.undone) throw new StorageError('conflict', 'That change has already been undone.');
      if (change.actor === 'setup') throw new StorageError('conflict', 'The starting areas are part of setup and cannot be undone.');
      const lists = JSON.parse(row.inverse as string) as Prim[][];
      const tx = this.db.beginTransaction();
      const ctx = this.newCtx(tx);
      try {
        for (let i = lists.length - 1; i >= 0; i--) for (const prim of lists[i]) await exec(ctx, prim);
        await this.embedDirty(ctx);
        const at = nowIso();
        await tx.execute('MATCH (c:Change {id: $id}) SET c.undone = true, c.undoneAt = $at', { id: changeId, at });
        tx.commit();
        ctx.state.commit();
        return { ...change, undone: true, undoneAt: at };
      } catch (e) {
        try { tx.rollback(); } catch { /* the transaction already ended */ }
        throw e instanceof StorageError ? e : new StorageError('internal', engineMessage(e));
      }
    });
  }

  async listChanges(opts: { actor?: Actor; q?: string; limit?: number; offset?: number } = {}): Promise<Change[]> {
    const offset = Math.max(0, opts.offset ?? 0);
    const limit = clamp(opts.limit ?? 50, 1, 1000);
    const query = opts.q?.trim().toLowerCase() ?? '';
    const pattern = opts.actor ? '(c:Change {actor: $actor})' : '(c:Change)';
    const base = opts.actor ? { actor: opts.actor } : {};
    if (!query) {
      const r = await rows(this.dbx, `MATCH ${pattern} RETURN ${CHANGE_COLS} ORDER BY c.seq DESC SKIP $offset LIMIT $limit`, {
        ...base, offset, limit,
      });
      return r.map(toChange);
    }
    const matched: Change[] = [];
    const take = 500;
    for (let skip = 0; matched.length < offset + limit; skip += take) {
      const batch = await rows(this.dbx, `MATCH ${pattern} RETURN ${CHANGE_COLS} ORDER BY c.seq DESC SKIP $skip LIMIT $take`, {
        ...base, skip, take,
      });
      for (const row of batch) {
        const change = toChange(row);
        if (change.summary.toLowerCase().includes(query)) matched.push(change);
        if (matched.length >= offset + limit) break;
      }
      if (batch.length < take) break;
    }
    return matched.slice(offset, offset + limit);
  }

  private newCtx(tx: Tx): PlanCtx {
    const base: ExecCtx = { tx, state: new GraphState(this.root), dirtyNodes: new Set(), dirtyEntries: new Set(), touched: new Set() };
    return { ...base, idMap: {}, now: nowIso(), inverse: [], counts: { nodes: 0, links: 0, entries: 0 }, current: [] };
  }

  /** Computes embeddings for everything the change touched, in one batch, inside the same transaction. */
  private async embedDirty(ctx: ExecCtx) {
    const items: { label: 'Thing' | 'Entry'; id: string; text: string }[] = [];
    for (const id of ctx.dirtyNodes) {
      const n = ctx.state.getNode(id);
      if (n) items.push({ label: 'Thing', id, text: n.notes.trim() ? `${n.title}. ${n.notes.trim()}` : n.title });
    }
    for (const id of ctx.dirtyEntries) {
      const e = await getEntry(ctx.tx, id);
      if (e && e.text.trim()) items.push({ label: 'Entry', id, text: e.text });
    }
    if (items.length === 0) return;
    let vectors: number[][];
    try {
      vectors = await this.getEmbedder().embed(items.map((i) => i.text));
    } catch (e) {
      // The change is still saved. Those items are found by keyword until they are edited.
      console.warn('Could not compute meaning vectors; saving without them:', engineMessage(e));
      return;
    }
    for (let i = 0; i < items.length; i++) {
      await ctx.tx.execute(`MATCH (n:${items[i].label} {id: $id}) SET n.embedding = $e`, { id: items[i].id, e: vectors[i] });
    }
  }

  resetVectors(dims: number): Promise<void> {
    if (!this.opened) return Promise.resolve();
    return this.enqueue(async () => {
      for (const label of ['Thing', 'Entry'] as const) {
        await this.db.dropVectorIndex(label, 'embedding').catch(() => {});
        await this.dbx.execute(`MATCH (n:${label}) WHERE n.embedding IS NOT NULL REMOVE n.embedding`);
        await this.db.createVectorIndex(label, 'embedding', dims, 'cosine');
      }
      this.cachedEmbedder = null;
    });
  }

  // ================================================================ documents

  putDoc<T>(collection: string, id: string, value: T): Promise<void> {
    return this.enqueue(async () => {
      const key = `${collection}/${id}`;
      const params = { key, collection, id, json: JSON.stringify(value), ts: this.nextTs() };
      const [have] = await rows(this.dbx, 'MATCH (d:Doc {key: $key}) RETURN count(d) AS c', { key });
      if ((have?.c as number) > 0) await this.dbx.execute('MATCH (d:Doc {key: $key}) SET d.json = $json, d.ts = $ts', params);
      else await this.dbx.execute('CREATE (d:Doc {key: $key, collection: $collection, id: $id, json: $json, ts: $ts})', params);
    });
  }

  async getDoc<T>(collection: string, id: string): Promise<T | null> {
    const [r] = await rows(this.dbx, 'MATCH (d:Doc {key: $key}) RETURN d.json AS json', { key: `${collection}/${id}` });
    return r ? (JSON.parse(r.json as string) as T) : null;
  }

  async listDocs<T>(collection: string, opts: { limit?: number } = {}): Promise<T[]> {
    const r = await rows(this.dbx, 'MATCH (d:Doc {collection: $c}) RETURN d.json AS json ORDER BY d.ts DESC LIMIT $limit', {
      c: collection, limit: clamp(opts.limit ?? 1000, 1, 100000),
    });
    return r.map((x) => JSON.parse(x.json as string) as T);
  }

  deleteDoc(collection: string, id: string): Promise<void> {
    return this.enqueue(async () => {
      await this.dbx.execute('MATCH (d:Doc {key: $key}) DELETE d', { key: `${collection}/${id}` });
    });
  }

  // ================================================================ safety

  backup(): Promise<{ dir: string; files: string[] }> {
    return this.enqueue(() => runBackup(this.db, this.dbx));
  }
}

const SOURCE_COLS = 's.id AS id, s.title AS title, s.kind AS kind, s.filename AS filename, s.text AS text, s.hash AS hash, s.createdAt AS createdAt';

function toSource(r: Record<string, unknown>): Source {
  return {
    id: r.id as string, title: r.title as string, kind: r.kind as Source['kind'], filename: (r.filename as string) || null,
    text: r.text as string, hash: r.hash as string, createdAt: r.createdAt as string,
  };
}

function clip(text: string, words: string[]): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= 160) return t;
  const low = t.toLowerCase();
  let at = -1;
  for (const w of words) {
    at = low.indexOf(w);
    if (at >= 0) break;
  }
  const start = Math.max(0, (at < 0 ? 0 : at) - 50);
  return (start > 0 ? '…' : '') + t.slice(start, start + 160).trim() + (start + 160 < t.length ? '…' : '');
}

/** Plain JSON out of whatever the engine returned. Returns undefined for values that must not leave (vectors). */
function flatten(v: unknown, dims: number): unknown {
  if (typeof v === 'bigint') return Number(v);
  if (v === null || typeof v !== 'object') return v;
  if (ArrayBuffer.isView(v)) return undefined;
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) {
    if (v.length >= Math.min(dims, 100) && v.every((x) => typeof x === 'number')) return undefined;
    return v.map((x) => flatten(x, dims)).filter((x) => x !== undefined);
  }
  const o = v as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const isEdge = '_type' in o && '_source' in o;
  for (const [k, x] of Object.entries(o)) {
    if (k === '_id' || k === '_labels' || k === '_source' || k === '_target' || k === 'embedding' || k === 'searchText') continue;
    if (k === '_type' && !isEdge) continue;
    const f = flatten(x, dims);
    if (f !== undefined) out[k] = f;
  }
  return out;
}
