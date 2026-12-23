// The AI routes: settings, keys, ingest, capture, proposals, ask, threads, digest summary.
// Every route in AiApi (shared/api.ts) is here. No route ever returns a key.
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { AiApiStyle, AiProfile, AiProfileView, AiSettings, AiSettingsView, EmbedSettings, EmbedSettingsView, ExtractedFile, ExtractedPage, Op } from '../../shared/types.ts';
import { getKey, getSettings, saveSettings, setKey } from '../config.ts';
import type { AppContext } from '../context.ts';
import { embedPresets, listEmbedderInfo, testEmbedder } from '../embed/index.ts';
import { deleteThread, getThread, listThreads, startAsk } from '../ai/ask.ts';
import { SSE_HEADERS } from '../ai/chat.ts';
import { getTalkStarters, refreshTalkStarters } from '../ai/starters.ts';
import { startTalk } from '../ai/talk.ts';
import { digestWithSummary } from '../ai/digest.ts';
import { invalid, notFound } from '../ai/errors.ts';
import { answerQuestions, failStaleRunning, startCapture, startIngest } from '../ai/ingest.ts';
import { startOrganise } from '../ai/organise.ts';
import { addMemory, listMemory, removeMemory } from '../ai/memory.ts';
import { acceptProposal, discardProposal, mustGetProposal, summarise } from '../ai/proposals.ts';
import type { Proposal } from '../../shared/types.ts';
import { lastTest, listProviders, presets, testProfile } from '../ai/providers.ts';
import { extractFile, readSource, supportedExtensions } from '../ingest/readers.ts';
import { readPage } from '../ingest/webpage.ts';

const API_STYLES: AiApiStyle[] = ['messages', 'responses', 'chat-completions'];
const MAX_TEXT = 3_000_000;
/** The largest file POST /api/extract accepts. */
const MAX_FILE = 30 * 1_048_576;

/** Resolves once the start-up check for proposals left "running" by a stopped server has finished. */
const ready = new WeakMap<Hono, Promise<number>>();
export function whenReady(app: Hono): Promise<number> {
  return ready.get(app) ?? Promise.resolve(0);
}

async function body(c: Context): Promise<Record<string, unknown>> {
  let v: unknown;
  try { v = await c.req.json(); } catch { throw invalid('The request body must be JSON.'); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw invalid('The request body must be a JSON object.');
  return v as Record<string, unknown>;
}

function view(): AiSettingsView {
  const ai = getSettings().ai;
  const profiles: AiProfileView[] = ai.profiles.map((p) => ({ ...p, hasKey: !!getKey(p.keyEnv), lastTest: lastTest(p.name) }));
  return { profiles, use: ai.use, limits: ai.limits };
}

function embedView(): EmbedSettingsView {
  const embed = getSettings().embed;
  return {
    ...embed,
    hasKey: !!getKey(embed.keyEnv),
    providers: listEmbedderInfo(),
    presets: embedPresets,
  };
}

function parseEmbedSettings(b: Record<string, unknown>): EmbedSettings {
  const providers = listEmbedderInfo();
  const provider = typeof b.provider === 'string' ? b.provider.trim() : '';
  const info = providers.find((p) => p.name === provider);
  if (!info) {
    throw invalid(`Unknown embedding provider "${provider}". Known: ${providers.map((p) => p.name).join(', ')}.`);
  }
  const model = typeof b.model === 'string' ? b.model.trim() : '';
  if (info.needsModel && !model) throw invalid(`The "${provider}" embedding provider needs a model name.`);
  const dims = posInt(b.dims, 0, 'dims', 16_384);
  if (!dims) throw invalid('dims must be a whole number between 1 and 16384.');
  const out: EmbedSettings = { provider, model, dims };
  if (typeof b.baseURL === 'string' && b.baseURL.trim()) {
    const url = b.baseURL.trim();
    if (!/^https?:\/\//i.test(url)) throw invalid('The embedding base URL must start with http:// or https://.');
    out.baseURL = url;
  } else if (info.needsBaseURL) {
    throw invalid(`The "${provider}" embedding provider needs a base URL, for example http://localhost:11434/v1.`);
  }
  if (typeof b.keyEnv === 'string' && b.keyEnv.trim()) {
    const keyEnv = b.keyEnv.trim();
    if (!/^[A-Z][A-Z0-9_]{2,63}$/.test(keyEnv)) {
      throw invalid('Key names must be UPPER_SNAKE_CASE, for example OPENAI_API_KEY.');
    }
    out.keyEnv = keyEnv;
  }
  if (b.options !== undefined && b.options !== null) {
    if (typeof b.options !== 'object' || Array.isArray(b.options)) throw invalid('options must be a JSON object.');
    if (Object.keys(b.options as Record<string, unknown>).length) {
      out.options = b.options as Record<string, unknown>;
    }
  }
  return out;
}

function posInt(v: unknown, fallback: number, name: string, max: number): number {
  if (v === undefined || v === null) return fallback;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 1 || v > max) throw invalid(`${name} must be a number between 1 and ${max}.`);
  return Math.floor(v);
}

function wholeFrom0(v: unknown, fallback: number, name: string, max: number): number {
  if (v === undefined || v === null) return fallback;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > max) throw invalid(`${name} must be a number between 0 and ${max}.`);
  return Math.floor(v);
}

function parseSettings(b: Record<string, unknown>): AiSettings {
  const current = getSettings().ai;
  if (!Array.isArray(b.profiles)) throw invalid('profiles must be a list.');
  const known = new Set(listProviders());
  const names = new Set<string>();
  const profiles: AiProfile[] = b.profiles.map((raw, i) => {
    const p = (raw ?? {}) as Record<string, unknown>;
    const name = typeof p.name === 'string' ? p.name.trim() : '';
    if (!name) throw invalid(`Profile ${i + 1} needs a name.`);
    if (names.has(name)) throw invalid(`Two profiles are called "${name}".`);
    names.add(name);
    const provider = typeof p.provider === 'string' ? p.provider.trim() : '';
    if (!known.has(provider)) throw invalid(`Profile "${name}": unknown provider "${provider}". Known: ${[...known].join(', ')}.`);
    if (!API_STYLES.includes(p.api as AiApiStyle)) throw invalid(`Profile "${name}": api must be one of ${API_STYLES.join(', ')}.`);
    if (typeof p.model !== 'string') throw invalid(`Profile "${name}": model must be text.`);
    const out: AiProfile = { name, provider, api: p.api as AiApiStyle, model: p.model.trim() };
    if (typeof p.baseURL === 'string' && p.baseURL.trim()) {
      if (!/^https?:\/\//i.test(p.baseURL.trim())) throw invalid(`Profile "${name}": the base URL must start with http:// or https://.`);
      out.baseURL = p.baseURL.trim();
    }
    if (typeof p.keyEnv === 'string' && p.keyEnv.trim()) out.keyEnv = p.keyEnv.trim();
    if (p.options && typeof p.options === 'object' && !Array.isArray(p.options)) out.options = p.options as Record<string, unknown>;
    return out;
  });
  const useIn = (b.use ?? {}) as Record<string, unknown>;
  const use = { ...current.use };
  for (const job of ['ingest', 'ask', 'capture', 'digest'] as const) {
    const v = useIn[job];
    if (v === undefined) continue;
    if (typeof v !== 'string') throw invalid(`use.${job} must be a profile name or empty.`);
    if (v && !names.has(v)) throw invalid(`use.${job} names "${v}", which is not one of the profiles.`);
    use[job] = v;
  }
  const li = (b.limits ?? {}) as Record<string, unknown>;
  const limits = {
    maxSteps: posInt(li.maxSteps, current.limits.maxSteps, 'maxSteps', 200),
    maxOutputTokens: posInt(li.maxOutputTokens, current.limits.maxOutputTokens, 'maxOutputTokens', 200_000),
    chunkChars: posInt(li.chunkChars, current.limits.chunkChars, 'chunkChars', 400_000),
    secondLooks: wholeFrom0(li.secondLooks, current.limits.secondLooks ?? 1, 'secondLooks', 3),
    queryTimeoutMs: posInt(li.queryTimeoutMs, current.limits.queryTimeoutMs, 'queryTimeoutMs', 120_000),
    queryMaxRows: posInt(li.queryMaxRows, current.limits.queryMaxRows, 'queryMaxRows', 10_000),
  };
  return { profiles, use, limits };
}

export function aiRoutes(ctx: AppContext): Hono {
  const app = new Hono();
  const { storage } = ctx;

  // A proposal still "running" belongs to a server that stopped.
  ready.set(app, failStaleRunning(storage).catch((e) => { console.error('Could not check old proposals:', (e as Error).message); return 0; }));

  // ---- settings and keys
  app.get('/api/ai/settings', (c) => c.json(view()));

  app.put('/api/ai/settings', async (c) => {
    const ai = parseSettings(await body(c));
    saveSettings({ ai });
    return c.json(view());
  });

  app.put('/api/ai/keys', async (c) => {
    const b = await body(c);
    const keyEnv = typeof b.keyEnv === 'string' ? b.keyEnv.trim() : '';
    const value = typeof b.value === 'string' ? b.value : '';
    if (!keyEnv) throw invalid('keyEnv is required.');
    // Only names a profile uses, or names that look like keys, so this cannot overwrite PATH and the like.
    const s = getSettings();
    const used = s.ai.profiles.some((p) => p.keyEnv === keyEnv) || s.embed.keyEnv === keyEnv;
    if (!used && !/(KEY|TOKEN|SECRET)$/.test(keyEnv)) throw invalid('That name is not used by any profile and does not look like a key name (it should end in _KEY, _TOKEN or _SECRET).');
    try { setKey(keyEnv, value); } catch (e) { throw invalid((e as Error).message); }
    return c.json({ ok: true as const });
  });

  app.post('/api/ai/profiles/:name/test', async (c) => {
    const profile = getSettings().ai.profiles.find((p) => p.name === c.req.param('name'));
    if (!profile) throw notFound('No such profile.');
    return c.json(await testProfile(profile));
  });

  app.get('/api/ai/presets', (c) => c.json(presets));

  // ---- embedding settings
  app.get('/api/embed/settings', (c) => c.json(embedView()));

  app.put('/api/embed/settings', async (c) => {
    const prev = getSettings().embed;
    const embed = parseEmbedSettings(await body(c));
    saveSettings({ embed });
    if (prev.provider !== embed.provider || prev.model !== embed.model || prev.dims !== embed.dims) {
      await storage.resetVectors?.(embed.dims);
    }
    return c.json(embedView());
  });

  app.post('/api/embed/test', async (c) => {
    let raw: Record<string, unknown> | null = null;
    const text = await c.req.text();
    if (text.trim()) {
      let v: unknown;
      try { v = JSON.parse(text); } catch { throw invalid('The request body must be JSON.'); }
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw invalid('The request body must be a JSON object.');
      raw = v as Record<string, unknown>;
    }
    const cfg = raw && Object.keys(raw).length ? parseEmbedSettings(raw) : getSettings().embed;
    return c.json(await testEmbedder(cfg));
  });

  // ---- ingest and capture
  app.get('/api/ingest/formats', (c) => c.json({ extensions: supportedExtensions() }));

  // ---- privacy: "Claude sees everything"
  const privacyView = async () => {
    const nodes = await storage.listNodes({ limit: 1_000_000 });
    const hiddenFromAi = nodes.filter((n) => (n.hiddenEffective ?? []).includes('ai')).length;
    return { aiSeesAll: getSettings().privacy?.aiSeesAll === true, hiddenFromAi };
  };
  app.get('/api/privacy', async (c) => c.json(await privacyView()));
  app.put('/api/privacy', async (c) => {
    const b = await body(c);
    if (typeof b.aiSeesAll !== 'boolean') throw invalid('aiSeesAll must be true or false.');
    saveSettings({ privacy: { aiSeesAll: b.aiSeesAll } });
    return c.json(await privacyView());
  });

  app.post('/api/extract', async (c) => {
    let form: Record<string, unknown>;
    try { form = await c.req.parseBody(); } catch { throw invalid('Send the file as a form upload.'); }
    const f = form.file;
    if (!(f instanceof File)) throw invalid('Choose a file to read.');
    if (f.size > MAX_FILE) throw invalid(`That file is too big (${Math.round(f.size / 1_048_576)} MB). The limit is ${MAX_FILE / 1_048_576} MB.`);
    if (f.size === 0) throw invalid('That file is empty.');
    const filename = f.name?.trim() || 'file';
    const { text, reader } = await extractFile(new Uint8Array(await f.arrayBuffer()), filename);
    if (!text.trim()) throw invalid('There is no text in that file.');
    if (text.length > MAX_TEXT) throw invalid('That file holds too much text (over 3 million characters). Split it first.');
    return c.json<ExtractedFile>({ filename, text, chars: text.length, reader });
  });

  app.post('/api/extract/page', async (c) => {
    const b = await body(c);
    if (typeof b.url !== 'string' || !b.url.trim()) throw invalid('url is required.');
    const page = await readPage(b.url);
    if (page.chars > MAX_TEXT) throw invalid('That page holds too much text (over 3 million characters).');
    return c.json<ExtractedPage>(page);
  });

  app.post('/api/ingest', async (c) => {
    const b = await body(c);
    if (typeof b.text !== 'string') throw invalid('text is required.');
    const filename = typeof b.filename === 'string' && b.filename.trim() ? b.filename.trim() : null;
    const text = readSource(b.text, filename);
    if (!text.trim()) throw invalid('There is no text to read.');
    if (text.length > MAX_TEXT) throw invalid('That text is too long (over 3 million characters). Split it first.');
    const title = typeof b.title === 'string' ? b.title : null;
    return c.json(await startIngest(storage, { text, title, filename }));
  });

  app.post('/api/capture', async (c) => {
    const b = await body(c);
    const text = typeof b.text === 'string' ? readSource(b.text).trim() : '';
    if (!text) throw invalid('Type something to capture.');
    if (text.length > 2000) throw invalid('Quick capture is for one short line. Use the Inbox for longer text.');
    return c.json(await startCapture(storage, text));
  });

  // Sort the nodes filed straight under an area or group into sub-groups. Same polling as ingest.
  app.post('/api/nodes/:id/organise', async (c) => c.json(await startOrganise(storage, c.req.param('id'))));

  // ---- proposals
  app.get('/api/proposals', async (c) => {
    const status = c.req.query('status');
    const limit = Math.min(Math.max(Number(c.req.query('limit') ?? 50) || 50, 1), 500);
    const all = await storage.listDocs<Proposal>('proposals', { limit: 1000 });
    const rows = all.filter((p) => !status || p.status === status).slice(0, limit);
    return c.json(rows.map(summarise));
  });

  app.get('/api/proposals/:id', async (c) => c.json(await mustGetProposal(storage, c.req.param('id'))));

  app.post('/api/proposals/:id/answers', async (c) => {
    const b = await body(c);
    if (!b.answers || typeof b.answers !== 'object') throw invalid('answers is required.');
    return c.json(await answerQuestions(storage, c.req.param('id'), b.answers as Record<string, string>));
  });

  app.post('/api/proposals/:id/accept', async (c) => {
    const b = await body(c);
    if (!Array.isArray(b.itemIds) || b.itemIds.some((i) => typeof i !== 'string')) throw invalid('itemIds must be a list of item ids.');
    const edits = (b.edits && typeof b.edits === 'object' ? b.edits : {}) as Record<string, Op>;
    return c.json(await acceptProposal(storage, c.req.param('id'), b.itemIds as string[], edits));
  });

  app.post('/api/proposals/:id/discard', async (c) => c.json(await discardProposal(storage, c.req.param('id'))));

  // ---- ask
  app.post('/api/ask', async (c) => {
    const b = await body(c);
    return new Response(await startAsk(storage, b), { headers: SSE_HEADERS });
  });

  // ---- talk
  app.post('/api/talk', async (c) => {
    const b = await body(c);
    return new Response(await startTalk(storage, b), { headers: SSE_HEADERS });
  });
  app.get('/api/talk/starters', async (c) => c.json(await getTalkStarters(storage)));
  app.post('/api/talk/starters/refresh', async (c) => c.json(await refreshTalkStarters(storage)));

  app.get('/api/threads', async (c) => {
    const mode = c.req.query('mode');
    if (mode !== undefined && mode !== 'ask' && mode !== 'talk') throw invalid('mode must be ask or talk.');
    return c.json(await listThreads(storage, mode));
  });
  app.get('/api/threads/:id', async (c) => c.json(await getThread(storage, c.req.param('id'))));
  app.delete('/api/threads/:id', async (c) => {
    await deleteThread(storage, c.req.param('id'));
    return c.json({ ok: true as const });
  });

  // ---- digest
  app.post('/api/digest/summary', async (c) => {
    let b: Record<string, unknown> = {};
    try { const v = await c.req.json(); if (v && typeof v === 'object') b = v as Record<string, unknown>; } catch { /* an empty body means the default range */ }
    return c.json(await digestWithSummary(storage, b.from, b.to));
  });

  // ---- chat memory
  app.get('/api/memory', (c) => c.json(listMemory()));
  app.post('/api/memory', async (c) => {
    const b = await body(c);
    if (typeof b.text !== 'string') throw invalid('text is required.');
    try {
      return c.json(addMemory(b.text));
    } catch (e) {
      throw invalid((e as Error).message);
    }
  });
  app.delete('/api/memory/:id', (c) => {
    if (!removeMemory(c.req.param('id'))) throw notFound('No such memory note.');
    return c.json({ ok: true as const });
  });

  return app;
}
