// The scheduler: every 30 seconds, finds the check-ins that came due since the last tick, records a
// run for each, and notifies. Times are the local time of this machine.
import type { PushPayload } from '../../shared/api.ts';
import type { Checkin } from '../../shared/types.ts';
import { getSettings } from '../config.ts';
import type { AppContext } from '../context.ts';
import { notifyAll, webPushSender } from '../push/push.ts';
import type { PushSender } from '../push/push.ts';
import { dueCheckins, CATCH_UP_MS } from './due.ts';
import { issueRun, listRuns, pruneRuns } from './runs.ts';

export interface SchedulerDeps {
  now?: () => Date;
  sender?: PushSender;
  intervalMs?: number;
}

export function notificationFor(checkin: Checkin, runId: string): PushPayload {
  return {
    title: 'Sidera',
    body: `${checkin.name} is ready`,
    url: checkin.kind === 'digest' ? '/?tab=more&view=digest' : `/?run=${runId}`,
    tag: checkin.id,
  };
}

export interface Scheduler {
  /** The look made at start, which finds a slot missed while Sidera was off. */
  first: Promise<string[]>;
  /** Looks for check-ins that came due since the last tick. Resolves to the ids of the runs it made. */
  tick(): Promise<string[]>;
  stop(): void;
}

export function startScheduler(ctx: AppContext, deps: SchedulerDeps = {}): Scheduler {
  const now = deps.now ?? (() => new Date());
  const sender = deps.sender ?? ctx.push ?? webPushSender;
  let previous = new Date(now().getTime() - CATCH_UP_MS);
  let busy = false;

  async function tick(): Promise<string[]> {
    if (busy) return [];
    busy = true;
    const at = now();
    const made: string[] = [];
    try {
      const due = dueCheckins(getSettings().schedule, await listRuns(ctx.storage), previous, at);
      previous = at;
      for (const d of due) {
        const run = await issueRun(ctx.storage, d.checkin, d.runId, d.slot);
        if (!run) continue;
        made.push(run.id);
        if (d.checkin.notify) {
          try { await notifyAll(ctx.storage, sender, notificationFor(d.checkin, run.id)); } catch (e) { console.error('Notification failed:', (e as Error).message); }
        }
      }
    } catch (e) {
      console.error('Scheduler tick failed:', (e as Error).message);
    } finally {
      busy = false;
    }
    return made;
  }

  pruneRuns(ctx.storage, now()).catch(() => {});
  const timer = setInterval(() => { void tick(); }, deps.intervalMs ?? 30_000);
  timer.unref();
  // First look right away, so a slot missed while Sidera was off is found at start.
  const first = tick();
  return { first, tick, stop: () => clearInterval(timer) };
}
