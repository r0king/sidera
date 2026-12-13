// What is hidden from the AI never reaches it: every read tool, the briefing and system prompts, the
// digest facts, and what the AI may do to a hidden node. Uses the in-memory storage and a scripted model;
// the raw-query case also runs against the real engine.
import './testing/env.ts';
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import type { AskEvent, Proposal } from '../../shared/types.ts';
import { getSettings } from '../config.ts';
import { createStorage } from '../storage/index.ts';
import type { Storage } from '../storage/types.ts';
import { startAsk } from './ask.ts';
import { talkBriefing } from './briefing.ts';
import { digestWithSummary } from './digest.ts';
import { startIngest } from './ingest.ts';
import { buildItems } from './proposals.ts';
import { startTalk } from './talk.ts';
import { finished, setLimits } from './testing/brain.ts';
import { FakeStorage } from './testing/fake-storage.ts';
import { scripted, useMock } from './testing/mock-model.ts';
import type { Handler, ModelCall, ModelStep } from './testing/mock-model.ts';
import { today } from './text.ts';
import { listToolDefs } from './tools/index.ts';
import type { ToolContext } from './tools/index.ts';

// Made-up secrets. None of these strings may ever appear in anything sent to the model.
const SECRET_TITLE = 'Priya Raman';
const SECRET_NOTES = 'Quietly planning the surgery for March';
const SECRET_ENTRY = 'Cried after the clinic visit';
const SECRET_QUOTE = 'she told me about the surgery';
const AREA_TITLE = 'Vaultland';
const AREA_NOTES = 'Everything behind the locked door';
const AREA_ENTRY = 'Moved the locked cabinet';
const SECRETS = [SECRET_TITLE, SECRET_NOTES, SECRET_ENTRY, SECRET_QUOTE, AREA_TITLE, AREA_NOTES, AREA_ENTRY];

let storage: FakeStorage;
const ID = { hid: 'n_hidden01', vis: 'n_visible1', inVault: 'n_invault1', vault: 'n_vault001', work: 'n_work0001' };

beforeEach(() => {
  storage = new FakeStorage([]);
  setLimits({ maxSteps: 24, maxOutputTokens: 16000, chunkChars: 24000 });
  storage.addNode({ id: ID.work, title: 'Work', kind: 'area' });
  storage.addNode({ id: ID.vault, title: AREA_TITLE, kind: 'area', notes: AREA_NOTES, hiddenFrom: ['ai'] });
  storage.addNode({ id: ID.hid, title: SECRET_TITLE, kind: 'person', notes: SECRET_NOTES, hiddenFrom: ['ai'] });
  storage.addNode({ id: ID.vis, title: 'Weekly review', kind: 'habit', notes: 'Every Sunday.', status: 'active' });
  storage.addNode({ id: ID.inVault, title: 'Cabinet', kind: 'task', notes: 'Inside the vault area.', status: 'active' });
  storage.addLink(ID.hid, ID.work, 'PART_OF');
  storage.addLink(ID.vis, ID.work, 'PART_OF');
  storage.addLink(ID.inVault, ID.vault, 'PART_OF');
  storage.addLink(ID.vis, ID.hid, 'RELATES_TO', SECRET_NOTES);
  storage.addEntry(ID.hid, today(), SECRET_ENTRY);
  storage.addEntry(ID.inVault, today(), AREA_ENTRY);
  storage.addEntry(ID.vis, today(), 'Did the review.');
  storage.state.cites.set(ID.hid, [{ sourceId: 's_x', sourceTitle: 'A call', quote: SECRET_QUOTE }]);
});

const ctxOf = (s: Storage = storage): ToolContext => ({ storage: s, today: today(), limits: getSettings().ai.limits, visited: [] });
async function tool(name: string, input: unknown, s: Storage = storage): Promise<any> {
  const def = listToolDefs().find((d) => d.name === name)!;
  return (await def.execute(ctxOf(s), def.input.parse(input))).output;
}
const dump = (v: unknown) => JSON.stringify(v);
function assertClean(text: string, what: string) {
  for (const s of SECRETS) assert.ok(!text.includes(s), `${what} leaked "${s}"`);
}

// ------------------------------------------------------------------ the rule on the fake

test('the fake storage fills the effective set from the area, like the real one', async () => {
  const n = (await storage.getNodes([ID.inVault]))[0];
  assert.deepEqual(n.hiddenFrom, []);
  assert.deepEqual(n.hiddenEffective, ['ai']);
  assert.deepEqual((await storage.getNodes([ID.vis]))[0].hiddenEffective, []);
});

// ------------------------------------------------------------------ read tools

test('search: hidden nodes are dropped, whether the title, the notes or a log entry matched', async () => {
  for (const q of [SECRET_TITLE, 'Priya', 'surgery', 'clinic', 'locked cabinet', 'vault']) {
    const out = await tool('search', { query: q });
    assertClean(dump(out), `search "${q}"`);
    assert.ok(!dump(out).includes(ID.hid), `search "${q}" returned the hidden node at all`);
    assert.ok(!dump(out).includes(ID.inVault), `search "${q}" returned a node of the hidden area`);
  }
  const ok = await tool('search', { query: 'review' });
  assert.equal(ok.results[0].id, ID.vis, 'visible nodes are still found');
});

test('get_node: a hidden node is its id, kind and area only; its links keep their ends but lose their notes', async () => {
  const out = await tool('get_node', { id: ID.hid });
  assertClean(dump(out), 'get_node');
  assert.equal(out.title, 'Private person');
  assert.equal(out.kind, 'person');
  assert.equal(out.private, true);
  assert.equal(out.notes, '');
  assert.deepEqual(out.entries, []);
  assert.deepEqual(out.sources, []);
  assert.ok(out.links.some((l: any) => l.other.id === ID.vis && l.other.title === 'Weekly review'), 'a visible neighbour stays readable');

  // Seen from a visible node, the hidden one is a placeholder and the link note is gone.
  const from = await tool('get_node', { id: ID.vis });
  assertClean(dump(from), 'get_node of a neighbour');
  const link = from.links.find((l: any) => l.other.id === ID.hid);
  assert.equal(link.other.title, 'Private person');
  assert.equal(link.note, undefined);

  // A node that is hidden only because of its area.
  const inArea = await tool('get_node', { id: ID.inVault });
  assert.equal(inArea.title, 'Private task');
  assertClean(dump(inArea), 'get_node in a hidden area');
  const area = await tool('get_node', { id: ID.vault });
  assert.equal(area.title, 'Private area');
  assertClean(dump(area), 'get_node of the hidden area');
});

test('neighbours and find_path name hidden nodes "Private <kind>" and drop link notes', async () => {
  const around = await tool('neighbours', { id: ID.vis });
  assertClean(dump(around), 'neighbours');
  assert.ok(around.nodes.some((n: any) => n.id === ID.hid && n.title === 'Private person'));
  assert.ok(around.links.every((l: any) => !('note' in l)));
  const path = await tool('find_path', { from: ID.vis, to: ID.hid });
  assertClean(dump(path), 'find_path');
  assert.equal(path.path.nodes.at(-1).title, 'Private person');
});

test('timeline: entries of hidden nodes, or of nodes in a hidden area, are dropped', async () => {
  assertClean(dump(await tool('timeline', {})), 'timeline');
  const all = await tool('timeline', {});
  assert.deepEqual(all.entries.map((e: any) => e.nodeId), [ID.vis]);
  assertClean(dump(await tool('timeline', { nodeId: ID.hid })), 'timeline of a hidden node');
  assert.deepEqual((await tool('timeline', { nodeId: ID.hid })).entries, []);
  assert.deepEqual((await tool('timeline', { nodeId: ID.inVault })).entries, []);
});

test('graph_query: values that are, or contain, hidden text become [private]', async () => {
  storage.queryHandler = () => ({
    columns: ['title', 'notes', 'node', 'text', 'id'],
    rows: [
      { title: SECRET_TITLE, notes: SECRET_NOTES, node: { id: ID.hid, title: SECRET_TITLE }, text: `Met ${SECRET_TITLE.toLowerCase()} today`, id: ID.hid },
      { title: 'Weekly review', notes: 'Every Sunday.', node: { id: ID.vis, title: 'Weekly review' }, text: SECRET_ENTRY, id: ID.vis },
      { title: AREA_TITLE, notes: AREA_NOTES, node: { id: ID.inVault, nodeId: ID.inVault }, text: `${SECRET_QUOTE}, in the call`, id: ID.inVault },
    ],
    truncated: false,
  });
  const out = await tool('graph_query', { cypher: 'MATCH (n:Thing) RETURN n.title, n.notes' });
  assertClean(dump(out), 'graph_query');
  assert.deepEqual(out.rows[0], { title: '[private]', notes: '[private]', node: '[private]', text: '[private]', id: ID.hid }, 'ids stay, so it can still be linked to');
  assert.equal(out.rows[1].title, 'Weekly review', 'visible values are untouched');
  assert.equal(out.rows[1].text, '[private]');
});

// The same on the real engine, with the query the spec names.
let real: Storage;
before(async () => {
  real = createStorage();
  await real.init();
});
after(async () => {
  await real.close();
});

test('graph_query on the real engine: MATCH (n:Thing) RETURN n.title, n.notes leaks nothing', async () => {
  const work = (await real.meta()).areas[0];
  const r = await real.applyChange({
    actor: 'user', summary: 'seed',
    ops: [
      { op: 'createNode', tempId: 'tmp:h', title: SECRET_TITLE, kind: 'person', notes: SECRET_NOTES },
      { op: 'createNode', tempId: 'tmp:v', title: 'Weekly review', kind: 'habit', notes: 'Every Sunday.' },
      { op: 'createLink', from: 'tmp:h', to: work.id, type: 'PART_OF' },
      { op: 'createLink', from: 'tmp:v', to: work.id, type: 'PART_OF' },
      { op: 'addEntry', nodeId: 'tmp:h', date: today(), text: SECRET_ENTRY },
    ],
  });
  const hid = r.idMap['tmp:h'];
  await real.applyChange({ actor: 'user', summary: 'hide', ops: [{ op: 'updateNode', id: hid, patch: { hiddenFrom: ['ai'] } }] });
  for (const cypher of [
    'MATCH (n:Thing) RETURN n.title, n.notes',
    'MATCH (n:Thing) RETURN n',
    'MATCH (e:Entry) RETURN e.text AS text, e.nodeId AS node',
    'MATCH (n:Thing)-[:PART_OF]->(a:Thing) RETURN n.title AS who, a.title AS area',
  ]) {
    const out = await tool('graph_query', { cypher }, real);
    assert.ok(!out.error, out.error);
    assertClean(dump(out), cypher);
    assert.ok(dump(out).includes('Weekly review') || cypher.includes('Entry'), 'visible rows survive');
  }
  const search = await tool('search', { query: SECRET_TITLE }, real);
  assertClean(dump(search), 'search on the real engine');
  const node = await tool('get_node', { id: hid }, real);
  assert.equal(node.title, 'Private person');
  assertClean(dump(node), 'get_node on the real engine');
});

// ------------------------------------------------------------------ what the provider is sent

/** Calls every read tool about the hidden things, then stops (or proposes, when the job is ingest/talk/ask with propose). */
function snoop(extra?: (call: ModelCall, results: number) => ModelStep | undefined): Handler {
  const results = (c: ModelCall) => (c.prompt.match(/"type":"tool-result"/g) ?? []).length;
  return (call) => {
    const n = results(call);
    if (extra) {
      const x = extra(call, n);
      if (x) return x;
    }
    if (call.tools.includes('ask_user') && n === 0) return { text: 'No questions.' };
    if (n === 0) {
      return {
        calls: [
          { name: 'search', input: { query: 'Priya surgery vault' } },
          { name: 'get_node', input: { id: ID.hid } },
          { name: 'neighbours', input: { id: ID.hid, depth: 2 } },
          { name: 'timeline', input: {} },
          { name: 'find_path', input: { from: ID.vis, to: ID.hid } },
          { name: 'graph_query', input: { cypher: 'MATCH (n:Thing) RETURN n.title, n.notes' } },
        ],
      };
    }
    return { text: 'I can see a private person [[n_hidden01]] but not what it says.' };
  };
}

function everythingSent(calls: ModelCall[]): string {
  return calls.map((c) => `${c.system}\n${c.prompt}\n${c.toolText}`).join('\n');
}

async function drain(stream: ReadableStream<Uint8Array>): Promise<AskEvent[]> {
  const text = await new Response(stream).text();
  return text.split('\n\n').filter((b) => b.trim()).map((b) => JSON.parse(b.slice(6)) as AskEvent);
}

test('ask: nothing hidden is in the system prompt, the tools or any tool result; the citation still resolves for the owner', async () => {
  storage.queryHandler = () => ({
    columns: ['title', 'notes'],
    rows: [{ title: SECRET_TITLE, notes: SECRET_NOTES }, { title: 'Weekly review', notes: 'Every Sunday.' }],
    truncated: false,
  });
  const m = scripted(snoop());
  useMock({ m: m.model });
  const events = await drain(await startAsk(storage, { question: 'What do you know about Priya?' }));
  assert.equal(events.at(-1)!.type, 'done');
  assert.ok(m.calls.length >= 2);
  assertClean(everythingSent(m.calls), 'the ask prompts');
  assert.match(everythingSent(m.calls), /Private person/);
  const done = events.at(-1) as Extract<AskEvent, { type: 'done' }>;
  assert.equal(done.message.citations[0].title, SECRET_TITLE, 'the owner sees the real title on their own screen');
});

test('talk: the briefing, the system prompt, the tools and the history are clean', async () => {
  const m = scripted(snoop());
  useMock({ m: m.model });
  const events = await drain(await startTalk(storage, { message: 'Tell me what you can see about Priya.' }));
  assert.equal(events.at(-1)!.type, 'done');
  const sent = everythingSent(m.calls);
  assertClean(sent, 'the talk prompts');
  assert.match(m.calls[0].system, /Weekly review \(n_visible1\)/, 'visible open things are in the briefing');
  assert.ok(!m.calls[0].system.includes(ID.hid), 'hidden things are not even listed');
  assert.ok(!m.calls[0].system.includes(ID.inVault));
  assert.match(m.calls[0].system, /Private area \(n_vault001\)/, 'a hidden area is known only by a placeholder');
});

test('the briefing on its own: no hidden open thing, no hidden log entry, a hidden quiet area is a placeholder', async () => {
  const text = await talkBriefing(storage, today());
  assertClean(text, 'the briefing');
  assert.match(text, /Did the review/);
  assert.match(text, /Private area/);
});

test('ingest: the questions pass and the proposal pass send nothing hidden (the text itself is the owner\'s)', async () => {
  const m = scripted(snoop((call, n) => {
    if (call.tools.includes('propose_changes') && n > 0) {
      return {
        calls: [{
          name: 'propose_changes',
          input: {
            links: [{ from: ID.hid, to: ID.vis, type: 'SUPPORTS', quote: 'Lunch went well' }],
            entries: [{ node: ID.hid, date: today(), text: 'Lunch went well.', quote: 'Lunch went well' }],
            edits: [{ id: ID.hid, title: 'Someone Else', kind: 'note', appendNotes: 'More private words.' }, { id: ID.vis, status: 'done' }],
          },
        }],
      };
    }
    return undefined;
  }));
  useMock({ m: m.model });
  const started = await startIngest(storage, { text: 'Lunch went well today. The weekly review is on track.', title: 'Notes' });
  const p = await finished(storage, started.proposalId);
  assert.equal(p.status, 'ready', p.error ?? '');
  assert.ok(m.calls.some((c) => c.tools.includes('ask_user')), 'the questions pass ran');
  assert.ok(m.calls.some((c) => c.tools.includes('propose_changes')), 'the proposal pass ran');
  assertClean(everythingSent(m.calls), 'the ingest prompts');

  // What the AI may do to a hidden node: link it, log on it. Not rewrite it.
  const ops = p.items.map((i) => i.op);
  assert.ok(ops.some((o) => o.op === 'createLink' && o.from === ID.hid), 'a link to a hidden node is kept');
  assert.ok(ops.some((o) => o.op === 'addEntry' && o.nodeId === ID.hid), 'a log entry on a hidden node is kept');
  assert.ok(!ops.some((o) => o.op === 'updateNode' && o.id === ID.hid), 'an edit of a hidden node is dropped');
  assert.ok(ops.some((o) => o.op === 'updateNode' && o.id === ID.vis), 'an edit of a visible node is kept');
});

test('capture-style proposals from a hidden node: title, kind and notes edits are dropped with a plain note; a status change is kept', async () => {
  const built = await buildItems(storage, [{
    edits: [
      { id: ID.hid, title: 'Renamed' },
      { id: ID.hid, kind: 'note' },
      { id: ID.hid, appendNotes: 'Another line.' },
      { id: ID.inVault, appendNotes: 'In the hidden area.' },
      { id: ID.hid, status: 'paused', title: 'Renamed again' },
    ],
  }], { sourceId: null, sourceText: null });
  assert.deepEqual(built.items.map((i) => i.op), [{ op: 'updateNode', id: ID.hid, patch: { status: 'paused' } }]);
  assert.equal(built.notes.filter((x) => /private node .* dropped/.test(x)).length, 5);
  assert.ok(!dump(built.items).includes('Renamed'));
});

test('a new node can be filed in a hidden area by its placeholder name, and the AI is never offered hiddenFrom', async () => {
  const built = await buildItems(storage, [{
    newNodes: [{ ref: 'tmp:a', title: 'Fresh idea', kind: 'note', area: `Private area (${ID.vault})` }],
  }], { sourceId: null, sourceText: null });
  const link = built.items.find((i) => i.op.op === 'createLink')!;
  assert.ok(link && link.op.op === 'createLink' && link.op.to === ID.vault);

  const m = scripted(snoop());
  useMock({ m: m.model });
  await drain(await startTalk(storage, { message: 'hello' }));
  const propose = m.calls.find((c) => c.tools.includes('propose_changes'))!;
  assert.ok(propose.toolText.includes('appendNotes'), 'the propose tool is on offer');
  assert.ok(!/hidden/i.test(propose.toolText.replace(/Private area/g, '')), 'and says nothing about hiding');
  assert.ok(!propose.toolText.includes('hiddenFrom'));

  // Even a hand-made change from the AI cannot set it.
  await assert.rejects(
    storage.applyChange({ actor: 'ai', summary: 'x', ops: [{ op: 'updateNode', id: ID.vis, patch: { hiddenFrom: ['ai'] } }] }),
    /AI cannot change who may read/,
  );
});

test('the digest summary: facts about hidden nodes are left out, a hidden area is "Private area"', async () => {
  const m = scripted(() => ({ text: 'A quiet week.' }));
  useMock({ m: m.model });
  const d = await digestWithSummary(storage, today(), today());
  assert.equal(d.summary, 'A quiet week.');
  assert.ok(d.entries.some((e) => e.text === SECRET_ENTRY), 'the owner\'s own digest keeps everything');
  assertClean(everythingSent(m.calls), 'the digest prompt');
  assert.match(everythingSent(m.calls), /Did the review/);
  assert.match(everythingSent(m.calls), /Private area/);
});

test('the digest summary: what moved names no hidden task or link', async () => {
  const m = scripted(() => ({ text: 'Busy.' }));
  useMock({ m: m.model });
  await storage.applyChange({ actor: 'user', summary: 'Finished', ops: [
    { op: 'updateNode', id: ID.inVault, patch: { status: 'done' } },
    { op: 'createNode', title: 'Book flights', kind: 'task' },
  ] });
  const d = await digestWithSummary(storage, today(), today());
  assert.ok(d.moved.some((g) => g.closed.some((n) => n.title === 'Cabinet')), 'the owner sees it');
  const sent = everythingSent(m.calls);
  assertClean(sent, 'the digest prompt');
  assert.ok(!sent.includes('Cabinet'), 'a finished task in a hidden area is left out');
  assert.match(sent, /Book flights \(task\)/);
  assert.match(sent, /Weekly review relates to Private person|Weekly review part of Work/);
});

test('proposals that came from a talk are not sent back to the model with hidden labels', async () => {
  // Item labels are for the owner's screen; check they are not part of what a later turn sends.
  const m = scripted(snoop((call, n) => (call.tools.includes('propose_changes') && n > 0 && !call.prompt.includes('recorded')
    ? { calls: [{ name: 'propose_changes', input: { entries: [{ node: ID.hid, date: today(), text: 'Said hello.', quote: 'said hello' }] } }] }
    : undefined)));
  useMock({ m: m.model });
  const first = await drain(await startTalk(storage, { message: 'I said hello to someone' }));
  const prop = first.find((e) => e.type === 'proposal') as Extract<AskEvent, { type: 'proposal' }> | undefined;
  assert.ok(prop, 'a log entry on a hidden node can be proposed');
  const p = (await storage.getDoc<Proposal>('proposals', prop!.proposalId))!;
  assert.match(p.items[0].label, new RegExp(SECRET_TITLE), 'the owner sees the real title in the checklist');
  const threadId = (first[0] as Extract<AskEvent, { type: 'thread' }>).threadId;
  const before = m.calls.length;
  await drain(await startTalk(storage, { message: 'and goodbye', threadId }));
  assertClean(everythingSent(m.calls.slice(before)), 'the next turn');
});
