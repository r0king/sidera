// The embedding plug point: turns text into vectors for meaning search.
// Add a provider by calling registerEmbedder. Built in:
//   - local: a small model that runs on this machine
//   - openai-compatible: any /v1/embeddings server (OpenAI, Ollama, LM Studio, gateways)
//   - hash: a deterministic stand-in for tests that do not test meaning
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { embedMany } from 'ai';
import type { EmbedPreset, EmbedProviderInfo, EmbedSettings } from '../../shared/types.ts';
import { explainError, invalid, noProvider } from '../ai/errors.ts';
import { getKey, getSettings, paths } from '../config.ts';

export interface Embedder {
  dims: number;
  /** One vector per text, in the same order. Vectors are L2-normalised. */
  embed(texts: string[]): Promise<number[][]>;
}

export type EmbedderFactory = (config: EmbedSettings, key: string | null) => Embedder;

export interface EmbedderMeta {
  /** Short plain-English name shown in Settings. */
  label?: string;
  /** One-line description shown under the provider picker. */
  hint?: string;
  /** Whether a call without a key is certain to fail. */
  keyRequired?: boolean;
  /** Whether this provider needs an HTTP base URL. */
  needsBaseURL?: boolean;
  /** Whether this provider needs a model name. Defaults to true. */
  needsModel?: boolean;
}

interface RegisteredEmbedder {
  factory: EmbedderFactory;
  label: string;
  hint: string;
  keyRequired: boolean;
  needsBaseURL: boolean;
  needsModel: boolean;
}

const LOCAL_MAX_CHARS = 2000; // the local model reads about 256 tokens; more text only slows it down
const REMOTE_MAX_CHARS = 8000;
const BATCH = 32;

const registry = new Map<string, RegisteredEmbedder>();

export function registerEmbedder(name: string, factory: EmbedderFactory, meta: EmbedderMeta = {}): void {
  const id = name.trim();
  if (!id) throw invalid('An embedding provider needs a non-empty name.');
  registry.set(id, {
    factory,
    label: meta.label ?? id,
    hint: meta.hint ?? '',
    keyRequired: meta.keyRequired ?? false,
    needsBaseURL: meta.needsBaseURL ?? false,
    needsModel: meta.needsModel ?? true,
  });
}

export function listEmbedders(): string[] {
  return [...registry.keys()];
}

export function listEmbedderInfo(): EmbedProviderInfo[] {
  return [...registry.entries()].map(([name, reg]) => ({
    name,
    label: reg.label,
    hint: reg.hint,
    needsBaseURL: reg.needsBaseURL,
    needsModel: reg.needsModel,
    keyRequired: reg.keyRequired,
  }));
}

function normalise(vec: number[], dims: number): number[] {
  if (vec.length !== dims) {
    throw new Error(`The embedding model returned ${vec.length} numbers per text but settings say ${dims}.`);
  }
  let sq = 0;
  for (let i = 0; i < vec.length; i++) sq += vec[i] * vec[i];
  const norm = Math.sqrt(sq);
  if (!(norm > 0) || !Number.isFinite(norm)) {
    throw new Error('The embedding model returned an empty vector.');
  }
  if (Math.abs(norm - 1) < 1e-6) return vec;
  return vec.map((x) => x / norm);
}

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
        const chunk = texts.slice(i, i + BATCH).map((t) => (t.length > LOCAL_MAX_CHARS ? t.slice(0, LOCAL_MAX_CHARS) : t) || ' ');
        const res = await run(chunk, { pooling: 'mean', normalize: true });
        for (const vec of res.tolist()) out.push(normalise(vec, dims));
      }
      return out;
    },
  };
}



/** Calls any OpenAI-compatible /v1/embeddings endpoint (OpenAI, Ollama, LM Studio, gateways). */
export function openaiCompatibleEmbedder(
  config: EmbedSettings,
  key: string | null,
  fetchFn?: typeof fetch,
): Embedder {
  const model = config.model.trim();
  if (!model) throw noProvider('The embedding settings have no model name yet. Open Settings and fill it in.');
  const baseURL = config.baseURL?.trim().replace(/\/+$/, '');
  if (!baseURL) throw invalid('OpenAI-compatible embeddings need a base URL, for example http://localhost:11434/v1.');
  if (!Number.isInteger(config.dims) || config.dims < 1) {
    throw invalid('Embedding dimensions must be a whole number of at least 1.');
  }
  const provider = createOpenAICompatible({
    name: 'openai-compatible',
    baseURL,
    ...(key ? { apiKey: key } : {}),
    ...(fetchFn ? { fetch: fetchFn } : {}),
  });
  const embeddingModel = provider.embeddingModel(model);
  const providerOptions = config.options && Object.keys(config.options).length
    ? ({ openaiCompatible: config.options } as Parameters<typeof embedMany>[0]['providerOptions'])
    : undefined;

  return {
    dims: config.dims,
    async embed(texts) {
      if (texts.length === 0) return [];
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += BATCH) {
        const chunk = texts.slice(i, i + BATCH).map((t) => (t.length > REMOTE_MAX_CHARS ? t.slice(0, REMOTE_MAX_CHARS) : t) || ' ');
        const res = await embedMany({
          model: embeddingModel,
          values: chunk,
          maxRetries: 1,
          ...(providerOptions ? { providerOptions } : {}),
        });
        if (res.embeddings.length !== chunk.length) {
          throw new Error(`The embedding model returned ${res.embeddings.length} vectors for ${chunk.length} texts.`);
        }
        for (const vec of res.embeddings) out.push(normalise(vec, config.dims));
      }
      return out;
    },
  };
}

// ---------------------------------------------------------------- built in

registerEmbedder(
  'local',
  (cfg) => localEmbedder(cfg.model, cfg.dims),
  {
    label: 'Local model (this machine)',
    hint: 'Runs privately on this machine with no network or API key.',
    needsModel: true,
    needsBaseURL: false,
    keyRequired: false,
  },
);

registerEmbedder(
  'openai-compatible',
  (cfg, key) => openaiCompatibleEmbedder(cfg, key),
  {
    label: 'OpenAI-compatible endpoint',
    hint: 'Any /v1/embeddings server: OpenAI, Ollama, LM Studio, or a gateway.',
    needsModel: true,
    needsBaseURL: true,
    keyRequired: false,
  },
);

registerEmbedder(
  'hash',
  (cfg) => hashEmbedder(cfg.dims),
  {
    label: 'Test hash (offline, no meaning)',
    hint: 'Instant word-hash stand-in for tests; does not match by meaning.',
    needsModel: false,
    needsBaseURL: false,
    keyRequired: false,
  },
);

// ---------------------------------------------------------------- presets & resolution

export const embedPresets: EmbedPreset[] = [
  {
    name: 'local',
    label: 'Local model (all-MiniLM-L6-v2, 384 dims)',
    config: { provider: 'local', model: 'Xenova/all-MiniLM-L6-v2', dims: 384 },
  },
  {
    name: 'openai',
    label: 'OpenAI (text-embedding-3-small, 384 dims)',
    config: {
      provider: 'openai-compatible',
      model: 'text-embedding-3-small',
      dims: 384,
      baseURL: 'https://api.openai.com/v1',
      keyEnv: 'OPENAI_API_KEY',
      options: { dimensions: 384 },
    },
  },
  {
    name: 'ollama',
    label: 'Ollama (nomic-embed-text, 768 dims)',
    config: {
      provider: 'openai-compatible',
      model: 'nomic-embed-text',
      dims: 768,
      baseURL: 'http://localhost:11434/v1',
    },
  },
  {
    name: 'lm-studio',
    label: 'LM Studio (local server, 768 dims)',
    config: {
      provider: 'openai-compatible',
      model: '',
      dims: 768,
      baseURL: 'http://localhost:1234/v1',
    },
  },
];

/** Builds an embedder from explicit settings. Throws plain, actionable errors. Never logs or returns keys. */
export function buildEmbedder(config: EmbedSettings): Embedder {
  const reg = registry.get(config.provider);
  if (!reg) {
    throw invalid(
      `The "${config.provider}" embedding provider is unknown. Known providers: ${listEmbedders().join(', ')}.`,
    );
  }
  if (!Number.isInteger(config.dims) || config.dims < 1) {
    throw invalid('Embedding dimensions must be a whole number of at least 1.');
  }
  if (reg.needsModel && !config.model?.trim()) {
    throw noProvider(`The "${config.provider}" embedding provider has no model name yet. Open Settings and fill it in.`);
  }
  if (reg.needsBaseURL && !config.baseURL?.trim()) {
    throw invalid(`The "${config.provider}" embedding provider needs a base URL, for example http://localhost:11434/v1.`);
  }
  const key = getKey(config.keyEnv);
  if ((reg.keyRequired || Boolean(config.keyEnv?.trim())) && !key) {
    throw noProvider(
      `The "${config.provider}" embedding provider has no API key${config.keyEnv ? ` (${config.keyEnv})` : ''}. Add the key in Settings.`,
    );
  }
  return reg.factory(config, key);
}

export function createEmbedder(): Embedder {
  return buildEmbedder(getSettings().embed);
}

/** Sends one tiny sentence to check the endpoint, model, key and vector size. */
export async function testEmbedder(config: EmbedSettings): Promise<{ ok: boolean; message: string }> {
  try {
    const emb = buildEmbedder(config);
    const [vec] = await emb.embed(['Sidera search connection test']);
    if (!vec || vec.length !== config.dims) {
      return {
        ok: false,
        message: `Expected a ${config.dims}-number vector, got ${vec ? vec.length : 0}.`,
      };
    }
    const label = config.model.trim() || config.provider;
    return { ok: true, message: `Connected. ${label} returned a ${vec.length}-number vector.` };
  } catch (e) {
    return {
      ok: false,
      message: explainError(e, { model: config.model, baseURL: config.baseURL, provider: config.provider }),
    };
  }
}
