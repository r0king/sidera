// "Maybe the same", by meaning: nodes whose notes say much the same thing in different words.
// Compares the meaning vectors of nodes of one kind. The database already keeps one per node (made when the
// node was saved, with the search model that runs on this machine: no AI provider, no network), so those are
// reused; only a node without one is read here, in slices, so one request never waits for the whole graph.
import type { GraphNode } from '../shared/types.ts';
import type { Embedder } from './embed/index.ts';

/** How alike two nodes' text must be (0 to 1, cosine) to be offered. Tuned to be careful: a missed pair costs less than a wrong one. */
export const MEANING_MIN = 0.86;
/** Notes shorter than this say too little to compare. */
export const MIN_NOTES = 30;
/** Only the most recently changed nodes with notes are compared. */
export const MAX_NODES = 1500;
/** New texts read per request. */
export const SLICE = 300;
/** The text of a node that is compared: its title and the start of its notes. */
const MAX_TEXT = 800;

export interface MeaningMatch {
  a: GraphNode;
  b: GraphNode;
  score: number;
  /** Words both texts use, for the card to say why they matched. */
  shared: string[];
}

export interface MeaningResult {
  matches: MeaningMatch[];
  checked: number;
  of: number;
  failed: boolean;
}

export function meaningText(n: GraphNode): string {
  return `${n.title}. ${n.notes.trim()}`.slice(0, MAX_TEXT);
}

/** Words too common to say anything about why two texts match. */
const COMMON = new Set(
  ('about after again also because been before being both could does doing each from have having here into just like more most much only other over some such than that their them then there these they this those very want were what when where which while will with would your').split(' '),
);

/** The distinct longer words of a text, lower case, in order of first use. */
export function wordsOf(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const w of text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []) {
    if (COMMON.has(w) || seen.has(w)) continue;
    seen.add(w);
    out.push(w);
  }
  return out;
}

/** Words that appear in both texts, up to a handful. */
export function sharedWords(a: string, b: string, max = 6): string[] {
  const inB = new Set(wordsOf(b));
  return wordsOf(a).filter((w) => inB.has(w)).slice(0, max);
}

/** A copy with length 1, or null when the vector says nothing (all zero, or not numbers). */
function unit(v: ArrayLike<number>): Float32Array | null {
  const out = Float32Array.from(v);
  let n = 0;
  for (let i = 0; i < out.length; i++) n += out[i] * out[i];
  if (!(n > 0) || !Number.isFinite(n)) return null;
  const f = 1 / Math.sqrt(n);
  for (let i = 0; i < out.length; i++) out[i] *= f;
  return out;
}

function dot(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return 0;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

/** "Plan 2025" and "Plan 2026" are different things, even when the notes match. */
function sameNumbers(a: string, b: string): boolean {
  return (a.match(/\d+/g) ?? []).join(',') === (b.match(/\d+/g) ?? []).join(',');
}

export interface MeaningIndex {
  /** Reads up to SLICE more nodes, then returns the pairs among everything read so far. */
  scan(nodes: GraphNode[], skip: (a: GraphNode, b: GraphNode) => boolean): Promise<MeaningResult>;
}

export interface MeaningOptions {
  min?: number;
  /** New texts the search model reads per request (stored vectors are free and not counted). */
  slice?: number;
  /** The vectors the database already holds for these node ids. Without it every note is read here. */
  stored?: (ids: string[]) => Promise<Map<string, number[]>>;
}

export function createMeaningIndex(getEmbedder: () => Embedder, opts: MeaningOptions = {}): MeaningIndex {
  const min = opts.min ?? MEANING_MIN;
  const slice = opts.slice ?? SLICE;
  // id -> the text that was read and its vector. A node whose text changed is read again.
  const cache = new Map<string, { text: string; vec: Float32Array }>();
  let running: Promise<unknown> = Promise.resolve();

  async function scanNow(nodes: GraphNode[], skip: (a: GraphNode, b: GraphNode) => boolean): Promise<MeaningResult> {
    const cands = nodes
      .filter((n) => n.kind !== 'area' && n.notes.trim().length >= MIN_NOTES)
      .sort((x, y) => y.updatedAt.localeCompare(x.updatedAt) || x.id.localeCompare(y.id))
      .slice(0, MAX_NODES);
    const live = new Set(cands.map((n) => n.id));
    for (const id of cache.keys()) if (!live.has(id)) cache.delete(id);

    let todo = cands.filter((n) => cache.get(n.id)?.text !== meaningText(n));
    let failed = false;
    if (opts.stored && todo.length > 0) {
      try {
        const have = await opts.stored(todo.map((n) => n.id));
        for (const n of todo) {
          const v = have.get(n.id);
          const vec = v ? unit(v) : null;
          if (vec) cache.set(n.id, { text: meaningText(n), vec });
        }
        todo = todo.filter((n) => cache.get(n.id)?.text !== meaningText(n));
      } catch (e) {
        console.warn('Stored meaning vectors not used:', e instanceof Error ? e.message : String(e));
      }
    }
    const batch = todo.slice(0, slice);
    if (batch.length > 0) {
      try {
        const vecs = await getEmbedder().embed(batch.map(meaningText));
        batch.forEach((n, i) => {
          const vec = unit(vecs[i]);
          if (vec) cache.set(n.id, { text: meaningText(n), vec });
        });
      } catch (e) {
        console.warn('Meaning check skipped:', e instanceof Error ? e.message : String(e));
        failed = true;
      }
    }

    const read = cands.filter((n) => cache.has(n.id));
    const byKind = new Map<string, GraphNode[]>();
    for (const n of read) {
      const list = byKind.get(n.kind);
      if (list) list.push(n);
      else byKind.set(n.kind, [n]);
    }
    const matches: MeaningMatch[] = [];
    for (const list of byKind.values()) {
      for (let i = 0; i < list.length; i++) {
        const x = list[i];
        const vx = cache.get(x.id)!.vec;
        for (let j = i + 1; j < list.length; j++) {
          const y = list[j];
          const score = dot(vx, cache.get(y.id)!.vec);
          if (score < min || !sameNumbers(x.title, y.title) || skip(x, y)) continue;
          matches.push({ a: x, b: y, score, shared: sharedWords(meaningText(x), meaningText(y)) });
        }
      }
    }
    return { matches, checked: read.length, of: cands.length, failed };
  }

  return {
    // One scan at a time, so two requests do not read the same nodes twice.
    scan(nodes, skip) {
      const next = running.then(() => scanNow(nodes, skip));
      running = next.catch(() => {});
      return next;
    },
  };
}
