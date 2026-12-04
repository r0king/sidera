// Schedule, check-in runs and notifications. Every route in ScheduleApi (shared/api.ts) is here.
// The push endpoint and keys never leave the server, and only the public VAPID key is returned.
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { PushPayload } from '../../shared/api.ts';
import type { Checkin, CheckinRun, ScheduleSettings, ScheduleView } from '../../shared/types.ts';
import { conflict, invalid, notFound } from '../ai/errors.ts';
import { randomId } from '../ai/text.ts';
import { getSettings, saveSettings } from '../config.ts';
import type { AppContext } from '../context.ts';
import { listDevices, notifyAll, subscribe, unsubscribe, webPushSender } from '../push/push.ts';
import { vapidKeys } from '../push/vapid.ts';
import { getRun, issueRun, listRuns, localTime, newRunId, saveRun } from '../schedule/runs.ts';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const ID = /^k_[A-Za-z0-9]{3,16}$/;
const MAX_CHECKINS = 20;

async function body(c: Context): Promise<Record<string, unknown>> {
  let v: unknown;
  try { v = await c.req.json(); } catch { throw invalid('The request body must be JSON.'); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw invalid('The request body must be a JSON object.');
  return v as Record<string, unknown>;
}

/** Checks a whole schedule and returns it cleaned, or throws a sentence a person can act on. */
export function parseSchedule(b: Record<string, unknown>): ScheduleSettings {
  if (typeof b.paused !== 'boolean') throw invalid('paused must be true or false.');
  const talk = (b.talk ?? {}) as Record<string, unknown>;
  if (typeof talk.autoApply !== 'boolean') throw invalid('talk.autoApply must be true or false.');
  if (typeof talk.about !== 'string') throw invalid('talk.about must be text.');
  if (talk.about.length > 2000) throw invalid('The guidance for talks is too long. Keep it under 2,000 characters.');
  if (!Array.isArray(b.checkins)) throw invalid('checkins must be a list.');
  if (b.checkins.length > MAX_CHECKINS) throw invalid(`There can be at most ${MAX_CHECKINS} check-ins.`);

  const ids = new Set<string>();
  const checkins: Checkin[] = b.checkins.map((raw, i) => {
    const c = (raw ?? {}) as Record<string, unknown>;
    const where = `Check-in ${i + 1}`;
    const name = typeof c.name === 'string' ? c.name.trim() : '';
    if (!name) throw invalid(`${where} needs a name.`);
    if (name.length > 60) throw invalid(`${where}: the name must be 60 characters or fewer.`);
    const label = `Check-in "${name}"`;
    if (c.kind !== 'talk' && c.kind !== 'digest') throw invalid(`${label}: kind must be "talk" or "digest".`);
    if (typeof c.enabled !== 'boolean') throw invalid(`${label}: enabled must be true or false.`);
    if (typeof c.notify !== 'boolean') throw invalid(`${label}: notify must be true or false.`);
    if (typeof c.time !== 'string' || !TIME.test(c.time)) throw invalid(`${label}: the time must look like 08:30 (24-hour, 00:00 to 23:59).`);
    if (!Array.isArray(c.days) || !c.days.length) throw invalid(`${label}: choose at least one day.`);
    if (c.days.some((d) => !Number.isInteger(d) || (d as number) < 0 || (d as number) > 6)) throw invalid(`${label}: days must be numbers from 0 (Sunday) to 6 (Saturday).`);
    if (new Set(c.days).size !== c.days.length) throw invalid(`${label}: a day is listed twice.`);
    const focus = c.focus === undefined || c.focus === null ? '' : c.focus;
    if (typeof focus !== 'string') throw invalid(`${label}: focus must be text.`);
    if (focus.length > 500) throw invalid(`${label}: the focus is too long. Keep it under 500 characters.`);
    let id: string;
    if (c.id === undefined || c.id === null || c.id === '') {
      do { id = randomId('k_'); } while (ids.has(id));
    } else {
      if (typeof c.id !== 'string' || !ID.test(c.id)) throw invalid(`${label}: that id is not valid.`);
      id = c.id;
    }
    if (ids.has(id)) throw invalid(`${label}: two check-ins share the id ${id}.`);
    ids.add(id);
    return { id, name, kind: c.kind, enabled: c.enabled, time: c.time, days: [...(c.days as number[])].sort((x, y) => x - y), focus: focus.trim(), notify: c.notify };
  });
  return { paused: b.paused, talk: { autoApply: talk.autoApply, about: talk.about.trim() }, checkins };
}

export function scheduleRoutes(ctx: AppContext, deps: { now?: () => Date } = {}): Hono {
  const app = new Hono();
  const { storage } = ctx;
  const sender = () => ctx.push ?? webPushSender;
  const clock = () => deps.now?.() ?? new Date();

  async function view(): Promise<ScheduleView> {
    const s = getSettings().schedule;
    return {
      paused: s.paused, talk: s.talk, checkins: s.checkins,
      devices: await listDevices(storage),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      now: localTime(clock()),
    };
  }

  // ---- schedule
  app.get('/api/schedule', async (c) => c.json(await view()));

  app.put('/api/schedule', async (c) => {
    saveSettings({ schedule: parseSchedule(await body(c)) });
    return c.json(await view());
  });

  // ---- runs
  app.get('/api/runs', async (c) => {
    const status = c.req.query('status') ?? 'due';
    if (!['due', 'started', 'skipped'].includes(status)) throw invalid('status must be due, started or skipped.');
    const limit = Math.min(Math.max(Number(c.req.query('limit') ?? 50) || 50, 1), 500);
    const rows = (await listRuns(storage)).filter((r) => r.status === status).sort((a, b) => (a.dueAt < b.dueAt ? 1 : -1));
    return c.json(rows.slice(0, limit));
  });

  app.post('/api/checkins/:id/run', async (c) => {
    const checkin = getSettings().schedule.checkins.find((k) => k.id === c.req.param('id'));
    if (!checkin) throw notFound('No such check-in.');
    const run = await issueRun(storage, checkin, newRunId(), clock());
    return c.json(run as CheckinRun);
  });

  app.post('/api/runs/:id/skip', async (c) => {
    const run = await getRun(storage, c.req.param('id'));
    if (!run) throw notFound('No such check-in run.');
    if (run.status === 'started') throw conflict('That check-in is already open, so it cannot be dismissed.');
    if (run.status === 'due') {
      run.status = 'skipped';
      await saveRun(storage, run);
    }
    return c.json(run);
  });

  // ---- push
  app.get('/api/push/key', (c) => c.json({ publicKey: vapidKeys().publicKey }));

  app.post('/api/push/subscribe', async (c) => {
    const b = await body(c);
    return c.json(await subscribe(storage, b.subscription, b.label, c.req.header('user-agent')));
  });

  app.post('/api/push/unsubscribe', async (c) => {
    await unsubscribe(storage, await body(c));
    return c.json({ ok: true as const });
  });

  app.post('/api/push/test', async (c) => {
    const payload: PushPayload = { title: 'Sidera', body: 'Notifications are working.', url: '/', tag: 'test' };
    return c.json(await notifyAll(storage, sender(), payload));
  });

  return app;
}
