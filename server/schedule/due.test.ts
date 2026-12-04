import '../ai/testing/env.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Checkin, ScheduleSettings } from '../../shared/types.ts';
import { defaultSchedule } from '../config.ts';
import { dueCheckins } from './due.ts';
import { slotRunId } from './runs.ts';

// All times are local, like the scheduler's. 2026-11-23 is a Monday.
const at = (day: number, h: number, m = 0, s = 0) => new Date(2026, 10, day, h, m, s, 0);
const MON = 23, TUE = 24, FRI = 27, SAT = 28, SUN = 29;

const checkin = (over: Partial<Checkin> = {}): Checkin => ({ id: 'k_test0001', name: 'Test', kind: 'talk', enabled: true, time: '08:30', days: [1, 2, 3, 4, 5], focus: '', notify: true, ...over });
const sched = (checkins: Checkin[], paused = false): ScheduleSettings => ({ paused, talk: defaultSchedule.talk, checkins });
const ids = (s: ScheduleSettings, runs: { id: string }[], prev: Date, now: Date) => dueCheckins(s, runs, prev, now).map((d) => d.checkin.id);

test('every default check-in is off and has a fixed id', () => {
  assert.equal(defaultSchedule.checkins.length, 4);
  assert.ok(defaultSchedule.checkins.every((c) => !c.enabled && c.notify));
  assert.deepEqual(defaultSchedule.checkins.map((c) => c.id), ['k_morning0', 'k_evening0', 'k_weekrev0', 'k_digest00']);
  assert.deepEqual(defaultSchedule.checkins.map((c) => c.time), ['08:30', '21:00', '18:00', '09:00']);
  assert.deepEqual(defaultSchedule.checkins[0].days, [1, 2, 3, 4, 5]);
  assert.deepEqual(defaultSchedule.checkins[1].days, [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(defaultSchedule.checkins.map((c) => c.kind), ['talk', 'talk', 'talk', 'digest']);
  assert.equal(defaultSchedule.paused, false);
  assert.deepEqual(defaultSchedule.talk, { autoApply: false, about: '' });
});

test('a slot comes due when the tick crosses it: after the previous tick, up to and including now', () => {
  const s = sched([checkin()]);
  assert.deepEqual(ids(s, [], at(MON, 8, 29, 40), at(MON, 8, 30, 10)), ['k_test0001']);
  assert.deepEqual(ids(s, [], at(MON, 8, 29, 40), at(MON, 8, 29, 59)), []);
  // exactly on the minute counts, and the next tick (which starts at that moment) does not repeat it
  assert.deepEqual(ids(s, [], at(MON, 8, 29, 30), at(MON, 8, 30, 0)), ['k_test0001']);
  assert.deepEqual(ids(s, [], at(MON, 8, 30, 0), at(MON, 8, 30, 30)), []);
  const [d] = dueCheckins(s, [], at(MON, 8, 29), at(MON, 8, 31));
  assert.equal(d.slot.getTime(), at(MON, 8, 30).getTime());
});

test('days: only the listed weekdays', () => {
  const s = sched([checkin()]); // Monday to Friday
  assert.deepEqual(ids(s, [], at(FRI, 8, 29), at(FRI, 8, 31)), ['k_test0001']);
  assert.deepEqual(ids(s, [], at(SAT, 8, 29), at(SAT, 8, 31)), []);
  assert.deepEqual(ids(s, [], at(SUN, 8, 29), at(SUN, 8, 31)), []);
  assert.deepEqual(ids(sched([checkin({ days: [0] })]), [], at(SUN, 8, 29), at(SUN, 8, 31)), ['k_test0001']);
});

test('midnight: a 00:00 slot belongs to the new day, and a 23:59 slot to the old one', () => {
  const midnight = sched([checkin({ time: '00:00', days: [2] })]); // Tuesday
  assert.deepEqual(ids(midnight, [], at(MON, 23, 59, 40), at(TUE, 0, 0, 10)), ['k_test0001']);
  assert.deepEqual(ids(sched([checkin({ time: '00:00', days: [1] })]), [], at(MON, 23, 59, 40), at(TUE, 0, 0, 10)), []);
  const late = sched([checkin({ time: '23:59', days: [1] })]); // Monday
  assert.deepEqual(ids(late, [], at(MON, 23, 59, 0), at(TUE, 0, 0, 20)), []);
  assert.deepEqual(ids(late, [], at(MON, 23, 58, 50), at(TUE, 0, 0, 20)), ['k_test0001']);
});

test('paused and disabled: nothing comes due', () => {
  const span: [Date, Date] = [at(MON, 8, 29), at(MON, 8, 31)];
  assert.deepEqual(ids(sched([checkin()], true), [], ...span), []);
  assert.deepEqual(ids(sched([checkin({ enabled: false })]), [], ...span), []);
  assert.deepEqual(ids(sched([checkin({ enabled: false }), checkin({ id: 'k_other001' })]), [], ...span), ['k_other001']);
});

test('no duplicates: a run that exists blocks the slot, and ticking in steps makes it come due exactly once', () => {
  const s = sched([checkin()]);
  const runId = slotRunId('k_test0001', at(MON, 8, 30));
  assert.deepEqual(ids(s, [{ id: runId }], at(MON, 8, 29), at(MON, 8, 31)), []);
  let total = 0;
  const runs: { id: string }[] = [];
  for (let t = at(MON, 8, 28); t < at(MON, 8, 33); t = new Date(t.getTime() + 30_000)) {
    for (const d of dueCheckins(s, runs, t, new Date(t.getTime() + 30_000))) { total++; runs.push({ id: d.runId }); }
  }
  assert.equal(total, 1);
  // the id depends on the check-in, the date and the time, so another day or another time is another run
  assert.notEqual(slotRunId('k_test0001', at(MON, 8, 30)), slotRunId('k_test0001', at(TUE, 8, 30)));
  assert.notEqual(slotRunId('k_test0001', at(MON, 8, 30)), slotRunId('k_other001', at(MON, 8, 30)));
  assert.notEqual(slotRunId('k_test0001', at(MON, 8, 30)), slotRunId('k_test0001', at(MON, 8, 31)));
  assert.equal(slotRunId('k_test0001', at(MON, 8, 30, 15)), slotRunId('k_test0001', at(MON, 8, 30)));
  assert.match(slotRunId('k_test0001', at(MON, 8, 30)), /^r_[0-9a-f]{8}$/);
});

test('after a restart: a slot missed in the last 12 hours comes due once, older ones are forgotten', () => {
  const s = sched([checkin()]);
  const now = at(MON, 14, 0);
  const twelve = new Date(now.getTime() - 12 * 3_600_000);
  // the process knows nothing about a previous tick: it passes a time far in the past
  const long = new Date(2026, 0, 1);
  assert.deepEqual(ids(s, [], long, now), ['k_test0001']);
  const [d] = dueCheckins(s, [], long, now);
  assert.equal(d.slot.getTime(), at(MON, 8, 30).getTime());
  assert.deepEqual(ids(s, [{ id: d.runId }], long, now), [], 'already made before the restart');
  // 8:30 is more than 12 hours before 21:00, so it is forgotten
  assert.deepEqual(ids(s, [], long, at(MON, 21, 0)), []);
  assert.equal(twelve.getTime(), at(MON, 2, 0).getTime());
  // only the latest of several missed slots comes due
  const daily = sched([checkin({ days: [0, 1, 2, 3, 4, 5, 6], time: '20:00' })]);
  const [late] = dueCheckins(daily, [], long, at(TUE, 7, 0));
  assert.equal(late.slot.getTime(), at(MON, 20, 0).getTime());
  assert.equal(dueCheckins(daily, [], long, at(TUE, 7, 0)).length, 1);
});

test('a time that is not HH:MM is ignored rather than crashing the tick', () => {
  assert.deepEqual(ids(sched([checkin({ time: 'soon' })]), [], at(MON, 8, 0), at(MON, 9, 0)), []);
});
