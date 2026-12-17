import '../ai/testing/env.ts';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, test } from 'node:test';
import type { EmbedSettings } from '../../shared/types.ts';
import { AiError } from '../ai/errors.ts';
import { getSettings, resetSettingsCache, saveSettings, setKey } from '../config.ts';
import {
  buildEmbedder,
  createEmbedder,
  embedPresets,
  hashEmbedder,
  listEmbedderInfo,
  listEmbedders,
  openaiCompatibleEmbedder,
  registerEmbedder,
  testEmbedder,
} from './index.ts';

const savedEnvEmbed = process.env.SIDERA_EMBED;

afterEach(() => {
  if (savedEnvEmbed === undefined) delete process.env.SIDERA_EMBED;
  else process.env.SIDERA_EMBED = savedEnvEmbed;
  resetSettingsCache();
  saveSettings({ embed: { provider: 'hash', model: 'Xenova/all-MiniLM-L6-v2', dims: 384 } });
  setKey('OPENAI_API_KEY', '');
});

async function withMockServer(
  handler: (req: { url: string; auth?: string; body: any }) => { status?: number; body: unknown },
  run: (baseURL: string) => Promise<void>,
) {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    const parsed = raw ? JSON.parse(raw) : {};
    const out = handler({ url: req.url ?? '/', auth: req.headers.authorization, body: parsed });
    res.writeHead(out.status ?? 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(out.body));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}/v1`);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
}

test('built-in embedders and presets cover local, openai-compatible, and hash', () => {
  const names = listEmbedders();
  for (const name of ['local', 'openai-compatible', 'hash']) assert.ok(names.includes(name), name);
  const info = Object.fromEntries(listEmbedderInfo().map((i) => [i.name, i]));
  assert.equal(info['local'].needsBaseURL, false);
  assert.equal(info['openai-compatible'].needsBaseURL, true);
  assert.equal(info['hash'].needsModel, false);
  assert.deepEqual(embedPresets.map((p) => p.name), ['local', 'openai', 'ollama', 'lm-studio']);
});

test('registerEmbedder adds a custom embedding provider picked up by buildEmbedder and createEmbedder', async () => {
  registerEmbedder(
    'custom-test',
    (cfg, key) => ({
      dims: cfg.dims,
      async embed(texts) {
        return texts.map((t) => {
          const v = new Array<number>(cfg.dims).fill(0);
          v[0] = key === 'secret-token' ? 1 : t.length || 1;
          return v;
        });
      },
    }),
    { label: 'Custom', needsModel: false, keyRequired: true },
  );
  assert.ok(listEmbedders().includes('custom-test'));
  setKey('CUSTOM_EMBED_KEY', 'secret-token');
  try {
    delete process.env.SIDERA_EMBED;
    resetSettingsCache();
    saveSettings({ embed: { provider: 'custom-test', model: '', dims: 4, keyEnv: 'CUSTOM_EMBED_KEY' } });
    const emb = createEmbedder();
    assert.equal(emb.dims, 4);
    assert.deepEqual(await emb.embed(['hello']), [[1, 0, 0, 0]]);
  } finally {
    setKey('CUSTOM_EMBED_KEY', '');
  }
});

test('buildEmbedder validates provider, dims, model, baseURL, and key in plain words', () => {
  assert.throws(() => registerEmbedder('   ', () => hashEmbedder(4)), (e: AiError) => e.code === 'invalid');
  assert.throws(
    () => buildEmbedder({ provider: 'ghost', model: 'm', dims: 4 }),
    (e: AiError) => e.code === 'invalid' && /ghost/.test(e.message) && /local/.test(e.message),
  );
  assert.throws(
    () => buildEmbedder({ provider: 'local', model: 'm', dims: 0 }),
    (e: AiError) => e.code === 'invalid' && /dimensions/.test(e.message),
  );
  assert.throws(
    () => buildEmbedder({ provider: 'openai-compatible', model: '', dims: 4, baseURL: 'http://localhost:11434/v1' }),
    (e: AiError) => e.code === 'no_provider' && /model/.test(e.message),
  );
  assert.throws(
    () => buildEmbedder({ provider: 'openai-compatible', model: 'nomic', dims: 4 }),
    (e: AiError) => e.code === 'invalid' && /base URL/.test(e.message),
  );
  setKey('OPENAI_API_KEY', '');
  assert.throws(
    () => buildEmbedder({ provider: 'openai-compatible', model: 'text-embedding-3-small', dims: 4, baseURL: 'http://h/v1', keyEnv: 'OPENAI_API_KEY' }),
    (e: AiError) => e.code === 'no_provider' && /OPENAI_API_KEY/.test(e.message),
  );
});

test('openaiCompatibleEmbedder sends batches, auth header, and options, and L2-normalises vectors', async () => {
  const seen: { url: string; auth?: string; body: any }[] = [];
  await withMockServer(
    (req) => {
      seen.push(req);
      const input: string[] = req.body.input;
      return {
        body: {
          object: 'list',
          data: input.map((_, idx) => ({ object: 'embedding', index: idx, embedding: [3, 4, 0, 0] })),
          usage: { prompt_tokens: 5, total_tokens: 5 },
        },
      };
    },
    async (baseURL) => {
      const cfg: EmbedSettings = {
        provider: 'openai-compatible',
        model: 'text-embedding-3-small',
        dims: 4,
        baseURL,
        options: { dimensions: 4, user: 'royal' },
      };
      const emb = openaiCompatibleEmbedder(cfg, 'sk-embed-123456');
      const texts = Array.from({ length: 35 }, (_, i) => (i === 0 ? '' : `item ${i}`));
      const vecs = await emb.embed(texts);
      assert.equal(vecs.length, 35);
      assert.equal(seen.length, 2, 'splits 35 texts into batches of 32 and 3');
      assert.equal(seen[0].url, '/v1/embeddings');
      assert.equal(seen[0].auth, 'Bearer sk-embed-123456');
      assert.equal(seen[0].body.model, 'text-embedding-3-small');
      assert.equal(seen[0].body.dimensions, 4);
      assert.equal(seen[0].body.user, 'royal');
      assert.equal(seen[0].body.input[0], ' ', 'empty text becomes a single space');
      assert.ok(Math.abs(vecs[0][0] - 0.6) < 1e-6 && Math.abs(vecs[0][1] - 0.8) < 1e-6, 'vector [3,4,0,0] is L2-normalised to [0.6,0.8,0,0]');
      assert.deepEqual(await emb.embed([]), []);
    },
  );
});

test('openaiCompatibleEmbedder works without a key for local servers and checks vector size', async () => {
  let sawAuth: string | undefined;
  await withMockServer(
    (req) => {
      sawAuth = req.auth;
      return { body: { data: [{ embedding: [1, 0] }] } };
    },
    async (baseURL) => {
      const emb = openaiCompatibleEmbedder({ provider: 'openai-compatible', model: 'nomic-embed-text', dims: 4, baseURL }, null);
      await assert.rejects(() => emb.embed(['hello']), /returned 2 numbers per text but settings say 4/);
      assert.equal(sawAuth, undefined);
    },
  );
});

test('testEmbedder reports success and turns auth/404/network failures into plain messages with keys scrubbed', async () => {
  await withMockServer(
    (req) => {
      if (req.body.model === 'bad-key') return { status: 401, body: { error: { message: 'Incorrect API key sk-live-secret999' } } };
      if (req.body.model === 'missing') return { status: 404, body: { error: { message: 'model not found' } } };
      return { body: { data: [{ embedding: [0.5, 0.5, 0.5, 0.5] }] } };
    },
    async (baseURL) => {
      const ok = await testEmbedder({ provider: 'openai-compatible', model: 'good', dims: 4, baseURL });
      assert.equal(ok.ok, true);
      assert.match(ok.message, /4-number vector/);

      setKey('OPENAI_API_KEY', 'sk-live-secret999');
      const authErr = await testEmbedder({ provider: 'openai-compatible', model: 'bad-key', dims: 4, baseURL, keyEnv: 'OPENAI_API_KEY' });
      assert.equal(authErr.ok, false);
      assert.match(authErr.message, /rejected the API key/);
      assert.doesNotMatch(authErr.message, /sk-live-secret999/);

      const notFoundErr = await testEmbedder({ provider: 'openai-compatible', model: 'missing', dims: 4, baseURL });
      assert.equal(notFoundErr.ok, false);
      assert.match(notFoundErr.message, /"missing" was not found/);
    },
  );

  // Saved settings reflect hash in test env
  assert.equal(getSettings().embed.provider, 'hash');
});
