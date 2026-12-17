// Batch actions planners and end-to-end storage application/undo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { GraphNode, NodeDetail } from '../shared/types.ts';
import { batchAreaPlan, batchPrivacyPlan, batchStatusPlan } from '../web/src/batchOps.ts';
import { withStorage } from './storage/testkit.ts';

function node(id: string, overrides: Partial<GraphNode> = {}): GraphNode {
  return {
    id,
    title: id,
    kind: 'task',
    notes: '',
    status: 'active',
    due: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    areaId: null,
    degree: 0,
    hiddenFrom: [],
    hiddenEffective: [],
    ...overrides,
  };
}

test('batchStatusPlan skips areas and nodes already at the target status', () => {
  const area = node('n_area', { title: 'Work', kind: 'area', status: null });
  const a = node('n_a', { title: 'Task A', status: 'active' });
  const b = node('n_b', { title: 'Task B', status: 'done' });
  const c = node('n_c', { title: 'Task C', status: null });

  const plan = batchStatusPlan([area, a, b, c], 'done');
  assert.equal(plan.noopReason, undefined);
  assert.equal(plan.skippedAreas, 1);
  assert.deepEqual(plan.ops, [
    { op: 'updateNode', id: 'n_a', patch: { status: 'done' } },
    { op: 'updateNode', id: 'n_c', patch: { status: 'done' } },
  ]);
  assert.equal(plan.summary, 'Marked 2 nodes done');
  assert.equal(plan.toast, 'Marked 2 nodes done (1 area skipped).');

  const dropOne = batchStatusPlan([a], 'rejected');
  assert.equal(dropOne.summary, 'Dropped "Task A"');

  const areasOnly = batchStatusPlan([area], 'done');
  assert.equal(areasOnly.ops.length, 0);
  assert.match(areasOnly.noopReason ?? '', /Areas do not have a task status/);

  const alreadyDone = batchStatusPlan([b], 'done');
  assert.equal(alreadyDone.ops.length, 0);
  assert.match(alreadyDone.noopReason ?? '', /already done/);
});

test('batchPrivacyPlan toggles ai in hiddenFrom while preserving other audiences', () => {
  const a = node('n_a', { title: 'Alpha', hiddenFrom: ['share'] });
  const b = node('n_b', { title: 'Beta', hiddenFrom: ['ai', 'share'] });
  const inherited = node('n_c', { title: 'Gamma', hiddenFrom: [], hiddenEffective: ['ai'] });

  const hide = batchPrivacyPlan([a, b], true);
  assert.deepEqual(hide.ops, [{ op: 'updateNode', id: 'n_a', patch: { hiddenFrom: ['ai', 'share'] } }]);
  assert.equal(hide.summary, 'Hid "Alpha" from the AI');

  const show = batchPrivacyPlan([a, b], false);
  assert.deepEqual(show.ops, [{ op: 'updateNode', id: 'n_b', patch: { hiddenFrom: ['share'] } }]);
  assert.equal(show.summary, 'Let the AI see "Beta" again');

  const blockedByArea = batchPrivacyPlan([inherited], false);
  assert.equal(blockedByArea.ops.length, 0);
  assert.match(blockedByArea.noopReason ?? '', /because their area is hidden/);
});

test('batchAreaPlan replaces direct area PART_OF links and preserves other links', () => {
  const areaIds = new Set(['n_work', 'n_health']);
  const d1: NodeDetail = {
    node: node('n_1', { title: 'One', areaId: 'n_work' }),
    links: [
      { id: 'l_area', from: 'n_1', to: 'n_work', type: 'PART_OF', note: '', createdAt: '', direction: 'out', other: { id: 'n_work', title: 'Work', kind: 'area', status: null } },
      { id: 'l_grp', from: 'n_1', to: 'n_grp', type: 'PART_OF', note: '', createdAt: '', direction: 'out', other: { id: 'n_grp', title: 'Group', kind: 'group', status: null } },
      { id: 'l_sup', from: 'n_1', to: 'n_other', type: 'SUPPORTS', note: '', createdAt: '', direction: 'out', other: { id: 'n_other', title: 'Other', kind: 'goal', status: null } },
    ],
    entries: [],
    citations: [],
  };
  const d2: NodeDetail = {
    node: node('n_2', { title: 'Two', areaId: 'n_health' }),
    links: [
      { id: 'l_h', from: 'n_2', to: 'n_health', type: 'PART_OF', note: '', createdAt: '', direction: 'out', other: { id: 'n_health', title: 'Health', kind: 'area', status: null } },
    ],
    entries: [],
    citations: [],
  };

  const move = batchAreaPlan([d1, d2], areaIds, { id: 'n_health', title: 'Health' });
  assert.equal(move.noopReason, undefined);
  assert.deepEqual(move.ops, [
    { op: 'deleteLink', id: 'l_area' },
    { op: 'createLink', from: 'n_1', to: 'n_health', type: 'PART_OF' },
  ]);
  assert.equal(move.summary, 'Moved "One" to Health');

  const clear = batchAreaPlan([d1, d2], areaIds, null);
  assert.deepEqual(clear.ops, [
    { op: 'deleteLink', id: 'l_area' },
    { op: 'deleteLink', id: 'l_h' },
  ]);
  assert.equal(clear.summary, 'Removed 2 nodes from their areas');
});

test('batch plans apply and undo cleanly against GrafeoStorage', async () => {
  await withStorage(async ({ storage }) => {
    const meta = await storage.meta();
    const work = meta.areas.find((a) => a.title === 'Work')!;
    const health = meta.areas.find((a) => a.title === 'Health')!;
    const created = await storage.applyChange({
      actor: 'user',
      summary: 'Seed batch test nodes',
      ops: [
        { op: 'createNode', tempId: 'tmp:a', title: 'Batch Task A', kind: 'task', status: 'active' },
        { op: 'createNode', tempId: 'tmp:b', title: 'Batch Task B', kind: 'task', status: 'active' },
        { op: 'createLink', from: 'tmp:a', to: work.id, type: 'PART_OF' },
      ],
    });
    const idA = created.idMap['tmp:a'];
    const idB = created.idMap['tmp:b'];

    const nodes = await storage.getNodes([idA, idB]);
    const donePlan = batchStatusPlan(nodes, 'done');
    const resStatus = await storage.applyChange({ actor: 'user', summary: donePlan.summary, ops: donePlan.ops });
    assert.equal((await storage.getNode(idA))!.node.status, 'done');
    assert.equal((await storage.getNode(idB))!.node.status, 'done');

    await storage.undo(resStatus.change.id);
    assert.equal((await storage.getNode(idA))!.node.status, 'active');
    assert.equal((await storage.getNode(idB))!.node.status, 'active');

    const details = await Promise.all([storage.getNode(idA), storage.getNode(idB)]);
    const areaPlan = batchAreaPlan(
      details.filter((d): d is NodeDetail => !!d),
      new Set(meta.areas.map((a) => a.id)),
      { id: health.id, title: health.title },
    );
    const resArea = await storage.applyChange({ actor: 'user', summary: areaPlan.summary, ops: areaPlan.ops });
    assert.equal((await storage.getNode(idA))!.node.areaId, health.id);
    assert.equal((await storage.getNode(idB))!.node.areaId, health.id);

    await storage.undo(resArea.change.id);
    assert.equal((await storage.getNode(idA))!.node.areaId, work.id);
    assert.equal((await storage.getNode(idB))!.node.areaId, null);
  });
});
