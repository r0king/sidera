import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApiError, ApplyResult, GraphNode, OnThisDay, TimelineEntry } from '../shared/types.ts';
import { buildApp } from './main.ts';
import { lookBackDates, onThisDay } from './onthisday.ts';
import { withStorage } from './storage/testkit.ts';
import type { Storage } from './storage/types.ts';
import { addDays, localDate } from './storage/util.ts';

test('looks back by weeks, months and years, skipping days a month does not have', () => {
  const back = lookBackDates('2026-03-31');
  assert.deepEqual(back.slice(0, 3), [
    { date: '2026-03-24', label: 'A week ago' },
    { date: '2026-03-17', label: '2 weeks ago' },
    { date: '2026-03-10', label: '3 weeks ago' },
  ]);
  const months = back.filter((b) => b.label.includes('month'));
  // Only months that have a 31st count.
  assert.deepEqual(months.map((b) => b.date), ['2026-01-31', '2025-12-31', '2025-10-31', '2025-08-31', '2025-07-31', '2025-05-31']);
  assert.equal(months[0].label, '2 months ago');
  const years = back.filter((b) => b.label.includes('year'));
  assert.equal(years.length, 10);
  assert.deepEqual(years[0], { date: '2025-03-31', label: 'A year ago' });
  assert.equal(years[9].date, '2016-03-31');

  const leap = lookBackDates('2028-02-29').filter((b) => b.label.includes('year'));
  assert.deepEqual(leap.map((b) => b.label), ['4 years ago', '8 years ago']);
  assert.deepEqual(lookBackDates('2026-01-15').filter((b) => b.label.includes('month')).map((b) => b.date).slice(0, 2), ['2025-12-15', '2025-11-15']);

  assert.throws(() => lookBackDates('2026-02-30'), /not a real date/);
});

test('groups entries and new nodes per earlier date, and leaves out areas', async () => {
  const node = (id: string, kind: string, createdAt: string): GraphNode => ({
    id, title: id, kind, notes: '', status: null, due: null, createdAt, updatedAt: createdAt, areaId: null, degree: 0, hiddenFrom: [], hiddenEffective: [],
  });
  const entry = (i: number, date: string): TimelineEntry => ({
    id: `e_${i}`, nodeId: 'n_run', date, text: `Entry ${i}`, value: null, unit: null, createdAt: `${date}T09:00:00.000Z`, nodeTitle: 'Run', nodeKind: 'habit',
  });
  const noon = (date: string) => new Date(`${date}T12:00:00`).toISOString();
  const nodes = [node('n_new', 'goal', noon('2026-12-04')), node('n_area', 'area', noon('2026-12-04')), node('n_old', 'note', noon('2025-12-11')), node('n_other', 'note', noon('2026-12-05'))];
  const entries = [...Array.from({ length: 10 }, (_, i) => entry(i, '2026-11-11')), entry(99, '2026-12-04')];
  const stub: Pick<Storage, 'timeline' | 'listNodes'> = {
    async listNodes(f = {}) {
      return nodes.slice(f.offset ?? 0, (f.offset ?? 0) + (f.limit ?? 200));
    },
    async timeline(f = {}) {
      return entries.filter((e) => e.date >= (f.from ?? '') && e.date <= (f.to ?? '9999')).slice(0, f.limit ?? 100);
    },
  };

  const res = await onThisDay(stub, '2026-12-11');
  assert.equal(res.date, '2026-12-11');
  assert.deepEqual(res.groups.map((g) => [g.label, g.date]), [['A week ago', '2026-12-04'], ['A month ago', '2026-11-11'], ['A year ago', '2025-12-11']]);
  const [week, month, year] = res.groups;
  assert.deepEqual(week.nodes.map((n) => n.id), ['n_new'], 'areas are left out');
  assert.deepEqual(week.entries.map((e) => e.id), ['e_99']);
  assert.equal(week.more, false);
  assert.equal(month.entries.length, 8, 'at most 8 entries a day');
  assert.equal(month.more, true);
  assert.deepEqual(year.nodes.map((n) => n.id), ['n_old']);

  assert.deepEqual((await onThisDay(stub, '2026-06-01')).groups, []);
});

test('GET /api/on-this-day reads the real graph', async () => {
  await withStorage(async (box) => {
    const app = buildApp({ storage: box.storage });
    const get = async <T>(path: string, expect = 200): Promise<T> => {
      const res = await app.request(path);
      const text = await res.text();
      assert.equal(res.status, expect, `${path} -> ${res.status} ${text}`);
      return JSON.parse(text) as T;
    };
    const today = localDate(new Date());
    const made = await box.storage.applyChange({
      actor: 'user',
      summary: 'Add a habit',
      ops: [
        { op: 'createNode', tempId: 'tmp:r', title: 'Morning run', kind: 'habit' },
        { op: 'addEntry', nodeId: 'tmp:r', date: '2026-03-03', text: 'Easy 5 km', value: 5, unit: 'km' },
        { op: 'addEntry', nodeId: 'tmp:r', date: '2025-03-10', text: 'First run of the year' },
        { op: 'addEntry', nodeId: 'tmp:r', date: '2026-03-09', text: 'Not on a look-back day' },
      ],
    }) as ApplyResult;
    const run = made.idMap['tmp:r'];

    const res = await get<OnThisDay>('/api/on-this-day?date=2026-03-10');
    assert.deepEqual(res.groups.map((g) => g.label), ['A week ago', 'A year ago']);
    assert.equal(res.groups[0].entries[0].text, 'Easy 5 km');
    assert.equal(res.groups[0].entries[0].nodeTitle, 'Morning run');
    assert.equal(res.groups[1].entries[0].nodeId, run);

    // Seen from a week ahead, today's new node shows up, and the starting areas do not.
    const ahead = await get<OnThisDay>(`/api/on-this-day?date=${addDays(today, 7)}`);
    const week = ahead.groups.find((g) => g.label === 'A week ago');
    assert.deepEqual(week?.nodes.map((n) => n.title), ['Morning run']);

    // Without a date it uses today on this machine.
    assert.equal((await get<OnThisDay>('/api/on-this-day')).date, today);
    assert.equal((await get<ApiError>('/api/on-this-day?date=2026-13-01', 400)).code, 'invalid');
  });
});
