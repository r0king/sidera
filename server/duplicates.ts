// "Graph health": nodes that look like the same thing saved twice, so they can be merged (with the
// ordinary mergeNodes op, in History and undoable) or marked "not the same".
// Built only on Storage.listNodes, getNode and the small-docs store, so any storage engine gets it for free.
// A "not the same" mark is a doc, not a graph change.
import type { DuplicateDismissal, DuplicateList, DuplicatePair, DuplicateSide, GraphNode } from '../shared/types.ts';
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

type Found = { a: GraphNode; b: GraphNode; why: DuplicatePair['why'] };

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

/** Likely duplicate pairs, same names before similar ones, then by name. Pairs marked "not the same" are left out. */
export async function likelyDuplicates(storage: DupStorage, opts: { limit?: number } = {}): Promise<DuplicateList> {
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
  found.sort((x, y) => (x.why === y.why ? x.a.title.localeCompare(y.a.title) : x.why === 'same' ? -1 : 1));

  const pairs: DuplicatePair[] = [];
  for (const p of found.slice(0, limit)) {
    const sides: DuplicateSide[] = [];
    for (const node of [p.a, p.b]) sides.push({ node, entries: (await storage.getNode(node.id))?.entries.length ?? 0 });
    sides.sort((x, y) => y.node.degree + y.entries - (x.node.degree + x.entries) || x.node.createdAt.localeCompare(y.node.createdAt) || x.node.id.localeCompare(y.node.id));
    pairs.push({ id: pairId(p.a.id, p.b.id), why: p.why, nodes: [sides[0], sides[1]] });
  }
  return { total: found.length, dismissed: dismissed.size, pairs };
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
