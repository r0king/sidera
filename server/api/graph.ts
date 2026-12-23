// The graph routes: everything the page calls that does not involve the AI. See shared/api.ts (GraphApi).
// Routes throw StorageError; main.ts turns those into HTTP statuses.
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Actor, Change, Op, Status } from '../../shared/types.ts';
import { getSettings } from '../config.ts';
import type { AppContext } from '../context.ts';
import { onThisDay } from '../onthisday.ts';
import { dueThings } from '../due.ts';
import { buildExport, exportFile, getExporter, listExporters } from '../export.ts';
import { dismissGroup, dismissPair, likelyDuplicates, undismissGroup, undismissPair } from '../duplicates.ts';
import { createMeaningIndex } from '../duplicates-meaning.ts';
import type { MeaningIndex } from '../duplicates-meaning.ts';
import { createEmbedder } from '../embed/index.ts';
import type { Embedder } from '../embed/index.ts';
import { snooze, staleThings, unsnooze } from '../stale.ts';
import { StorageError } from '../storage/types.ts';
import { addDays, checkDate, localDate } from '../storage/util.ts';

function bad(message: string): never {
  throw new StorageError('invalid', message);
}

/** An optional whole number from the query string, checked against a range. */
function intParam(c: Context, name: string, min: number, max: number): number | undefined {
  const raw = c.req.query(name);
  if (raw === undefined || raw === '') return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) bad(`"${name}" must be a whole number from ${min} to ${max}.`);
  return n;
}

function textParam(c: Context, name: string): string | undefined {
  const raw = c.req.query(name);
  return raw === undefined || raw === '' ? undefined : raw;
}

function dateParam(c: Context, name: string): string | undefined {
  const raw = textParam(c, name);
  return raw === undefined ? undefined : checkDate(raw, `"${name}"`);
}

function requiredParam(c: Context, name: string): string {
  const v = textParam(c, name);
  if (v === undefined) bad(`"${name}" is required.`);
  return v as string;
}

async function jsonBody(c: Context): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    bad('The request body must be JSON.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) bad('The request body must be a JSON object.');
  return body as Record<string, unknown>;
}

function idList(v: unknown): string[] {
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) bad('"ids" must be a list of node ids.');
  return v as string[];
}

const STATUS = ['active', 'paused', 'done', 'rejected', 'none'];
const ACTOR = ['user', 'ai', 'setup'];

export function graphRoutes(ctx: AppContext): Hono {
  const { storage } = ctx;
  const app = new Hono();
  let embedderKey = '';
  let embedder: Embedder | undefined = ctx.embedder;
  let meaningIndex: MeaningIndex | undefined;
  const getMeaningIndex = () => {
    const nextKey = ctx.embedder ? 'fixed' : JSON.stringify(getSettings().embed);
    if (!meaningIndex || (!ctx.embedder && nextKey !== embedderKey)) {
      embedderKey = nextKey;
      embedder = ctx.embedder ?? createEmbedder();
      meaningIndex = createMeaningIndex(() => embedder!, { stored: storage.nodeVectors?.bind(storage) });
    }
    return meaningIndex;
  };

  app.get('/api/overview', async (c) => c.json(await storage.overview({ limit: intParam(c, 'limit', 0, 2000) })));

  app.get('/api/meta', async (c) => c.json(await storage.meta()));

  app.get('/api/nodes', async (c) => {
    const status = textParam(c, 'status');
    if (status !== undefined && !STATUS.includes(status)) bad(`"status" must be one of ${STATUS.join(', ')}.`);
    const unlinked = textParam(c, 'unlinked');
    if (unlinked !== undefined && unlinked !== '1' && unlinked !== '0') bad('"unlinked" must be 1 or 0.');
    return c.json(
      await storage.listNodes({
        kind: textParam(c, 'kind'),
        status: status as Status | 'none' | undefined,
        areaId: textParam(c, 'areaId'),
        unlinked: unlinked === '1' ? true : undefined,
        limit: intParam(c, 'limit', 1, 5000),
        offset: intParam(c, 'offset', 0, 10_000_000),
      }),
    );
  });

  app.get('/api/nodes/:id', async (c) => {
    const detail = await storage.getNode(c.req.param('id'));
    if (!detail) throw new StorageError('not_found', `There is no node with id ${c.req.param('id')}.`);
    return c.json(detail);
  });

  app.get('/api/nodes/:id/neighbours', async (c) =>
    c.json(await storage.neighbours(c.req.param('id'), intParam(c, 'depth', 1, 3) ?? 1, { limit: intParam(c, 'limit', 1, 2000) })),
  );

  app.get('/api/nodes/:id/series', async (c) => c.json(await storage.series(c.req.param('id'))));

  app.get('/api/path', async (c) => c.json(await storage.findPath(requiredParam(c, 'from'), requiredParam(c, 'to'))));

  app.get('/api/search', async (c) => {
    const mode = textParam(c, 'mode');
    if (mode !== undefined && !['hybrid', 'keyword', 'meaning'].includes(mode)) bad('"mode" must be hybrid, keyword or meaning.');
    return c.json(
      await storage.search(textParam(c, 'q') ?? '', { limit: intParam(c, 'limit', 1, 100), mode: mode as 'hybrid' | 'keyword' | 'meaning' | undefined }),
    );
  });

  app.get('/api/timeline', async (c) =>
    c.json(
      await storage.timeline({
        from: dateParam(c, 'from'),
        to: dateParam(c, 'to'),
        nodeId: textParam(c, 'nodeId'),
        areaId: textParam(c, 'areaId'),
        kind: textParam(c, 'kind'),
        limit: intParam(c, 'limit', 1, 2000),
        offset: intParam(c, 'offset', 0, 10_000_000),
      }),
    ),
  );

  // The page sends its own date, so a phone in another time zone sees its own "today".
  app.get('/api/on-this-day', async (c) => c.json(await onThisDay(storage, dateParam(c, 'date') ?? localDate(new Date()))));

  app.get('/api/due', async (c) =>
    c.json(await dueThings(storage, dateParam(c, 'date') ?? localDate(new Date()), { days: intParam(c, 'days', 0, 3650) })),
  );

  app.get('/api/stale', async (c) => c.json(await staleThings(storage)));

  app.post('/api/stale/:id/snooze', async (c) => {
    const { days } = await jsonBody(c);
    return c.json(await snooze(storage, c.req.param('id'), new Date(), days as number | undefined));
  });

  app.delete('/api/stale/:id/snooze', async (c) => {
    await unsnooze(storage, c.req.param('id'));
    return c.json({ ok: true as const });
  });

  app.get('/api/duplicates', async (c) => c.json(await likelyDuplicates(storage, c.req.query('meaning') === '1' ? { meaning: getMeaningIndex() } : {})));

  app.post('/api/duplicates/not-same-group', async (c) => {
    const { ids } = await jsonBody(c);
    return c.json(await dismissGroup(storage, idList(ids)));
  });

  app.post('/api/duplicates/not-same-group/undo', async (c) => {
    const { ids } = await jsonBody(c);
    await undismissGroup(storage, idList(ids));
    return c.json({ ok: true as const });
  });

  app.post('/api/duplicates/:a/:b/not-same', async (c) => c.json(await dismissPair(storage, c.req.param('a'), c.req.param('b'))));

  app.delete('/api/duplicates/:a/:b/not-same', async (c) => {
    await undismissPair(storage, c.req.param('a'), c.req.param('b'));
    return c.json({ ok: true as const });
  });

  // ---------------------------------------------------------------- changes

  app.post('/api/changes', async (c) => {
    const body = await jsonBody(c);
    if (typeof body.summary !== 'string' || !body.summary.trim()) bad('A change needs a one-line summary.');
    if (!Array.isArray(body.ops) || body.ops.length === 0) bad('A change needs at least one step in "ops".');
    return c.json(await storage.applyChange({ actor: 'user', summary: body.summary as string, ops: body.ops as Op[] }));
  });

  app.get('/api/changes', async (c) => {
    const actor = textParam(c, 'actor');
    if (actor !== undefined && !ACTOR.includes(actor)) bad(`"actor" must be one of ${ACTOR.join(', ')}.`);
    return c.json(
      await storage.listChanges({
        actor: actor as Actor | undefined,
        q: textParam(c, 'q'),
        limit: intParam(c, 'limit', 1, 1000),
        offset: intParam(c, 'offset', 0, 10_000_000),
      }),
    );
  });

  app.post('/api/changes/:id/undo', async (c) => c.json(await storage.undo(c.req.param('id'))));

  app.post('/api/undo', async (c) => {
    const page = 50;
    for (let offset = 0; ; offset += page) {
      const batch: Change[] = await storage.listChanges({ limit: page, offset });
      const target = batch.find((ch) => !ch.undone && ch.actor !== 'setup');
      if (target) return c.json(await storage.undo(target.id));
      if (batch.length < page) break;
    }
    throw new StorageError('not_found', 'There is nothing to undo.');
  });

  // ---------------------------------------------------------------- sources, digest, backup

  app.get('/api/sources', async (c) => c.json(await storage.listSources()));

  app.get('/api/sources/:id', async (c) => {
    const s = await storage.getSource(c.req.param('id'));
    if (!s) throw new StorageError('not_found', `There is no source with id ${c.req.param('id')}.`);
    return c.json(s);
  });

  app.get('/api/digest', async (c) => {
    const today = localDate(new Date());
    const to = dateParam(c, 'to') ?? today;
    const from = dateParam(c, 'from') ?? addDays(to, -6);
    if (from > to) bad('"from" is after "to".');
    return c.json(await storage.digest(from, to));
  });

  app.post('/api/backup', async (c) => c.json(await storage.backup()));

  app.get('/api/export/formats', (c) => c.json(listExporters()));

  app.get('/api/export', async (c) => {
    const format = textParam(c, 'format') ?? 'markdown';
    if (!getExporter(format)) {
      const allowed = listExporters().map((e) => e.id).join(', ');
      bad(`"format" must be one of ${allowed}.`);
    }
    const hidden = textParam(c, 'private') ?? 'include';
    if (hidden !== 'include' && hidden !== 'leave-out') bad('"private" must be include or leave-out.');
    const data = await buildExport(storage, { nodeId: textParam(c, 'node'), leaveOutPrivate: hidden === 'leave-out' });
    const file = exportFile(data, format);
    return c.body(file.body, 200, {
      'content-type': file.contentType,
      'content-disposition': `attachment; filename="${file.filename}"`,
      'cache-control': 'no-store',
    });
  });

  return app;
}
