import '../ai/testing/env.ts';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { beforeEach, test } from 'node:test';
import { Hono } from 'hono';
import type { ApiError, AskEvent, Digest, Proposal, ProposalSummary } from '../../shared/types.ts';
import { getSettings, paths, saveSettings } from '../config.ts';
import { waitForJob } from '../ai/ingest.ts';
import { brain, sampleProposal, SAMPLE_TEXT, setLimits } from '../ai/testing/brain.ts';
import { FakeStorage } from '../ai/testing/fake-storage.ts';
import { clearProviders, scripted, useMock } from '../ai/testing/mock-model.ts';
import { aiRoutes, whenReady } from './ai.ts';

const SECRET = 'sk-test-SECRET-0123456789abcdef';

let storage: FakeStorage;
let app: Hono;

// The same error handling main.ts installs.
function build(s: FakeStorage): Hono {
  const a = new Hono();
  a.route('/', aiRoutes({ storage: s }));
  a.onError((err, c) => {
    const coded = err as Error & { code?: string; status?: number };
    if (typeof coded.code === 'string' && typeof coded.status === 'number') {
      return c.json<ApiError>({ error: coded.message, code: coded.code }, coded.status as 400);
    }
    return c.json<ApiError>({ error: err.message || 'Something went wrong.', code: 'internal' }, 500);
  });
  return a;
}

beforeEach(() => {
  storage = new FakeStorage();
  app = build(storage);
  setLimits({ maxSteps: 24, maxOutputTokens: 16000, chunkChars: 24000, secondLooks: 0 });
  clearProviders();
  saveSettings({ memory: [] });
});

const post = (path: string, body?: unknown) =>
  app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
const put = (path: string, body: unknown) =>
  app.request(path, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

async function poll(id: string): Promise<Proposal> {
  await waitForJob(id);
  const res = await app.request(`/api/proposals/${id}`);
  assert.equal(res.status, 200);
  return (await res.json()) as Proposal;
}

test('tests never touch the real data, settings or .env', () => {
  assert.match(paths.data, /sidera-ai-test-/);
  assert.match(paths.settings, /sidera-ai-test-/);
  assert.match(paths.env, /sidera-ai-test-/);
});

test('memory: add, list newest first, dedupe, delete, and plain errors', async () => {
  const list = async () => (await (await app.request('/api/memory')).json()) as { id: string; text: string }[];
  assert.deepEqual(await list(), []);
  const a = await post('/api/memory', { text: '  Do not ask   about work. ' });
  assert.equal(a.status, 200);
  const note = (await a.json()) as { id: string; text: string };
  assert.equal(note.text, 'Do not ask about work.');
  assert.match(note.id, /^mem_/);
  const again = await post('/api/memory', { text: 'do not ask about work.' });
  assert.equal(((await again.json()) as { id: string }).id, note.id, 'the same line is not saved twice');
  await post('/api/memory', { text: 'Keep replies short.' });
  assert.deepEqual((await list()).map((m) => m.text), ['Keep replies short.', 'Do not ask about work.']);
  assert.equal((await post('/api/memory', { text: '   ' })).status, 400);
  assert.equal((await post('/api/memory', { text: 'x'.repeat(281) })).status, 400);
  assert.equal((await post('/api/memory', { text: 42 })).status, 400);
  const del = await app.request(`/api/memory/${note.id}`, { method: 'DELETE' });
  assert.equal(del.status, 200);
  assert.deepEqual((await list()).map((m) => m.text), ['Keep replies short.']);
  assert.equal((await app.request('/api/memory/mem_nope', { method: 'DELETE' })).status, 404);
});

test('settings: PUT validates, saves, and GET shows hasKey but never a key', async () => {
  const bad = await put('/api/ai/settings', { profiles: [{ name: 'x', provider: 'nope', api: 'messages', model: 'm' }], use: {} });
  assert.equal(bad.status, 400);
  assert.equal(((await bad.json()) as ApiError).code, 'invalid');
  const dup = await put('/api/ai/settings', { profiles: [
    { name: 'a', provider: 'anthropic', api: 'messages', model: 'm' }, { name: 'a', provider: 'anthropic', api: 'messages', model: 'm' }], use: {} });
  assert.equal(dup.status, 400);
  const badUse = await put('/api/ai/settings', { profiles: [], use: { ingest: 'ghost' } });
  assert.equal(badUse.status, 400);
  const badApi = await put('/api/ai/settings', { profiles: [{ name: 'a', provider: 'anthropic', api: 'rest', model: 'm' }], use: {} });
  assert.equal(badApi.status, 400);

  const settings = {
    profiles: [
      { name: 'claude', provider: 'anthropic', api: 'messages', model: 'claude-sonnet-5-5', keyEnv: 'ANTHROPIC_API_KEY' },
      { name: 'local', provider: 'openai-compatible', api: 'chat-completions', model: 'llama', baseURL: 'http://localhost:11434/v1' },
    ],
    use: { ingest: 'claude', ask: 'claude', capture: 'local', digest: '' },
    limits: { maxSteps: 10 },
  };
  const ok = await put('/api/ai/settings', settings);
  assert.equal(ok.status, 200);
  const view = await ok.json() as any;
  assert.equal(view.limits.maxSteps, 10);
  assert.equal(view.limits.chunkChars, 24000, 'missing limits keep their old value');
  assert.deepEqual(view.profiles.map((p: any) => [p.name, p.hasKey, p.lastTest]), [['claude', false, null], ['local', false, null]]);
  assert.equal(getSettings().ai.use.capture, 'local');

  const key = await put('/api/ai/keys', { keyEnv: 'ANTHROPIC_API_KEY', value: SECRET });
  assert.equal(key.status, 200);
  assert.ok(!JSON.stringify(await key.json()).includes(SECRET));
  const after = await app.request('/api/ai/settings');
  const afterText = await after.text();
  assert.ok(!afterText.includes(SECRET), 'no route returns a key');
  assert.equal((JSON.parse(afterText).profiles[0]).hasKey, true);
  assert.ok(readFileSync(paths.env, 'utf8').includes(SECRET), 'the key is in the temp .env');

  const removed = await put('/api/ai/keys', { keyEnv: 'ANTHROPIC_API_KEY', value: '' });
  assert.equal(removed.status, 200);
  assert.equal(((await (await app.request('/api/ai/settings')).json()) as any).profiles[0].hasKey, false);
});

test('keys: odd names are refused, so a request cannot overwrite PATH', async () => {
  const res = await put('/api/ai/keys', { keyEnv: 'PATH', value: 'x' });
  assert.equal(res.status, 400);
  const lower = await put('/api/ai/keys', { keyEnv: 'my_key', value: 'x' });
  assert.equal(lower.status, 400);
  assert.notEqual(process.env.PATH, 'x');
});

test('presets: the starting points for the add-profile form', async () => {
  const res = await app.request('/api/ai/presets');
  const presets = await res.json() as any[];
  assert.deepEqual(presets.map((p) => p.name), ['claude', 'openai-responses', 'openai-chat', 'openrouter', 'ollama', 'lm-studio']);
  assert.ok(!JSON.stringify(presets).includes('sk-'));
});

test('profile test: unknown profile is 404; a working one is ok and remembered as lastTest; a failing one explains in plain words', async () => {
  const good = scripted((c) => (c.tools.includes('ping') ? { calls: [{ name: 'ping', input: { word: 'ok' } }] } : { text: 'x' }));
  const bad = scripted(() => { throw Object.assign(new Error(`bad key ${SECRET}`), { statusCode: 401 }); });
  useMock({ good: good.model, bad: bad.model });
  assert.equal((await post('/api/ai/profiles/ghost/test')).status, 404);
  const ok = await post('/api/ai/profiles/good/test');
  assert.deepEqual(Object.keys(await ok.json() as object).sort(), ['message', 'ok']);
  const fail = await post('/api/ai/profiles/bad/test');
  const failBody = await fail.json() as { ok: boolean; message: string };
  assert.equal(failBody.ok, false);
  assert.match(failBody.message, /rejected the API key/);
  assert.ok(!failBody.message.includes(SECRET));
  const view = await (await app.request('/api/ai/settings')).json() as any;
  const byName = Object.fromEntries(view.profiles.map((p: any) => [p.name, p.lastTest]));
  assert.equal(byName.good.ok, true);
  assert.equal(byName.bad.ok, false);
  assert.match(byName.good.at, /^\d{4}-/);
});

test('ingest route: validation and no_provider errors use the ApiError shape', async () => {
  const none = await post('/api/ingest', { text: 'hello' });
  assert.equal(none.status, 409);
  assert.equal(((await none.json()) as ApiError).code, 'no_provider');

  useMock({ m: scripted(brain({ propose: () => ({}) })).model });
  assert.equal((await post('/api/ingest', {})).status, 400);
  assert.equal((await post('/api/ingest', { text: '   \n ' })).status, 400);
  const pdf = await post('/api/ingest', { text: 'x', filename: 'notes.xlsx' });
  assert.equal(pdf.status, 400);
  const pdfBody = await pdf.json() as ApiError;
  assert.equal(pdfBody.code, 'invalid');
  assert.match(pdfBody.error, /\.txt/);
  assert.equal((await app.request('/api/ingest', { method: 'POST', body: 'not json' })).status, 400);
  assert.equal(storage.sources.size, 0, 'rejected requests store nothing');
});

test('ingest over HTTP: start, poll, questions, answers, accept, accept again, then the same text again', async () => {
  const m = scripted(brain({ questions: ['Is Sam you?'], propose: () => sampleProposal() }));
  useMock({ m: m.model });
  const res = await post('/api/ingest', { text: SAMPLE_TEXT.replace(/\n/g, '\r\n'), title: 'Coaching call', filename: 'call.md' });
  assert.equal(res.status, 200);
  const started = await res.json() as { proposalId: string; sourceId: string; duplicate: boolean };
  assert.equal(started.duplicate, false);
  assert.equal((await storage.getSource(started.sourceId))!.text, SAMPLE_TEXT, 'line endings normalised by the reader');

  let p = await poll(started.proposalId);
  assert.equal(p.status, 'questions');
  const listed = await (await app.request('/api/proposals?status=questions')).json() as ProposalSummary[];
  assert.deepEqual(listed.map((x) => [x.id, x.questionCount, x.itemCount]), [[started.proposalId, 1, 0]]);
  assert.ok(!('items' in listed[0]) && !('questions' in listed[0]));
  assert.deepEqual(await (await app.request('/api/proposals?status=ready')).json(), []);

  const ans = await post(`/api/proposals/${started.proposalId}/answers`, { answers: { q1: 'Yes' } });
  assert.equal(ans.status, 200);
  assert.equal(((await ans.json()) as Proposal).status, 'running');
  p = await poll(started.proposalId);
  assert.equal(p.status, 'ready');
  assert.equal(p.items.length, 8);

  assert.equal((await post(`/api/proposals/${started.proposalId}/answers`, { answers: {} })).status, 409);
  assert.equal((await post(`/api/proposals/${started.proposalId}/accept`, { itemIds: 'all' })).status, 400);
  const accepted = await post(`/api/proposals/${started.proposalId}/accept`, { itemIds: p.items.map((i) => i.id) });
  assert.equal(accepted.status, 200);
  const body = await accepted.json() as { proposal: Proposal; result: { change: { id: string; actor: string; summary: string } } };
  assert.equal(body.proposal.status, 'accepted');
  assert.equal(body.proposal.changeId, body.result.change.id);
  assert.equal(body.result.change.actor, 'ai');
  assert.match(body.result.change.summary, /^Ingest: Coaching call \(3 nodes, 4 links, 1 entry\)$/);

  const again = await post(`/api/proposals/${started.proposalId}/accept`, { itemIds: p.items.map((i) => i.id) });
  assert.equal(again.status, 409);
  assert.equal(((await again.json()) as ApiError).code, 'conflict');

  // the same text a second time (the AI is scripted to propose the same things again)
  const second = await (await post('/api/ingest', { text: SAMPLE_TEXT, title: 'Coaching call', filename: 'call.md' })).json() as any;
  assert.equal(second.duplicate, true);
  // The text was accepted before, so the questions are not asked again: the earlier answers are reused.
  const p2 = await poll(second.proposalId);
  assert.equal(p2.status, 'ready');
  assert.equal(p2.questions.length, 1);
  assert.equal(p2.questions[0].answer, 'Yes');
  assert.equal(p2.items.length, 0);

  assert.equal((await app.request('/api/proposals/p_nothere1')).status, 404);
});

test('discard over HTTP', async () => {
  useMock({ m: scripted(brain({ propose: () => sampleProposal() })).model });
  const started = await (await post('/api/ingest', { text: SAMPLE_TEXT })).json() as any;
  await poll(started.proposalId);
  const res = await post(`/api/proposals/${started.proposalId}/discard`);
  assert.equal(((await res.json()) as Proposal).status, 'discarded');
  assert.equal((await post(`/api/proposals/${started.proposalId}/accept`, { itemIds: ['i1'] })).status, 409);
});

test('capture over HTTP', async () => {
  const running = storage.addNode({ title: 'Running', kind: 'habit' });
  const m = scripted((call) => (call.prompt.includes('"tool-result"')
    ? { calls: [{ name: 'propose_changes', input: { entries: [{ node: running.id, date: '2026-11-25', text: 'Ran 5k, felt slow', value: 5, unit: 'km' }] } }] }
    : { calls: [{ name: 'search', input: { query: 'ran' } }] }));
  useMock({ m: m.model });
  assert.equal((await post('/api/capture', { text: '  ' })).status, 400);
  assert.equal((await post('/api/capture', { text: 'x'.repeat(3000) })).status, 400);
  const res = await post('/api/capture', { text: 'ran 5k, felt slow' });
  const started = await res.json() as { proposalId: string; sourceId: string };
  assert.deepEqual(Object.keys(started).sort(), ['proposalId', 'sourceId']);
  const p = await poll(started.proposalId);
  assert.equal(p.kind, 'capture');
  assert.equal(p.items.length, 1);
});

test('ask over HTTP: a text/event-stream of AskEvents, then thread routes', async () => {
  storage.addNode({ id: 'n_ceo00001', title: 'The CEO', kind: 'person' });
  const m = scripted((call) => (call.prompt.includes('"tool-result"')
    ? { text: 'The CEO decides on taste [[n_ceo00001]].' }
    : { calls: [{ name: 'search', input: { query: 'CEO' } }] }));
  useMock({ m: m.model });
  assert.equal((await post('/api/ask', { question: '' })).status, 400);
  const res = await post('/api/ask', { question: 'Who is the CEO?' });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type')!, /^text\/event-stream/);
  const raw = await res.text();
  const frames = raw.split('\n\n').filter(Boolean);
  assert.ok(frames.every((f) => f.startsWith('data: ')));
  const events = frames.map((f) => JSON.parse(f.slice(6)) as AskEvent);
  assert.deepEqual(events.map((e) => e.type).filter((t, i, a) => a.indexOf(t) === i), ['thread', 'tool', 'text', 'done']);
  const threadId = (events[0] as any).threadId as string;

  const threads = await (await app.request('/api/threads')).json() as any[];
  assert.deepEqual(threads.map((t) => t.id), [threadId]);
  assert.equal('messages' in threads[0], false);
  const thread = await (await app.request(`/api/threads/${threadId}`)).json() as any;
  assert.equal(thread.messages.length, 2);
  assert.deepEqual(thread.messages[1].citations.map((c: any) => c.id), ['n_ceo00001']);
  assert.equal((await app.request('/api/threads/t_nothere1')).status, 404);
  const del = await app.request(`/api/threads/${threadId}`, { method: 'DELETE' });
  assert.deepEqual(await del.json(), { ok: true });
  assert.equal((await app.request(`/api/threads/${threadId}`)).status, 404);
});

test('ask with no provider is a normal 409 error, not a stream', async () => {
  const res = await post('/api/ask', { question: 'hi' });
  assert.equal(res.status, 409);
  assert.equal(((await res.json()) as ApiError).code, 'no_provider');
});

test('digest summary: summary is null without a digest provider, and written text with one', async () => {
  // Dates relative to today: the digest's default window is the last seven days.
  const ymd = (back: number) => new Date(Date.now() - back * 86_400_000).toLocaleDateString('en-CA');
  storage.addEntry(storage.addNode({ title: 'Running' }).id, ymd(1), 'Ran 5k', 5, 'km');
  const none = await post('/api/digest/summary', {});
  assert.equal(none.status, 200);
  const d0 = await none.json() as Digest;
  assert.equal(d0.summary, null);
  assert.equal(d0.to, new Date().toLocaleDateString('en-CA'));
  assert.equal(d0.entries.length, 1);

  const m = scripted(() => ({ text: ' You logged one run. Health had no other activity. ' }));
  useMock({ m: m.model });
  const res = await post('/api/digest/summary', { from: ymd(6), to: ymd(0) });
  const d = await res.json() as Digest;
  assert.equal(d.summary, 'You logged one run. Health had no other activity.');
  assert.equal(d.from, ymd(6));
  assert.deepEqual(m.calls[0].tools, []);
  assert.match(m.calls[0].prompt, /Ran 5k/);

  assert.equal((await post('/api/digest/summary', { from: 'last week' })).status, 400);
  assert.equal((await post('/api/digest/summary', { from: ymd(0), to: ymd(30) })).status, 400);
  const empty = await app.request('/api/digest/summary', { method: 'POST' });
  assert.equal(empty.status, 200);
});

test('digest summary: a provider failure is a 502 provider_error in plain words', async () => {
  useMock({ m: scripted(() => { throw Object.assign(new Error('nope'), { statusCode: 401 }); }).model });
  const res = await post('/api/digest/summary', {});
  assert.equal(res.status, 502);
  const body = await res.json() as ApiError;
  assert.equal(body.code, 'provider_error');
  assert.match(body.error, /API key/);
});

test('start-up: a proposal left "running" by a stopped server is marked failed when the routes are created', async () => {
  const base = { kind: 'ingest', sourceId: null, sourceTitle: 'old', progress: { step: 'Reading', done: 1, total: 3 }, questions: [], items: [], error: null, profile: 'x', usage: null, changeId: null, createdAt: 'a', updatedAt: 'b' };
  await storage.putDoc('proposals', 'p_old00001', { ...base, id: 'p_old00001', status: 'running' });
  await storage.putDoc('proposals', 'p_old00002', { ...base, id: 'p_old00002', status: 'ready' });
  const fresh = aiRoutes({ storage });
  assert.equal(await whenReady(fresh), 1);
  const p = await (await fresh.request('/api/proposals/p_old00001')).json() as Proposal;
  assert.equal(p.status, 'failed');
  assert.match(p.error!, /server stopped/);
  assert.equal(p.progress, null);
  assert.equal(((await (await fresh.request('/api/proposals/p_old00002')).json()) as Proposal).status, 'ready');
});

test('no secret from any route ends up in settings.json', () => {
  assert.ok(existsSync(paths.settings));
  assert.ok(!readFileSync(paths.settings, 'utf8').includes(SECRET));
});

test('extract over HTTP: a file upload comes back as text; bad uploads are refused in plain words', async () => {
  const upload = (name: string, bytes: string) => {
    const form = new FormData();
    form.append('file', new File([bytes], name));
    return app.request('/api/extract', { method: 'POST', body: form });
  };
  const formats = (await (await app.request('/api/ingest/formats')).json()) as { extensions: string[] };
  for (const ext of ['.pdf', '.docx', '.md', '.csv', '.tsv', '.json', '.jsonl', '.eml']) {
    assert.ok(formats.extensions.includes(ext), ext);
  }

  const ok = await upload('trip.html', '<h1>Trip</h1><p>Left at nine.</p>');
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { filename: 'trip.html', text: '# Trip\n\nLeft at nine.', chars: 21, reader: 'Web page' });

  const csvRes = await upload('habits.csv', 'Day,Km\nSat,14\n');
  assert.equal(csvRes.status, 200);
  assert.deepEqual(await csvRes.json(), { filename: 'habits.csv', text: '| Day | Km |\n| --- | --- |\n| Sat | 14 |', chars: 39, reader: 'CSV table' });

  const emlRes = await upload('note.eml', 'From: sam@example.com\r\nSubject: Ping\r\n\r\nMeet at 5pm.');
  assert.equal(emlRes.status, 200);
  assert.equal(((await emlRes.json()) as { reader: string }).reader, 'Email');

  const bad = async (res: Response | Promise<Response>, match: RegExp) => {
    const r = await res;
    const j = (await r.json()) as { error: string; code: string };
    assert.equal(r.status, 400, j.error);
    assert.equal(j.code, 'invalid');
    assert.match(j.error, match);
  };
  await bad(upload('sheet.xlsx', 'PK'), /cannot read ".xlsx" files/);
  await bad(upload('empty.txt', ''), /empty/);
  await bad(upload('fake.pdf', 'not a pdf'), /could not open this PDF/);
  await bad(upload('broken.json', '{oops'), /not valid JSON/);
  await bad(upload('broken.eml', 'not an email'), /saved \.eml email/);
  await bad(app.request('/api/extract', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }), /Choose a file|form upload/);
  const page = (b: unknown) => app.request('/api/extract/page', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
  await bad(page({}), /url is required/);
  await bad(page({ url: 'not a link' }), /not a web address/);
  await bad(page({ url: 'http://localhost:4680/api/overview' }), /private network/);
  assert.equal(storage.count().nodes, 0, 'extracting stores nothing');
});

test('privacy: "Claude sees everything" lifts the marks for the AI and puts them back when turned off', async () => {
  const { canSee } = await import('../privacy.ts');
  const hidden = storage.addNode({ title: 'Dr Rao', kind: 'person', notes: 'therapist', hiddenFrom: ['ai'] });
  const node = (await storage.getNode(hidden.id))!.node;
  const put = (v: unknown) => app.request('/api/privacy', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ aiSeesAll: v }) });
  const first = (await (await app.request('/api/privacy')).json()) as { aiSeesAll: boolean; hiddenFromAi: number };
  assert.deepEqual(first, { aiSeesAll: false, hiddenFromAi: 1 });
  assert.equal(canSee('ai', node), false);
  assert.equal((await put('yes')).status, 400);
  const on = (await (await put(true)).json()) as { aiSeesAll: boolean };
  assert.equal(on.aiSeesAll, true);
  assert.equal(canSee('ai', node), true, 'the AI may read everything');
  assert.equal(canSee('share', node), true, 'share was never marked');
  assert.deepEqual(node.hiddenFrom, ['ai'], 'the mark itself is kept');
  await put(false);
  assert.equal(canSee('ai', node), false, 'turning it off restores the mark');
});

test('embed settings: GET, PUT validation, key storage, and test endpoint', async () => {
  const { resetSettingsCache } = await import('../config.ts');
  const prevEmbed = process.env.SIDERA_EMBED;
  delete process.env.SIDERA_EMBED;
  resetSettingsCache();
  try {
    const initial = await (await app.request('/api/embed/settings')).json() as any;
    assert.ok(initial.providers.some((p: any) => p.name === 'openai-compatible'));
    assert.ok(initial.presets.some((p: any) => p.name === 'ollama'));

    assert.equal((await put('/api/embed/settings', { provider: 'nope', model: 'm', dims: 4 })).status, 400);
    assert.equal((await put('/api/embed/settings', { provider: 'openai-compatible', model: 'm', dims: 4 })).status, 400);
    assert.equal((await put('/api/embed/settings', { provider: 'openai-compatible', model: '', dims: 4, baseURL: 'http://localhost:11434/v1' })).status, 400);
    assert.equal((await put('/api/embed/settings', { provider: 'openai-compatible', model: 'm', dims: 0, baseURL: 'http://localhost:11434/v1' })).status, 400);
    assert.equal((await put('/api/embed/settings', { provider: 'openai-compatible', model: 'm', dims: 4, baseURL: 'ftp://bad' })).status, 400);

    const saved = await put('/api/embed/settings', {
      provider: 'openai-compatible',
      model: 'text-embedding-3-small',
      dims: 384,
      baseURL: 'https://api.openai.com/v1',
      keyEnv: 'EMBED_CUSTOM_AUTH',
      options: { dimensions: 384 },
    });
    assert.equal(saved.status, 200);
    const savedBody = await saved.json() as any;
    assert.equal(savedBody.provider, 'openai-compatible');
    assert.equal(savedBody.hasKey, false);

    // A key name used by embed settings is accepted by /api/ai/keys even without _KEY suffix
    const k = await put('/api/ai/keys', { keyEnv: 'EMBED_CUSTOM_AUTH', value: SECRET });
    assert.equal(k.status, 200);
    const after = await (await app.request('/api/embed/settings')).text();
    assert.ok(!after.includes(SECRET));
    assert.equal(JSON.parse(after).hasKey, true);

    const tested = await post('/api/embed/test', { provider: 'hash', model: '', dims: 8 });
    assert.equal(tested.status, 200);
    assert.equal(((await tested.json()) as { ok: boolean }).ok, true);

    await put('/api/ai/keys', { keyEnv: 'EMBED_CUSTOM_AUTH', value: '' });
  } finally {
    if (prevEmbed === undefined) delete process.env.SIDERA_EMBED;
    else process.env.SIDERA_EMBED = prevEmbed;
    resetSettingsCache();
  }
});
