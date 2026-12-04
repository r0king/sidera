import './testing/env.ts';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { AskEvent, ChatThread, Proposal } from '../../shared/types.ts';
import { deleteThread, getThread, listThreads, resolveCitations, startAsk } from './ask.ts';
import { AiError } from './errors.ts';
import { acceptProposal } from './proposals.ts';
import { setLimits } from './testing/brain.ts';
import { FakeStorage } from './testing/fake-storage.ts';
import { clearProviders, scripted, useMock } from './testing/mock-model.ts';
import type { Handler } from './testing/mock-model.ts';
import { buildTools, listToolDefs } from './tools/index.ts';
import type { ToolContext } from './tools/index.ts';

let storage: FakeStorage;
beforeEach(() => {
  storage = new FakeStorage();
  setLimits({ maxSteps: 24, maxOutputTokens: 16000, chunkChars: 24000 });
  storage.addNode({ id: 'n_ceo00001', title: 'The CEO', kind: 'person', notes: 'Decides on taste. "A linter, not a riddle."' });
  storage.addNode({ id: 'n_two00002', title: 'Two versions', kind: 'playbook', notes: 'Bring one real version and one deliberately off.' });
  storage.addLink('n_two00002', 'n_ceo00001', 'APPLIES');
});

async function readEvents(stream: ReadableStream<Uint8Array>): Promise<AskEvent[]> {
  const text = await new Response(stream).text();
  const events: AskEvent[] = [];
  for (const block of text.split('\n\n')) {
    if (!block.trim()) continue;
    assert.ok(block.startsWith('data: '), `bad frame: ${block}`);
    events.push(JSON.parse(block.slice(6)));
  }
  return events;
}

const toolResults = (prompt: string) => (prompt.match(/"type":"tool-result"/g) ?? []).length;

/** Search, then read one node, then answer. */
const ceoBrain: Handler = (call) => {
  switch (toolResults(call.prompt)) {
    case 0: return { calls: [{ name: 'search', input: { query: 'CEO' } }] };
    case 1: return { calls: [{ name: 'get_node', input: { id: 'n_ceo00001' } }, { name: 'neighbours', input: { id: 'n_ceo00001' } }] };
    default: return { text: 'Bring two versions [[n_two00002]], because the CEO decides on taste [[n_ceo00001]] [[n_ghost999]].' };
  }
};

test('no provider: ask fails before streaming, as a normal error', async () => {
  clearProviders();
  await assert.rejects(startAsk(storage, { question: 'hi' }), (e: AiError) => e.code === 'no_provider' && e.status === 409);
  assert.equal((await listThreads(storage)).length, 0);
});

test('bad input: empty question is invalid, unknown thread is not_found', async () => {
  useMock({ m: scripted(ceoBrain).model });
  await assert.rejects(startAsk(storage, { question: '   ' }), (e: AiError) => e.code === 'invalid' && e.status === 400);
  await assert.rejects(startAsk(storage, { question: 'hi', threadId: 't_nothere1' }), (e: AiError) => e.code === 'not_found' && e.status === 404);
});

test('ask streams thread, tool events with node ids, text deltas, and a done message with resolved citations', async () => {
  const m = scripted(ceoBrain);
  useMock({ m: m.model });
  const events = await readEvents(await startAsk(storage, { question: 'What should I remember before meeting the CEO?' }));
  const types = events.map((e) => e.type);
  assert.equal(types[0], 'thread');
  assert.equal(types.at(-1), 'done');
  assert.equal(types.filter((t) => t === 'done').length, 1);

  const thread = events[0] as Extract<AskEvent, { type: 'thread' }>;
  assert.match(thread.threadId, /^t_[a-z0-9]{8}$/);
  assert.equal(thread.userMessage!.role, 'user');
  assert.equal(thread.userMessage!.text, 'What should I remember before meeting the CEO?');

  const tools = events.filter((e): e is Extract<AskEvent, { type: 'tool' }> => e.type === 'tool');
  assert.deepEqual(tools.map((t) => t.name), ['search', 'get_node', 'neighbours']);
  assert.equal(tools[0].summary, 'Searched "CEO"');
  assert.ok(tools[0].nodeIds.includes('n_ceo00001'));
  assert.equal(tools[1].summary, 'Read "The CEO"');
  assert.deepEqual(tools[1].nodeIds, ['n_ceo00001']);
  assert.ok(tools[2].nodeIds.includes('n_two00002'));
  // tool events come before the answer text
  assert.ok(types.indexOf('text') > types.lastIndexOf('tool'));

  const deltas = events.filter((e): e is Extract<AskEvent, { type: 'text' }> => e.type === 'text').map((e) => e.delta);
  assert.ok(deltas.length >= 2, 'streamed in more than one piece');
  const done = events.at(-1) as Extract<AskEvent, { type: 'done' }>;
  assert.equal(done.message.role, 'assistant');
  // the ghost citation is stripped from the stored text; real ones are kept and resolved
  assert.equal(done.message.text, 'Bring two versions [[n_two00002]], because the CEO decides on taste [[n_ceo00001]].');
  assert.deepEqual(done.message.citations.map((c) => [c.id, c.title, c.kind]), [['n_two00002', 'Two versions', 'playbook'], ['n_ceo00001', 'The CEO', 'person']]);
  assert.deepEqual(done.message.visited.slice(0, 2).sort(), ['n_ceo00001', 'n_two00002']);
  assert.equal(new Set(done.message.visited).size, done.message.visited.length);
  assert.deepEqual(done.message.proposalIds, []);

  // the saved thread
  const saved = await getThread(storage, thread.threadId);
  assert.equal(saved.title, 'What should I remember before meeting the CEO?');
  assert.deepEqual(saved.messages.map((x) => x.role), ['user', 'assistant']);
  assert.deepEqual(saved.messages[1], done.message);
  assert.deepEqual((await listThreads(storage)).map((t) => t.id), [thread.threadId]);
  assert.equal('messages' in (await listThreads(storage))[0], false);

  // the system prompt makes the model answer only from tools and cite as [[n_...]]
  assert.match(m.calls[0].system, /ONLY what your tools return/);
  assert.match(m.calls[0].system, /The graph doesn't say/);
  assert.match(m.calls[0].system, /\[\[n_xxxxxxxx\]\]/);
  assert.deepEqual([...m.calls[0].tools].sort(), ['find_path', 'get_node', 'graph_query', 'neighbours', 'propose_changes', 'search', 'timeline']);
});

test('follow-up in the same thread keeps the thread and gives the model recent messages', async () => {
  const m = scripted((call) => (call.prompt.includes('And what do they like') ? { text: 'Second answer.' } : { text: 'First answer [[n_ceo00001]].' }));
  useMock({ m: m.model });
  const first = await readEvents(await startAsk(storage, { question: 'Earlier question: who decides?' }));
  const threadId = (first[0] as any).threadId as string;
  const second = await readEvents(await startAsk(storage, { question: 'And what do they like?', threadId }));
  assert.equal((second[0] as any).threadId, threadId);
  const prompt = m.calls.at(-1)!.prompt;
  assert.match(prompt, /Earlier question: who decides\?/);
  assert.match(prompt, /First answer/);
  assert.match(prompt, /And what do they like\?/);
  const t = await getThread(storage, threadId);
  assert.equal(t.messages.length, 4);
  assert.equal(t.title, 'Earlier question: who decides?');
  await deleteThread(storage, threadId);
  await assert.rejects(getThread(storage, threadId), (e: AiError) => e.code === 'not_found');
});

test('the graph does not hold the answer: the model says so, with no citations and no guessing', async () => {
  const m = scripted((call) => (toolResults(call.prompt) === 0
    ? { calls: [{ name: 'search', input: { query: 'marathon' } }] }
    : { text: "The graph doesn't say anything about a marathon." }));
  useMock({ m: m.model });
  const events = await readEvents(await startAsk(storage, { question: 'When is my marathon?' }));
  const tool = events.find((e) => e.type === 'tool') as Extract<AskEvent, { type: 'tool' }>;
  assert.deepEqual(tool.nodeIds, []);
  const done = events.at(-1) as Extract<AskEvent, { type: 'done' }>;
  assert.match(done.message.text, /The graph doesn't say/);
  assert.deepEqual(done.message.citations, []);
  // the search result the model saw was empty
  assert.match(m.calls[1].prompt, /"results":\[\]/);
});

test('graph_query: a write attempt is refused by storage and the error text goes back to the model; a read returns rows', async () => {
  storage.queryHandler = () => ({ columns: ['id', 'title'], rows: [{ id: 'n_two00002', title: 'Two versions' }], truncated: false });
  const m = scripted((call) => {
    switch (toolResults(call.prompt)) {
      case 0: return { calls: [{ name: 'graph_query', input: { cypher: 'CREATE (n:Node {title: "x"})' } }] };
      case 1: return { calls: [{ name: 'graph_query', input: { cypher: 'MATCH (n) RETURN n.id AS id, n.title AS title' } }] };
      default: return { text: 'Done [[n_two00002]].' };
    }
  });
  useMock({ m: m.model });
  const events = await readEvents(await startAsk(storage, { question: 'Try to write' }));
  const tools = events.filter((e): e is Extract<AskEvent, { type: 'tool' }> => e.type === 'tool');
  assert.match(tools[0].summary, /Graph query failed/);
  assert.deepEqual(tools[0].nodeIds, []);
  assert.match(m.calls[1].prompt, /read-only/); // the database's refusal reached the model
  assert.equal(storage.count().nodes, 2); // and nothing was written
  assert.equal(storage.applied.length, 0);
  assert.deepEqual(tools[1].nodeIds, ['n_two00002']);
  assert.match(m.calls[0].toolText, /Graph schema:/); // storage.describeSchema() is in the tool description
  assert.match(m.calls[0].toolText, /Node\(id, title, kind/);
});

test('a suggested change becomes a proposal of kind ask, never a write; it can be accepted afterwards', async () => {
  const m = scripted((call) => {
    switch (toolResults(call.prompt)) {
      case 0: return { calls: [{ name: 'search', input: { query: 'CEO' } }] };
      case 1: return { calls: [{ name: 'propose_changes', input: { links: [{ from: 'n_ceo00001', to: 'n_two00002', type: 'RELATES_TO', reason: 'They go together.' }] } }] };
      case 2: return { calls: [{ name: 'propose_changes', input: { links: [{ from: 'n_two00002', to: 'n_ceo00001', type: 'SUPPORTS' }] } }] }; // asked twice: only the first counts
      default: return { text: 'I suggested linking them [[n_ceo00001]].' };
    }
  });
  useMock({ m: m.model });
  const events = await readEvents(await startAsk(storage, { question: 'Should these be linked?' }));
  assert.equal(events.filter((e) => e.type === 'proposal').length, 1);
  const ev = events.find((e) => e.type === 'proposal') as Extract<AskEvent, { type: 'proposal' }>;
  assert.ok(ev);
  assert.ok(events.indexOf(ev) < events.findIndex((e) => e.type === 'done'));
  assert.equal(storage.applied.length, 0, 'asking never writes');
  const p = (await storage.getDoc<Proposal>('proposals', ev.proposalId))!;
  assert.equal(p.kind, 'ask');
  assert.equal(p.status, 'ready');
  assert.equal(p.sourceId, null);
  assert.deepEqual(p.items.map((i) => i.label), ['The CEO —RELATES_TO→ Two versions']);
  const done = events.at(-1) as Extract<AskEvent, { type: 'done' }>;
  assert.deepEqual(done.message.proposalIds, [ev.proposalId]);

  const { result } = await acceptProposal(storage, p.id, p.items.map((i) => i.id));
  assert.equal(storage.applied[0].summary, 'Chat: Suggested in chat: Should these be linked? (1 link)');
  assert.equal(storage.applied[0].actor, 'ai');
  assert.equal(result.change.counts.links, 1);
});

test('a provider error mid-stream becomes an error event, the stream still closes, and nothing leaks', async () => {
  const m = scripted((call) => {
    if (toolResults(call.prompt) === 0) return { calls: [{ name: 'search', input: { query: 'CEO' } }] };
    throw Object.assign(new Error('rate limit hit for key sk-live-zzzzzzzzzzzz'), { statusCode: 429 });
  });
  useMock({ m: m.model });
  const events = await readEvents(await startAsk(storage, { question: 'Anything?' }));
  const err = events.at(-1) as Extract<AskEvent, { type: 'error' }>;
  assert.equal(err.type, 'error');
  assert.match(err.message, /limiting requests/);
  assert.doesNotMatch(JSON.stringify(events), /sk-live/);
  assert.equal(events.filter((e) => e.type === 'done').length, 0);
  assert.equal(events[0].type, 'thread');
  // the question is kept in the thread even though there was no answer
  const t = await getThread(storage, (events[0] as any).threadId);
  assert.deepEqual(t.messages.map((x) => x.role), ['user']);
});

test('running out of steps still yields an answer message', async () => {
  setLimits({ maxSteps: 2 });
  const m = scripted(() => ({ calls: [{ name: 'search', input: { query: 'loop' } }] }));
  useMock({ m: m.model });
  const events = await readEvents(await startAsk(storage, { question: 'Loop forever' }));
  assert.equal(m.calls.length, 2);
  const done = events.at(-1) as Extract<AskEvent, { type: 'done' }>;
  assert.equal(done.type, 'done');
  assert.match(done.message.text, /ran out of steps/);
});

test('resolveCitations removes unknown ids, keeps order, no duplicates', async () => {
  const r = await resolveCitations(storage, 'A [[n_ceo00001]] and [[n_nope0000]] , again [[n_ceo00001]].');
  assert.equal(r.text, 'A [[n_ceo00001]] and, again [[n_ceo00001]].');
  assert.deepEqual(r.citations.map((c) => c.id), ['n_ceo00001']);
});

// ------------------------------------------------------------------ tools

function ctxFor(): ToolContext {
  return { storage, today: '2026-11-25', limits: { maxSteps: 24, maxOutputTokens: 1000, chunkChars: 1000, secondLooks: 0, queryTimeoutMs: 1000, queryMaxRows: 200 }, visited: [] };
}
const def = (name: string) => listToolDefs().find((d) => d.name === name)!;

test('the registry offers the eight tools, and ask_user only to ingest', async () => {
  const names = (job: 'ingest' | 'capture' | 'ask') => listToolDefs(job).map((d) => d.name).sort();
  assert.deepEqual(names('ask'), ['find_path', 'get_node', 'graph_query', 'neighbours', 'propose_changes', 'search', 'timeline']);
  assert.deepEqual(names('capture'), names('ask'));
  assert.deepEqual(names('ingest'), [...names('ask'), 'ask_user'].sort());
});

test('tool results are compact: notes trimmed, lists capped, no embeddings', async () => {
  const big = storage.addNode({ id: 'n_big00001', title: 'Big', notes: 'x'.repeat(5000) });
  (big as any).embedding = [0.1, 0.2];
  for (let i = 0; i < 100; i++) {
    const o = storage.addNode({ title: `Other ${i} big` });
    storage.addLink(big.id, o.id, 'RELATES_TO', 'n'.repeat(500));
    storage.addEntry(big.id, `2026-01-${String((i % 28) + 1).padStart(2, '0')}`, 'e'.repeat(900));
  }
  const ctx = ctxFor();
  const got = (await def('get_node').execute(ctx, { id: 'n_big00001' })).output as any;
  assert.ok(got.notes.length <= 1500);
  assert.equal(got.links.length, 40);
  assert.equal(got.linksTotal, 100);
  assert.equal(got.entries.length, 15);
  assert.ok(got.entries.every((e: any) => e.text.length <= 200));
  assert.ok(got.links.every((l: any) => l.note.length <= 120));
  assert.doesNotMatch(JSON.stringify(got), /embedding/);
  const found = (await def('search').execute(ctx, { query: 'big', limit: 10 })).output as any;
  assert.ok(found.results.length <= 10);
  const around = (await def('neighbours').execute(ctx, { id: 'n_big00001', depth: 1, limit: 40 })).output as any;
  assert.ok(around.nodes.length <= 40 && around.links.length <= 80);
  const tl = (await def('timeline').execute(ctx, { nodeId: 'n_big00001', limit: 40 })).output as any;
  assert.ok(tl.entries.length <= 40);
});

test('find_path, timeline and get_node of a missing id behave', async () => {
  const ctx = ctxFor();
  const path = await def('find_path').execute(ctx, { from: 'n_two00002', to: 'n_ceo00001' });
  assert.deepEqual((path.output as any).path.nodes.map((n: any) => n.id), ['n_two00002', 'n_ceo00001']);
  assert.deepEqual(path.touched, ['n_two00002', 'n_ceo00001']);
  const none = await def('find_path').execute(ctx, { from: 'n_two00002', to: 'n_nowhere' });
  assert.deepEqual(none.output, { path: null });
  const missing = await def('get_node').execute(ctx, { id: 'n_missing0' });
  assert.match((missing.output as any).error, /No node/);
});

test('a throwing tool returns its error text instead of crashing the run', async () => {
  storage.failSearch = new Error('index offline');
  const ctx = ctxFor();
  const events: string[] = [];
  ctx.onTool = (e) => events.push(e.summary);
  const tools = await buildTools('ask', ctx);
  const out = await (tools.search as any).execute({ query: 'x' }, { toolCallId: 't', messages: [] });
  assert.deepEqual(out, { error: 'index offline' });
  assert.match(events[0], /failed/);
});

test('every tool call records the node ids it touched, in order, without repeats', async () => {
  const ctx = ctxFor();
  const tools = await buildTools('ask', ctx);
  const opts = { toolCallId: 't', messages: [] };
  await (tools.get_node as any).execute({ id: 'n_ceo00001' }, opts);
  await (tools.search as any).execute({ query: 'versions' }, opts);
  await (tools.get_node as any).execute({ id: 'n_ceo00001' }, opts);
  assert.deepEqual(ctx.visited, ['n_ceo00001', 'n_two00002']);
});

test('threads: list is newest first and has no messages', async () => {
  useMock({ m: scripted(() => ({ text: 'ok' })).model });
  const a = (await readEvents(await startAsk(storage, { question: 'first' })))[0] as any;
  const b = (await readEvents(await startAsk(storage, { question: 'second' })))[0] as any;
  const list = await listThreads(storage);
  assert.deepEqual(list.map((t) => t.id), [b.threadId, a.threadId]);
  const t: ChatThread = await getThread(storage, a.threadId);
  assert.equal(t.messages.length, 2);
});
