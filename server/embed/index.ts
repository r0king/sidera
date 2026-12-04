// The embedding plug point: turns text into vectors for meaning search.
// Two implementations: a small model that runs on this machine, and a deterministic
// stand-in for tests that do not test meaning.
import { getSettings, paths } from '../config.ts';

export interface Embedder {
  dims: number;
  /** One vector per text, in the same order. Vectors are L2-normalised. */
  embed(texts: string[]): Promise<number[][]>;
}

const MAX_CHARS = 2000; // the model reads about 256 tokens; more text only slows it down
const BATCH = 32;

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Bag of hashed words. Same words give similar vectors; it has no idea what words mean. */
export function hashEmbedder(dims = 384): Embedder {
  return {
    dims,
    async embed(texts) {
      return texts.map((text) => {
        const v = new Array<number>(dims).fill(0);
        const words: string[] = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
        if (words.length === 0) words.push(text);
        for (const w of words) {
          const h = fnv1a(w);
          v[h % dims] += (h >>> 16) & 1 ? 1 : -1;
        }
        let norm = Math.sqrt(v.reduce((a, b) => a + b * b, 0));
        if (norm === 0) {
          v[0] = 1;
          norm = 1;
        }
        return v.map((x) => x / norm);
      });
    },
  };
}

/** Runs the model from settings.embed.model on this machine. Loads on first use. */
export function localEmbedder(model: string, dims: number): Embedder {
  let extractor: Promise<(input: string[], opts: Record<string, unknown>) => Promise<{ tolist(): number[][] }>> | null = null;
  const load = () => {
    if (!extractor) {
      extractor = (async () => {
        const { pipeline, env } = await import('@huggingface/transformers');
        env.cacheDir = paths.models;
        const p = await pipeline('feature-extraction', model, { dtype: 'fp32' });
        return p as unknown as (input: string[], opts: Record<string, unknown>) => Promise<{ tolist(): number[][] }>;
      })();
      extractor.catch(() => {
        extractor = null; // allow a retry after a failed load
      });
    }
    return extractor;
  };
  return {
    dims,
    async embed(texts) {
      if (texts.length === 0) return [];
      const run = await load();
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += BATCH) {
        const chunk = texts.slice(i, i + BATCH).map((t) => (t.length > MAX_CHARS ? t.slice(0, MAX_CHARS) : t) || ' ');
        const res = await run(chunk, { pooling: 'mean', normalize: true });
        for (const vec of res.tolist()) {
          if (vec.length !== dims) throw new Error(`The embedding model returned ${vec.length} numbers per text but settings say ${dims}.`);
          out.push(vec);
        }
      }
      return out;
    },
  };
}

export function createEmbedder(): Embedder {
  const { embed } = getSettings();
  if (embed.provider === 'hash') return hashEmbedder(embed.dims);
  return localEmbedder(embed.model, embed.dims);
}
