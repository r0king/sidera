import './testing/env.ts';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { Hono } from 'hono';
import type { ApiError, AskEvent, ChatThread, CheckinRun, Proposal, Source } from '../../shared/types.ts';
import { aiRoutes } from '../api/ai.ts';
import { defaultSchedule, getSettings, saveSettings } from '../config.ts';
import { startTalk, wordsSinceLastProposal } from './talk.ts';
import { AiError } from './errors.ts';
import { setLimits } from './testing/brain.ts';
import { FakeStorage } from './testing/fake-storage.ts';
import { clearProviders, scripted, useMock } from './testing/mock-model.ts';
import type { Handler } from './testing/mock-model.ts';
import { today } from './text.ts';

let storage: FakeStorage;
beforeEach(() => {
  storage = new FakeStorage();
  setLimits({ maxSteps: 24, maxOutputTokens: 16000, chunkChars: 24000 });
  saveSettings({ memory: [] });
  setTalk({ autoApply: false, about: '' });
  storage.addNode({ id: 'n_slides01', title: 'Slides for Friday', kind: 'task', notes: 'The deck for the Friday review.', status: 'active' });
  storage.addNode({ id: 'n_run00001', title: 'Running', kind: 'habit', notes: 'Run three times a week.' });
  storage.addEntry('n_run00001', today(), 'Easy 3 km.');
});

function setTalk(talk: { autoApply: boolean; about: string }) {
  saveSettings({ schedule: { ...defaultSchedule, talk } });
}

async function readEvents(stream: ReadableStream<Uint8Array>): Promise<AskEvent[]> {
  const text = await new Response(stream).text();
  return text.split('\n\n').filter((b) => b.trim()).map((b) => {
    assert.ok(b.startsWith('data: '), `bad frame: ${b}`);
    return JSON.parse(b.slice(6)) as AskEvent;
  });
}

const toolResults = (prompt: string) => (prompt.match(/"type":"tool-result"/g) ?? []).length;
const SAID = 'I finished the slides for Friday and ran 4 km this morning';

const proposal = () => ({
  edits: [{ id: 'n_slides01', status: 'done' as const, quote: 'finished the slides for Friday', reason: 'They said it is done.' }],
  entries: [{ node: 'n_run00001', date: today(), text: 'Ran 4 km in the morning.', value: 4, unit: 'km', quote: 'ran 4 km this morning' }],
});

/** Searches, proposes, then answers; and proposes a second time to prove only one is taken per turn. */
const proposingBrain: Handler = (call) => {
  switch (toolResults(call.prompt)) {
    case 0: return { calls: [{ name: 'search', input: { query: 'slides' } }] };
    case 1: return { calls: [{ name: 'propose_changes', input: proposal() }, { name: 'propose_changes', input: proposal() }] };
    default: return { text: 'Nice work on the slides [[n_slides01]]. What was the run like?' };
  }
};

test('no provider: a talk fails before streaming', async () => {
  clearProviders();
  await assert.rejects(startTalk(storage, { message: 'hi' }), (e: AiError) => e.code === 'no_provider' && e.status === 409);
});

test('bad input: too long, wrong type, unknown thread, silent continue', async () => {
  useMock({ m: scripted(() => ({ text: 'ok' })).model });
  await assert.rejects(startTalk(storage, { message: 'x'.repeat(8001) }), (e: AiError) => e.code === 'invalid');
  await assert.rejects(startTalk(storage, { message: 42 }), (e: AiError) => e.code === 'invalid');
  await assert.rejects(startTalk(storage, { message: 'hi', threadId: 't_nothere1' }), (e: AiError) => e.code === 'not_found');
  const first = await readEvents(await startTalk(storage, { message: 'hello there' }));
  const threadId = (first[0] as any).threadId as string;
  await assert.rejects(startTalk(storage, { threadId }), (e: AiError) => e.code === 'invalid');
  await startTalk(storage, { message: 'x'.repeat(8000) }).then((s) => readEvents(s));
});

test('the AI opens: thread event has no user message, nothing is stored as one, and the briefing reaches the model', async () => {
  const m = scripted(() => ({ text: 'Good morning. What is on today?' }));
  useMock({ m: m.model });
  setTalk({ autoApply: false, about: 'Keep it light, I get anxious about deadlines.' });
  const events = await readEvents(await startTalk(storage, {}));
  const thread = events[0] as Extract<AskEvent, { type: 'thread' }>;
  assert.equal(thread.type, 'thread');
  assert.equal(thread.userMessage, null);
  const done = events.at(-1) as Extract<AskEvent, { type: 'done' }>;
  assert.equal(done.type, 'done');
  const saved = await storage.getDoc<ChatThread>('threads', thread.threadId);
  assert.equal(saved!.mode, 'talk');
  assert.equal(saved!.runId, null);
  assert.deepEqual(saved!.messages.map((x) => x.role), ['assistant']);
  assert.match(saved!.title, /^Talk, \d{4}-\d{2}-\d{2}$/);

  const call = m.calls[0];
  assert.match(call.system, /Slides for Friday \(n_slides01\)/, 'open things with ids');
  assert.match(call.system, /Easy 3 km/, 'latest log entries');
  assert.match(call.system, /Last 7 days/);
  assert.match(call.system, /Areas with no activity/);
  assert.match(call.system, /Keep it light, I get anxious about deadlines\./, 'standing guidance');
  assert.match(call.system, /ONE question at a time/);
  assert.ok(call.system.length > 0);
  assert.match(call.prompt, /Open the conversation now/, 'the opening instruction is a model message');
  assert.deepEqual([...call.tools].sort(), ['find_path', 'get_node', 'graph_query', 'neighbours', 'propose_changes', 'remember', 'search', 'timeline']);
  const briefing = call.system.slice(call.system.indexOf('Briefing (what the graph holds'));
  assert.ok(briefing.length < 4100, `briefing is ${briefing.length} characters`);
});

test('memory: notes reach the system prompt, and the remember tool saves a new one', async () => {
  saveSettings({ memory: [{ id: 'mem_test01', text: 'Do not ask about work on weekends.', createdAt: new Date().toISOString() }] });
  const m = scripted((call) => (toolResults(call.prompt) === 0
    ? { calls: [{ name: 'remember', input: { text: 'Keep replies short.' } }] }
    : { text: 'Got it.' }));
  useMock({ m: m.model });
  await readEvents(await startTalk(storage, { message: 'Keep replies short, and never ask about work on weekends.' }));
  assert.match(m.calls[0].system, /Things to keep in mind in every talk/);
  assert.match(m.calls[0].system, /Do not ask about work on weekends\./);
  assert.ok(m.calls[0].tools.includes('remember'), 'the remember tool is offered');
  assert.doesNotMatch(m.calls[0].system, /Keep replies short\./, 'a note saved during this turn applies from the next one');
  assert.ok(getSettings().memory.some((n) => n.text === 'Keep replies short.'), 'the remember tool saved the note');
});

test('a turn that proposes: a talk proposal, the person\'s words stored as a talk source, quotes kept, one per turn', async () => {  const m = scripted(proposingBrain);
  useMock({ m: m.model });
  const events = await readEvents(await startTalk(storage, { message: SAID }));
  const thread = events[0] as Extract<AskEvent, { type: 'thread' }>;
  assert.equal(thread.userMessage!.text, SAID);
  const prop = events.find((e) => e.type === 'proposal') as Extract<AskEvent, { type: 'proposal' }>;
  assert.ok(prop);
  assert.equal(events.filter((e) => e.type === 'proposal').length, 1);
  assert.equal(events.filter((e) => e.type === 'applied').length, 0);
  assert.equal(storage.applied.length, 0, 'nothing written without accepting');

  const p = (await storage.getDoc<Proposal>('proposals', prop.proposalId))!;
  assert.equal(p.kind, 'talk');
  assert.equal(p.status, 'ready');
  assert.ok(p.sourceId);
  const src = (await storage.getSource(p.sourceId!)) as Source;
  assert.equal(src.kind, 'talk');
  assert.equal(src.text, SAID);
  assert.match(src.title, /^Talk: /);
  assert.deepEqual(p.items.map((i) => i.quote).sort(), ['finished the slides for Friday', 'ran 4 km this morning']);

  const done = events.at(-1) as Extract<AskEvent, { type: 'done' }>;
  assert.deepEqual(done.message.proposalIds, [p.id]);
  assert.deepEqual(done.message.citations.map((c) => c.id), ['n_slides01']);
  // the model was told the second call did not count
  assert.match(m.calls.at(-1)!.prompt, /already saved changes in this reply/);
});

test('a quote that is not in the person\'s words is removed', async () => {
  useMock({ m: scripted((call) => (toolResults(call.prompt) === 0
    ? { calls: [{ name: 'propose_changes', input: { entries: [{ node: 'n_run00001', date: today(), text: 'Ran.', quote: 'a sentence nobody said' }] } }] }
    : { text: 'ok' })).model });
  const events = await readEvents(await startTalk(storage, { message: SAID }));
  const prop = events.find((e) => e.type === 'proposal') as Extract<AskEvent, { type: 'proposal' }>;
  const p = (await storage.getDoc<Proposal>('proposals', prop.proposalId))!;
  assert.equal(p.items[0].quote, null);
});

test('the next proposal only stores what was said since the last one', async () => {
  const m = scripted((call) => {
    const n = toolResults(call.prompt);
    if (call.prompt.includes('Then I walked the dog')) {
      return n === 0 ? { calls: [{ name: 'propose_changes', input: { entries: [{ node: 'n_run00001', date: today(), text: 'Walked the dog.', quote: 'walked the dog' }] } }] } : { text: 'Lovely.' };
    }
    return proposingBrain(call);
  });
  useMock({ m: m.model });
  const first = await readEvents(await startTalk(storage, { message: SAID }));
  const threadId = (first[0] as any).threadId as string;
  const second = await readEvents(await startTalk(storage, { message: 'Then I walked the dog', threadId }));
  const prop = second.find((e) => e.type === 'proposal') as Extract<AskEvent, { type: 'proposal' }>;
  const p = (await storage.getDoc<Proposal>('proposals', prop.proposalId))!;
  assert.equal((await storage.getSource(p.sourceId!))!.text, 'Then I walked the dog');
  const t = (await storage.getDoc<ChatThread>('threads', threadId))!;
  assert.equal(t.messages.length, 4);
  assert.equal(wordsSinceLastProposal(t.messages), '');
  assert.equal(wordsSinceLastProposal(t.messages.slice(0, 1)), SAID);
});

test('auto-apply: written at once as one undoable change by the AI, applied event, message.applied set', async () => {
  setTalk({ autoApply: true, about: '' });
  const m = scripted(proposingBrain);
  useMock({ m: m.model });
  const events = await readEvents(await startTalk(storage, { message: SAID }));
  assert.equal(events.filter((e) => e.type === 'proposal').length, 0);
  const ap = events.find((e) => e.type === 'applied') as Extract<AskEvent, { type: 'applied' }>;
  assert.ok(ap);
  assert.match(ap.applied.summary, /^Added 1 log entry and changed 1 node$/);
  assert.equal(storage.applied.length, 1);
  assert.equal(storage.applied[0].actor, 'ai');
  assert.equal(storage.state.nodes.get('n_slides01')!.status, 'done');
  assert.equal(storage.state.entries.filter((e) => e.text === 'Ran 4 km in the morning.').length, 1);
  const p = (await storage.getDoc<Proposal>('proposals', ap.applied.proposalId))!;
  assert.equal(p.status, 'accepted');
  assert.equal(p.changeId, ap.applied.changeId);
  const done = events.at(-1) as Extract<AskEvent, { type: 'done' }>;
  assert.deepEqual(done.message.applied, [ap.applied]);
  assert.match(m.calls[0].system, /written to the graph at once/);

  // one undo puts it all back
  await storage.undo(ap.applied.changeId);
  assert.equal(storage.state.nodes.get('n_slides01')!.status, 'active');
  assert.equal(storage.state.entries.filter((e) => e.text === 'Ran 4 km in the morning.').length, 0);
});

test('auto-apply that fails falls back to a ready proposal', async () => {
  setTalk({ autoApply: true, about: '' });
  useMock({ m: scripted(proposingBrain).model });
  const real = storage.applyChange.bind(storage);
  storage.applyChange = async () => { throw new Error('disk full'); };
  const quiet = console.error;
  console.error = () => {};
  try {
    const events = await readEvents(await startTalk(storage, { message: SAID }));
    assert.equal(events.filter((e) => e.type === 'applied').length, 0);
    const prop = events.find((e) => e.type === 'proposal') as Extract<AskEvent, { type: 'proposal' }>;
    assert.ok(prop);
    assert.equal((await storage.getDoc<Proposal>('proposals', prop.proposalId))!.status, 'ready');
    const done = events.at(-1) as Extract<AskEvent, { type: 'done' }>;
    assert.equal(done.message.applied, undefined);
  } finally {
    console.error = quiet;
    storage.applyChange = real;
  }
});

test('history sent to the model is the last 20 messages', async () => {
  const m = scripted(() => ({ text: 'ok' }));
  useMock({ m: m.model });
  const events = await readEvents(await startTalk(storage, { message: 'message number 0' }));
  const threadId = (events[0] as any).threadId as string;
  const t = (await storage.getDoc<ChatThread>('threads', threadId))!;
  for (let i = 1; i <= 15; i++) {
    t.messages.push({ ...t.messages[0], id: `m_u${i}`, role: 'user', text: `earlier user ${i}` }, { ...t.messages[1], id: `m_a${i}`, role: 'assistant', text: `earlier reply ${i}` });
  }
  await storage.putDoc('threads', threadId, t);
  await readEvents(await startTalk(storage, { message: 'the newest one', threadId }));
  const prompt = m.calls.at(-1)!.prompt;
  assert.match(prompt, /the newest one/);
  assert.match(prompt, /earlier reply 15/);
  assert.match(prompt, /earlier user 6\b/);
  assert.doesNotMatch(prompt, /earlier user 5\b/);
  assert.doesNotMatch(prompt, /message number 0/);
});

// ------------------------------------------------------------------ check-in runs

const run = (over: Partial<CheckinRun> = {}): CheckinRun => ({
  id: 'r_abcd1234', checkinId: 'k_evening0', kind: 'talk', name: 'Evening review', focus: 'How the day went.', dueAt: new Date().toISOString(), status: 'due', threadId: null, ...over,
});

test('starting from a run: the run becomes started with the thread, its focus is the subject, the title names it', async () => {
  const m = scripted(() => ({ text: 'How did the day go?' }));
  useMock({ m: m.model });
  await storage.putDoc('runs', 'r_abcd1234', run());
  const events = await readEvents(await startTalk(storage, { runId: 'r_abcd1234' }));
  const id = (events[0] as any).threadId as string;
  assert.equal((events[0] as any).userMessage, null);
  const r = (await storage.getDoc<CheckinRun>('runs', 'r_abcd1234'))!;
  assert.equal(r.status, 'started');
  assert.equal(r.threadId, id);
  const t = (await storage.getDoc<ChatThread>('threads', id))!;
  assert.equal(t.runId, 'r_abcd1234');
  assert.equal(t.title, `Evening review, ${today()}`);
  assert.match(m.calls[0].system, /The subject of this talk: How the day went\./);

  // the focus stays the subject on later turns
  await readEvents(await startTalk(storage, { message: 'It went fine.', threadId: id }));
  assert.match(m.calls.at(-1)!.system, /How the day went\./);
});

test('starting from a run: unknown is 404, already started is 409, a digest is refused', async () => {
  useMock({ m: scripted(() => ({ text: 'hi' })).model });
  await assert.rejects(startTalk(storage, { runId: 'r_nothere0' }), (e: AiError) => e.code === 'not_found' && e.status === 404);
  await storage.putDoc('runs', 'r_started0', run({ id: 'r_started0', status: 'started', threadId: 't_exists00' }));
  await assert.rejects(startTalk(storage, { runId: 'r_started0' }), (e: AiError) => e.code === 'conflict' && e.status === 409 && /Open its conversation/.test(e.message));
  assert.equal((await storage.listDocs<ChatThread>('threads')).length, 0, 'no thread was made');
  await storage.putDoc('runs', 'r_digest00', run({ id: 'r_digest00', kind: 'digest' }));
  await assert.rejects(startTalk(storage, { runId: 'r_digest00' }), (e: AiError) => e.code === 'invalid');
});

// ------------------------------------------------------------------ routes

function build(): Hono {
  const a = new Hono();
  a.route('/', aiRoutes({ storage }));
  a.onError((err, c) => {
    const coded = err as Error & { code?: string; status?: number };
    return c.json<ApiError>({ error: err.message, code: coded.code ?? 'internal' }, (coded.status ?? 500) as 400);
  });
  return a;
}

test('POST /api/talk streams like /api/ask, and errors are normal bodies; GET /api/threads?mode= filters', async () => {
  useMock({ m: scripted(() => ({ text: 'Fine.' })).model });
  const app = build();
  const post = (path: string, body: unknown) => app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  const talk = await post('/api/talk', { message: 'Hello' });
  assert.equal(talk.status, 200);
  assert.match(talk.headers.get('content-type')!, /text\/event-stream/);
  assert.equal(talk.headers.get('x-accel-buffering'), 'no');
  const talkId = (JSON.parse((await talk.text()).split('\n\n')[0].slice(6)) as any).threadId as string;
  const ask = await post('/api/ask', { question: 'What is up?' });
  const askId = (JSON.parse((await ask.text()).split('\n\n')[0].slice(6)) as any).threadId as string;
  // an older thread with no mode counts as ask
  await storage.putDoc('threads', 't_legacy00', { id: 't_legacy00', title: 'Old', messages: [], createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' });

  const ids = async (q: string) => ((await (await app.request(`/api/threads${q}`)).json()) as { id: string }[]).map((t) => t.id).sort();
  assert.deepEqual(await ids(''), [askId, talkId, 't_legacy00'].sort());
  assert.deepEqual(await ids('?mode=talk'), [talkId]);
  assert.deepEqual(await ids('?mode=ask'), [askId, 't_legacy00'].sort());
  assert.equal((await app.request('/api/threads?mode=chat')).status, 400);

  const bad = await post('/api/talk', { runId: 'r_nothere0' });
  assert.equal(bad.status, 404);
  assert.equal(((await bad.json()) as ApiError).code, 'not_found');
  assert.equal((await post('/api/talk', { message: 'x'.repeat(9000) })).status, 400);
  assert.equal((await post('/api/talk', { opening: 'How is it going?', message: 'hi' })).status, 400);

  // opening question starts a talk thread immediately without calling the model
  const openRes = await post('/api/talk', { opening: 'How has Slides for Friday been going?' });
  assert.equal(openRes.status, 200);
  const openEvents = (await openRes.text()).split('\n\n').filter((b) => b.trim()).map((b) => JSON.parse(b.slice(6)) as AskEvent);
  const openThread = (openEvents[0] as Extract<AskEvent, { type: 'thread' }>).threadId;
  const openDone = openEvents.at(-1) as Extract<AskEvent, { type: 'done' }>;
  assert.equal(openDone.message.role, 'assistant');
  assert.equal(openDone.message.text, 'How has Slides for Friday been going?');
  const savedOpen = await storage.getDoc<ChatThread>('threads', openThread);
  assert.equal(savedOpen?.mode, 'talk');
  assert.equal(savedOpen?.messages.length, 1);

  clearProviders();
  assert.equal((await post('/api/talk', { message: 'hi' })).status, 409);
  assert.equal((await post('/api/talk', { opening: 'hi' })).status, 409);
  assert.equal(getSettings().schedule.talk.autoApply, false);
});
