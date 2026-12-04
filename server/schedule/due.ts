// Which check-ins have come due. Pure: no storage, no clock, no timers.
import type { Checkin, CheckinRun, ScheduleSettings } from '../../shared/types.ts';
import { slotRunId } from './runs.ts';

export interface Due {
  checkin: Checkin;
  /** The scheduled moment (local time of this machine) that was reached. */
  slot: Date;
  runId: string;
}

/** A slot missed while Sidera was off, or asleep, still comes due once if it is no older than this. */
export const CATCH_UP_MS = 12 * 3_600_000;

/**
 * The check-ins whose slot fell after `previous` and at or before `now`, local time of this machine.
 * A check-in with several slots in that window yields only the latest, and nothing when its run
 * already exists (so ticking again, or restarting, never repeats it). Paused or disabled: nothing.
 * `previous` is never taken as earlier than 12 hours before `now`.
 */
export function dueCheckins(schedule: ScheduleSettings, runs: Pick<CheckinRun, 'id'>[], previous: Date, now: Date): Due[] {
  if (schedule.paused) return [];
  const since = new Date(Math.max(previous.getTime(), now.getTime() - CATCH_UP_MS));
  if (since >= now) return [];
  const have = new Set(runs.map((r) => r.id));
  const out: Due[] = [];
  for (const checkin of schedule.checkins) {
    if (!checkin.enabled) continue;
    const m = /^(\d{2}):(\d{2})$/.exec(checkin.time);
    if (!m) continue;
    const hh = Number(m[1]);
    const mm = Number(m[2]);
    let latest: Date | null = null;
    // Walk the local calendar days from the one `since` falls on to the one `now` falls on.
    for (let day = new Date(since.getFullYear(), since.getMonth(), since.getDate()); day <= now; day = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1)) {
      if (!checkin.days.includes(day.getDay())) continue;
      const slot = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hh, mm, 0, 0);
      if (slot > since && slot <= now && (!latest || slot > latest)) latest = slot;
    }
    if (!latest) continue;
    const runId = slotRunId(checkin.id, latest);
    if (have.has(runId)) continue;
    out.push({ checkin, slot: latest, runId });
  }
  return out;
}
