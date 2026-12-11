import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApiError, ApplyResult, StaleList, StaleSnooze } from '../shared/types.ts';
import { FakeStorage } from './ai/testing/fake-storage.ts';
import { buildApp } from './main.ts';
import { snooze, staleThings, unsnooze } from './stale.ts';
import { withStorage } from './storage/testkit.ts';

const DAY = 86_400_000;
const NOW = new Date('2026-12-11T10:00:00.000Z');
const ago = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();

/** A FakeStorage node last edited `days` ago. */
function aged(fs: FakeStorage, title: string, kind: string, days: number, status: 'active' | 'paused' | 'done' | 'rejected' | null = null) {
  const n = fs.addNode({ title, kind, status });
  n.createdAt = ago(days + 5);
  n.updatedAt = ago(days);
  return n;
}

test('lists open tasks and issues untouched for 14 days, oldest first', async () => {
  const fs = new FakeStorage();
  const old = aged(fs, 'Renew passport', 'task', 40, 'active');
  const issue = aged(fs, 'Leaking tap', 'issue', 20);
  aged(fs, 'Fresh task', 'task', 3);
  aged(fs, 'Just under', 'task', 13);
  aged(fs, 'Finished', 'task', 40, 'done');
  aged(fs, 'Dropped', 'issue', 40, 'rejected');
  aged(fs, 'Parked on purpose', 'task', 40, 'paused');
  aged(fs, 'Old note', 'note', 40);

  // A recent log entry or link counts as a touch, even though the node itself was not edited.
  const logged = aged(fs, 'Logged lately', 'task', 30);
  fs.addEntry(logged.id, '2026-12-01', 'Called them').createdAt = ago(10);
  const linked = aged(fs, 'Linked lately', 'issue', 30);
  fs.addLink(linked.id, fs.byTitle('Health')!.id, 'PART_OF').createdAt = ago(2);
  // An old entry does not save it.
  const oldEntry = aged(fs, 'Logged long ago', 'task', 60);
  fs.addEntry(oldEntry.id, '2026-10-20', 'Started').createdAt = ago(55);

  const res = await staleThings(fs, NOW);
  assert.equal(res.days, 14);
  assert.deepEqual(res.items.map((s) => s.node.title), ['Logged long ago', 'Renew passport', 'Leaking tap']);
  assert.equal(res.total, 3);
  assert.equal(res.snoozed, 0);
  // The old entry's own date (20 October) is later than the edit 60 days ago, so it counts from there.
  assert.equal(res.items[0].lastTouched, new Date('2026-10-20T00:00:00').toISOString());
  assert.equal(res.items[1].idleDays, 40);
  assert.equal(res.items[2].node.id, issue.id);

  // The limit cuts the list but not the total.
  const one = await staleThings(fs, NOW, { limit: 1 });
  assert.equal(one.items.length, 1);
  assert.equal(one.total, 3);
});

test('an entry dated in the future does not hide a stale task forever', async () => {
  const fs = new FakeStorage();
  const t = aged(fs, 'Book dentist', 'task', 30);
  fs.addEntry(t.id, '2027-03-01', 'Planned').createdAt = ago(30);
  const res = await staleThings(fs, NOW);
  // Counted as touched now, so not stale today.
  assert.equal(res.total, 0);
});

test('snooze hides an item until it runs out, and unsnooze brings it back', async () => {
  const fs = new FakeStorage();
  const t = aged(fs, 'Fix bike', 'task', 30);
  aged(fs, 'Sort tax papers', 'task', 25);

  const s = await snooze(fs, t.id, NOW);
  assert.equal(s.until, new Date(NOW.getTime() + 14 * DAY).toISOString());
  let res = await staleThings(fs, NOW);
  assert.deepEqual(res.items.map((x) => x.node.title), ['Sort tax papers']);
  assert.equal(res.snoozed, 1);

  // Fifteen days on, the snooze has ended and is cleaned away.
  res = await staleThings(fs, new Date(NOW.getTime() + 15 * DAY));
  assert.deepEqual(res.items.map((x) => x.node.title), ['Fix bike', 'Sort tax papers']);
  assert.equal(res.snoozed, 0);
  assert.equal(await fs.getDoc('stale-snooze', t.id), null);

  await snooze(fs, t.id, NOW, 3);
  await unsnooze(fs, t.id);
  assert.equal((await staleThings(fs, NOW)).total, 2);

  await assert.rejects(snooze(fs, 'n_missing', NOW), /no node/);
  await assert.rejects(snooze(fs, t.id, NOW, 0), /whole number from 1 to 365/);
  await assert.rejects(snooze(fs, t.id, NOW, 1.5), /whole number/);
});

test('stale routes on a real database: Done and Drop go through History, Snooze does not', async () => {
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
    const made = (await call<ApplyResult>('POST', '/api/changes', {
      summary: 'Add things to do',
      ops: [
        { op: 'createNode', tempId: 'tmp:a', title: 'Call the bank', kind: 'task', status: 'active' },
        { op: 'createNode', tempId: 'tmp:b', title: 'Squeaky door', kind: 'issue' },
        { op: 'createNode', tempId: 'tmp:c', title: 'A note', kind: 'note' },
      ],
    }));
    const a = made.idMap['tmp:a'];
    const b = made.idMap['tmp:b'];

    // Made just now, so nothing is stale today.
    assert.deepEqual(await call<StaleList>('GET', '/api/stale'), { days: 14, total: 0, snoozed: 0, items: [] });

    // Three weeks on, both things to do are stale; the note is not.
    const later = new Date(Date.now() + 21 * DAY);
    assert.deepEqual((await staleThings(box.storage, later)).items.map((s) => s.node.title).sort(), ['Call the bank', 'Squeaky door']);

    // Snooze over HTTP leaves History alone. The default 14 days would have ended by `later`, so ask for 30.
    const changesBefore = (await box.storage.listChanges()).length;
    const s = await call<StaleSnooze>('POST', `/api/stale/${a}/snooze`, { days: 30 });
    assert.equal(s.nodeId, a);
    assert.ok(Date.parse(s.until) > later.getTime());
    assert.deepEqual((await staleThings(box.storage, later)).items.map((x) => x.node.id), [b]);
    assert.equal((await box.storage.listChanges()).length, changesBefore);
    await call('DELETE', `/api/stale/${a}/snooze`);
    assert.equal((await staleThings(box.storage, later)).total, 2);

    // Done is an ordinary status change: it leaves the list, and Undo brings it back.
    const done = await call<ApplyResult>('POST', '/api/changes', { summary: 'Done: Call the bank', ops: [{ op: 'updateNode', id: a, patch: { status: 'done' } }] });
    assert.deepEqual((await staleThings(box.storage, later)).items.map((x) => x.node.id), [b]);
    await call('POST', `/api/changes/${done.change.id}/undo`);
    assert.equal((await staleThings(box.storage, later)).total, 2);

    // Drop sets the status to rejected, and it leaves the list the same way.
    await call<ApplyResult>('POST', '/api/changes', { summary: 'Dropped: Squeaky door', ops: [{ op: 'updateNode', id: b, patch: { status: 'rejected' } }] });
    assert.deepEqual((await staleThings(box.storage, later)).items.map((x) => x.node.id), [a]);

    assert.equal((await call<ApiError>('POST', `/api/stale/${a}/snooze`, { days: 'soon' }, 400)).code, 'invalid');
    assert.equal((await call<ApiError>('POST', `/api/stale/${a}/snooze`, { days: 400 }, 400)).code, 'invalid');
    assert.equal((await call<ApiError>('POST', '/api/stale/n_nothere/snooze', {}, 404)).code, 'not_found');
  });
});
