import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ApiError, ApplyResult, DueList, GraphExport, Op, Proposal, StaleList } from '../shared/types.ts';
import { daysUntil, dueWords, laterDate } from '../web/src/dueText.ts';
import { FakeStorage } from './ai/testing/fake-storage.ts';
import { acceptProposal, buildItems, newProposal, saveProposal } from './ai/proposals.ts';
import { dueThings } from './due.ts';
import { buildApp } from './main.ts';
import { redactNode } from './privacy.ts';
import { staleThings } from './stale.ts';
import { withStorage } from './storage/testkit.ts';

const TODAY = '2026-12-13';

test('lists open tasks and issues that are overdue or due within a week, soonest first', async () => {
  const fs = new FakeStorage();
  fs.addNode({ title: 'Renew passport', kind: 'task', status: 'active', due: '2026-12-01' });
  fs.addNode({ title: 'Leaking tap', kind: 'issue', due: '2026-12-13' });
  fs.addNode({ title: 'Book the hall', kind: 'task', due: '2026-12-20' });
  fs.addNode({ title: 'A day too far', kind: 'task', due: '2026-12-21' });
  fs.addNode({ title: 'Finished', kind: 'task', status: 'done', due: '2026-12-14' });
  fs.addNode({ title: 'Dropped', kind: 'issue', status: 'rejected', due: '2026-12-14' });
  fs.addNode({ title: 'Parked', kind: 'task', status: 'paused', due: '2026-12-14' });
  fs.addNode({ title: 'Not a thing to do', kind: 'note', due: '2026-12-14' });
  fs.addNode({ title: 'No date', kind: 'task' });

  const res = await dueThings(fs, TODAY);
  assert.deepEqual(res.items.map((d) => [d.node.title, d.daysLeft]), [['Renew passport', -12], ['Leaking tap', 0], ['Book the hall', 7]]);
  assert.equal(res.total, 3);
  assert.equal(res.days, 7);
  assert.equal(res.today, TODAY);

  // A longer look ahead takes in the rest; a limit cuts the list but not the total.
  const far = await dueThings(fs, TODAY, { days: 3650, limit: 2 });
  assert.equal(far.total, 4);
  assert.equal(far.items.length, 2);
  // "Today only" keeps what is overdue.
  assert.equal((await dueThings(fs, TODAY, { days: 0 })).total, 2);
});

test('gone quiet leaves out anything with a due date', async () => {
  const fs = new FakeStorage();
  const old = new Date(Date.now() - 40 * 86_400_000).toISOString();
  for (const [title, due] of [['Has a date', '2027-06-01'], ['No date', null]] as const) {
    const n = fs.addNode({ title, kind: 'task', due });
    n.createdAt = n.updatedAt = old;
  }
  assert.deepEqual((await staleThings(fs)).items.map((s) => s.node.title), ['No date']);
});

test('plain words for due dates', () => {
  assert.equal(laterDate('2026-12-28', 7), '2027-01-04');
  assert.equal(daysUntil(TODAY, '2026-12-10'), -3);
  assert.equal(dueWords('2026-12-10', TODAY), '3 days overdue');
  assert.equal(dueWords('2026-12-12', TODAY), 'due yesterday');
  assert.equal(dueWords('2026-12-13', TODAY), 'due today');
  assert.equal(dueWords('2026-12-14', TODAY), 'due tomorrow');
  assert.match(dueWords('2026-12-16', TODAY), /^due \S+day$/);
  assert.match(dueWords('2027-03-02', TODAY), /2027/);
  assert.match(dueWords('2026-09-01', TODAY), /^overdue since /);
});

test('the AI can suggest a due date on a task, and only a real date on something to do', async () => {
  const fs = new FakeStorage();
  const tax = fs.addNode({ title: 'File the taxes', kind: 'task', due: '2026-12-20' });
  const built = await buildItems(
    fs,
    [
      {
        newNodes: [
          { ref: 'tmp:a', title: 'Renew the passport', kind: 'task', due: '2027-01-15' },
          { ref: 'tmp:b', title: 'A thought', kind: 'note', due: '2027-01-15' },
          { ref: 'tmp:c', title: 'Fix the gate', kind: 'issue', due: '2026-02-30' },
        ],
        edits: [{ id: tax.id, due: '2027-01-05' }],
      },
    ],
    { sourceId: null, sourceText: null },
  );
  const ops = built.items.map((i) => i.op);
  assert.deepEqual(ops.map((o) => (o.op === 'createNode' ? (o.due ?? null) : o.op === 'updateNode' ? o.patch : o.op)), [
    '2027-01-15', null, null, { due: '2027-01-05' },
  ]);
  assert.match(built.items[0].label, /\(due 2027-01-15\)$/);
  assert.match(built.items[3].label, /due → 2027-01-05/);
  assert.equal(built.notes.filter((n) => /due date/i.test(n)).length, 2);

  const p: Proposal = newProposal({ id: 'p_due', kind: 'capture', sourceTitle: 'Note', profile: 'x', status: 'ready', items: built.items });
  await saveProposal(fs, p);
  await acceptProposal(fs, p.id, p.items.map((i) => i.id));
  assert.equal(fs.byTitle('Renew the passport')!.due, '2027-01-15');
  assert.equal(fs.byTitle('File the taxes')!.due, '2027-01-05');
});

test('due dates on a real database: set, undo, merge, reopen, backup, export', async () => {
  await withStorage(async (box) => {
    let app = buildApp({ storage: box.storage });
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
    const change = (ops: Op[], expect = 200) => call<ApplyResult>('POST', '/api/changes', { summary: 'A change', ops }, expect);
    const due = async (id: string) => (await box.storage.getNode(id))!.node.due;

    const made = await change([
      { op: 'createNode', tempId: 'tmp:a', title: 'Call the bank', kind: 'task', due: '2026-12-15' },
      { op: 'createNode', tempId: 'tmp:b', title: 'Ring the bank', kind: 'task' },
    ]);
    const a = made.idMap['tmp:a'];
    const b = made.idMap['tmp:b'];
    assert.equal(await due(a), '2026-12-15');
    assert.equal(await due(b), null);

    const list = await call<DueList>('GET', `/api/due?date=${TODAY}`);
    assert.deepEqual(list.items.map((d) => [d.node.id, d.due, d.daysLeft]), [[a, '2026-12-15', 2]]);
    assert.equal((await call<DueList>('GET', `/api/due?date=${TODAY}&days=1`)).total, 0);
    assert.equal((await call<ApiError>('GET', '/api/due?date=tomorrow', undefined, 400)).code, 'invalid');
    assert.equal((await call<ApiError>('GET', '/api/due?days=-1', undefined, 400)).code, 'invalid');
    assert.equal((await call<StaleList>('GET', '/api/stale')).total, 0);

    // A private node does not show the AI its date. (Read here, where settings are the test's own.)
    const secret = (await box.storage.getNode(a))!.node;
    assert.equal(redactNode('ai', { ...secret, hiddenEffective: ['ai'] }).due, null);
    assert.equal(redactNode('ai', secret).due, '2026-12-15');

    // A date that is not a real day is refused, and nothing is written.
    await change([{ op: 'updateNode', id: a, patch: { due: '2026-02-30' } }], 400);
    assert.equal(await due(a), '2026-12-15');

    const moved = await change([{ op: 'updateNode', id: a, patch: { due: '2026-12-22' } }]);
    assert.equal(await due(a), '2026-12-22');
    await call('POST', `/api/changes/${moved.change.id}/undo`);
    assert.equal(await due(a), '2026-12-15');

    const removed = await change([{ op: 'updateNode', id: a, patch: { due: null } }]);
    assert.equal(await due(a), null);
    await call('POST', `/api/changes/${removed.change.id}/undo`);
    assert.equal(await due(a), '2026-12-15');

    const gone = await change([{ op: 'deleteNode', id: a }]);
    await call('POST', `/api/changes/${gone.change.id}/undo`);
    assert.equal(await due(a), '2026-12-15');

    // Merging keeps a date the survivor did not have, and Undo takes it back off.
    const merged = await change([{ op: 'mergeNodes', keepId: b, removeId: a }]);
    assert.equal(await due(b), '2026-12-15');
    await call('POST', `/api/changes/${merged.change.id}/undo`);
    assert.equal(await due(a), '2026-12-15');
    assert.equal(await due(b), null);

    // Still there after closing and opening the database again.
    await box.reopen();
    app = buildApp({ storage: box.storage });
    assert.equal(await due(a), '2026-12-15');
    assert.equal(await due(b), null);
    const found = await box.storage.query("MATCH (n:Thing) WHERE n.due <> '' RETURN n.id AS id");
    assert.deepEqual(found.rows, [{ id: a }]);

    const backup = await box.storage.backup();
    const nodes = readFileSync(join(backup.dir, 'nodes.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { id: string; due: string | null });
    assert.equal(nodes.find((n) => n.id === a)!.due, '2026-12-15');
    assert.equal(nodes.find((n) => n.id === b)!.due, null);

    const json = await call<GraphExport>('GET', '/api/export?format=json');
    assert.equal(json.nodes.find((n) => n.id === a)!.due, '2026-12-15');
    const md = await (await app.request('/api/export')).text();
    assert.match(md, /\*task, due 2026-12-15\*/);
  });
});
