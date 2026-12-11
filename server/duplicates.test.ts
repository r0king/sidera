import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApiError, ApplyResult, DuplicateDismissal, DuplicateList, GraphNode } from '../shared/types.ts';
import { FakeStorage } from './ai/testing/fake-storage.ts';
import { buildApp } from './main.ts';
import { dismissPair, editDistance, findPairs, likelyDuplicates, looseKey, normTitle, pairId, undismissPair } from './duplicates.ts';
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
    nodes.push({ id: `n_${i}`, title, kind: ['task', 'note', 'event'][i % 3], notes: '', status: null, createdAt: '', updatedAt: '', areaId: null, degree: 0, hiddenFrom: [], hiddenEffective: [] });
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
