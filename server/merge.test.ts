// Merge helpers (web/src/merge.ts) and end-to-end merge/undo through Storage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMergeChange, postMergePatch, resolveMergeTitle } from '../web/src/merge.ts';
import { withStorage } from './storage/testkit.ts';

test('resolveMergeTitle prefers the passed title and falls back to the loaded graph', () => {
  const loaded = new Map([['n_1', { title: 'From map' }]]);
  assert.equal(resolveMergeTitle('n_1', 'From card', loaded), 'From card');
  assert.equal(resolveMergeTitle('n_1', undefined, loaded), 'From map');
  assert.equal(resolveMergeTitle('n_missing', 'Off-map node', loaded), 'Off-map node');
  assert.equal(resolveMergeTitle('n_missing', undefined, loaded), null);
});

test('buildMergeChange builds the mergeNodes op, summary and Undo toast text', () => {
  const plan = buildMergeChange('n_old', 'Morning run', { id: 'n_keep', title: 'Run 5k' });
  assert.equal(plan.summary, 'Merged "Morning run" into "Run 5k"');
  assert.equal(plan.toast, 'Merged "Morning run" into "Run 5k".');
  assert.deepEqual(plan.ops, [{ op: 'mergeNodes', keepId: 'n_keep', removeId: 'n_old' }]);
});

test('postMergePatch switches the Simple node card to the kept node and clears stale selection', () => {
  assert.deepEqual(postMergePatch('simple', 'n_old', 'n_keep', 'n_old'), { nodeCardId: 'n_keep', selectedId: null });
  assert.deepEqual(postMergePatch('simple', 'n_old', 'n_keep', null), { nodeCardId: 'n_keep' });
  assert.deepEqual(postMergePatch('simple', 'n_old', 'n_keep', 'n_other'), { nodeCardId: 'n_keep' });
  assert.equal(postMergePatch('full', 'n_old', 'n_keep', 'n_old'), null);
});

test('merging a node moves its notes and entries onto the kept node and undoes cleanly', async () => {
  await withStorage(async (box) => {
    const made = await box.storage.applyChange({
      actor: 'user',
      summary: 'Seed two nodes',
      ops: [
        { op: 'createNode', tempId: 'tmp:a', title: 'Morning walk', kind: 'habit', notes: 'Around the park' },
        { op: 'createNode', tempId: 'tmp:b', title: 'Daily walk', kind: 'habit', notes: 'Before breakfast' },
        { op: 'addEntry', nodeId: 'tmp:a', date: '2026-12-10', text: '30 minutes' },
      ],
    });
    const a = made.idMap['tmp:a'];
    const b = made.idMap['tmp:b'];

    const plan = buildMergeChange(a, 'Morning walk', { id: b, title: 'Daily walk' });
    const merged = await box.storage.applyChange({ actor: 'user', summary: plan.summary, ops: plan.ops });
    assert.equal(await box.storage.getNode(a), null);
    const kept = await box.storage.getNode(b);
    assert.ok(kept);
    assert.match(kept.node.notes, /Before breakfast/);
    assert.match(kept.node.notes, /Around the park/);
    assert.equal(kept.entries.length, 1);

    await box.storage.undo(merged.change.id);
    const restoredA = await box.storage.getNode(a);
    const restoredB = await box.storage.getNode(b);
    assert.ok(restoredA);
    assert.ok(restoredB);
    assert.equal(restoredA.entries.length, 1);
    assert.equal(restoredB.entries.length, 0);
  });
});
