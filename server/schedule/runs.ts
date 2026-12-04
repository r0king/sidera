// Check-in runs: one doc per occasion a check-in came due, in the 'runs' collection.
import { createHash } from 'node:crypto';
import type { Checkin, CheckinRun } from '../../shared/types.ts';
import { randomId } from '../ai/text.ts';
import type { Storage } from '../storage/types.ts';

export const RUNS = 'runs';
const KEEP_RUNS = 1000;

/** The same check-in, local date and time always give the same id, so one slot can never come due twice. */
export function slotRunId(checkinId: string, slot: Date): string {
  const key = `${checkinId}|${localDate(slot)}|${localTime(slot)}`;
  return 'r_' + createHash('sha256').update(key).digest('hex').slice(0, 8);
}

export function localDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function localTime(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export const newRunId = () => randomId('r_');

export function listRuns(storage: Storage): Promise<CheckinRun[]> {
  return storage.listDocs<CheckinRun>(RUNS, { limit: KEEP_RUNS });
}

export function getRun(storage: Storage, id: string): Promise<CheckinRun | null> {
  return storage.getDoc<CheckinRun>(RUNS, id);
}

export function saveRun(storage: Storage, run: CheckinRun): Promise<void> {
  return storage.putDoc(RUNS, run.id, run);
}

/**
 * Records that a check-in came due. Earlier runs of the same check-in that are still waiting become
 * 'skipped', so they do not pile up. Returns null when this run already exists.
 */
export async function issueRun(storage: Storage, checkin: Checkin, id: string, dueAt: Date): Promise<CheckinRun | null> {
  if (await getRun(storage, id)) return null;
  const run: CheckinRun = {
    id, checkinId: checkin.id, kind: checkin.kind, name: checkin.name, focus: checkin.focus,
    dueAt: dueAt.toISOString(), status: 'due', threadId: null,
  };
  for (const old of await listRuns(storage)) {
    if (old.checkinId === checkin.id && old.status === 'due' && old.id !== id) {
      await saveRun(storage, { ...old, status: 'skipped' });
    }
  }
  await saveRun(storage, run);
  return run;
}

/** Forgets finished runs older than `days`, so the collection stays small. */
export async function pruneRuns(storage: Storage, now: Date, days = 90): Promise<void> {
  const cutoff = now.getTime() - days * 86_400_000;
  for (const r of await listRuns(storage)) {
    if (r.status !== 'due' && Date.parse(r.dueAt) < cutoff) await storage.deleteDoc(RUNS, r.id);
  }
}
