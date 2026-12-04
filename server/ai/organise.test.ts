import './testing/env.ts';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { waitForJob } from './ingest.ts';
import { acceptProposal, mustGetProposal } from './proposals.ts';
import { startOrganise } from './organise.ts';
import { proposeSystem } from './prompts.ts';
import { buildItems } from './proposals.ts';
import { setLimits } from './testing/brain.ts';
import { FakeStorage } from './testing/fake-storage.ts';
import { scripted, useMock } from './testing/mock-model.ts';
import type { AiError } from './errors.ts';

let storage: FakeStorage;
let work: string;
let ids: Record<string, string>;

beforeEach(() => {
  storage = new FakeStorage();
  setLimits({ maxSteps: 24, maxOutputTokens: 16000, chunkChars: 24000, secondLooks: 0 });
  work = storage.byTitle('Work')!.id;
  ids = {};
  const add = (key: string, title: string, kind: string, hidden = false) => {
    const n = storage.addNode({ title, kind, ...(hidden ? { hiddenFrom: ['ai' as const] } : {}) });
    storage.addLink(n.id, work, 'PART_OF');
    ids[key] = n.id;
  };
  add('app', 'Sidera app', 'product');
  add('ingest', 'Ingest step', 'product');
  add('map', '3D map', 'product');
  add('bug1', 'Map too small on phone', 'issue');
  add('bug2', 'Zoom on iPhone', 'issue');
  add('acme', 'Acme', 'organisation');
  add('pay', 'Salary talk', 'event', true);
});

test('organise: groups an area, moves the nodes in one undoable change, and leaves the rest', async () => {
  const seen: string[] = [];
  useMock({
    m: scripted((call) => {
      seen.push(call.prompt);
      return {
        calls: [{
          name: 'organise',
          input: {
            groups: [
              // An existing node as the group: the app holds its parts.
              { useNode: ids.app, members: [ids.ingest, ids.map, ids.app, 'n_madeup00'] },
              { title: 'Bugs', notes: 'Problems found in testing.', members: [ids.bug1, ids.bug2, ids.ingest] },
              { title: 'Phone bugs', inside: 'Bugs', members: [] },
              { title: 'Empty', members: [] },
            ],
          },
        }],
      };
    }).model,
  });
  const { proposalId } = await startOrganise(storage, work);
  await waitForJob(proposalId);
  const p = await mustGetProposal(storage, proposalId);
  assert.equal(p.status, 'ready', p.error ?? '');
  assert.equal(p.kind, 'organise');

  // The private node reached the AI only as its kind and id.
  assert.ok(!seen.join('').includes('Salary talk'));
  assert.ok(seen.join('').includes(`${ids.pay}: Private event`));

  const labels = p.items.map((i) => i.label);
  assert.deepEqual(labels, [
    'Move Ingest step into Sidera app',
    'Move 3D map into Sidera app',
    'New group: Bugs (2 nodes)',
    'Bugs —PART_OF→ Work',
    'Move Map too small on phone into Bugs',
    'Move Zoom on iPhone into Bugs',
  ]);

  const { result } = await acceptProposal(storage, proposalId, p.items.map((i) => i.id));
  assert.match(result.change.summary, /^Organise: .*\(1 group, 4 nodes moved\)$/);
  const bugs = storage.byTitle('Bugs')!;
  assert.equal(bugs.kind, 'group');
  const partOf = (id: string) => storage.state.links.filter((l) => l.from === id && l.type === 'PART_OF').map((l) => l.to);
  assert.deepEqual(partOf(ids.bug1), [bugs.id]);
  assert.deepEqual(partOf(ids.ingest), [ids.app]);
  assert.deepEqual(partOf(ids.acme), [work], 'a node left out stays where it was');
  assert.deepEqual(partOf(bugs.id), [work]);
});

test('organise: unticking a new group keeps its members filed under the area', async () => {
  useMock({ m: scripted(() => ({ calls: [{ name: 'organise', input: { groups: [{ title: 'Bugs', members: [ids.bug1, ids.bug2] }, { useNode: ids.app, members: [ids.map] }] } }] })).model });
  const { proposalId } = await startOrganise(storage, work);
  await waitForJob(proposalId);
  const p = await mustGetProposal(storage, proposalId);
  const keep = p.items.filter((i) => !(i.op.op === 'createNode')).map((i) => i.id);
  await acceptProposal(storage, proposalId, keep);
  assert.equal(storage.byTitle('Bugs'), undefined);
  assert.ok(storage.state.links.some((l) => l.from === ids.bug1 && l.to === work), 'the area link was not removed');
  assert.ok(storage.state.links.some((l) => l.from === ids.map && l.to === ids.app));
  assert.ok(!storage.state.links.some((l) => l.from === ids.map && l.to === work));
});

test('organise: too few nodes is refused before any AI call', async () => {
  useMock({ m: scripted(() => { throw new Error('should not be called'); }).model });
  const health = storage.byTitle('Health')!.id;
  await assert.rejects(startOrganise(storage, health), (e: AiError) => e.code === 'invalid' && /nothing to sort/.test(e.message));
});

test('groups: ingest files a new node into a group named "Area › Group"', async () => {
  const g = storage.addNode({ title: 'Bugs', kind: 'group' });
  storage.addLink(g.id, work, 'PART_OF');
  assert.match(proposeSystem(await storage.meta(), 'ingest'), /Groups inside areas \(sub-categories\): Work › Bugs/);
  const built = await buildItems(storage, [{ newNodes: [
    { ref: 'tmp:a', title: 'Crash on start', kind: 'issue', area: 'Work › Bugs' },
    { ref: 'tmp:b', title: 'Login fails', kind: 'issue', area: 'Bugs' },
  ] }], { sourceId: null, sourceText: null });
  const links = built.items.filter((i) => i.op.op === 'createLink').map((i) => i.op.op === 'createLink' ? i.op.to : '');
  assert.deepEqual(links, [g.id, g.id]);
});
