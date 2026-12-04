// The privacy mark in real storage: stored, undone, inherited from the area, validated, backed up.
// Isolated settings first: canSee reads the "Claude sees everything" switch, which must not come from the real settings.json.
import '../ai/testing/env.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ApplyResult, Op } from '../../shared/types.ts';
import { canSee, effectiveHidden } from '../privacy.ts';
import { withStorage } from './testkit.ts';
import { StorageError } from './types.ts';
import type { Storage } from './types.ts';
import { readHiddenFrom } from './util.ts';

const apply = (s: Storage, ops: Op[], actor: 'user' | 'ai' = 'user'): Promise<ApplyResult> => s.applyChange({ actor, summary: 'test change', ops });

async function rejects(p: Promise<unknown>, match: RegExp) {
  await assert.rejects(p, (e: unknown) => {
    assert.ok(e instanceof StorageError, String(e));
    assert.equal(e.code, 'invalid');
    assert.match(e.message, match);
    return true;
  });
}

async function seed(s: Storage) {
  const health = (await s.meta()).areas.find((a) => a.title === 'Health')!;
  const work = (await s.meta()).areas.find((a) => a.title === 'Work')!;
  const r = await apply(s, [
    { op: 'createNode', tempId: 'tmp:p', title: 'Priya', kind: 'person', notes: 'Coach.' },
    { op: 'createNode', tempId: 'tmp:r', title: 'Running', kind: 'habit' },
    { op: 'createLink', from: 'tmp:p', to: work.id, type: 'PART_OF' },
    { op: 'createLink', from: 'tmp:r', to: health.id, type: 'PART_OF' },
  ]);
  return { health: health.id, work: work.id, priya: r.idMap['tmp:p'], running: r.idMap['tmp:r'] };
}

test('hiddenFrom defaults to [], is set sorted, survives a reopen, and is undone like any other field', async () => {
  await withStorage(async (box) => {
    const { priya } = await seed(box.storage);
    const before = (await box.storage.getNode(priya))!.node;
    assert.deepEqual(before.hiddenFrom, []);
    assert.deepEqual(before.hiddenEffective, []);

    const r = await apply(box.storage, [{ op: 'updateNode', id: priya, patch: { hiddenFrom: ['share', 'ai'] } }]);
    const after = (await box.storage.getNode(priya))!.node;
    assert.deepEqual(after.hiddenFrom, ['ai', 'share']);
    assert.deepEqual(after.hiddenEffective, ['ai', 'share']);
    assert.equal(after.updatedAt, before.updatedAt, 'marking a node private is not an edit of its content');
    assert.equal(r.change.actor, 'user');
    assert.equal((await box.storage.listChanges({ limit: 1 }))[0].id, r.change.id, 'it is in the history');

    const again = await box.reopen();
    assert.deepEqual((await again.getNode(priya))!.node.hiddenFrom, ['ai', 'share']);

    await again.undo(r.change.id);
    assert.deepEqual((await again.getNode(priya))!.node.hiddenFrom, []);

    // Setting the same value again writes nothing; a later edit of the mark makes undoing an earlier one unsafe.
    const set1 = await apply(again, [{ op: 'updateNode', id: priya, patch: { hiddenFrom: ['ai'] } }]);
    await apply(again, [{ op: 'updateNode', id: priya, patch: { hiddenFrom: [] } }]);
    await assert.rejects(again.undo(set1.change.id), (e: unknown) => e instanceof StorageError && e.code === 'conflict');
  });
});

test('an edit that changes the title and the mark together is one undoable step', async () => {
  await withStorage(async (box) => {
    const { priya } = await seed(box.storage);
    const r = await apply(box.storage, [{ op: 'updateNode', id: priya, patch: { title: 'Priya S', hiddenFrom: ['ai'] } }]);
    const n = (await box.storage.getNode(priya))!.node;
    assert.equal(n.title, 'Priya S');
    assert.deepEqual(n.hiddenFrom, ['ai']);
    await box.storage.undo(r.change.id);
    const u = (await box.storage.getNode(priya))!.node;
    assert.equal(u.title, 'Priya');
    assert.deepEqual(u.hiddenFrom, []);
  });
});

test('an area mark reaches every node in the area with no per-node writes, and lifts again', async () => {
  await withStorage(async (box) => {
    const s = box.storage;
    const { work, priya, running } = await seed(s);
    const changes = (await s.meta()).stats.changes;
    const r = await apply(s, [{ op: 'updateNode', id: work, patch: { hiddenFrom: ['ai'] } }]);
    assert.equal((await s.meta()).stats.changes, changes + 1, 'one change, however many nodes the area holds');

    const p = (await s.getNode(priya))!.node;
    assert.deepEqual(p.hiddenFrom, [], 'the node itself carries nothing');
    assert.deepEqual(p.hiddenEffective, ['ai']);
    assert.deepEqual((await s.getNode(work))!.node.hiddenEffective, ['ai'], 'an area is hidden by its own mark');
    assert.deepEqual((await s.getNode(running))!.node.hiddenEffective, [], 'another area is untouched');

    // Every read that returns nodes fills the effective set.
    assert.deepEqual((await s.getNodes([priya]))[0].hiddenEffective, ['ai']);
    assert.deepEqual((await s.listNodes({ kind: 'person' }))[0].hiddenEffective, ['ai']);
    assert.deepEqual((await s.search('Priya', { mode: 'keyword' }))[0].node.hiddenEffective, ['ai']);
    assert.deepEqual((await s.neighbours(priya, 1)).nodes.find((n) => n.id === priya)!.hiddenEffective, ['ai']);
    assert.deepEqual((await s.neighbours(priya, 1, { throughAreas: true })).nodes.find((n) => n.id === work)!.hiddenEffective, ['ai']);
    assert.deepEqual((await s.overview()).nodes.find((n) => n.id === priya)!.hiddenEffective, ['ai']);
    assert.deepEqual((await s.meta()).areas.find((a) => a.id === work)!.hiddenEffective, ['ai']);
    const path = await s.findPath(priya, work, { throughAreas: true });
    assert.deepEqual(path!.nodes.map((n) => n.hiddenEffective), [['ai'], ['ai']]);

    // A node with its own mark and an area mark has the union.
    const own = await apply(s, [{ op: 'updateNode', id: priya, patch: { hiddenFrom: ['share'] } }]);
    assert.deepEqual((await s.getNode(priya))!.node.hiddenEffective, ['ai', 'share']);

    await s.undo(own.change.id);
    await s.undo(r.change.id);
    assert.deepEqual((await s.getNode(priya))!.node.hiddenEffective, []);
  });
});

test('a node made by the AI inside a hidden area is hidden from the AI at once', async () => {
  await withStorage(async (box) => {
    const s = box.storage;
    const { work } = await seed(s);
    await apply(s, [{ op: 'updateNode', id: work, patch: { hiddenFrom: ['ai'] } }]);
    const r = await apply(
      s,
      [
        { op: 'createNode', tempId: 'tmp:x', title: 'Deck', kind: 'task' },
        { op: 'createLink', from: 'tmp:x', to: work, type: 'PART_OF' },
      ],
      'ai',
    );
    const n = (await s.getNode(r.idMap['tmp:x']))!.node;
    assert.equal(canSee('ai', n), false);
  });
});

test('bad hiddenFrom values are refused, and the AI cannot change the mark at all', async () => {
  await withStorage(async (box) => {
    const s = box.storage;
    const { priya } = await seed(s);
    const set = (v: unknown, actor: 'user' | 'ai' = 'user') => apply(s, [{ op: 'updateNode', id: priya, patch: { hiddenFrom: v as never } }], actor);
    await rejects(set(['everyone']), /only hold/);
    await rejects(set(['ai', 'ai']), /twice/);
    await rejects(set('ai'), /must be a list/);
    await rejects(set(null), /must be a list/);
    await rejects(set([1]), /only hold/);
    await rejects(set(['AI']), /only hold/);
    await rejects(set(['ai'], 'ai'), /AI cannot change who may read/);
    assert.deepEqual((await s.getNode(priya))!.node.hiddenFrom, [], 'nothing was written');
    await set([]);
  });
});

test('the mark follows a merge: the node that is kept is hidden from whatever the merged one was', async () => {
  await withStorage(async (box) => {
    const s = box.storage;
    const { priya, running } = await seed(s);
    await apply(s, [{ op: 'updateNode', id: priya, patch: { hiddenFrom: ['ai'] } }]);
    const r = await apply(s, [{ op: 'mergeNodes', keepId: running, removeId: priya }]);
    assert.deepEqual((await s.getNode(running))!.node.hiddenFrom, ['ai']);
    assert.match((await s.getNode(running))!.node.notes, /Coach/);
    await s.undo(r.change.id);
    assert.deepEqual((await s.getNode(running))!.node.hiddenFrom, []);
    assert.deepEqual((await s.getNode(priya))!.node.hiddenFrom, ['ai']);
  });
});

test('the plain-text backup carries the mark; a node from before the mark reads as []', async () => {
  await withStorage(async (box) => {
    const { priya, running } = await seed(box.storage);
    await apply(box.storage, [{ op: 'updateNode', id: priya, patch: { hiddenFrom: ['ai'] } }]);
    const b = await box.storage.backup();
    const rows = readFileSync(join(b.dir, 'nodes.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.deepEqual(rows.find((r) => r.id === priya).hiddenFrom, ['ai']);
    assert.deepEqual(rows.find((r) => r.id === running).hiddenFrom, []);
  });
  for (const old of [undefined, null, '', 'garbage', '{}', '["nope"]']) assert.deepEqual(readHiddenFrom(old), []);
  assert.deepEqual(readHiddenFrom('["share","ai"]'), ['ai', 'share']);
});

test('effectiveHidden: own plus the area, sorted, a missing mark is empty', () => {
  assert.deepEqual(effectiveHidden({}), []);
  assert.deepEqual(effectiveHidden({ hiddenFrom: ['share'] }, { hiddenFrom: ['ai'] }), ['ai', 'share']);
  assert.deepEqual(effectiveHidden({ hiddenFrom: ['ai'] }, { hiddenFrom: ['ai'] }), ['ai']);
  assert.deepEqual(effectiveHidden({ hiddenFrom: null }, null), []);
  assert.equal(canSee('share', { hiddenFrom: ['ai'] }), true);
  assert.equal(canSee('ai', { hiddenFrom: [], hiddenEffective: ['ai'] }), false);
});
