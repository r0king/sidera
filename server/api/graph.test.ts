import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Hono } from 'hono';
import type { ApiError, ApplyResult, Change, Digest, GraphNode, Meta, NodeDetail, PathResult, SearchHit, Source, SourceSummary, Subgraph } from '../../shared/types.ts';
import type { Storage } from '../storage/types.ts';
import { withStorage } from '../storage/testkit.ts';
import { graphRoutes } from './graph.ts';

/** The real app from main.ts. If the AI routes cannot load yet, the graph routes alone with the same error mapping. */
async function makeApp(storage: Storage): Promise<{ app: Hono; full: boolean }> {
  try {
    const { buildApp } = await import('../main.ts');
    return { app: buildApp({ storage }), full: true };
  } catch (e) {
    console.warn('buildApp could not load, testing graphRoutes alone:', (e as Error).message);
    const { Hono } = await import('hono');
    const { StorageError } = await import('../storage/types.ts');
    const app = new Hono();
    app.route('/', graphRoutes({ storage }));
    app.onError((err, c) => {
      if (err instanceof StorageError) {
        const status = err.code === 'not_found' ? 404 : err.code === 'conflict' ? 409 : err.code === 'invalid' ? 400 : 500;
        return c.json({ error: err.message, code: err.code }, status);
      }
      return c.json({ error: err.message, code: 'internal' }, 500);
    });
    return { app, full: false };
  }
}

async function call<T>(app: Hono, method: string, path: string, body?: unknown, expect = 200): Promise<T> {
  const res = await app.request(path, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  assert.equal(res.status, expect, `${method} ${path} -> ${res.status} ${text}`);
  return JSON.parse(text) as T;
}

test('every graph route works through the app', async () => {
  await withStorage(async (box) => {
    const { app } = await makeApp(box.storage);
    const get = <T>(path: string, expect = 200) => call<T>(app, 'GET', path, undefined, expect);
    const post = <T>(path: string, body?: unknown, expect = 200) => call<T>(app, 'POST', path, body, expect);

    const meta = await get<Meta>('/api/meta');
    assert.equal(meta.areas.length, 10);
    assert.equal(meta.stats.nodes, 10);
    const health = meta.areas.find((a) => a.title === 'Health')!.id;

    // nothing to undo yet: the seed does not count
    const none = await post<ApiError>('/api/undo', undefined, 404);
    assert.equal(none.code, 'not_found');

    const made = await post<ApplyResult>('/api/changes', {
      summary: 'Add goal',
      ops: [
        { op: 'createNode', tempId: 'tmp:g', title: 'Run a 10k', kind: 'goal', notes: 'spring race' },
        { op: 'createNode', tempId: 'tmp:h', title: 'Sleep by 11', kind: 'habit' },
        { op: 'createLink', from: 'tmp:g', to: health, type: 'part of' },
        { op: 'createLink', from: 'tmp:h', to: 'tmp:g', type: 'supports' },
        { op: 'addEntry', nodeId: 'tmp:g', date: '2025-03-01', text: 'Easy 5 km', value: 5, unit: 'km' },
        { op: 'addEntry', nodeId: 'tmp:g', date: '2025-03-08', text: 'Long 8 km', value: 8, unit: 'km' },
      ],
    });
    assert.equal(made.change.actor, 'user', 'the page can only write as the user');
    const g = made.idMap['tmp:g'];
    const h = made.idMap['tmp:h'];

    const detail = await get<NodeDetail>(`/api/nodes/${g}`);
    assert.equal(detail.node.areaId, health);
    assert.equal(detail.links.length, 2);
    assert.equal(detail.entries.length, 2);
    assert.equal((await get<ApiError>('/api/nodes/n_missing0', 404)).code, 'not_found');

    const list = await get<GraphNode[]>('/api/nodes?kind=goal&limit=10');
    assert.deepEqual(list.map((n) => n.title), ['Run a 10k']);
    assert.equal((await get<GraphNode[]>(`/api/nodes?areaId=${health}&status=active`)).length, 0);
    assert.equal((await get<GraphNode[]>(`/api/nodes?areaId=${health}&status=none`)).length, 3);
    assert.equal((await get<GraphNode[]>('/api/nodes?areaId=none')).length, 0);
    assert.equal((await get<GraphNode[]>('/api/nodes?limit=1&offset=1')).length, 1);

    const near = await get<Subgraph>(`/api/nodes/${g}/neighbours?depth=2&limit=50`);
    assert.deepEqual(near.nodes.map((n) => n.title).sort(), ['Health', 'Run a 10k', 'Sleep by 11']);
    assert.equal(near.links.length, 2);

    const series = await get<{ unit: string; points: { value: number }[] }[]>(`/api/nodes/${g}/series`);
    assert.deepEqual(series[0].points.map((p) => p.value), [5, 8]);

    const path = await get<PathResult | null>(`/api/path?from=${h}&to=${health}`);
    assert.deepEqual(path?.nodes.map((n) => n.title), ['Sleep by 11', 'Run a 10k', 'Health']);
    assert.equal(await get<PathResult | null>(`/api/path?from=${h}&to=${meta.areas[1].id}`), null);

    const found = await get<SearchHit[]>('/api/search?q=race&mode=keyword&limit=5');
    assert.equal(found[0].node.id, g);
    assert.equal(found[0].matched, 'notes');
    assert.equal((await get<SearchHit[]>('/api/search?q=')).length, 0);

    const tl = await get<{ date: string; nodeTitle: string }[]>('/api/timeline?from=2025-03-05&to=2025-03-31');
    assert.deepEqual(tl.map((e) => [e.date, e.nodeTitle]), [['2025-03-08', 'Run a 10k']]);
    assert.equal((await get<unknown[]>(`/api/timeline?nodeId=${g}`)).length, 2);
    assert.equal((await get<{ date: string }[]>(`/api/timeline?areaId=${health}&kind=goal&limit=1&offset=1`))[0].date, '2025-03-01');
    assert.equal((await get<unknown[]>('/api/timeline?areaId=none')).length, 0);

    const overview = await get<Subgraph>('/api/overview?limit=1');
    assert.equal(overview.nodes.length, 11);

    // sources
    const src = await box.storage.addSource({ title: 'Journal', text: 'hello there', kind: 'paste' });
    const sources = await get<SourceSummary[]>('/api/sources');
    assert.equal(sources[0].id, src.source.id);
    assert.equal((await get<Source>(`/api/sources/${src.source.id}`)).text, 'hello there');
    assert.equal((await get<ApiError>('/api/sources/s_missing0', 404)).code, 'not_found');

    // history and undo
    const changes = await get<Change[]>('/api/changes?limit=10');
    assert.deepEqual(changes.map((c) => [c.actor, c.undone]), [['user', false], ['setup', false]]);
    assert.equal((await get<Change[]>('/api/changes?actor=user')).length, 1);
    assert.equal((await get<Change[]>('/api/changes?q=goal')).length, 1);
    assert.equal((await get<Change[]>('/api/changes?actor=ai&q=goal')).length, 0);
    assert.equal((await get<Change[]>('/api/changes?limit=1&offset=1'))[0].actor, 'setup');
    const undone = await post<Change>('/api/undo');
    assert.equal(undone.id, made.change.id);
    assert.equal(undone.undone, true);
    assert.equal((await get<ApiError>(`/api/nodes/${g}`, 404)).code, 'not_found');
    assert.equal((await post<ApiError>('/api/undo', undefined, 404)).code, 'not_found', 'the seed is never undone by /api/undo');
    assert.equal((await post<ApiError>(`/api/changes/${made.change.id}/undo`, undefined, 409)).code, 'conflict');
    assert.equal((await post<ApiError>('/api/changes/c_nothere0/undo', undefined, 404)).code, 'not_found');
    assert.equal((await get<Meta>('/api/meta')).stats.nodes, 10);

    // the second change can be undone by id as well
    const again = await post<ApplyResult>('/api/changes', { summary: 'One more', ops: [{ op: 'createNode', title: 'Temp', kind: 'note' }] });
    assert.equal((await post<Change>(`/api/changes/${again.change.id}/undo`)).undone, true);

    // digest: defaults to the last 7 days
    const d = await get<Digest>('/api/digest');
    const today = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    assert.equal(d.to, `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`);
    assert.equal(new Date(`${d.to}T00:00:00Z`).getTime() - new Date(`${d.from}T00:00:00Z`).getTime(), 6 * 86_400_000);
    assert.equal(d.summary, null);
    assert.equal(d.neglected.length, 10);
    const d2 = await get<Digest>('/api/digest?from=2025-03-01&to=2025-03-31');
    assert.equal(d2.entries.length, 0);

    // backup
    const b = await post<{ dir: string; files: string[] }>('/api/backup');
    assert.ok(b.files.includes('nodes.jsonl'));
  });
});

test('the unlinked filter lists only nodes with no links, alone or with other filters', async () => {
  await withStorage(async (box) => {
    const { app } = await makeApp(box.storage);
    const get = <T>(path: string, expect = 200) => call<T>(app, 'GET', path, undefined, expect);
    const post = <T>(path: string, body?: unknown, expect = 200) => call<T>(app, 'POST', path, body, expect);

    const health = (await get<Meta>('/api/meta')).areas.find((a) => a.title === 'Health')!.id;
    const made = await post<ApplyResult>('/api/changes', {
      summary: 'Add goal',
      ops: [
        { op: 'createNode', tempId: 'tmp:g', title: 'Run a 10k', kind: 'goal' },
        { op: 'createLink', from: 'tmp:g', to: health, type: 'part of' },
      ],
    });
    const goalId = made.idMap['tmp:g'];

    // unlinked=1 returns only nodes with zero links (including unlinked areas), combinable with other filters
    const allBeforeOrphan = await get<GraphNode[]>('/api/nodes?limit=100');
    const unlinkedBefore = await get<GraphNode[]>('/api/nodes?unlinked=1');
    assert.ok(unlinkedBefore.length > 0 && unlinkedBefore.every((n) => n.degree === 0));
    assert.equal(unlinkedBefore.some((n) => n.id === goalId || n.id === health), false);
    assert.equal((await get<GraphNode[]>('/api/nodes?unlinked=0')).length, allBeforeOrphan.length);
    const orphan = await post<ApplyResult>('/api/changes', {
      summary: 'Add unlinked note',
      ops: [{ op: 'createNode', tempId: 'tmp:o', title: 'Loose thought', kind: 'note', status: 'active' }],
    });
    const orphanId = orphan.idMap['tmp:o'];
    assert.deepEqual((await get<GraphNode[]>('/api/nodes?unlinked=1&kind=note')).map((n) => n.title), ['Loose thought']);
    assert.deepEqual((await get<GraphNode[]>('/api/nodes?unlinked=1&areaId=none')).map((n) => n.title), ['Loose thought']);
    assert.equal((await get<GraphNode[]>('/api/nodes?unlinked=1&kind=goal')).length, 0);
    await post<Change>(`/api/changes/${orphan.change.id}/undo`);
    assert.equal((await get<GraphNode[]>('/api/nodes?unlinked=1&kind=note')).some((n) => n.id === orphanId), false);
  });
});

test('bad input is refused with a message a person can read', async () => {
  await withStorage(async (box) => {
    const { app } = await makeApp(box.storage);
    const fail = async (method: string, path: string, body: unknown, status: number, match: RegExp, code = 'invalid') => {
      const res = await app.request(path, {
        method,
        headers: { 'content-type': 'application/json' },
        body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      });
      const j = (await res.json()) as ApiError;
      assert.equal(res.status, status, `${method} ${path}: ${JSON.stringify(j)}`);
      assert.equal(j.code, code);
      assert.match(j.error, match, `${method} ${path}`);
    };
    await fail('GET', '/api/nodes?limit=abc', undefined, 400, /"limit" must be a whole number/);
    await fail('GET', '/api/nodes?limit=0', undefined, 400, /"limit"/);
    await fail('GET', '/api/nodes?status=bogus', undefined, 400, /"status" must be one of/);
    await fail('GET', '/api/nodes?unlinked=bogus', undefined, 400, /"unlinked" must be 1 or 0/);
    await fail('GET', '/api/search?q=x&mode=magic', undefined, 400, /"mode"/);
    await fail('GET', '/api/search?q=x&limit=1000', undefined, 400, /"limit"/);
    await fail('GET', '/api/path?from=n_a', undefined, 400, /"to" is required/);
    await fail('GET', '/api/path?from=n_a&to=n_b', undefined, 404, /no node/, 'not_found');
    await fail('GET', '/api/timeline?from=yesterday', undefined, 400, /"from" must look like/);
    await fail('GET', '/api/timeline?offset=-1', undefined, 400, /"offset" must be a whole number/);
    await fail('GET', '/api/changes?actor=bot', undefined, 400, /"actor" must be one of/);
    await fail('GET', '/api/digest?from=2025-02-01&to=2025-01-01', undefined, 400, /after/);
    await fail('GET', '/api/nodes/n_missing0/neighbours?depth=9', undefined, 400, /"depth"/);
    await fail('GET', '/api/nodes/n_missing0/neighbours', undefined, 404, /no node/, 'not_found');
    await fail('GET', '/api/nodes/n_missing0/series', undefined, 404, /no node/, 'not_found');
    await fail('POST', '/api/changes', 'not json', 400, /JSON/);
    await fail('POST', '/api/changes', [1, 2], 400, /JSON object/);
    await fail('POST', '/api/changes', { ops: [] }, 400, /summary/);
    await fail('POST', '/api/changes', { summary: 'x', ops: [] }, 400, /at least one step/);
    await fail('POST', '/api/changes', { summary: 'x', ops: [{ op: 'createNode', title: '', kind: 'note' }] }, 400, /title/);
    await fail('POST', '/api/changes', { summary: 'x', actor: 'ai', ops: [{ op: 'createLink', from: 'a', to: 'b', type: 'FROM_SOURCE' }] }, 400, /Sidera itself/);
    const m = (await (await app.request('/api/meta')).json()) as Meta;
    assert.equal(m.stats.changes, 1, 'nothing was written by the refused requests');
  });
});

test('the API answers only under this machine\'s own names', async () => {
  await withStorage(async (box) => {
    const { app, full } = await makeApp(box.storage);
    if (!full) return;
    const status = async (url: string, origin?: string) =>
      (await app.request(url, { headers: origin ? { origin } : {} })).status;
    assert.equal(await status('/api/meta'), 200);
    assert.equal(await status('http://127.0.0.1:4680/api/meta', 'http://localhost:4680'), 200);
    assert.equal(await status('/api/meta', 'https://evil.example'), 403, 'another site calling this machine');
    assert.equal(await status('http://evil.example:4680/api/meta'), 403, 'another name pointed at this machine');
    assert.equal(await status('http://evil.example:4680/api/meta', 'http://evil.example:4680'), 403);
  });
});
