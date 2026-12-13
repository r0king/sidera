import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApiError, ApplyResult, DuplicateDismissal, DuplicateList, GraphNode } from '../shared/types.ts';
import { FakeStorage } from './ai/testing/fake-storage.ts';
import { buildApp } from './main.ts';
import { dismissGroup, dismissPair, editDistance, findPairs, likelyDuplicates, looseKey, normTitle, pairId, undismissGroup, undismissPair } from './duplicates.ts';
import { createMeaningIndex, sharedWords } from './duplicates-meaning.ts';
import { hashEmbedder } from './embed/index.ts';
import { withStorage } from './storage/testkit.ts';

const titlesOf = (pairs: { a: GraphNode; b: GraphNode }[]) => pairs.map((p) => [p.a.title, p.b.title].sort().join(' | ')).sort();

test('names are compared without case, accents, punctuation or a leading "the"', () => {
  assert.equal(normTitle('  The Café — Plans! '), 'cafe plans');
  assert.equal(normTitle("Mum's birthday"), 'mums birthday');
  assert.equal(normTitle('Rock & Roll'), 'rock and roll');
  assert.equal(normTitle('A walk'), 'walk');
  assert.equal(normTitle('Theory'), 'theory');
  assert.equal(looseKey('weekly reviews'), 'review weekly');
  assert.equal(looseKey('review weekly'), 'review weekly');
  assert.equal(looseKey('glass'), 'glass');
  assert.equal(editDistance('journaling', 'journalling', 1), 1);
  assert.equal(editDistance('journaling', 'gardening', 1), 2);
  assert.equal(editDistance('abc', 'abcdef', 1), 2);
});

test('finds same and similar names, and leaves different things alone', () => {
  const fs = new FakeStorage();
  const t = (title: string, kind = 'note') => fs.addNode({ title, kind });
  t('Weekly review', 'habit');
  t('weekly review!', 'habit');
  t('Journaling', 'practice');
  t('Journalling', 'practice');
  t('Review, weekly', 'habit');
  t('Dentist', 'event');
  t('dentist', 'task'); // same name, other kind: still offered
  t('Running', 'habit');
  t('Runnings', 'note'); // loose match only, other kind: not offered
  t('Run a 5k', 'goal');
  t('Run a 6k', 'goal'); // different numbers
  t('Sam', 'person');
  t('Pam', 'person'); // too short for a near match
  t('Gardening', 'practice'); // two letters off "Journaling"
  t('health', 'note'); // same name as the Health area, but areas are never offered

  const pairs = findPairs([...fs.state.nodes.values()]);
  assert.deepEqual(titlesOf(pairs), [
    'Dentist | dentist',
    'Journaling | Journalling',
    'Review, weekly | Weekly review',
    'Weekly review | weekly review!',
  ]);
  const why = new Map(pairs.map((p) => [[p.a.title, p.b.title].sort().join(' | '), p.why]));
  assert.equal(why.get('Weekly review | weekly review!'), 'same');
  assert.equal(why.get('Journaling | Journalling'), 'similar');
  assert.equal(why.get('Review, weekly | Weekly review'), 'similar');
});

test('many copies of one name give one pair per extra copy, not every pair', () => {
  const fs = new FakeStorage([]);
  for (let i = 0; i < 10; i++) fs.addNode({ title: 'Untitled', kind: 'note' });
  const pairs = findPairs([...fs.state.nodes.values()]);
  assert.equal(pairs.length, 9);
  assert.equal(new Set(pairs.map((p) => p.a.id)).size, 1);
});

test('suggests keeping the node with more on it, and "not the same" hides a pair until taken back', async () => {
  const fs = new FakeStorage();
  const thin = fs.addNode({ title: 'Book club', kind: 'practice' });
  const rich = fs.addNode({ title: 'Book Club', kind: 'practice' });
  fs.addEntry(rich.id, '2026-12-01', 'Read chapter 3');
  fs.addNode({ title: 'Meditation', kind: 'practice' });
  const m2 = fs.addNode({ title: 'Meditations', kind: 'practice' });

  let res = await likelyDuplicates(fs);
  assert.equal(res.total, 2);
  assert.equal(res.dismissed, 0);
  // Same names first.
  assert.equal(res.pairs[0].why, 'same');
  assert.equal(res.pairs[0].id, pairId(thin.id, rich.id));
  assert.deepEqual(res.pairs[0].nodes.map((s) => s.node.id), [rich.id, thin.id]);
  assert.equal(res.pairs[0].nodes[0].entries, 1);
  assert.equal(res.pairs[1].why, 'similar');

  // With nothing to tell them apart, the older one is kept.
  const older = fs.byTitle('Meditation')!;
  older.createdAt = '2026-01-01T00:00:00.000Z';
  res = await likelyDuplicates(fs);
  assert.equal(res.pairs[1].nodes[0].node.id, older.id);

  const d = await dismissPair(fs, rich.id, thin.id);
  assert.equal(d.id, pairId(thin.id, rich.id));
  res = await likelyDuplicates(fs);
  assert.equal(res.total, 1);
  assert.equal(res.dismissed, 1);
  assert.equal(res.pairs[0].nodes[1].node.id, m2.id);

  await undismissPair(fs, thin.id, rich.id);
  assert.equal((await likelyDuplicates(fs)).total, 2);

  // A mark for a node that is gone is cleaned away.
  await dismissPair(fs, older.id, m2.id);
  fs.state.nodes.delete(m2.id);
  res = await likelyDuplicates(fs);
  assert.equal(res.dismissed, 0);
  assert.equal(await fs.getDoc('duplicate-dismissed', pairId(older.id, m2.id)), null);

  // The limit cuts the list but not the total.
  fs.addNode({ title: 'Yoga', kind: 'practice' });
  fs.addNode({ title: 'yoga', kind: 'practice' });
  const one = await likelyDuplicates(fs, { limit: 1 });
  assert.equal(one.pairs.length, 1);
  assert.equal(one.total, 2);

  await assert.rejects(dismissPair(fs, thin.id, thin.id), /same as itself/);
  await assert.rejects(dismissPair(fs, thin.id, 'n_missing'), /no node/);
});

test('stays quick on a large graph', () => {
  const nodes: GraphNode[] = [];
  const words = ['plan', 'call', 'fix', 'review', 'book', 'garden', 'budget', 'trip', 'party', 'shelf', 'car', 'tax', 'letter', 'doctor', 'gym'];
  for (let i = 0; i < 6000; i++) {
    const title = `${words[i % 15]} ${words[Math.floor(i / 15) % 15]} ${i}`;
    nodes.push({ id: `n_${i}`, title, kind: ['task', 'note', 'event'][i % 3], notes: '', status: null, due: null, createdAt: '', updatedAt: '', areaId: null, degree: 0, hiddenFrom: [], hiddenEffective: [] });
  }
  const t0 = performance.now();
  findPairs(nodes);
  const ms = performance.now() - t0;
  assert.ok(ms < 2000, `took ${Math.round(ms)} ms`);
});

test('duplicate routes on a real database: merge goes through History, "not the same" does not', async () => {
  await withStorage(async (box) => {
    const app = buildApp({ storage: box.storage });
    const call = async <T>(method: string, path: string, body?: unknown, expect = 200): Promise<T> => {
      const res = await app.request(path, {
        method,
        headers: body === undefined ? {} : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      assert.equal(res.status, expect, `${method} ${path} -> ${res.status} ${text}`);
      return JSON.parse(text) as T;
    };
    const made = await call<ApplyResult>('POST', '/api/changes', {
      summary: 'Add people',
      ops: [
        { op: 'createNode', tempId: 'tmp:a', title: 'Aunt Priya', kind: 'person' },
        { op: 'createNode', tempId: 'tmp:b', title: 'aunt priya', kind: 'person', notes: 'Lives in Pune' },
        { op: 'createNode', tempId: 'tmp:c', title: 'Cousin Ravi', kind: 'person' },
        { op: 'createLink', from: 'tmp:a', to: 'tmp:c', type: 'RELATES_TO' },
      ],
    });
    const a = made.idMap['tmp:a'];
    const b = made.idMap['tmp:b'];

    let list = await call<DuplicateList>('GET', '/api/duplicates');
    assert.equal(list.total, 1);
    // Aunt Priya has a link, so she is the one to keep.
    assert.deepEqual(list.pairs[0].nodes.map((s) => s.node.id), [a, b]);
    assert.equal(list.pairs[0].why, 'same');

    // "Not the same" leaves History alone.
    const changesBefore = (await box.storage.listChanges()).length;
    const d = await call<DuplicateDismissal>('POST', `/api/duplicates/${b}/${a}/not-same`);
    assert.equal(d.id, pairId(a, b));
    list = await call<DuplicateList>('GET', '/api/duplicates');
    assert.deepEqual([list.total, list.dismissed], [0, 1]);
    assert.equal((await box.storage.listChanges()).length, changesBefore);
    await call('DELETE', `/api/duplicates/${a}/${b}/not-same`);
    assert.equal((await call<DuplicateList>('GET', '/api/duplicates')).total, 1);

    // Merging is the ordinary op: the pair goes, the notes move across, and Undo brings it back.
    const merged = await call<ApplyResult>('POST', '/api/changes', { summary: 'Merged "aunt priya" into "Aunt Priya"', ops: [{ op: 'mergeNodes', keepId: a, removeId: b }] });
    assert.equal((await call<DuplicateList>('GET', '/api/duplicates')).total, 0);
    assert.equal((await box.storage.getNode(a))?.node.notes, 'Lives in Pune');
    await call('POST', `/api/changes/${merged.change.id}/undo`);
    assert.equal((await call<DuplicateList>('GET', '/api/duplicates')).total, 1);

    assert.equal((await call<ApiError>('POST', `/api/duplicates/${a}/${a}/not-same`, undefined, 400)).code, 'invalid');
    assert.equal((await call<ApiError>('POST', `/api/duplicates/${a}/n_nothere/not-same`, undefined, 404)).code, 'not_found');
  });
});

test('three or more look-alikes become one group, and "not the same" covers all of them', async () => {
  const fs = new FakeStorage([]);
  const copies = [1, 2, 3, 4].map((i) => fs.addNode({ title: i === 2 ? 'untitled' : 'Untitled', kind: 'note' }));
  fs.addEntry(copies[2].id, '2026-12-01', 'Has a log entry');
  const pair = [fs.addNode({ title: 'Garden shed', kind: 'project' }), fs.addNode({ title: 'garden shed', kind: 'project' })];

  let res = await likelyDuplicates(fs);
  assert.equal(res.total, 2);
  assert.equal(res.groups.length, 1);
  assert.equal(res.pairs.length, 1);
  assert.equal(res.pairs[0].id, pairId(pair[0].id, pair[1].id));
  const group = res.groups[0];
  assert.equal(group.why, 'same');
  assert.equal(group.nodes.length, 4);
  assert.equal(group.nodes[0].node.id, copies[2].id); // the one with a log entry comes first
  assert.equal(group.id, copies.map((n) => n.id).sort().join('~'));

  await dismissGroup(fs, copies.map((n) => n.id));
  res = await likelyDuplicates(fs);
  assert.equal(res.groups.length, 0);
  assert.equal(res.dismissed, 6);
  assert.equal(res.total, 1);
  await undismissGroup(fs, copies.map((n) => n.id));
  assert.equal((await likelyDuplicates(fs)).groups.length, 1);

  // Ruling out one copy leaves the other three together.
  await dismissPair(fs, copies[0].id, copies[1].id);
  res = await likelyDuplicates(fs);
  assert.equal(res.groups.length, 1);
  assert.equal(res.groups[0].nodes.length, 3);

  await assert.rejects(dismissGroup(fs, [copies[0].id]), /at least two/);
  await assert.rejects(dismissGroup(fs, [copies[0].id, 'n_missing']), /no node/);
});

test('a tangle of more than 12 stays as pairs instead of one huge group', async () => {
  const fs = new FakeStorage([]);
  for (let i = 0; i < 14; i++) fs.addNode({ title: 'Untitled', kind: 'note' });
  const res = await likelyDuplicates(fs);
  assert.equal(res.groups.length, 0);
  assert.equal(res.pairs.length, 13);
});

const NOTES_A = 'Walk to the lake every morning before work, about forty minutes, to clear my head and get some daylight';
const NOTES_B = 'Walk to the lake every morning before work, around forty minutes, to clear my head and get daylight';

test('notes that say the same thing are offered by meaning, once, in slices', async () => {
  const fs = new FakeStorage([]);
  const a = fs.addNode({ title: 'Lake walk', kind: 'habit', notes: NOTES_A });
  const b = fs.addNode({ title: 'Morning stroll', kind: 'habit', notes: NOTES_B });
  fs.addNode({ title: 'Taxes', kind: 'task', notes: 'Gather receipts and file the return with the accountant before the end of April' });
  fs.addNode({ title: 'Lake walk twin', kind: 'person', notes: NOTES_A }); // other kind: not compared
  fs.addNode({ title: 'Short', kind: 'habit', notes: 'Walk' }); // too little to compare
  fs.addNode({ title: 'Plan 2025', kind: 'goal', notes: NOTES_A });
  fs.addNode({ title: 'Plan 2026', kind: 'goal', notes: NOTES_A }); // same notes, different numbers in the names
  fs.addNode({ title: 'Same name', kind: 'note', notes: NOTES_A });
  fs.addNode({ title: 'same name', kind: 'note', notes: NOTES_A }); // already found by name, so not offered twice

  const index = createMeaningIndex(() => hashEmbedder(), { slice: 4 });
  let res = await likelyDuplicates(fs, { meaning: index });
  assert.deepEqual(res.meaning, { checked: 4, of: 8 });
  res = await likelyDuplicates(fs, { meaning: index });
  assert.deepEqual(res.meaning, { checked: 8, of: 8 });

  const byWhy = (why: string) => res.pairs.filter((p) => p.why === why).map((p) => p.nodes.map((s) => s.node.title).sort().join(' | '));
  assert.deepEqual(byWhy('meaning'), ['Lake walk | Morning stroll']);
  assert.deepEqual(byWhy('same'), ['Same name | same name']);
  assert.deepEqual(res.groups, []);

  // Not the same hides it, and the slower check is not asked for unless wanted.
  await dismissPair(fs, a.id, b.id);
  res = await likelyDuplicates(fs, { meaning: index });
  assert.equal(res.pairs.some((p) => p.why === 'meaning'), false);
  assert.equal((await likelyDuplicates(fs)).meaning, undefined);
});

test('a notes match says how close it is and which words both use', async () => {
  const fs = new FakeStorage([]);
  fs.addNode({ title: 'Lake walk', kind: 'habit', notes: NOTES_A });
  fs.addNode({ title: 'Morning stroll', kind: 'habit', notes: NOTES_B });
  fs.addNode({ title: 'Lake walk copy', kind: 'habit', notes: NOTES_A });
  fs.addNode({ title: 'Dentist', kind: 'task', notes: 'Book a check-up and cleaning with the dentist near the office' });
  fs.addNode({ title: 'Dentist visit', kind: 'task', notes: 'Book a check-up and a cleaning with the dentist near the office' });
  const res = await likelyDuplicates(fs, { meaning: createMeaningIndex(() => hashEmbedder()) });

  const dentist = res.pairs.find((p) => p.nodes.some((s) => s.node.title === 'Dentist'))!;
  assert.equal(dentist.why, 'meaning');
  assert.ok(dentist.detail && dentist.detail.closeness >= 86 && dentist.detail.closeness <= 100, JSON.stringify(dentist.detail));
  assert.ok(dentist.detail.shared.includes('dentist') && dentist.detail.shared.includes('cleaning'), dentist.detail.shared.join());
  assert.ok(!dentist.detail.shared.includes('with'), 'filler words are not offered as a reason');
  assert.ok(dentist.detail.shared.length <= 6);

  // Three look-alikes are one group; its reason is the weakest link and the words all of them share.
  assert.equal(res.groups.length, 1);
  const group = res.groups[0];
  assert.equal(group.why, 'meaning');
  assert.ok(group.detail && group.detail.closeness >= 86);
  assert.ok(group.detail.shared.includes('lake') && group.detail.shared.includes('morning'), group.detail.shared.join());

  // Names alone give no reason to show.
  const names = new FakeStorage([]);
  names.addNode({ title: 'Budget', kind: 'task' });
  names.addNode({ title: 'budget', kind: 'task' });
  const named = await likelyDuplicates(names, { meaning: createMeaningIndex(() => hashEmbedder()) });
  assert.equal(named.pairs[0].detail, undefined);

  assert.deepEqual(sharedWords('Walk to the lake, early', 'The Lake walk is early'), ['walk', 'lake', 'early']);
  assert.deepEqual(sharedWords('Walk', 'Run'), []);
});

test('vectors the database already holds are used, and only a node without one is read again', async () => {
  const fs = new FakeStorage([]);
  const a = fs.addNode({ title: 'Lake walk', kind: 'habit', notes: NOTES_A });
  const b = fs.addNode({ title: 'Morning stroll', kind: 'habit', notes: NOTES_B });
  const c = fs.addNode({ title: 'Lake walk again', kind: 'habit', notes: NOTES_A });
  const hash = hashEmbedder();
  const held = new Map<string, number[]>();
  const [va, vb] = await hash.embed([`${a.title}. ${a.notes}`, `${b.title}. ${b.notes}`]);
  held.set(a.id, va.map((x) => x * 3)); // not length 1: it is made so before comparing
  held.set(b.id, vb);
  held.set('gone', va); // not a node: ignored
  let asked: string[] = [];
  let read: string[] = [];
  const index = createMeaningIndex(
    () => ({ dims: hash.dims, embed: (texts) => { read.push(...texts); return hash.embed(texts); } }),
    { stored: async (ids) => { asked = ids; return new Map([...held].filter(([id]) => ids.includes(id))); } },
  );
  const res = await likelyDuplicates(fs, { meaning: index });
  assert.deepEqual(asked.sort(), [a.id, b.id, c.id].sort());
  assert.equal(read.length, 1, 'only the node without a stored vector is read');
  assert.match(read[0], /^Lake walk again/);
  assert.deepEqual(res.meaning, { checked: 3, of: 3 });
  assert.equal(res.groups.length + res.pairs.length > 0, true);
  const ids = [...res.groups.flatMap((g) => g.nodes), ...res.pairs.flatMap((p) => p.nodes)].map((s) => s.node.id);
  assert.ok(ids.includes(a.id) && ids.includes(b.id) && ids.includes(c.id));

  // A second look neither asks nor reads again; a changed note is looked up again.
  asked = [];
  read = [];
  await likelyDuplicates(fs, { meaning: index });
  assert.deepEqual([asked, read], [[], []]);
  b.notes = 'Totally different: reconcile the bank statements and pay the electricity bill this week';
  held.set(b.id, (await hash.embed([`${b.title}. ${b.notes}`]))[0]);
  const after = await likelyDuplicates(fs, { meaning: index });
  assert.deepEqual(asked, [b.id]);
  assert.deepEqual(read, []);
  assert.equal([...after.groups.flatMap((g) => g.nodes), ...after.pairs.flatMap((p) => p.nodes)].some((s) => s.node.id === b.id), false);

  // If the lookup fails, every note is read here instead.
  const fallback: string[] = [];
  const broken = createMeaningIndex(
    () => ({ dims: hash.dims, embed: (texts) => { fallback.push(...texts); return hash.embed(texts); } }),
    { stored: () => Promise.reject(new Error('no vectors')) },
  );
  const again = await likelyDuplicates(fs, { meaning: broken });
  assert.equal(fallback.length, 3);
  assert.equal(again.meaning?.failed, undefined);
});

test('a changed note is read again, and a failing model leaves the name matches alone', async () => {
  const fs = new FakeStorage([]);
  const a = fs.addNode({ title: 'Lake walk', kind: 'habit', notes: NOTES_A });
  fs.addNode({ title: 'Morning stroll', kind: 'habit', notes: NOTES_B });
  fs.addNode({ title: 'Budget', kind: 'task' });
  fs.addNode({ title: 'budget', kind: 'task' });
  let reads = 0;
  const counting = hashEmbedder();
  const index = createMeaningIndex(() => ({ dims: counting.dims, embed: (texts) => { reads += texts.length; return counting.embed(texts); } }));

  assert.equal((await likelyDuplicates(fs, { meaning: index })).pairs.filter((p) => p.why === 'meaning').length, 1);
  assert.equal(reads, 2);
  await likelyDuplicates(fs, { meaning: index });
  assert.equal(reads, 2); // nothing changed, nothing read
  a.notes = 'Totally different: reconcile the bank statements and pay the electricity bill this week';
  const res = await likelyDuplicates(fs, { meaning: index });
  assert.equal(reads, 3);
  assert.equal(res.pairs.filter((p) => p.why === 'meaning').length, 0);

  const broken = createMeaningIndex(() => ({ dims: 4, embed: () => Promise.reject(new Error('no model')) }));
  const failed = await likelyDuplicates(fs, { meaning: broken });
  assert.equal(failed.meaning?.failed, true);
  assert.deepEqual(failed.pairs.map((p) => p.why), ['same']);
});

test('merging a whole group is one change in History, and Undo brings every copy back', async () => {
  await withStorage(async (box) => {
    const app = buildApp({ storage: box.storage, embedder: hashEmbedder() });
    const call = async <T>(method: string, path: string, body?: unknown, expect = 200): Promise<T> => {
      const res = await app.request(path, {
        method,
        headers: body === undefined ? {} : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      assert.equal(res.status, expect, `${method} ${path} -> ${res.status} ${text}`);
      return JSON.parse(text) as T;
    };
    const made = await call<ApplyResult>('POST', '/api/changes', {
      summary: 'Add copies',
      ops: [
        { op: 'createNode', tempId: 'tmp:a', title: 'Idea box', kind: 'note', notes: 'First copy' },
        { op: 'createNode', tempId: 'tmp:b', title: 'idea box', kind: 'note', notes: 'Second copy' },
        { op: 'createNode', tempId: 'tmp:c', title: 'Idea Box', kind: 'note' },
        { op: 'createNode', tempId: 'tmp:d', title: 'Lake walk', kind: 'habit', notes: NOTES_A },
        { op: 'createNode', tempId: 'tmp:e', title: 'Morning stroll', kind: 'habit', notes: NOTES_B },
        { op: 'createNode', tempId: 'tmp:f', title: 'Friend', kind: 'person' },
        { op: 'createLink', from: 'tmp:a', to: 'tmp:f', type: 'RELATES_TO' },
        { op: 'createLink', from: 'tmp:b', to: 'tmp:f', type: 'RELATES_TO' },
        { op: 'createLink', from: 'tmp:c', to: 'tmp:f', type: 'RELATES_TO' },
      ],
    });
    const [a, b, c, d, e] = ['a', 'b', 'c', 'd', 'e'].map((k) => made.idMap[`tmp:${k}`]);

    const quick = await call<DuplicateList>('GET', '/api/duplicates');
    assert.equal(quick.meaning, undefined);
    assert.equal(quick.groups.length, 1);
    assert.deepEqual(quick.groups[0].nodes.map((s) => s.node.id).sort(), [a, b, c].sort());
    assert.equal(quick.pairs.length, 0);

    const deep = await call<DuplicateList>('GET', '/api/duplicates?meaning=1');
    assert.deepEqual(deep.meaning, { checked: 2, of: 2 }); // only the two with real notes are compared
    assert.equal(deep.total, 2);
    assert.deepEqual(deep.pairs[0].nodes.map((s) => s.node.id).sort(), [d, e].sort());
    assert.equal(deep.pairs[0].why, 'meaning');
    assert.ok(deep.pairs[0].detail && deep.pairs[0].detail.closeness >= 86);
    assert.ok(deep.pairs[0].detail.shared.includes('lake'));
    // The database holds the vectors it made when the nodes were saved, and nothing for a node without notes.
    const held = await box.storage.nodeVectors!([a, d, e, 'missing']);
    assert.deepEqual([...held.keys()].sort(), [a, d, e].sort());
    assert.ok([...held.values()].every((v) => v.length > 0 && v.every(Number.isFinite)));

    // Keep one: the other two merge into it, as one change.
    const keep = quick.groups[0].nodes[0].node.id;
    const others = [a, b, c].filter((id) => id !== keep);
    const before = (await box.storage.listChanges()).length;
    const merged = await call<ApplyResult>('POST', '/api/changes', {
      summary: 'Merged 2 others into "Idea box"',
      ops: others.map((removeId) => ({ op: 'mergeNodes', keepId: keep, removeId })),
    });
    assert.equal((await box.storage.listChanges()).length, before + 1);
    assert.equal((await call<DuplicateList>('GET', '/api/duplicates')).groups.length, 0);
    assert.equal((await box.storage.getNode(keep))?.node.degree, 1);
    for (const id of others) assert.equal(await box.storage.getNode(id), null);
    await call('POST', `/api/changes/${merged.change.id}/undo`);
    assert.equal((await call<DuplicateList>('GET', '/api/duplicates')).groups.length, 1);

    // Not the same for the group leaves History alone, and can be taken back.
    const changes = (await box.storage.listChanges()).length;
    assert.equal((await call<{ count: number }>('POST', '/api/duplicates/not-same-group', { ids: [a, b, c] })).count, 3);
    const hidden = await call<DuplicateList>('GET', '/api/duplicates');
    assert.deepEqual([hidden.groups.length, hidden.dismissed], [0, 3]);
    assert.equal((await box.storage.listChanges()).length, changes);
    await call('POST', '/api/duplicates/not-same-group/undo', { ids: [a, b, c] });
    assert.equal((await call<DuplicateList>('GET', '/api/duplicates')).groups.length, 1);
    assert.equal((await call<ApiError>('POST', '/api/duplicates/not-same-group', { ids: 'nope' }, 400)).code, 'invalid');
    assert.equal((await call<ApiError>('POST', '/api/duplicates/not-same-group', { ids: [a] }, 400)).code, 'invalid');
    assert.equal((await call<ApiError>('POST', '/api/duplicates/not-same-group', { ids: [a, 'n_nothere'] }, 404)).code, 'not_found');
  });
});

test('the meaning check stays quick at its size limit', async () => {
  const nodes: GraphNode[] = [];
  for (let i = 0; i < 1600; i++) {
    nodes.push({ id: `n_${i}`, title: `Thing ${i}`, kind: 'note', notes: `Note number ${i} about topic ${i % 40} with some more words to read here`, status: null, due: null, createdAt: '', updatedAt: `2026-01-01T00:00:${String(i % 60).padStart(2, '0')}Z`, areaId: null, degree: 0, hiddenFrom: [], hiddenEffective: [] });
  }
  const index = createMeaningIndex(() => hashEmbedder(), { slice: 5000 });
  const t0 = performance.now();
  const res = await index.scan(nodes, () => false);
  const ms = performance.now() - t0;
  assert.equal(res.of, 1500);
  assert.equal(res.checked, 1500);
  assert.ok(ms < 5000, `took ${Math.round(ms)} ms`);
});
