// Offline Add outbox storage and formatting helpers (web/src/outboxStore.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  makeQueuedAdd,
  OUTBOX_KEY,
  outboxSentText,
  previewText,
  readOutbox,
  writeOutbox,
  type StorageLike,
} from '../web/src/outboxStore.ts';

function fakeStorage(opts: { throwOnSet?: boolean } = {}): StorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      if (opts.throwOnSet) throw new Error('QuotaExceededError');
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

test('readOutbox returns empty list when storage is missing, empty, or corrupt', () => {
  assert.deepEqual(readOutbox(null), []);
  const s = fakeStorage();
  assert.deepEqual(readOutbox(s), []);
  s.setItem(OUTBOX_KEY, '{not json');
  assert.deepEqual(readOutbox(s), []);
  s.setItem(OUTBOX_KEY, JSON.stringify({ id: 'bad' }));
  assert.deepEqual(readOutbox(s), []);
});

test('writeOutbox and readOutbox round-trip capture and ingest items and clear the key when empty', () => {
  const s = fakeStorage();
  const a = makeQueuedAdd({ route: 'capture', text: 'Bought oat milk' }, new Date('2026-12-15T10:00:00Z'));
  const b = makeQueuedAdd(
    { route: 'ingest', text: '# Notes\nLine two', title: 'Notes', filename: 'notes.md' },
    new Date('2026-12-15T10:05:00Z'),
  );
  writeOutbox([a, b], s);
  assert.ok(s.map.has(OUTBOX_KEY));

  const got = readOutbox(s);
  assert.equal(got.length, 2);
  assert.equal(got[0].route, 'capture');
  assert.equal(got[0].text, 'Bought oat milk');
  assert.equal(got[0].error, null);
  assert.equal(got[1].route, 'ingest');
  assert.equal(got[1].title, 'Notes');
  assert.equal(got[1].filename, 'notes.md');

  writeOutbox([], s);
  assert.equal(s.map.has(OUTBOX_KEY), false);
});

test('readOutbox filters out malformed entries while keeping valid ones', () => {
  const s = fakeStorage();
  s.setItem(
    OUTBOX_KEY,
    JSON.stringify([
      { id: '', route: 'capture', text: 'missing id', createdAt: '2026-12-15T10:00:00Z' },
      { id: 'q_1', route: 'other', text: 'bad route', createdAt: '2026-12-15T10:00:00Z' },
      { id: 'q_2', route: 'capture', text: '   ', createdAt: '2026-12-15T10:00:00Z' },
      { id: 'q_3', route: 'capture', text: 'Valid line', createdAt: '2026-12-15T10:00:00Z', error: 'Server rejected' },
    ]),
  );
  const got = readOutbox(s);
  assert.equal(got.length, 1);
  assert.equal(got[0].id, 'q_3');
  assert.equal(got[0].error, 'Server rejected');
});

test('writeOutbox throws a clear plain-language error when storage is blocked or full', () => {
  const item = makeQueuedAdd({ route: 'capture', text: 'Hold this' });
  assert.throws(() => writeOutbox([item], null), /cannot save unsent text locally/i);
  assert.throws(() => writeOutbox([item], fakeStorage({ throwOnSet: true })), /full or blocked/i);
});

test('previewText prefers filename or title, otherwise trims and truncates the first line', () => {
  assert.equal(previewText({ text: 'Body', title: 'My title', filename: 'notes.md' }), 'notes.md');
  assert.equal(previewText({ text: 'Body', title: 'My title', filename: null }), 'My title');
  assert.equal(previewText({ text: '  First   line\nSecond line  ' }), 'First line');
  const long = 'A'.repeat(100);
  const p = previewText({ text: long }, 20);
  assert.equal(p.length, 20);
  assert.ok(p.endsWith('…'));
});

test('outboxSentText handles singular and plural counts', () => {
  assert.equal(outboxSentText(1), 'Sent your saved note. Sidera is reading it now.');
  assert.equal(outboxSentText(3), 'Sent 3 saved notes. Sidera is reading them now.');
});
