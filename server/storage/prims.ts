// The small steps every change is made of. Each step knows how to run itself inside a database
// transaction and hands back the step that reverses it. A change is stored as the list of
// reversing steps, which is exactly what undo needs.
import type { LogEntry } from '../../shared/types.ts';
import { GraphState } from './state.ts';
import type { LinkRec, NodeRec } from './state.ts';
import { StorageError } from './types.ts';
import { embedTextOf, normLinkType, plain, readHiddenFrom } from './util.ts';

export type Prim =
  | { p: 'putNode'; node: NodeRec }
  /** `expect` (set on reversing steps) holds the values the field must still have; otherwise a later edit made this undo unsafe. */
  | { p: 'setNode'; id: string; set: Partial<Pick<NodeRec, 'title' | 'kind' | 'notes' | 'status' | 'due' | 'updatedAt' | 'hiddenFrom'>>; expect?: Partial<NodeRec> }
  | { p: 'delNode'; id: string }
  | { p: 'putLink'; link: LinkRec }
  | { p: 'delLink'; id: string }
  | { p: 'putEntry'; entry: LogEntry }
  | { p: 'setEntry'; id: string; set: Partial<Pick<LogEntry, 'date' | 'text' | 'value' | 'unit'>>; expect?: Partial<LogEntry> }
  | { p: 'delEntry'; id: string }
  | { p: 'movEntry'; id: string; nodeId: string }
  | { p: 'putCite'; holder: string; sourceId: string; quote: string }
  | { p: 'delCite'; holder: string; sourceId: string; quote: string };

/** The part of a database transaction the steps need. */
export interface Tx {
  execute(query: string, params?: unknown): Promise<{ toArray(): Record<string, unknown>[] }>;
}

export interface ExecCtx {
  tx: Tx;
  /** Overlay on the live graph; merged after the commit. */
  state: GraphState;
  dirtyNodes: Set<string>;
  dirtyEntries: Set<string>;
  touched: Set<string>;
}

export async function rows(tx: Tx, query: string, params?: unknown): Promise<Record<string, unknown>[]> {
  const res = await tx.execute(query, params);
  return res.toArray().map((r) => plain(r) as Record<string, unknown>);
}

const conflict = (msg: string): never => {
  throw new StorageError('conflict', msg);
};

const ENTRY_COLS = 'e.id AS id, e.nodeId AS nodeId, e.date AS date, e.text AS text, e.value AS value, e.unit AS unit, e.createdAt AS createdAt';

export function toEntry(r: Record<string, unknown>): LogEntry {
  return {
    id: r.id as string,
    nodeId: r.nodeId as string,
    date: r.date as string,
    text: (r.text as string) ?? '',
    value: typeof r.value === 'number' ? r.value : null,
    unit: typeof r.unit === 'string' && r.unit ? r.unit : null,
    createdAt: r.createdAt as string,
  };
}

export async function getEntry(tx: Tx, id: string): Promise<LogEntry | null> {
  const r = await rows(tx, `MATCH (e:Entry {id: $id}) RETURN ${ENTRY_COLS}`, { id });
  return r.length ? toEntry(r[0]) : null;
}

export async function entriesOf(tx: Tx, nodeId: string): Promise<LogEntry[]> {
  const r = await rows(tx, `MATCH (e:Entry {nodeId: $id}) RETURN ${ENTRY_COLS}`, { id: nodeId });
  return r.map(toEntry).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.createdAt < b.createdAt ? 1 : -1));
}

export interface CiteRow {
  sourceId: string;
  quote: string;
}

export async function citesOf(tx: Tx, holder: string): Promise<CiteRow[]> {
  const label = labelOf(holder);
  const r = await rows(tx, `MATCH (h:${label} {id: $id})-[c:FROM_SOURCE]->(s:Source) RETURN s.id AS sourceId, c.quote AS quote`, { id: holder });
  return r.map((x) => ({ sourceId: x.sourceId as string, quote: (x.quote as string) ?? '' }));
}

export function labelOf(holder: string): 'Thing' | 'Entry' {
  return holder.startsWith('e_') ? 'Entry' : 'Thing';
}

const nodeParams = (n: NodeRec) => ({
  id: n.id,
  title: n.title,
  kind: n.kind,
  notes: n.notes,
  status: n.status ?? '',
  due: n.due ?? '',
  createdAt: n.createdAt,
  updatedAt: n.updatedAt,
  hiddenFrom: JSON.stringify(n.hiddenFrom ?? []),
  searchText: embedTextOf(n.title, n.notes),
});

function sameValue(a: unknown, b: unknown) {
  if (Array.isArray(a) || Array.isArray(b)) return JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
  return (a ?? null) === (b ?? null);
}

/** Runs one step and returns the step that reverses it. */
export async function exec(ctx: ExecCtx, prim: Prim): Promise<Prim> {
  const { tx, state } = ctx;
  switch (prim.p) {
    case 'putNode': {
      // A step saved before due dates existed has no `due`.
      const n: NodeRec = { ...prim.node, due: prim.node.due ?? null, hiddenFrom: readHiddenFrom(JSON.stringify(prim.node.hiddenFrom ?? [])) };
      if (state.getNode(n.id)) conflict(`"${n.title}" cannot be put back because that id is already in use.`);
      await tx.execute(
        'CREATE (n:Thing {id: $id, title: $title, kind: $kind, notes: $notes, status: $status, due: $due, createdAt: $createdAt, updatedAt: $updatedAt, hiddenFrom: $hiddenFrom, searchText: $searchText})',
        nodeParams(n),
      );
      state.putNode({ ...n });
      ctx.dirtyNodes.add(n.id);
      ctx.touched.add(n.id);
      return { p: 'delNode', id: n.id };
    }
    case 'setNode': {
      const cur = state.getNode(prim.id);
      if (!cur) return conflict('A node this change edited no longer exists.');
      if (prim.expect) {
        for (const [k, v] of Object.entries(prim.expect)) {
          if (!sameValue((cur as unknown as Record<string, unknown>)[k], v)) {
            conflict(`"${cur.title}" was edited after this change, so it cannot be undone without losing that edit.`);
          }
        }
      }
      const next: NodeRec = { ...cur, ...prim.set };
      const old: Record<string, unknown> = {};
      const was: Record<string, unknown> = {};
      for (const k of Object.keys(prim.set)) {
        old[k] = (cur as unknown as Record<string, unknown>)[k];
        was[k] = (prim.set as Record<string, unknown>)[k];
      }
      await tx.execute(
        'MATCH (n:Thing {id: $id}) SET n.title = $title, n.kind = $kind, n.notes = $notes, n.status = $status, n.due = $due, n.updatedAt = $updatedAt, n.hiddenFrom = $hiddenFrom, n.searchText = $searchText',
        nodeParams(next),
      );
      state.putNode(next);
      if ('title' in prim.set || 'notes' in prim.set) ctx.dirtyNodes.add(cur.id);
      ctx.touched.add(cur.id);
      return { p: 'setNode', id: cur.id, set: old as never, expect: was as never };
    }
    case 'delNode': {
      const cur = state.getNode(prim.id);
      if (!cur) return conflict('A node this change created no longer exists.');
      if (state.linkIdsOf(cur.id).size > 0) conflict(`"${cur.title}" has links added after this change, so it cannot be removed. Remove those links first.`);
      const [e] = await rows(tx, 'MATCH (e:Entry {nodeId: $id}) RETURN count(e) AS c', { id: cur.id });
      if ((e?.c as number) > 0) conflict(`"${cur.title}" has log entries added after this change, so it cannot be removed.`);
      const [c] = await rows(tx, 'MATCH (n:Thing {id: $id})-[r:FROM_SOURCE]->(s:Source) RETURN count(r) AS c', { id: cur.id });
      if ((c?.c as number) > 0) conflict(`"${cur.title}" has citations added after this change, so it cannot be removed.`);
      await tx.execute('MATCH (n:Thing {id: $id}) DELETE n', { id: cur.id });
      state.delNode(cur.id);
      ctx.dirtyNodes.delete(cur.id);
      ctx.touched.add(cur.id);
      return { p: 'putNode', node: cur };
    }
    case 'putLink': {
      const l = prim.link;
      normLinkType(l.type);
      if (state.getLink(l.id)) conflict('A link this change removed cannot be put back because its id is in use.');
      if (!state.getNode(l.from) || !state.getNode(l.to)) conflict('A link cannot be restored because one of its nodes no longer exists.');
      await tx.execute(
        `MATCH (a:Thing {id: $from}), (b:Thing {id: $to}) CREATE (a)-[:${l.type} {id: $id, note: $note, createdAt: $createdAt}]->(b)`,
        { from: l.from, to: l.to, id: l.id, note: l.note, createdAt: l.createdAt },
      );
      state.putLink({ ...l });
      ctx.touched.add(l.from);
      ctx.touched.add(l.to);
      return { p: 'delLink', id: l.id };
    }
    case 'delLink': {
      const l = state.getLink(prim.id);
      if (!l) return conflict('A link this change created no longer exists.');
      await tx.execute(`MATCH (a:Thing {id: $from})-[r:${l.type} {id: $id}]->(b:Thing {id: $to}) DELETE r`, { from: l.from, to: l.to, id: l.id });
      state.delLink(l.id);
      ctx.touched.add(l.from);
      ctx.touched.add(l.to);
      return { p: 'putLink', link: l };
    }
    case 'putEntry': {
      const e = prim.entry;
      if (!state.getNode(e.nodeId)) conflict('A log entry cannot be restored because its node no longer exists.');
      if (await getEntry(tx, e.id)) conflict('A log entry this change removed cannot be put back because its id is in use.');
      await tx.execute(
        'MATCH (n:Thing {id: $nodeId}) CREATE (e:Entry {id: $id, nodeId: $nodeId, date: $date, text: $text, value: $value, unit: $unit, createdAt: $createdAt})-[:ENTRY_OF]->(n)',
        { ...e },
      );
      ctx.dirtyEntries.add(e.id);
      ctx.touched.add(e.nodeId);
      return { p: 'delEntry', id: e.id };
    }
    case 'delEntry': {
      const cur = await getEntry(tx, prim.id);
      if (!cur) return conflict('A log entry this change created no longer exists.');
      if ((await citesOf(tx, cur.id)).length) conflict('A log entry has citations added after this change, so it cannot be removed.');
      await tx.execute('MATCH (e:Entry {id: $id}) DETACH DELETE e', { id: cur.id });
      ctx.dirtyEntries.delete(cur.id);
      ctx.touched.add(cur.nodeId);
      return { p: 'putEntry', entry: cur };
    }
    case 'setEntry': {
      const cur = await getEntry(tx, prim.id);
      if (!cur) return conflict('A log entry this change edited no longer exists.');
      if (prim.expect) {
        for (const [k, v] of Object.entries(prim.expect)) {
          if (!sameValue((cur as unknown as Record<string, unknown>)[k], v)) conflict('A log entry was edited after this change, so it cannot be undone without losing that edit.');
        }
      }
      const next = { ...cur, ...prim.set };
      const old: Record<string, unknown> = {};
      const was: Record<string, unknown> = {};
      for (const k of Object.keys(prim.set)) {
        old[k] = (cur as unknown as Record<string, unknown>)[k];
        was[k] = (prim.set as Record<string, unknown>)[k];
      }
      await tx.execute('MATCH (e:Entry {id: $id}) SET e.date = $date, e.text = $text, e.value = $value, e.unit = $unit', {
        id: cur.id,
        date: next.date,
        text: next.text,
        value: next.value,
        unit: next.unit,
      });
      if ('text' in prim.set) ctx.dirtyEntries.add(cur.id);
      ctx.touched.add(cur.nodeId);
      return { p: 'setEntry', id: cur.id, set: old as never, expect: was as never };
    }
    case 'movEntry': {
      const cur = await getEntry(tx, prim.id);
      if (!cur) return conflict('A log entry this change moved no longer exists.');
      if (!state.getNode(prim.nodeId)) conflict('A log entry cannot be moved because its node no longer exists.');
      await tx.execute('MATCH (e:Entry {id: $id})-[r:ENTRY_OF]->(:Thing) DELETE r', { id: cur.id });
      await tx.execute('MATCH (e:Entry {id: $id}), (n:Thing {id: $nodeId}) SET e.nodeId = $nodeId CREATE (e)-[:ENTRY_OF]->(n)', { id: cur.id, nodeId: prim.nodeId });
      ctx.touched.add(cur.nodeId);
      ctx.touched.add(prim.nodeId);
      return { p: 'movEntry', id: cur.id, nodeId: cur.nodeId };
    }
    case 'putCite': {
      const label = labelOf(prim.holder);
      if (label === 'Thing' ? !state.getNode(prim.holder) : !(await getEntry(tx, prim.holder))) conflict('A citation cannot be restored because the item it belongs to no longer exists.');
      const [src] = await rows(tx, 'MATCH (s:Source {id: $id}) RETURN s.id AS id', { id: prim.sourceId });
      if (!src) throw new StorageError('not_found', `There is no source with id ${prim.sourceId}.`);
      const [dup] = await rows(tx, `MATCH (h:${label} {id: $h})-[c:FROM_SOURCE {quote: $q}]->(s:Source {id: $s}) RETURN count(c) AS c`, { h: prim.holder, q: prim.quote, s: prim.sourceId });
      if ((dup?.c as number) > 0) conflict('That citation already exists.');
      await tx.execute(`MATCH (h:${label} {id: $h}), (s:Source {id: $s}) CREATE (h)-[:FROM_SOURCE {quote: $q}]->(s)`, { h: prim.holder, s: prim.sourceId, q: prim.quote });
      if (label === 'Thing') ctx.touched.add(prim.holder);
      return { p: 'delCite', holder: prim.holder, sourceId: prim.sourceId, quote: prim.quote };
    }
    case 'delCite': {
      const label = labelOf(prim.holder);
      const [dup] = await rows(tx, `MATCH (h:${label} {id: $h})-[c:FROM_SOURCE {quote: $q}]->(s:Source {id: $s}) RETURN count(c) AS c`, { h: prim.holder, q: prim.quote, s: prim.sourceId });
      if (!((dup?.c as number) > 0)) conflict('A citation this change added no longer exists.');
      await tx.execute(`MATCH (h:${label} {id: $h})-[c:FROM_SOURCE {quote: $q}]->(s:Source {id: $s}) DELETE c`, { h: prim.holder, q: prim.quote, s: prim.sourceId });
      if (label === 'Thing') ctx.touched.add(prim.holder);
      return { p: 'putCite', holder: prim.holder, sourceId: prim.sourceId, quote: prim.quote };
    }
  }
}
