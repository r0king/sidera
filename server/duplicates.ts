// "Graph health": nodes that look like the same thing saved twice, so they can be merged (with the
// ordinary mergeNodes op, in History and undoable) or marked "not the same".
// Built only on Storage.listNodes, getNode and the small-docs store, so any storage engine gets it for free.
// A "not the same" mark is a doc, not a graph change.
import type { DuplicateDetail, DuplicateDismissal, DuplicateGroup, DuplicateList, DuplicatePair, DuplicateSide, GraphNode } from '../shared/types.ts';
import type { MeaningIndex } from './duplicates-meaning.ts';
import type { Storage } from './storage/types.ts';
import { StorageError } from './storage/types.ts';

const COLLECTION = 'duplicate-dismissed';
const LIMIT = 20;
const PAGE = 5000;
/** Names shorter than this (once normalised) are only matched exactly: "Sam" and "Pam" are different people. */
const MIN_FUZZY = 6;
/** A one-letter-off key shared by more names than this is ignored. */
const CROWD = 40;
/** Areas are set up in settings and are never offered for merging. */
const NEVER = new Set(['area']);
/** Three or more look-alikes become one card (merge them all in one tap), up to this many; a bigger tangle stays as pairs. */
const MAX_GROUP = 12;
const WHY_ORDER: Record<DuplicatePair['why'], number> = { same: 0, similar: 1, meaning: 2 };

type DupStorage = Pick<Storage, 'listNodes' | 'getNode' | 'putDoc' | 'getDoc' | 'listDocs' | 'deleteDoc'>;

/** Lower case, no accents, "&" as "and", apostrophes dropped, other punctuation as spaces, no leading "the", "a" or "an". */
export function normTitle(title: string): string {
  return title
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/^(the|a|an) /, '');
}

/** The words in order of the alphabet, each without a plural "s": catches "Review, weekly" and "Weekly reviews". */
export function looseKey(norm: string): string {
  return norm
    .split(' ')
    .filter(Boolean)
    .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w))
    .sort()
    .join(' ');
}

/** Every version of the text with one letter deleted. Digits stay, as numbers must match anyway. */
function deletions(text: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] >= '0' && text[i] <= '9') continue;
    out.push(text.slice(0, i) + text.slice(i + 1));
  }
  return out;
}

/** Levenshtein distance, or max + 1 as soon as it is clearly over `max`. */
export function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      cur.push(v);
      if (v < best) best = v;
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/** "Run a 5k" and "Run a 10k", or "2025 taxes" and "2026 taxes", are different things. */
function sameNumbers(a: string, b: string): boolean {
  return (a.match(/\d+/g) ?? []).join(',') === (b.match(/\d+/g) ?? []).join(',');
}

export function pairId(a: string, b: string): string {
  return a < b ? `${a}~${b}` : `${b}~${a}`;
}

function push<T>(m: Map<string, T[]>, key: string, v: T) {
  const list = m.get(key);
  if (list) list.push(v);
  else m.set(key, [v]);
}

interface Item {
  node: GraphNode;
  norm: string;
  loose: string;
}

type Found = { a: GraphNode; b: GraphNode; why: DuplicatePair['why']; score?: number; shared?: string[] };

/**
 * Likely pairs in the graph, unsorted. Same names match across kinds; the same words and a one-letter
 * difference only within one kind. Several nodes with one name give one pair per extra node (each with
 * the first), not every pair, so ten copies are nine merges. Grouping by key keeps this near-linear.
 */
export function findPairs(nodes: GraphNode[]): Found[] {
  const items: Item[] = [];
  for (const node of nodes) {
    if (NEVER.has(node.kind)) continue;
    const norm = normTitle(node.title);
    if (norm) items.push({ node, norm, loose: looseKey(norm) });
  }
  const out = new Map<string, Found>();
  const add = (x: Item, y: Item, why: Found['why']) => {
    const id = pairId(x.node.id, y.node.id);
    if (!out.has(id)) out.set(id, { a: x.node, b: y.node, why });
  };

  // Same name: each extra copy pairs with the first.
  const byNorm = new Map<string, Item[]>();
  for (const it of items) push(byNorm, it.norm, it);
  for (const group of byNorm.values()) for (let i = 1; i < group.length; i++) add(group[0], group[i], 'same');

  // From here on, one node stands for each name in each kind.
  const reps = new Map<string, Item>();
  for (const it of items) if (!reps.has(`${it.node.kind}\u0000${it.norm}`)) reps.set(`${it.node.kind}\u0000${it.norm}`, it);

  // Same words in another order or without a plural "s" ("Review, weekly", "Weekly reviews").
  const byLoose = new Map<string, Item[]>();
  for (const it of reps.values()) push(byLoose, `${it.node.kind}\u0000${it.loose}`, it);
  for (const group of byLoose.values()) for (let i = 1; i < group.length; i++) add(group[0], group[i], 'similar');

  // One letter added, missing or changed ("Journaling", "Journalling"). Two such names share a version with
  // one letter deleted (or one is such a version of the other), so only those are compared.
  const byVariant = new Map<string, Item[]>();
  for (const it of reps.values()) {
    if (it.norm.length < MIN_FUZZY) continue;
    const kind = `${it.node.kind}\u0000`;
    push(byVariant, kind + it.norm, it);
    for (const v of new Set(deletions(it.norm))) push(byVariant, kind + v, it);
  }
  for (const group of byVariant.values()) {
    // A version shared by very many names says nothing about any two of them.
    if (group.length > CROWD) continue;
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const x = group[i];
        const y = group[j];
        if (x === y || out.has(pairId(x.node.id, y.node.id))) continue;
        if (sameNumbers(x.norm, y.norm) && editDistance(x.norm, y.norm, 1) <= 1) add(x, y, 'similar');
      }
    }
  }
  return [...out.values()];
}

async function allNodes(storage: DupStorage): Promise<GraphNode[]> {
  const out: GraphNode[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = await storage.listNodes({ limit: PAGE, offset });
    out.push(...page);
    if (page.length < PAGE) return out;
  }
}

/** Sides of a pair or group, the one to keep first: more links and log entries, then the older one. */
async function sidesOf(storage: DupStorage, nodes: GraphNode[]): Promise<DuplicateSide[]> {
  const sides: DuplicateSide[] = [];
  for (const node of nodes) sides.push({ node, entries: (await storage.getNode(node.id))?.entries.length ?? 0 });
  return sides.sort((x, y) => y.node.degree + y.entries - (x.node.degree + x.entries) || x.node.createdAt.localeCompare(y.node.createdAt) || x.node.id.localeCompare(y.node.id));
}

/** "88% alike, both say: lake, walk". For a group: the weakest link, and the words every link shares. */
function detailOf(p: Found): DuplicateDetail {
  return { closeness: Math.round((p.score ?? 0) * 100), shared: p.shared ?? [] };
}

function groupDetail(links: Found[]): DuplicateDetail {
  const all = links.filter((p) => p.why === 'meaning').map(detailOf);
  const shared = all.length ? all[0].shared.filter((w) => all.every((d) => d.shared.includes(w))) : [];
  return { closeness: all.length ? Math.min(...all.map((d) => d.closeness)) : 0, shared };
}

/** Splits the pairs into those that stand alone and clusters of three or more nodes that all link up. */
function cluster(found: Found[]): { alone: Found[]; groups: { nodes: GraphNode[]; why: DuplicatePair['why']; detail?: DuplicateDetail }[] } {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  const byId = new Map<string, GraphNode>();
  for (const p of found) {
    for (const n of [p.a, p.b]) {
      byId.set(n.id, n);
      if (!parent.has(n.id)) parent.set(n.id, n.id);
    }
    parent.set(find(p.a.id), find(p.b.id));
  }
  const members = new Map<string, string[]>();
  for (const id of byId.keys()) {
    const root = find(id);
    const list = members.get(root);
    if (list) list.push(id);
    else members.set(root, [id]);
  }
  const grouped = new Set<string>();
  const groups: { nodes: GraphNode[]; why: DuplicatePair['why']; detail?: DuplicateDetail }[] = [];
  for (const [root, ids] of members) {
    if (ids.length < 3 || ids.length > MAX_GROUP) continue;
    grouped.add(root);
    const inGroup = found.filter((p) => find(p.a.id) === root);
    const why = inGroup.map((p) => p.why).sort((x, y) => WHY_ORDER[x] - WHY_ORDER[y])[0];
    groups.push({ nodes: ids.map((id) => byId.get(id)!), why, ...(why === 'meaning' ? { detail: groupDetail(inGroup) } : {}) });
  }
  return { alone: found.filter((p) => !grouped.has(find(p.a.id))), groups };
}

/**
 * Likely duplicates, same names before similar ones before similar notes, then by name. Two nodes make a pair;
 * three or more that all look alike make a group, which can be merged in one go. Pairs marked "not the same"
 * are left out. Pass `meaning` to also compare notes by meaning (slow the first time, so a request does a slice).
 */
export async function likelyDuplicates(storage: DupStorage, opts: { limit?: number; meaning?: MeaningIndex } = {}): Promise<DuplicateList> {
  const limit = opts.limit ?? LIMIT;
  const nodes = await allNodes(storage);
  const live = new Set(nodes.map((n) => n.id));
  // A mark for a node that has since been merged or deleted is no longer needed.
  const dismissed = new Set<string>();
  for (const d of await storage.listDocs<DuplicateDismissal>(COLLECTION, { limit: 100_000 })) {
    if (d.id.split('~').every((id) => live.has(id))) dismissed.add(d.id);
    else await storage.deleteDoc(COLLECTION, d.id);
  }
  const found = findPairs(nodes).filter((p) => !dismissed.has(pairId(p.a.id, p.b.id)));
  let meaning: DuplicateList['meaning'];
  if (opts.meaning) {
    const have = new Set(found.map((p) => pairId(p.a.id, p.b.id)));
    const res = await opts.meaning.scan(nodes, (a, b) => have.has(pairId(a.id, b.id)) || dismissed.has(pairId(a.id, b.id)));
    for (const m of res.matches) found.push({ a: m.a, b: m.b, why: 'meaning', score: m.score, shared: m.shared });
    meaning = { checked: res.checked, of: res.of, ...(res.failed ? { failed: true } : {}) };
  }

  const { alone, groups } = cluster(found);
  type Card = { why: DuplicatePair['why']; sort: string; score: number; make: () => Promise<{ pair?: DuplicatePair; group?: DuplicateGroup }> };
  const cards: Card[] = [];
  for (const p of alone) {
    cards.push({
      why: p.why,
      sort: p.a.title,
      score: p.score ?? 1,
      make: async () => {
        const sides = await sidesOf(storage, [p.a, p.b]);
        return { pair: { id: pairId(p.a.id, p.b.id), why: p.why, ...(p.why === 'meaning' ? { detail: detailOf(p) } : {}), nodes: [sides[0], sides[1]] } };
      },
    });
  }
  for (const g of groups) {
    cards.push({
      why: g.why,
      sort: g.nodes.map((n) => n.title).sort()[0],
      score: 1,
      make: async () => ({ group: { id: g.nodes.map((n) => n.id).sort().join('~'), why: g.why, ...(g.detail ? { detail: g.detail } : {}), nodes: await sidesOf(storage, g.nodes) } }),
    });
  }
  cards.sort((x, y) => WHY_ORDER[x.why] - WHY_ORDER[y.why] || y.score - x.score || x.sort.localeCompare(y.sort));

  const pairs: DuplicatePair[] = [];
  const out: DuplicateGroup[] = [];
  for (const card of cards.slice(0, limit)) {
    const made = await card.make();
    if (made.pair) pairs.push(made.pair);
    if (made.group) out.push(made.group);
  }
  return { total: cards.length, dismissed: dismissed.size, pairs, groups: out, ...(meaning ? { meaning } : {}) };
}

/** Marks two nodes as "not the same", so the pair is no longer offered. */
export async function dismissPair(storage: DupStorage, a: string, b: string, now = new Date()): Promise<DuplicateDismissal> {
  if (a === b) throw new StorageError('invalid', 'A node is always the same as itself.');
  for (const id of [a, b]) if (!(await storage.getNode(id))) throw new StorageError('not_found', `There is no node with id ${id}.`);
  const d: DuplicateDismissal = { id: pairId(a, b), at: now.toISOString() };
  await storage.putDoc(COLLECTION, d.id, d);
  return d;
}

/** Takes back a "not the same" mark (Undo). Fine to call when there is none. */
export async function undismissPair(storage: DupStorage, a: string, b: string): Promise<void> {
  await storage.deleteDoc(COLLECTION, pairId(a, b));
}

/** Every pair among these nodes, for marking a whole group "not the same" (or taking that back). */
function pairsAmong(ids: string[]): string[] {
  const list = [...new Set(ids)].sort();
  const out: string[] = [];
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) out.push(pairId(list[i], list[j]));
  return out;
}

/** Marks every pair among a group's nodes as "not the same". */
export async function dismissGroup(storage: DupStorage, ids: string[], now = new Date()): Promise<{ count: number; at: string }> {
  const set = [...new Set(ids)];
  if (set.length < 2) throw new StorageError('invalid', 'A group needs at least two nodes.');
  if (set.length > MAX_GROUP) throw new StorageError('invalid', `A group has at most ${MAX_GROUP} nodes.`);
  for (const id of set) if (!(await storage.getNode(id))) throw new StorageError('not_found', `There is no node with id ${id}.`);
  const at = now.toISOString();
  const all = pairsAmong(set);
  for (const id of all) await storage.putDoc<DuplicateDismissal>(COLLECTION, id, { id, at });
  return { count: all.length, at };
}

/** Takes back dismissGroup. */
export async function undismissGroup(storage: DupStorage, ids: string[]): Promise<void> {
  if (ids.length > MAX_GROUP) throw new StorageError('invalid', `A group has at most ${MAX_GROUP} nodes.`);
  for (const id of pairsAmong(ids)) await storage.deleteDoc(COLLECTION, id);
}
