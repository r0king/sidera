// Runs the AI module against the real Grafeo storage in a temporary folder, with a scripted model.
import './testing/env.ts';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { AskEvent } from '../../shared/types.ts';
import { createStorage } from '../storage/index.ts';
import type { Storage } from '../storage/types.ts';
import { startAsk } from './ask.ts';
import { startIngest } from './ingest.ts';
import { acceptProposal } from './proposals.ts';
import { brain, counts, finished, sampleProposal, SAMPLE_TEXT } from './testing/brain.ts';
import { scripted, useMock } from './testing/mock-model.ts';

let storage: Storage;
before(async () => {
  storage = createStorage();
  await storage.init();
});
after(async () => {
  await storage.close();
});

const toolResults = (prompt: string) => (prompt.match(/"type":"tool-result"/g) ?? []).length;

test('real storage: ingest, accept, re-ingest proposes nothing new, undo removes it in one step', async () => {
  useMock({ m: scripted(brain({ propose: () => sampleProposal() })).model });
  const before = await storage.meta();

  const first = await startIngest(storage, { text: SAMPLE_TEXT, title: 'Coaching call' });
  const p1 = await finished(storage, first.proposalId);
  assert.equal(p1.status, 'ready', p1.error ?? '');
  assert.deepEqual(counts(p1), { nodes: 3, links: 4, entries: 1, edits: 0 });
  assert.ok(p1.items.some((i) => i.label === 'Weekly review —PART_OF→ Growth'), 'area link resolved against the real areas');
  assert.equal((await storage.meta()).stats.nodes, before.stats.nodes, 'ingest alone writes nothing');

  const { result } = await acceptProposal(storage, p1.id, p1.items.map((i) => i.id));
  assert.equal(result.change.actor, 'ai');
  assert.equal(result.change.sourceId, first.sourceId);
  assert.equal(result.change.summary, 'Ingest: Coaching call (3 nodes, 4 links, 1 entry)');
  const afterAccept = await storage.meta();
  assert.equal(afterAccept.stats.nodes, before.stats.nodes + 3);
  assert.equal(afterAccept.stats.links, before.stats.links + 4);
  assert.equal(afterAccept.stats.entries, before.stats.entries + 1);

  const review = (await storage.search('Weekly review', { mode: 'keyword' })).find((h) => h.node.title === 'Weekly review')!;
  const detail = (await storage.getNode(review.node.id))!;
  assert.ok(detail.citations.some((c) => c.sourceId === first.sourceId && /fixed slot/.test(c.quote)), 'the node keeps its source quote');
  assert.ok(detail.links.some((l) => l.type === 'ADDRESSES' && l.direction === 'in'));

  const second = await startIngest(storage, { text: SAMPLE_TEXT, title: 'Coaching call' });
  assert.equal(second.duplicate, true);
  const p2 = await finished(storage, second.proposalId);
  assert.equal(p2.status, 'ready', p2.error ?? '');
  assert.equal(p2.items.length, 0, p2.items.map((i) => i.label).join('\n'));

  await storage.undo(result.change.id);
  const afterUndo = await storage.meta();
  assert.equal(afterUndo.stats.nodes, before.stats.nodes);
  assert.equal(afterUndo.stats.links, before.stats.links);
  assert.equal(afterUndo.stats.entries, before.stats.entries);
});

test('real storage: graph_query refuses a write, and ask streams a cited answer', async () => {
  // seed a node through a normal user change
  const seeded = await storage.applyChange({ actor: 'user', summary: 'seed', ops: [{ op: 'createNode', tempId: 't1', title: 'The CEO', kind: 'person', notes: 'Decides on taste.' }] });
  const ceo = seeded.idMap['t1'];
  const m = scripted((call) => {
    switch (toolResults(call.prompt)) {
      case 0: return { calls: [{ name: 'graph_query', input: { cypher: 'CREATE (n:Node {id: "x", title: "evil"}) RETURN n' } }] };
      case 1: return { calls: [{ name: 'search', input: { query: 'CEO' } }, { name: 'get_node', input: { id: ceo } }] };
      default: return { text: `The CEO decides on taste [[${ceo}]].` };
    }
  });
  useMock({ m: m.model });
  const nodesBefore = (await storage.meta()).stats.nodes;
  const text = await new Response(await startAsk(storage, { question: 'Who is the CEO?' })).text();
  const events = text.split('\n\n').filter(Boolean).map((f) => JSON.parse(f.slice(6)) as AskEvent);
  assert.equal(events.at(-1)!.type, 'done', JSON.stringify(events.at(-1)));
  const tools = events.filter((e): e is Extract<AskEvent, { type: 'tool' }> => e.type === 'tool');
  assert.match(tools[0].summary, /Graph query failed/);
  assert.equal((await storage.meta()).stats.nodes, nodesBefore, 'the database refused the write');
  assert.ok(tools[1].nodeIds.includes(ceo));
  const done = events.at(-1) as Extract<AskEvent, { type: 'done' }>;
  assert.deepEqual(done.message.citations.map((c) => c.id), [ceo]);
  assert.match(m.calls[0].toolText, /Graph schema:/);
  assert.ok(m.calls[0].toolText.length > 400, 'the real schema description is given to the model');
});
