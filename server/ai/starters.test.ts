import './testing/env.ts';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { Hono } from 'hono';
import type { ApiError, StarterQuestions } from '../../shared/types.ts';
import { aiRoutes } from '../api/ai.ts';
import { saveSettings } from '../config.ts';
import { getTalkStarters, refreshTalkStarters } from './starters.ts';
import { FakeStorage } from './testing/fake-storage.ts';
import { today } from './text.ts';

let storage: FakeStorage;

beforeEach(() => {
  storage = new FakeStorage();
  saveSettings({ memory: [], privacy: { aiSeesAll: false } });
});

function buildApp(s: FakeStorage): Hono {
  const a = new Hono();
  a.route('/', aiRoutes({ storage: s }));
  a.onError((err, c) => {
    const coded = err as Error & { code?: string; status?: number };
    return c.json<ApiError>({ error: err.message, code: coded.code ?? 'internal' }, (coded.status ?? 500) as 400);
  });
  return a;
}

test('starters: empty graph falls back to easy general starters', async () => {
  const res = await getTalkStarters(storage);
  assert.equal(res.talk.length, 3);
  assert.ok(res.talk.every((s) => s.kind === 'general'));
  assert.ok(res.ask.length >= 1);
});

test('starters: picks least-added entries, most-connected node, and quiet area; caches and invalidates on change', async () => {
  const work = storage.addNode({ id: 'n_work0001', title: 'Work', kind: 'area', notes: '' });
  const home = storage.addNode({ id: 'n_home0001', title: 'Home', kind: 'area', notes: '' });

  // Active habit with 3 entries (well logged)
  const run = storage.addNode({ id: 'n_run00001', title: 'Running', kind: 'habit', notes: '', status: 'active' });
  storage.addLink(run.id, work.id, 'PART_OF');
  storage.addEntry(run.id, today(), '3 km');
  storage.addEntry(run.id, today(), '4 km');
  storage.addEntry(run.id, today(), '5 km');

  // Active goal with 0 entries (least added!)
  const guitar = storage.addNode({ id: 'n_guit0001', title: 'Practice guitar', kind: 'goal', notes: '', status: 'active' });
  storage.addLink(guitar.id, home.id, 'PART_OF');

  // Active project with 1 entry and highest degree (most connected!)
  const demo = storage.addNode({ id: 'n_demo0001', title: 'Demo launch', kind: 'project', notes: '', status: 'active' });
  storage.addLink(demo.id, work.id, 'PART_OF');
  storage.addEntry(demo.id, today(), 'Drafted outline');
  const p1 = storage.addNode({ id: 'n_p1000001', title: 'Slides', kind: 'task', notes: '', status: 'active' });
  const p2 = storage.addNode({ id: 'n_p2000001', title: 'Script', kind: 'task', notes: '', status: 'active' });
  storage.addLink(p1.id, work.id, 'PART_OF');
  storage.addLink(p2.id, work.id, 'PART_OF');
  storage.addLink(p1.id, demo.id, 'USES');
  storage.addLink(p2.id, demo.id, 'USES');
  storage.addLink(run.id, demo.id, 'SUPPORTS');

  const first = await getTalkStarters(storage);
  assert.ok(first.talk.some((s) => s.kind === 'least_entries' && s.nodeId === guitar.id && s.reason === 'No entries yet'));
  assert.ok(first.talk.some((s) => s.kind === 'most_connected' && s.nodeId === demo.id));
  assert.ok(first.talk.some((s) => s.kind === 'quiet_area' && s.nodeId === home.id));
  assert.ok(first.ask.some((q) => q.includes('Demo launch')));

  // Second call returns the exact cached result (same generatedAt)
  const second = await getTalkStarters(storage);
  assert.equal(second.generatedAt, first.generatedAt);
  assert.deepEqual(second.talk, first.talk);

  // Adding a log entry to Practice guitar changes the graph signature and refreshes cache
  storage.addEntry(guitar.id, today(), '20 min chords');
  const afterEntry = await getTalkStarters(storage);
  const gStarter = afterEntry.talk.find((s) => s.nodeId === guitar.id);
  if (gStarter) assert.equal(gStarter.reason, '1 entry');

  // Explicit refresh rotates to a different variation
  const refreshed = await refreshTalkStarters(storage);
  assert.notEqual(refreshed.talk[0].question, afterEntry.talk[0].question);
});

test('starters: respects privacy marks and chat memory avoid notes', async () => {
  const health = storage.addNode({ id: 'n_hlth0001', title: 'Health', kind: 'area', notes: '' });
  const secretArea = storage.addNode({ id: 'n_priv0001', title: 'Secret', kind: 'area', notes: '', hiddenFrom: ['ai'] });
  const sec = storage.addNode({ id: 'n_secn0001', title: 'Hidden task', kind: 'task', notes: '', status: 'active', hiddenFrom: ['ai'] });
  storage.addLink(sec.id, secretArea.id, 'PART_OF');
  const workSprint = storage.addNode({ id: 'n_work0002', title: 'Work sprint', kind: 'project', notes: '', status: 'active' });
  storage.addLink(workSprint.id, health.id, 'PART_OF');
  const readMore = storage.addNode({ id: 'n_read0001', title: 'Read more', kind: 'habit', notes: '', status: 'active' });
  storage.addLink(readMore.id, health.id, 'PART_OF');

  saveSettings({ memory: [{ id: 'mem_avoid1', text: 'Do not ask about Work sprint on weekends.', createdAt: new Date().toISOString() }] });

  const app = buildApp(storage);
  const res = await app.request('/api/talk/starters');
  assert.equal(res.status, 200);
  const body = (await res.json()) as StarterQuestions;
  const allText = JSON.stringify(body);
  assert.ok(!allText.includes('Hidden task'), 'hidden node must not appear');
  assert.ok(!allText.includes('Secret'), 'hidden area must not appear');
  assert.ok(!allText.includes('Work sprint'), 'memory-avoided node must not appear');
  assert.ok(allText.includes('Read more'), 'visible allowed node is suggested');

  const refRes = await app.request('/api/talk/starters/refresh', { method: 'POST' });
  assert.equal(refRes.status, 200);
});
