// "Maybe the same", by meaning: nodes whose notes say much the same thing in different words.
// Reads each node's title and notes with the search model that runs on this machine (no AI provider, no
// network), keeps the vectors in memory, and compares nodes of one kind with each other.
// The first look at a big graph is done in slices, so one request never waits for the whole graph.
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

function dot(a: Float32Array, b: Float32Array): number {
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

export function createMeaningIndex(getEmbedder: () => Embedder, opts: { min?: number; slice?: number } = {}): MeaningIndex {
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

    const todo = cands.filter((n) => cache.get(n.id)?.text !== meaningText(n));
    let failed = false;
    const batch = todo.slice(0, slice);
    if (batch.length > 0) {
      try {
        const vecs = await getEmbedder().embed(batch.map(meaningText));
        batch.forEach((n, i) => cache.set(n.id, { text: meaningText(n), vec: Float32Array.from(vecs[i]) }));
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
          matches.push({ a: x, b: y, score });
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
