import '../ai/testing/env.ts';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { beforeEach, test } from 'node:test';
import { Hono } from 'hono';
import type { PushPayload } from '../../shared/api.ts';
import type { ApiError, Checkin, CheckinRun, PushDevice, ScheduleSettings, ScheduleView } from '../../shared/types.ts';
import { FakeStorage } from '../ai/testing/fake-storage.ts';
import { defaultSchedule, getSettings, paths, saveSettings } from '../config.ts';
import { notifyAll } from '../push/push.ts';
import type { PushSender, PushTarget } from '../push/push.ts';
import { startScheduler } from '../schedule/scheduler.ts';
import { scheduleRoutes } from './schedule.ts';

class FakeSender implements PushSender {
  sent: { target: PushTarget; payload: PushPayload }[] = [];
  failWith = new Map<string, number>();
  async send(target: PushTarget, payload: string) {
    const status = this.failWith.get(target.endpoint);
    if (status) throw Object.assign(new Error(`push service said ${status}`), { statusCode: status });
    this.sent.push({ target, payload: JSON.parse(payload) });
  }
}

let storage: FakeStorage;
let sender: FakeSender;
let app: Hono;
let clock: Date;
const at = (day: number, h: number, m = 0, s = 0) => new Date(2026, 10, day, h, m, s, 0); // 2026-11-23 is a Monday

function build(): Hono {
  const a = new Hono();
  a.route('/', scheduleRoutes({ storage, push: sender }, { now: () => clock }));
  a.onError((err, c) => {
    const coded = err as Error & { code?: string; status?: number };
    return c.json<ApiError>({ error: err.message, code: coded.code ?? 'internal' }, (coded.status ?? 500) as 400);
  });
  return a;
}

beforeEach(() => {
  storage = new FakeStorage();
  sender = new FakeSender();
  clock = at(23, 7, 5);
  app = build();
  saveSettings({ schedule: structuredClone(defaultSchedule) });
});

const call = (method: string, path: string, body?: unknown) =>
  app.request(path, { method, headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari' }, body: body === undefined ? undefined : JSON.stringify(body) });
const get = (path: string) => call('GET', path);
const put = (path: string, body: unknown) => call('PUT', path, body);
const post = (path: string, body?: unknown) => call('POST', path, body);
const json = async <T>(r: Response) => (await r.json()) as T;

const valid = (): ScheduleSettings => structuredClone(defaultSchedule);

const SUB = { endpoint: 'https://push.example.test/send/abc123', keys: { p256dh: 'BPublicKeyPlaceholder', auth: 'authSecret1' } };

// ------------------------------------------------------------------ schedule

test('GET /api/schedule: the defaults, all off, with devices, a time zone and the local time', async () => {
  const v = await json<ScheduleView>(await get('/api/schedule'));
  assert.equal(v.paused, false);
  assert.deepEqual(v.talk, { autoApply: false, about: '' });
  assert.equal(v.checkins.length, 4);
  assert.ok(v.checkins.every((c) => !c.enabled));
  assert.deepEqual(v.devices, []);
  assert.equal(v.now, '07:05');
  assert.equal(typeof v.timezone, 'string');
  assert.ok(v.timezone.length > 0);
});

test('PUT /api/schedule saves to settings.json, assigns ids, sorts days, and reads back', async () => {
  const body = valid();
  body.paused = true;
  body.talk = { autoApply: true, about: '  Ask about sleep.  ' };
  body.checkins[0].enabled = true;
  body.checkins.push({ name: 'Lunch', kind: 'talk', enabled: true, time: '12:00', days: [5, 1], focus: 'Lunch.', notify: false } as Checkin);
  const res = await put('/api/schedule', body);
  assert.equal(res.status, 200);
  const v = await json<ScheduleView>(res);
  assert.equal(v.paused, true);
  assert.equal(v.talk.about, 'Ask about sleep.');
  const lunch = v.checkins.at(-1)!;
  assert.match(lunch.id, /^k_[a-z0-9]{8}$/);
  assert.deepEqual(lunch.days, [1, 5]);
  assert.equal(v.checkins[0].enabled, true);
  const onDisk = JSON.parse(readFileSync(paths.settings, 'utf8'));
  assert.equal(onDisk.schedule.paused, true);
  assert.equal(onDisk.schedule.checkins.length, 5);
  assert.deepEqual(await json(await get('/api/schedule')), v);
  // removing check-ins replaces the list wholesale
  body.checkins = body.checkins.slice(0, 1);
  assert.equal((await json<ScheduleView>(await put('/api/schedule', body))).checkins.length, 1);
  assert.equal(getSettings().schedule.checkins.length, 1);
});

test('PUT /api/schedule: strict validation with plain messages', async () => {
  const bad = async (mutate: (b: ScheduleSettings) => void, expected: RegExp) => {
    const b = valid();
    mutate(b);
    const res = await put('/api/schedule', b);
    assert.equal(res.status, 400, expected.source);
    const e = await json<ApiError>(res);
    assert.equal(e.code, 'invalid');
    assert.match(e.error, expected);
  };
  await bad((b) => { b.checkins[0].time = '24:00'; }, /time must look like 08:30/);
  await bad((b) => { b.checkins[0].time = '8:30'; }, /time must look like/);
  await bad((b) => { b.checkins[0].time = '12:60'; }, /time must look like/);
  await bad((b) => { b.checkins[0].days = []; }, /at least one day/);
  await bad((b) => { b.checkins[0].days = [1, 1]; }, /listed twice/);
  await bad((b) => { b.checkins[0].days = [7]; }, /0 \(Sunday\) to 6/);
  await bad((b) => { b.checkins[0].days = [1.5]; }, /0 \(Sunday\) to 6/);
  await bad((b) => { b.checkins[0].name = '   '; }, /needs a name/);
  await bad((b) => { b.checkins[0].name = 'x'.repeat(61); }, /60 characters/);
  await bad((b) => { b.checkins[0].focus = 'x'.repeat(501); }, /focus is too long/);
  await bad((b) => { b.talk.about = 'x'.repeat(2001); }, /too long/);
  await bad((b) => { (b.checkins[0] as any).kind = 'chat'; }, /"talk" or "digest"/);
  await bad((b) => { b.checkins[1].id = b.checkins[0].id; }, /share the id/);
  await bad((b) => { b.checkins[0].id = 'nope'; }, /id is not valid/);
  await bad((b) => { for (let i = 0; i < 17; i++) b.checkins.push({ ...b.checkins[0], id: `k_extra${String(i).padStart(3, '0')}` }); }, /at most 20/);
  await bad((b) => { (b as any).paused = 'yes'; }, /paused must be true or false/);
  await bad((b) => { (b.checkins[0] as any).enabled = 1; }, /enabled must be true or false/);
  assert.equal(getSettings().schedule.checkins.length, 4, 'nothing was saved by the failures');
  assert.equal((await put('/api/schedule', valid())).status, 200);
  assert.equal((await call('PUT', '/api/schedule', undefined)).status, 400);
  // the edge values are fine
  const edge = valid();
  edge.checkins[0].time = '00:00';
  edge.checkins[1].time = '23:59';
  edge.checkins[0].name = 'x'.repeat(60);
  edge.checkins[0].focus = 'x'.repeat(500);
  edge.talk.about = 'x'.repeat(2000);
  assert.equal((await put('/api/schedule', edge)).status, 200);
});

// ------------------------------------------------------------------ runs

test('run now works whatever the time or switches, skip dismisses, and listing defaults to waiting runs, newest first', async () => {
  saveSettings({ schedule: { ...defaultSchedule, paused: true } });
  const first = await post('/api/checkins/k_evening0/run');
  assert.equal(first.status, 200);
  const r1 = await json<CheckinRun>(first);
  assert.match(r1.id, /^r_[a-z0-9]{8}$/);
  assert.equal(r1.checkinId, 'k_evening0');
  assert.equal(r1.name, 'Evening review');
  assert.equal(r1.kind, 'talk');
  assert.equal(r1.status, 'due');
  assert.equal(r1.threadId, null);
  assert.equal(r1.dueAt, clock.toISOString());
  assert.match(r1.focus, /How the day went/);
  assert.equal(sender.sent.length, 0, 'run now does not notify');

  clock = at(23, 7, 6);
  const r2 = await json<CheckinRun>(await post('/api/checkins/k_evening0/run'));
  clock = at(23, 7, 7);
  const r3 = await json<CheckinRun>(await post('/api/checkins/k_digest00/run'));
  assert.equal(r3.kind, 'digest');
  // making a new run of a check-in skips its earlier waiting one
  const due = await json<CheckinRun[]>(await get('/api/runs'));
  assert.deepEqual(due.map((r) => r.id), [r3.id, r2.id]);
  assert.deepEqual((await json<CheckinRun[]>(await get('/api/runs?status=skipped'))).map((r) => r.id), [r1.id]);

  const skipped = await json<CheckinRun>(await post(`/api/runs/${r2.id}/skip`));
  assert.equal(skipped.status, 'skipped');
  assert.equal((await post(`/api/runs/${r2.id}/skip`)).status, 200, 'skipping twice is harmless');
  assert.deepEqual((await json<CheckinRun[]>(await get('/api/runs'))).map((r) => r.id), [r3.id]);
  assert.equal((await json<CheckinRun[]>(await get('/api/runs?limit=1&status=skipped'))).length, 1);

  assert.equal((await post('/api/checkins/k_nothing0/run')).status, 404);
  assert.equal((await post('/api/runs/r_nothing0/skip')).status, 404);
  assert.equal((await get('/api/runs?status=bogus')).status, 400);
  await storage.putDoc('runs', r3.id, { ...r3, status: 'started', threadId: 't_x' });
  assert.equal((await post(`/api/runs/${r3.id}/skip`)).status, 409);
});

// ------------------------------------------------------------------ scheduler

function enable(...ids: string[]) {
  saveSettings({ schedule: { ...defaultSchedule, checkins: defaultSchedule.checkins.map((c) => ({ ...c, enabled: ids.includes(c.id) })) } });
}
const subscribeOne = async (endpoint = SUB.endpoint) => json<PushDevice>(await post('/api/push/subscribe', { subscription: { ...SUB, endpoint } }));
const never = 3_600_000;

test('the scheduler makes one run per slot, notifies every device once, and never repeats', async () => {
  enable('k_morning0');
  await subscribeOne();
  await subscribeOne('https://push.example.test/send/second');
  clock = at(23, 8, 29, 50);
  const s = startScheduler({ storage, push: sender }, { now: () => clock, sender, intervalMs: never });
  await s.first;
  assert.equal((await storage.listDocs('runs')).length, 0, 'nothing due yet');
  clock = at(23, 8, 30, 20);
  const made = await s.tick();
  assert.equal(made.length, 1);
  const run = (await storage.getDoc<CheckinRun>('runs', made[0]))!;
  assert.equal(run.status, 'due');
  assert.equal(run.checkinId, 'k_morning0');
  assert.equal(run.dueAt, at(23, 8, 30).toISOString());
  assert.equal(sender.sent.length, 2);
  const payload = sender.sent[0].payload;
  assert.deepEqual(payload, { title: 'Sidera', body: 'Morning plan is ready', url: `/?run=${run.id}`, tag: 'k_morning0' });
  // ticking again, however often, makes nothing more
  for (const sec of [30, 40, 59]) { clock = at(23, 8, 30, sec); assert.deepEqual(await s.tick(), []); }
  clock = at(23, 9, 0);
  assert.deepEqual(await s.tick(), []);
  assert.equal(sender.sent.length, 2);
  // a second scheduler (a restart a minute later) does not repeat it either
  const again = startScheduler({ storage, push: sender }, { now: () => at(23, 8, 31), sender, intervalMs: never });
  assert.deepEqual(await again.first, []);
  s.stop();
  again.stop();
  assert.equal(sender.sent.length, 2);
});

test('a digest run notifies with the digest address; notify off stays silent; paused makes nothing', async () => {
  enable('k_digest00', 'k_weekrev0');
  saveSettings({ schedule: { ...getSettings().schedule, checkins: getSettings().schedule.checkins.map((c) => (c.id === 'k_weekrev0' ? { ...c, notify: false, time: '09:00' } : c)) } });
  await subscribeOne();
  clock = at(29, 8, 59, 50); // Sunday
  const s = startScheduler({ storage, push: sender }, { now: () => clock, sender, intervalMs: never });
  await s.first;
  clock = at(29, 9, 0, 10);
  assert.equal((await s.tick()).length, 2);
  assert.equal(sender.sent.length, 1);
  assert.deepEqual(sender.sent[0].payload, { title: 'Sidera', body: 'Weekly digest is ready', url: '/?tab=more&view=digest', tag: 'k_digest00' });
  s.stop();

  saveSettings({ schedule: { ...getSettings().schedule, paused: true } });
  const p = startScheduler({ storage: new FakeStorage(), push: sender }, { now: () => clock, sender, intervalMs: never });
  assert.deepEqual(await p.first, []);
  p.stop();
});

test('a slot missed while Sidera was off comes due once at start; the earlier waiting run of that check-in is skipped', async () => {
  enable('k_evening0');
  clock = at(23, 22, 0);
  const a = startScheduler({ storage, push: sender }, { now: () => clock, sender, intervalMs: never });
  assert.equal((await a.first).length, 1); // 21:00 was missed by an hour
  a.stop();
  const monday = (await storage.listDocs<CheckinRun>('runs'))[0];
  assert.equal(monday.dueAt, at(23, 21, 0).toISOString());

  clock = at(24, 22, 0);
  const b = startScheduler({ storage, push: sender }, { now: () => clock, sender, intervalMs: never });
  assert.equal((await b.first).length, 1);
  b.stop();
  const runs = await storage.listDocs<CheckinRun>('runs');
  assert.equal(runs.length, 2);
  assert.equal(runs.find((r) => r.id === monday.id)!.status, 'skipped');
  assert.equal(runs.filter((r) => r.status === 'due').length, 1);

  // a slot older than 12 hours is forgotten
  clock = at(26, 12, 0);
  const c = startScheduler({ storage, push: sender }, { now: () => clock, sender, intervalMs: never });
  assert.deepEqual(await c.first, []);
  c.stop();
});

test('a failing notification does not stop the run from being recorded, and a 500 keeps the device', async () => {
  enable('k_morning0');
  await subscribeOne();
  sender.failWith.set(SUB.endpoint, 500);
  const s = startScheduler({ storage, push: sender }, { now: () => at(23, 8, 30, 5), sender, intervalMs: never });
  assert.equal((await s.first).length, 1);
  s.stop();
  assert.equal((await storage.listDocs('push')).length, 1);
});

// ------------------------------------------------------------------ push

test('push key: made on first use, kept in .env, and only the public half is returned', async () => {
  const { publicKey } = await json<{ publicKey: string }>(await get('/api/push/key'));
  assert.match(publicKey, /^[A-Za-z0-9_-]{80,100}$/);
  assert.deepEqual(await json(await get('/api/push/key')), { publicKey });
  assert.ok(existsSync(paths.env));
  const env = readFileSync(paths.env, 'utf8');
  assert.match(env, new RegExp(`VAPID_PUBLIC_KEY=${publicKey}`));
  const privateKey = /VAPID_PRIVATE_KEY=(\S+)/.exec(env)![1];
  assert.ok(privateKey.length > 30);
  const everything = JSON.stringify([await json(await get('/api/push/key')), await json(await get('/api/schedule'))]);
  assert.ok(!everything.includes(privateKey));
});

test('subscribe: one device per endpoint, a readable label, and the endpoint never comes back', async () => {
  const a = await subscribeOne();
  assert.match(a.id, /^d_[0-9a-f]{8}$/);
  assert.equal(a.label, 'Android phone');
  assert.deepEqual(Object.keys(a).sort(), ['createdAt', 'id', 'label']);
  const again = await json<PushDevice>(await post('/api/push/subscribe', { subscription: { ...SUB, keys: { p256dh: 'NewKey', auth: 'NewAuth' } } }));
  assert.equal(again.id, a.id);
  assert.equal(again.createdAt, a.createdAt);
  const view = await json<ScheduleView>(await get('/api/schedule'));
  assert.equal(view.devices.length, 1);
  assert.doesNotMatch(JSON.stringify(view), /push\.example|p256dh|authSecret|NewKey/);
  assert.equal((await storage.listDocs('push')).length, 1);
  const named = await json<PushDevice>(await post('/api/push/subscribe', { subscription: { ...SUB, endpoint: 'https://push.example.test/other' }, label: ' My laptop ' }));
  assert.equal(named.label, 'My laptop');
  assert.equal((await json<ScheduleView>(await get('/api/schedule'))).devices.length, 2);

  assert.equal((await post('/api/push/subscribe', { subscription: { endpoint: 'http://insecure.test/x', keys: SUB.keys } })).status, 400);
  assert.equal((await post('/api/push/subscribe', { subscription: { endpoint: SUB.endpoint, keys: { p256dh: '' } } })).status, 400);
  assert.equal((await post('/api/push/subscribe', {})).status, 400);
});

test('unsubscribe by device id and by endpoint', async () => {
  const a = await subscribeOne();
  await subscribeOne('https://push.example.test/send/second');
  assert.deepEqual(await json(await post('/api/push/unsubscribe', { id: a.id })), { ok: true });
  assert.equal((await json<ScheduleView>(await get('/api/schedule'))).devices.length, 1);
  assert.deepEqual(await json(await post('/api/push/unsubscribe', { endpoint: 'https://push.example.test/send/second' })), { ok: true });
  assert.equal((await json<ScheduleView>(await get('/api/schedule'))).devices.length, 0);
  assert.equal((await post('/api/push/unsubscribe', {})).status, 400);
  assert.equal((await post('/api/push/unsubscribe', { id: 'd_nothere0' })).status, 200);
});

test('test send reaches every device through the fake sender; gone devices (404, 410) are removed, other failures are kept', async () => {
  await subscribeOne('https://push.example.test/send/ok');
  await subscribeOne('https://push.example.test/send/gone');
  await subscribeOne('https://push.example.test/send/missing');
  await subscribeOne('https://push.example.test/send/broken');
  sender.failWith.set('https://push.example.test/send/gone', 410);
  sender.failWith.set('https://push.example.test/send/missing', 404);
  sender.failWith.set('https://push.example.test/send/broken', 503);
  const res = await json<{ sent: number; failed: number }>(await post('/api/push/test'));
  assert.deepEqual(res, { sent: 1, failed: 3 });
  assert.equal(sender.sent.length, 1);
  assert.equal(sender.sent[0].payload.title, 'Sidera');
  assert.deepEqual(Object.keys(sender.sent[0].payload).sort(), ['body', 'tag', 'title', 'url']);
  const left = (await storage.listDocs<{ endpoint: string }>('push')).map((d) => d.endpoint).sort();
  assert.deepEqual(left, ['https://push.example.test/send/broken', 'https://push.example.test/send/ok']);
  assert.deepEqual(await notifyAll(new FakeStorage(), sender, sender.sent[0].payload), { sent: 0, failed: 0 });
});
