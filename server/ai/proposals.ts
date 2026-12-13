// Proposals: turning what the model said into reviewable items, and writing accepted items.
//
// The server does not trust the model. buildItems() checks every quote against the source, folds
// "new" nodes that already exist into citations on the existing node, drops links and entries that
// are already in the graph, and drops anything it cannot resolve. acceptProposal() is the only place
// in the AI module that writes to the graph.
import type {
  ApplyResult, CiteRef, NodeDetail, Op, Proposal, ProposalItem, ProposalSummary,
} from '../../shared/types.ts';
import { DUE_KINDS } from '../due.ts';
import { canSee } from '../privacy.ts';
import type { Storage } from '../storage/types.ts';
import { areaName, groupName } from './prompts.ts';
import { conflict, invalid, notFound } from './errors.ts';
import type { ProposeInput } from './tools/propose-schema.ts';
import { findQuote, isDate, normaliseForQuote, oneLine, trim } from './text.ts';

const COLLECTION = 'proposals';

/** Ids discarded in this process, so a running job cannot overwrite the discard with a late save. */
export const discardedIds = new Set<string>();

// ---------------------------------------------------------------- storage helpers

export async function getProposal(storage: Storage, id: string): Promise<Proposal | null> {
  return storage.getDoc<Proposal>(COLLECTION, id);
}

export async function mustGetProposal(storage: Storage, id: string): Promise<Proposal> {
  const p = await getProposal(storage, id);
  if (!p) throw notFound('No such proposal.');
  return p;
}

export async function saveProposal(storage: Storage, p: Proposal): Promise<void> {
  p.updatedAt = new Date().toISOString();
  await storage.putDoc(COLLECTION, p.id, p);
}

export function summarise(p: Proposal): ProposalSummary {
  const { items, questions, ...rest } = p;
  return { ...rest, itemCount: items.length, questionCount: questions.length };
}

export function newProposal(init: Partial<Proposal> & Pick<Proposal, 'id' | 'kind' | 'sourceTitle' | 'profile'>): Proposal {
  const now = new Date().toISOString();
  return {
    sourceId: null, status: 'running', progress: null, questions: [], items: [], error: null,
    usage: null, changeId: null, createdAt: now, updatedAt: now, ...init,
  };
}

// ---------------------------------------------------------------- building items

export interface BuildOptions {
  /** Null for proposals raised in chat: there is no source, so no quotes. */
  sourceId: string | null;
  sourceText: string | null;
}

export interface BuildResult {
  items: ProposalItem[];
  /** Plain-language notes on what was dropped or changed, for logs and tests. */
  notes: string[];
}

const titleKey = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();

function normaliseType(t: string): string {
  return t.trim().replace(/[\s-]+/g, '_').replace(/[^A-Za-z0-9_]/g, '').toUpperCase();
}

const STATUSES = new Set(['active', 'paused', 'done', 'rejected']);

interface NewNode {
  ref: string;
  title: string;
  kind: string;
  notes: string;
  status: 'active' | 'paused' | 'done' | 'rejected' | null;
  due: string | null;
  area: string | null;
  quote: string | null;
  reason: string | null;
}

export async function buildItems(storage: Storage, calls: ProposeInput[], opts: BuildOptions): Promise<BuildResult> {
  const notes: string[] = [];
  const items: ProposalItem[] = [];
  let counter = 0;
  const nextId = () => `i${++counter}`;

  const meta = await storage.meta();
  const areaByName = new Map(meta.areas.map((a) => [titleKey(a.title), a]));
  // An area hidden from the AI is known to it as "Private area (n_x)"; accept that name too.
  for (const a of meta.areas) if (!canSee('ai', a)) areaByName.set(titleKey(areaName(a)), a);
  // Groups are named "Area › Group". A group title on its own also works, unless two groups share it or an area has it.
  const groups = meta.groups ?? [];
  const groupTitles = new Map<string, number>();
  for (const g of groups) groupTitles.set(titleKey(g.title), (groupTitles.get(titleKey(g.title)) ?? 0) + 1);
  for (const g of groups) {
    areaByName.set(titleKey(groupName(g, meta.areas)), g);
    const k = titleKey(g.title);
    if (canSee('ai', g) && groupTitles.get(k) === 1 && !areaByName.has(k)) areaByName.set(k, g);
  }

  // ---- memoised reads
  const details = new Map<string, NodeDetail | null>();
  const detail = async (id: string) => {
    if (!details.has(id)) details.set(id, await storage.getNode(id));
    return details.get(id) ?? null;
  };

  // ---- quote checking
  function checkQuote(quote: string | null | undefined, reason: string | null | undefined): { quote: string | null; reason: string | null } {
    const r = reason?.trim() || null;
    if (!quote || !quote.trim()) return { quote: null, reason: r };
    if (opts.sourceText === null) return { quote: null, reason: r };
    const found = findQuote(opts.sourceText, quote);
    if (found) return { quote: found, reason: r };
    notes.push(`Quote not found in the source: "${oneLine(quote, 60)}"`);
    return { quote: null, reason: `${r ? r + ' ' : ''}(The quote the AI gave was not found in the source, so it was removed.)` };
  }

  /** The due date to keep, or null: it must be a real day, on a task or issue. */
  function checkDue(due: string | null | undefined, kind: string, title: string): string | null {
    const d = due?.trim();
    if (!d) return null;
    if (!DUE_KINDS.includes(kind)) notes.push(`A due date on "${title}" was dropped: only a task or issue has one.`);
    else if (!isDate(d)) notes.push(`The due date "${d}" on "${title}" was dropped (needs YYYY-MM-DD).`);
    else return d;
    return null;
  }

  // ---- 1. collect new nodes
  const raw: NewNode[] = [];
  let auto = 0;
  for (const call of calls) {
    for (const n of call.newNodes ?? []) {
      const title = (n.title ?? '').trim().replace(/\s+/g, ' ');
      if (!title) { notes.push('A new node without a title was dropped.'); continue; }
      let ref = (n.ref ?? '').trim();
      if (!ref) ref = `tmp:auto${++auto}`;
      else if (!ref.startsWith('tmp:')) ref = 'tmp:' + ref;
      const kind = (n.kind ?? '').trim().toLowerCase().replace(/\s+/g, '-') || 'note';
      raw.push({
        ref, title: trim(title, 200),
        kind,
        due: checkDue(n.due, kind, title),
        notes: trim((n.notes ?? '').trim(), 4000),
        status: n.status && STATUSES.has(n.status) ? n.status : null,
        area: n.area?.trim() || null,
        quote: n.quote ?? null,
        reason: n.reason ?? null,
      });
    }
  }

  // refMap: every tmp ref the model used -> the tmp ref that survives, or a real node id
  const refMap = new Map<string, string>();
  const survivors = new Map<string, NewNode>(); // by surviving tmp ref
  const byTitle = new Map<string, string>(); // titleKey -> surviving tmp ref or real id
  const citeItems: ProposalItem[] = [];

  for (const n of raw) {
    const key = titleKey(n.title);
    const prior = byTitle.get(key);
    if (prior) {
      // Same title proposed twice (two pieces, or twice in one): the first one wins.
      if (!refMap.has(n.ref)) refMap.set(n.ref, prior);
      notes.push(`"${n.title}" was proposed more than once; kept one.`);
      continue;
    }
    if (survivors.has(n.ref)) {
      // Same ref reused for a different title: give this one its own ref.
      n.ref = `${n.ref}~${survivors.size + 1}`;
    }
    let existingId: string | null = null;
    const hits = await storage.search(n.title, { limit: 10, mode: 'keyword' });
    for (const h of hits) if (titleKey(h.node.title) === key) { existingId = h.node.id; break; }
    if (existingId) {
      refMap.set(n.ref, existingId);
      byTitle.set(key, existingId);
      const cq = checkQuote(n.quote, n.reason);
      if (cq.quote && opts.sourceId) {
        const d = await detail(existingId);
        const q = normaliseForQuote(cq.quote);
        const already = d?.citations.some((c) => c.sourceId === opts.sourceId && normaliseForQuote(c.quote) === q);
        if (d && !already) {
          citeItems.push({
            id: nextId(), group: 'edit',
            op: { op: 'addCitation', nodeId: existingId, cite: { sourceId: opts.sourceId, quote: cq.quote } },
            quote: cq.quote, reason: cq.reason ?? 'This node already exists; the passage is added as a source.',
            label: `Add source quote to ${d.node.title}`, selected: true,
          });
        }
      }
      notes.push(`"${n.title}" already exists; folded into the existing node.`);
      continue;
    }
    survivors.set(n.ref, n);
    refMap.set(n.ref, n.ref);
    byTitle.set(key, n.ref);
  }

  // ---- reference resolution
  const titleOfNew = (ref: string) => survivors.get(ref)?.title ?? ref;
  async function resolve(ref: string | null | undefined): Promise<string | null> {
    const r = (ref ?? '').trim();
    if (!r) return null;
    const mapped = refMap.get(r) ?? refMap.get(r.startsWith('tmp:') ? r : 'tmp:' + r);
    if (mapped) return mapped;
    if (r.startsWith('tmp:')) return null;
    if (await detail(r)) return r;
    const byName = byTitle.get(titleKey(r));
    return byName ?? null;
  }
  const titleOf = async (id: string) => (id.startsWith('tmp:') ? titleOfNew(id) : (await detail(id))?.node.title ?? id);

  // ---- 2. node items
  const nodeItems: ProposalItem[] = [];
  const areaLinkItems: ProposalItem[] = [];
  for (const n of survivors.values()) {
    const cq = checkQuote(n.quote, n.reason);
    const op: Op = {
      op: 'createNode', tempId: n.ref, title: n.title, kind: n.kind, notes: n.notes,
      ...(n.status ? { status: n.status } : {}),
      ...(n.due ? { due: n.due } : {}),
      ...(cq.quote && opts.sourceId ? { cite: { sourceId: opts.sourceId, quote: cq.quote } as CiteRef } : {}),
    };
    nodeItems.push({ id: nextId(), group: 'node', op, quote: cq.quote, reason: cq.reason, label: `New ${n.kind}: ${n.title}${n.due ? ` (due ${n.due})` : ''}`, selected: true });
    if (n.area) {
      const area = areaByName.get(titleKey(n.area));
      if (area) {
        areaLinkItems.push({
          id: nextId(), group: 'link',
          op: { op: 'createLink', from: n.ref, to: area.id, type: 'PART_OF' },
          quote: cq.quote, reason: area.kind === 'group' ? `Group: ${area.title}` : `Area: ${area.title}`,
          label: `${n.title} —PART_OF→ ${area.title}`, selected: true,
        });
      } else {
        notes.push(`Area or group "${n.area}" does not exist; no area link for "${n.title}".`);
      }
    }
  }

  // ---- 3. edits
  const editItems: ProposalItem[] = [];
  const editedIds = new Set<string>();
  for (const call of calls) {
    for (const edit of call.edits ?? []) {
      let e = edit;
      const id = await resolve(e.id);
      if (!id || id.startsWith('tmp:')) { notes.push(`An edit to unknown node "${e.id}" was dropped.`); continue; }
      const d = await detail(id);
      if (!d) { notes.push(`An edit to unknown node "${e.id}" was dropped.`); continue; }
      const patch: { title?: string; kind?: string; notes?: string; status?: 'active' | 'paused' | 'done' | 'rejected'; due?: string } = {};
      const parts: string[] = [];
      if (!canSee('ai', d.node)) {
        // The AI cannot read a private node, so it must not rewrite it. Links and log entries are still welcome.
        if (e.title?.trim() || e.kind?.trim() || e.appendNotes?.trim()) {
          notes.push(`An edit to the private node ${d.node.id} was dropped: the AI may not change its title, kind or notes.`);
        }
        if (!(e.status && STATUSES.has(e.status) && e.status !== d.node.status)) continue;
        e = { id: e.id, status: e.status, quote: e.quote, reason: e.reason };
      }
      const t = e.title?.trim();
      if (t && t !== d.node.title) { patch.title = trim(t, 200); parts.push(`title → ${patch.title}`); }
      const k = e.kind?.trim().toLowerCase();
      if (k && k !== d.node.kind) { patch.kind = k; parts.push(`kind → ${k}`); }
      if (e.status && STATUSES.has(e.status) && e.status !== d.node.status) { patch.status = e.status; parts.push(`status → ${e.status}`); }
      const due = checkDue(e.due, patch.kind ?? d.node.kind, d.node.title);
      if (due && due !== d.node.due) { patch.due = due; parts.push(`due → ${due}`); }
      const add = e.appendNotes?.trim();
      if (add && !normaliseForQuote(d.node.notes).includes(normaliseForQuote(add))) {
        patch.notes = trim(d.node.notes ? `${d.node.notes}\n\n${add}` : add, 6000);
        parts.push('add notes');
      }
      if (!parts.length) { notes.push(`An edit to "${d.node.title}" changed nothing; dropped.`); continue; }
      const key = `${id}|${JSON.stringify(patch)}`;
      if (editedIds.has(key)) continue;
      editedIds.add(key);
      const cq = checkQuote(e.quote, e.reason);
      editItems.push({
        id: nextId(), group: 'edit', op: { op: 'updateNode', id, patch },
        quote: cq.quote, reason: cq.reason, label: `Edit ${d.node.title}: ${parts.join(', ')}`, selected: true,
      });
    }
  }

  // ---- 4. links
  const linkItems: ProposalItem[] = [];
  const linkKeys = new Set<string>();
  const addLink = async (from: string, to: string, type: string, note: string | null, quote: string | null, reason: string | null, mk: () => ProposalItem) => {
    const key = `${from}|${to}|${type}`;
    if (linkKeys.has(key)) return;
    linkKeys.add(key);
    if (!from.startsWith('tmp:') && !to.startsWith('tmp:')) {
      const d = await detail(from);
      if (d?.links.some((l) => l.direction === 'out' && l.other.id === to && l.type === type)) {
        notes.push(`Link ${d.node.title} —${type}→ ${await titleOf(to)} already exists; dropped.`);
        return;
      }
    }
    linkItems.push(mk());
  };
  // area links first so a model-written duplicate of one is recognised
  for (const it of areaLinkItems) {
    const op = it.op as Extract<Op, { op: 'createLink' }>;
    linkKeys.add(`${op.from}|${op.to}|${op.type}`);
    linkItems.push(it);
  }
  for (const call of calls) {
    for (const l of call.links ?? []) {
      const from = await resolve(l.from);
      const to = await resolve(l.to);
      const type = normaliseType(l.type ?? '');
      if (!from || !to) { notes.push(`A link with an unknown end ("${l.from}" → "${l.to}") was dropped.`); continue; }
      if (!type) { notes.push('A link without a type was dropped.'); continue; }
      if (from === to) { notes.push('A link from a node to itself was dropped.'); continue; }
      const cq = checkQuote(l.quote, l.reason);
      const note = l.note?.trim() ? trim(l.note.trim(), 300) : null;
      await addLink(from, to, type, note, cq.quote, cq.reason, () => {
        return {
          id: nextId(), group: 'link' as const,
          op: { op: 'createLink' as const, from, to, type, ...(note ? { note } : {}) },
          quote: cq.quote, reason: cq.reason, label: '', selected: true,
        };
      });
    }
  }
  for (const it of linkItems) {
    const op = it.op as Extract<Op, { op: 'createLink' }>;
    it.label = `${await titleOf(op.from)} —${op.type}→ ${await titleOf(op.to)}`;
  }

  // ---- 5. entries
  const entryItems: ProposalItem[] = [];
  const entryKeys = new Set<string>();
  for (const call of calls) {
    for (const e of call.entries ?? []) {
      const node = await resolve(e.node);
      if (!node) { notes.push(`An entry on unknown node "${e.node}" was dropped.`); continue; }
      const text = (e.text ?? '').trim();
      if (!text) continue;
      if (!isDate(e.date)) { notes.push(`An entry with the date "${e.date}" was dropped (needs YYYY-MM-DD).`); continue; }
      const key = `${node}|${e.date}|${normaliseForQuote(text)}`;
      if (entryKeys.has(key)) continue;
      entryKeys.add(key);
      if (!node.startsWith('tmp:')) {
        const d = await detail(node);
        if (d?.entries.some((x) => x.date === e.date && normaliseForQuote(x.text) === normaliseForQuote(text))) {
          notes.push(`Entry on ${d.node.title}, ${e.date} already exists; dropped.`);
          continue;
        }
      }
      const value = typeof e.value === 'number' && Number.isFinite(e.value) ? e.value : null;
      const unit = value !== null && e.unit?.trim() ? e.unit.trim() : null;
      const cq = checkQuote(e.quote, e.reason);
      const cite = cq.quote && opts.sourceId ? { sourceId: opts.sourceId, quote: cq.quote } : undefined;
      const num = value !== null ? ` (${value}${unit ? ' ' + unit : ''})` : '';
      entryItems.push({
        id: nextId(), group: 'entry',
        op: { op: 'addEntry', nodeId: node, date: e.date, text: trim(text, 1000), value, unit, ...(cite ? { cite } : {}) },
        quote: cq.quote, reason: cq.reason,
        label: `Log on ${await titleOf(node)}, ${e.date}: ${oneLine(text, 80)}${num}`, selected: true,
      });
    }
  }

  items.push(...nodeItems, ...citeItems, ...editItems, ...linkItems, ...entryItems);
  return { items, notes };
}

// ---------------------------------------------------------------- accepting

const RANK: Record<string, number> = { createNode: 0, updateNode: 1, addCitation: 2, createLink: 3, addEntry: 4, deleteLink: 5 };

function refsOf(op: Op): string[] {
  switch (op.op) {
    case 'createLink': return [op.from, op.to];
    case 'addEntry': return [op.nodeId];
    case 'updateNode': case 'deleteNode': return [op.id];
    case 'addCitation': return [op.nodeId];
    case 'mergeNodes': return [op.keepId, op.removeId];
    default: return [];
  }
}

function plural(n: number, one: string, many = one + 's') {
  return `${n} ${n === 1 ? one : many}`;
}

const SUMMARY_PREFIX: Record<Proposal['kind'], string> = { ingest: 'Ingest', capture: 'Capture', ask: 'Chat', talk: 'Talk', organise: 'Organise', external: 'MCP' };

const accepting = new Set<string>();

export async function acceptProposal(
  storage: Storage,
  id: string,
  itemIds: string[],
  edits: Record<string, Op> = {},
): Promise<{ proposal: Proposal; result: ApplyResult }> {
  if (accepting.has(id)) throw conflict('This proposal is already being accepted.');
  accepting.add(id);
  try {
    const p = await mustGetProposal(storage, id);
    if (p.status === 'accepted') throw conflict('This proposal was already accepted.');
    if (p.status !== 'ready') throw conflict(`This proposal is ${p.status}, so it cannot be accepted.`);

    const known = new Map(p.items.map((i) => [i.id, i]));
    for (const itemId of itemIds) if (!known.has(itemId)) throw invalid(`The proposal has no item "${itemId}".`);
    for (const [itemId, op] of Object.entries(edits)) {
      const it = known.get(itemId);
      if (!it) throw invalid(`The proposal has no item "${itemId}" to edit.`);
      if (!op || typeof op !== 'object' || (op as Op).op !== it.op.op) throw invalid(`The edit for item "${itemId}" must keep the same kind of change (${it.op.op}).`);
    }

    const chosen = new Set(itemIds);
    // Nodes the user unticked: anything depending on them is left out rather than failing the write.
    const dropped = new Set<string>();
    for (const it of p.items) if (!chosen.has(it.id) && it.op.op === 'createNode' && it.op.tempId) dropped.add(it.op.tempId);

    const picked: { op: Op; item: ProposalItem }[] = [];
    for (const it of p.items) {
      if (!chosen.has(it.id)) continue;
      let op: Op = edits[it.id] ?? it.op;
      if (op.op === 'createNode' && it.op.op === 'createNode' && !op.tempId) op = { ...op, tempId: it.op.tempId };
      if (refsOf(op).some((r) => dropped.has(r))) continue;
      picked.push({ op, item: it });
    }

    // Every edit item that carries a quote also records the passage as a source on that node.
    const ops: Op[] = [];
    const removing = new Set<string>();
    for (const { op, item } of picked) {
      ops.push(op);
      // A replaced link the person already removed by hand is simply skipped.
      const still = item.replacesLinkIds?.length && op.op === 'createLink' && !op.from.startsWith('tmp:')
        ? new Set((await storage.getNode(op.from))?.links.map((l) => l.id) ?? [])
        : new Set<string>();
      for (const linkId of item.replacesLinkIds ?? []) {
        if (removing.has(linkId) || !still.has(linkId)) continue;
        removing.add(linkId);
        ops.push({ op: 'deleteLink', id: linkId });
      }
      if (item.group === 'edit' && op.op === 'updateNode' && item.quote && p.sourceId) {
        ops.push({ op: 'addCitation', nodeId: op.id, cite: { sourceId: p.sourceId, quote: item.quote } });
      }
    }
    ops.sort((a, b) => (RANK[a.op] ?? 5) - (RANK[b.op] ?? 5));
    if (!ops.length) throw invalid('Nothing is selected, so there is nothing to write.');

    const nodes = ops.filter((o) => o.op === 'createNode').length;
    const links = ops.filter((o) => o.op === 'createLink').length;
    const moved = p.kind === 'organise' ? picked.filter(({ item }) => item.replacesLinkIds?.length).length : 0;
    const entries = ops.filter((o) => o.op === 'addEntry').length;
    const editsN = ops.filter((o) => o.op === 'updateNode').length;
    const parts = [
      nodes ? plural(nodes, 'node') : '', links ? plural(links, 'link') : '', entries ? plural(entries, 'entry', 'entries') : '',
      editsN ? plural(editsN, 'edit') : '',
    ].filter(Boolean);
    if (moved) parts.splice(0, parts.length, ...(nodes ? [plural(nodes, 'group')] : []), `${plural(moved, 'node')} moved`);
    const summary = `${SUMMARY_PREFIX[p.kind]}: ${oneLine(p.sourceTitle, 60)}${parts.length ? ` (${parts.join(', ')})` : ''}`;

    const result = await storage.applyChange({ actor: 'ai', summary, ops, sourceId: p.sourceId });
    p.status = 'accepted';
    p.changeId = result.change.id;
    p.progress = null;
    await saveProposal(storage, p);
    return { proposal: p, result };
  } finally {
    accepting.delete(id);
  }
}

export async function discardProposal(storage: Storage, id: string): Promise<Proposal> {
  const p = await mustGetProposal(storage, id);
  if (p.status === 'accepted') throw conflict('This proposal was already accepted, so it cannot be discarded. Undo the change in History instead.');
  discardedIds.add(id);
  p.status = 'discarded';
  p.progress = null;
  await saveProposal(storage, p);
  return p;
}
