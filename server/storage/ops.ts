// Turns the ops of a change (what the page or the AI asked for) into steps (see prims.ts),
// checking the input first and giving readable errors.
import type { CiteRef, Op } from '../../shared/types.ts';
import { citesOf, entriesOf, exec, getEntry, rows } from './prims.ts';
import type { ExecCtx, Prim } from './prims.ts';
import { StorageError } from './types.ts';
import {
  checkDate, invalid, newId, normHiddenFrom, normDue, normKind, normLinkType, normNote, normNotes, normStatus, normTitle, normUnit, normValue,
} from './util.ts';

export interface PlanCtx extends ExecCtx {
  /** tempId -> real id. */
  idMap: Record<string, string>;
  now: string;
  /** Reversing steps, one list per op, in the order the ops ran. */
  inverse: Prim[][];
  counts: { nodes: number; links: number; entries: number };
  current: Prim[];
}

async function run(ctx: PlanCtx, prim: Prim): Promise<void> {
  const inv = await exec(ctx, prim);
  ctx.current.unshift(inv); // the reversing steps of one op run last-first
}

function ref(ctx: PlanCtx, value: unknown, what: string): string {
  if (typeof value !== 'string' || !value) invalid(`${what} is missing.`);
  const v = value as string;
  const real = ctx.idMap[v];
  if (real) return real;
  if (v.startsWith('tmp:')) invalid(`${what} refers to ${v}, which no earlier step in this change creates.`);
  return v;
}

function needNode(ctx: PlanCtx, id: string, what = 'node') {
  const n = ctx.state.getNode(id);
  if (!n) throw new StorageError('not_found', `There is no ${what} with id ${id}.`);
  return n;
}

async function needSource(ctx: PlanCtx, id: string) {
  const [s] = await rows(ctx.tx, 'MATCH (s:Source {id: $id}) RETURN s.id AS id', { id });
  if (!s) throw new StorageError('not_found', `There is no source with id ${id}.`);
}

function checkCite(c: CiteRef | undefined): CiteRef | null {
  if (c === undefined || c === null) return null;
  if (typeof c !== 'object' || typeof c.sourceId !== 'string' || !c.sourceId) invalid('A citation needs a source id.');
  if (typeof c.quote !== 'string') invalid('A citation needs the quoted passage.');
  return { sourceId: c.sourceId, quote: c.quote };
}

async function cite(ctx: PlanCtx, holder: string, c: CiteRef | null) {
  if (!c) return;
  await needSource(ctx, c.sourceId);
  const have = await citesOf(ctx.tx, holder);
  if (have.some((h) => h.sourceId === c.sourceId && h.quote === c.quote)) return;
  await run(ctx, { p: 'putCite', holder, sourceId: c.sourceId, quote: c.quote });
}

export async function planOp(ctx: PlanCtx, op: Op): Promise<void> {
  if (!op || typeof op !== 'object' || typeof (op as { op?: unknown }).op !== 'string') invalid('Each step needs an "op" naming what to do.');
  ctx.current = [];
  try {
    await planOne(ctx, op);
  } finally {
    ctx.inverse.push(ctx.current);
  }
}

async function planOne(ctx: PlanCtx, op: Op): Promise<void> {
  const { state } = ctx;
  switch (op.op) {
    case 'createNode': {
      const title = normTitle(op.title);
      const kind = normKind(op.kind);
      const notes = normNotes(op.notes);
      const status = normStatus(op.status);
      const due = normDue(op.due);
      const c = checkCite(op.cite);
      if (op.tempId !== undefined) {
        if (typeof op.tempId !== 'string' || !op.tempId.trim()) invalid('A tempId must be a non-empty string such as tmp:fear.');
        if (ctx.idMap[op.tempId]) invalid(`The tempId ${op.tempId} is used twice in one change.`);
      }
      const id = newId('n_', (x) => !!state.getNode(x));
      await run(ctx, { p: 'putNode', node: { id, title, kind, notes, status, due, createdAt: ctx.now, updatedAt: ctx.now, hiddenFrom: [] } });
      if (op.tempId !== undefined) ctx.idMap[op.tempId] = id;
      ctx.counts.nodes++;
      await cite(ctx, id, c);
      return;
    }
    case 'updateNode': {
      const id = ref(ctx, op.id, 'The node to edit');
      const cur = needNode(ctx, id);
      const patch = op.patch;
      if (!patch || typeof patch !== 'object') invalid('An edit needs the fields to change.');
      const set: Record<string, unknown> = {};
      if (patch.title !== undefined) set.title = normTitle(patch.title);
      if (patch.kind !== undefined) set.kind = normKind(patch.kind);
      if (patch.notes !== undefined) set.notes = normNotes(patch.notes);
      if (patch.status !== undefined) set.status = normStatus(patch.status);
      if (patch.due !== undefined) set.due = normDue(patch.due);
      for (const k of Object.keys(set)) if ((cur as unknown as Record<string, unknown>)[k] === set[k]) delete set[k];
      // Marking a node private is not an edit of its content, so it leaves updatedAt alone.
      const hidden = patch.hiddenFrom !== undefined ? normHiddenFrom(patch.hiddenFrom) : null;
      if (hidden && JSON.stringify(hidden) === JSON.stringify(cur.hiddenFrom)) {
        /* unchanged */
      } else if (hidden) {
        if (Object.keys(set).length === 0) {
          await run(ctx, { p: 'setNode', id, set: { hiddenFrom: hidden } });
          return;
        }
        (set as Record<string, unknown>).hiddenFrom = hidden;
      }
      if (Object.keys(set).length === 0) return;
      await run(ctx, { p: 'setNode', id, set: { ...set, updatedAt: ctx.now } as never });
      return;
    }
    case 'deleteNode': {
      const id = ref(ctx, op.id, 'The node to delete');
      needNode(ctx, id);
      for (const e of await entriesOf(ctx.tx, id)) {
        for (const c of await citesOf(ctx.tx, e.id)) await run(ctx, { p: 'delCite', holder: e.id, ...c });
        await run(ctx, { p: 'delEntry', id: e.id });
      }
      for (const c of await citesOf(ctx.tx, id)) await run(ctx, { p: 'delCite', holder: id, ...c });
      for (const l of state.linksOf(id)) await run(ctx, { p: 'delLink', id: l.id });
      await run(ctx, { p: 'delNode', id });
      return;
    }
    case 'createLink': {
      const from = ref(ctx, op.from, 'The start of the link');
      const to = ref(ctx, op.to, 'The end of the link');
      const type = normLinkType(op.type);
      const note = normNote(op.note);
      const a = needNode(ctx, from);
      needNode(ctx, to);
      if (from === to) invalid(`"${a.title}" cannot be linked to itself.`);
      if (state.findLink(from, to, type)) return; // the same link again is not an error
      await run(ctx, { p: 'putLink', link: { id: newId('l_', (x) => !!state.getLink(x)), from, to, type, note, createdAt: ctx.now } });
      ctx.counts.links++;
      return;
    }
    case 'updateLink': {
      const id = typeof op.id === 'string' ? op.id : '';
      const cur = state.getLink(id);
      if (!cur) throw new StorageError('not_found', `There is no link with id ${id}.`);
      const patch = op.patch;
      if (!patch || typeof patch !== 'object') invalid('An edit needs the fields to change.');
      const type = patch.type !== undefined ? normLinkType(patch.type) : cur.type;
      const note = patch.note !== undefined ? normNote(patch.note) : cur.note;
      if (type === cur.type && note === cur.note) return;
      if (type !== cur.type && state.findLink(cur.from, cur.to, type)) invalid(`These two nodes are already linked with ${type}.`);
      await run(ctx, { p: 'delLink', id });
      await run(ctx, { p: 'putLink', link: { ...cur, type, note } });
      return;
    }
    case 'deleteLink': {
      const id = typeof op.id === 'string' ? op.id : '';
      if (!state.getLink(id)) throw new StorageError('not_found', `There is no link with id ${id}.`);
      await run(ctx, { p: 'delLink', id });
      return;
    }
    case 'addEntry': {
      const nodeId = ref(ctx, op.nodeId, 'The node for the log entry');
      needNode(ctx, nodeId);
      const date = checkDate(op.date);
      const text = typeof op.text === 'string' ? op.text.trim() : invalid('A log entry needs text.');
      const value = normValue(op.value);
      const unit = normUnit(op.unit);
      if (!text && value === null) invalid('A log entry needs some text or a number.');
      const c = checkCite(op.cite);
      let id = '';
      for (;;) {
        id = newId('e_');
        if (!(await getEntry(ctx.tx, id))) break;
      }
      await run(ctx, { p: 'putEntry', entry: { id, nodeId, date, text, value, unit, createdAt: ctx.now } });
      ctx.counts.entries++;
      await cite(ctx, id, c);
      return;
    }
    case 'updateEntry': {
      const id = typeof op.id === 'string' ? op.id : '';
      const cur = await getEntry(ctx.tx, id);
      if (!cur) throw new StorageError('not_found', `There is no log entry with id ${id}.`);
      const patch = op.patch;
      if (!patch || typeof patch !== 'object') invalid('An edit needs the fields to change.');
      const set: Record<string, unknown> = {};
      if (patch.date !== undefined) set.date = checkDate(patch.date);
      if (patch.text !== undefined) {
        if (typeof patch.text !== 'string') invalid('A log entry needs text.');
        set.text = patch.text.trim();
      }
      if (patch.value !== undefined) set.value = normValue(patch.value);
      if (patch.unit !== undefined) set.unit = normUnit(patch.unit);
      for (const k of Object.keys(set)) if ((cur as unknown as Record<string, unknown>)[k] === set[k]) delete set[k];
      if (Object.keys(set).length === 0) return;
      const after = { ...cur, ...set } as typeof cur;
      if (!after.text && after.value === null) invalid('A log entry needs some text or a number.');
      await run(ctx, { p: 'setEntry', id, set: set as never });
      return;
    }
    case 'deleteEntry': {
      const id = typeof op.id === 'string' ? op.id : '';
      if (!(await getEntry(ctx.tx, id))) throw new StorageError('not_found', `There is no log entry with id ${id}.`);
      for (const c of await citesOf(ctx.tx, id)) await run(ctx, { p: 'delCite', holder: id, ...c });
      await run(ctx, { p: 'delEntry', id });
      return;
    }
    case 'addCitation': {
      const nodeId = ref(ctx, op.nodeId, 'The node to cite for');
      needNode(ctx, nodeId);
      await cite(ctx, nodeId, checkCite(op.cite));
      return;
    }
    case 'mergeNodes': {
      const keepId = ref(ctx, op.keepId, 'The node to keep');
      const removeId = ref(ctx, op.removeId, 'The node to merge away');
      if (keepId === removeId) invalid('A node cannot be merged into itself.');
      const keep = needNode(ctx, keepId);
      const gone = needNode(ctx, removeId);

      // Links: move them across, dropping any that would become a self-link or an exact duplicate.
      for (const l of state.linksOf(removeId)) {
        const other = l.from === removeId ? l.to : l.from;
        await run(ctx, { p: 'delLink', id: l.id });
        if (other === keepId) continue;
        const from = l.from === removeId ? keepId : l.from;
        const to = l.to === removeId ? keepId : l.to;
        if (state.findLink(from, to, l.type)) continue;
        await run(ctx, { p: 'putLink', link: { ...l, from, to } });
      }
      // Log entries.
      for (const e of await entriesOf(ctx.tx, removeId)) await run(ctx, { p: 'movEntry', id: e.id, nodeId: keepId });
      // Citations.
      const keepCites = await citesOf(ctx.tx, keepId);
      for (const c of await citesOf(ctx.tx, removeId)) {
        await run(ctx, { p: 'delCite', holder: removeId, ...c });
        if (!keepCites.some((k) => k.sourceId === c.sourceId && k.quote === c.quote)) {
          await run(ctx, { p: 'putCite', holder: keepId, ...c });
          keepCites.push(c);
        }
      }
      // Whatever the merged-away node was kept from, the survivor now holds its text and is kept from too.
      const union = [...new Set([...keep.hiddenFrom, ...gone.hiddenFrom])].sort();
      if (union.length !== keep.hiddenFrom.length) await run(ctx, { p: 'setNode', id: keepId, set: { hiddenFrom: union as never } });
      // Notes.
      if (gone.notes.trim()) {
        const notes = keep.notes.trim() ? `${keep.notes.trimEnd()}\n\n${gone.notes.trim()}` : gone.notes.trim();
        await run(ctx, { p: 'setNode', id: keepId, set: { notes, updatedAt: ctx.now } });
      }
      // A due date is not lost: the survivor's own wins, otherwise it takes the other's.
      if (!keep.due && gone.due) await run(ctx, { p: 'setNode', id: keepId, set: { due: gone.due, updatedAt: ctx.now } });
      await run(ctx, { p: 'delNode', id: removeId });
      return;
    }
    default:
      invalid(`"${(op as { op: string }).op}" is not something a change can do.`);
  }
}
