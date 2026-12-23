import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ApplyResult, Op, SearchHit } from '../../shared/types.ts';
import { backupDir } from '../config.ts';
import { EXAMPLE_QUERIES } from './schema.ts';
import { withStorage } from './testkit.ts';
import { localDate } from './util.ts';
import { StorageError } from './types.ts';
import type { Storage } from './types.ts';
import { stamp } from './util.ts';

const apply = (s: Storage, ops: Op[], summary = 'test change', actor: 'user' | 'ai' = 'user'): Promise<ApplyResult> =>
  s.applyChange({ actor, summary, ops });

async function counts(s: Storage) {
  const m = await s.meta();
  const embedded = (await s.query('MATCH (n:Thing) WHERE n.embedding IS NOT NULL RETURN count(n) AS c')).rows[0].c;
  return { nodes: m.stats.nodes, links: m.stats.links, entries: m.stats.entries, changes: m.stats.changes, embedded };
}

async function area(s: Storage, title: string) {
  const a = (await s.meta()).areas.find((x) => x.title === title);
  assert.ok(a, `area ${title} exists`);
  return a.id;
}

async function rejects(p: Promise<unknown>, code: StorageError['code'], match?: RegExp) {
  await assert.rejects(p, (e: unknown) => {
    assert.ok(e instanceof StorageError, `expected a StorageError, got ${String(e)}`);
    assert.equal(e.code, code, e.message);
    if (match) assert.match(e.message, match);
    return true;
  });
}

const titles = (hits: SearchHit[]) => hits.map((h) => h.node.title);

// ------------------------------------------------------------------ basics

test('init seeds the ten areas once, and is safe on an existing database', async () => {
  await withStorage(async (box) => {
    const m = await box.storage.meta();
    assert.equal(m.areas.length, 10);
    assert.deepEqual(m.areas.map((a) => a.title).sort(), ['Family', 'Growth', 'Health', 'Home', 'Meaning', 'Mind', 'Money', 'Play', 'Relationships', 'Work']);
    assert.equal(m.stats.changes, 1);
    const [seed] = await box.storage.listChanges();
    assert.equal(seed.actor, 'setup');
    assert.equal(seed.counts.nodes, 10);
    assert.ok(m.areas.every((a) => a.areaId === a.id));

    await box.storage.init(); // second call on the same open handle
    const again = await box.reopen(); // and on an existing database file
    const m2 = await again.meta();
    assert.equal(m2.stats.nodes, 10);
    assert.equal(m2.stats.changes, 1);
  });
});

test('create, link and log, with normalising and readable errors', async () => {
  await withStorage(async (box) => {
    const s = box.storage;
    const health = await area(s, 'Health');
    const r = await apply(s, [
      { op: 'createNode', tempId: 'tmp:goal', title: '  Run a 10k  ', kind: ' Goal ', notes: 'In spring', status: 'active' },
      { op: 'createNode', tempId: 'tmp:habit', title: 'Sleep by 11', kind: 'habit' },
      { op: 'createLink', from: 'tmp:habit', to: 'tmp:goal', type: 'supports', note: ' helps recovery ' },
      { op: 'createLink', from: 'tmp:goal', to: health, type: 'part-of' },
      { op: 'addEntry', nodeId: 'tmp:goal', date: '2025-03-01', text: 'Easy 5 km', value: 5, unit: ' km ' },
    ]);
    const goal = r.idMap['tmp:goal'];
    const habit = r.idMap['tmp:habit'];
    assert.match(goal, /^n_[0-9a-z]{8}$/);
    assert.deepEqual(r.change.counts, { nodes: 2, links: 2, entries: 1 });
    assert.equal(r.change.actor, 'user');

    const d = await s.getNode(goal);
    assert.ok(d);
    assert.equal(d.node.title, 'Run a 10k');
    assert.equal(d.node.kind, 'goal');
    assert.equal(d.node.status, 'active');
    assert.equal(d.node.degree, 2);
    assert.equal(d.node.areaId, health);
    assert.deepEqual(d.links.map((l) => [l.type, l.direction, l.other.id]).sort(), [['PART_OF', 'out', health], ['SUPPORTS', 'in', habit]]);
    assert.equal(d.links.find((l) => l.type === 'SUPPORTS')?.note, 'helps recovery');
    assert.equal(d.entries.length, 1);
    assert.equal(d.entries[0].unit, 'km');
    assert.equal(d.entries[0].value, 5);

    // the same link again is skipped, not an error
    const dup = await apply(s, [{ op: 'createLink', from: habit, to: goal, type: 'SUPPORTS' }]);
    assert.equal(dup.change.counts.links, 0);
    assert.equal((await s.getNode(goal))?.links.length, 2);

    // edits
    await apply(s, [{ op: 'updateNode', id: goal, patch: { title: 'Run a half marathon', status: null, notes: '' } }]);
    const e = (await s.getNode(goal))!;
    assert.equal(e.node.title, 'Run a half marathon');
    assert.equal(e.node.status, null);
    await apply(s, [{ op: 'updateEntry', id: e.entries[0].id, patch: { value: 6 } }]);
    assert.equal((await s.getNode(goal))!.entries[0].value, 6);
    const link = e.links.find((l) => l.type === 'SUPPORTS')!;
    await apply(s, [{ op: 'updateLink', id: link.id, patch: { type: 'enables', note: 'x' } }]);
    assert.ok((await s.getNode(goal))!.links.some((l) => l.id === link.id && l.type === 'ENABLES' && l.note === 'x'));

    // readable errors
    await rejects(apply(s, [{ op: 'createNode', title: '   ', kind: 'note' }]), 'invalid', /title/i);
    await rejects(apply(s, [{ op: 'createNode', title: 'x', kind: '' }]), 'invalid', /kind/i);
    await rejects(apply(s, [{ op: 'createNode', title: 'x', kind: 'note', status: 'maybe' as never }]), 'invalid', /status/i);
    await rejects(apply(s, [{ op: 'createLink', from: goal, to: habit, type: 'ENTRY_OF' }]), 'invalid', /Sidera itself/);
    await rejects(apply(s, [{ op: 'createLink', from: goal, to: habit, type: 'from source' }]), 'invalid', /Sidera itself/);
    await rejects(apply(s, [{ op: 'createLink', from: goal, to: habit, type: '1bad' }]), 'invalid', /link type/i);
    await rejects(apply(s, [{ op: 'createLink', from: goal, to: goal, type: 'RELATES_TO' }]), 'invalid', /itself/);
    await rejects(apply(s, [{ op: 'createLink', from: goal, to: 'n_nope0000', type: 'RELATES_TO' }]), 'not_found');
    await rejects(apply(s, [{ op: 'createLink', from: 'tmp:never', to: goal, type: 'RELATES_TO' }]), 'invalid', /tmp:never/);
    await rejects(apply(s, [{ op: 'addEntry', nodeId: goal, date: '2025-13-40', text: 'x' }]), 'invalid', /date/i);
    await rejects(apply(s, [{ op: 'addEntry', nodeId: goal, date: '2025-02-30', text: 'x' }]), 'invalid', /real date/);
    await rejects(apply(s, []), 'invalid');
    await rejects(s.applyChange({ actor: 'user', summary: ' ', ops: [{ op: 'deleteNode', id: goal }] }), 'invalid', /summary/);
    await rejects(apply(s, [{ op: 'frobnicate' } as never]), 'invalid');
  });
});

test('writes made at the same time are applied one after another', async () => {
  await withStorage(async (box) => {
    const s = box.storage;
    const before = (await s.meta()).stats.nodes;
    const results = await Promise.all(
      Array.from({ length: 25 }, (_, i) => apply(s, [{ op: 'createNode', title: `Parallel ${i}`, kind: 'note' }])),
    );
    assert.equal(new Set(results.map((r) => r.change.id)).size, 25);
    assert.equal((await s.meta()).stats.nodes, before + 25);
    const seqs = (await s.listChanges({ limit: 100 })).map((c) => c.id);
    assert.equal(new Set(seqs).size, seqs.length);
  });
});

// ------------------------------------------------------------------ search

test('search by keyword: titles outrank notes, entries return their node, one hit per node', async () => {
  await withStorage(async (box) => {
    const s = box.storage;
    const r = await apply(s, [
      { op: 'createNode', tempId: 'tmp:t', title: 'Morning kayak', kind: 'habit', notes: 'paddle before work' },
      { op: 'createNode', tempId: 'tmp:n', title: 'Weekly review', kind: 'practice', notes: 'think about the kayak plans' },
      { op: 'createNode', tempId: 'tmp:e', title: 'Cold plunge', kind: 'habit' },
      { op: 'addEntry', nodeId: 'tmp:e', date: '2025-04-02', text: 'Did a kayak trip after the plunge', value: 12, unit: 'min' },
      { op: 'addEntry', nodeId: 'tmp:t', date: '2025-04-03', text: 'kayak on the lake' },
    ]);
    const hits = await s.search('kayak', { mode: 'keyword' });
    assert.equal(hits[0].node.title, 'Morning kayak');
    assert.equal(hits[0].matched, 'title');
    const ids = hits.map((h) => h.node.id);
    assert.equal(new Set(ids).size, ids.length, 'one hit per node');
    assert.equal(hits.length, 3);
    const plunge = hits.find((h) => h.node.id === r.idMap['tmp:e'])!;
    assert.equal(plunge.matched, 'entry');
    assert.equal(plunge.entry?.text, 'Did a kayak trip after the plunge');
    assert.ok(plunge.score > 0 && plunge.score <= 1);
    assert.ok(hits.every((h) => h.score > 0 && h.score <= 1));
    const review = hits.find((h) => h.node.id === r.idMap['tmp:n'])!;
    assert.equal(review.matched, 'notes');
    assert.ok(hits[0].score > review.score, 'title counts for more than notes');

    assert.deepEqual(await s.search('   '), []);
    assert.deepEqual(await s.search('zzzqqq', { mode: 'keyword' }), []);
    // punctuation in the query does not break the keyword search
    assert.equal((await s.search('"kayak"; (trip) OR *', { mode: 'keyword' })).length >= 1, true);
    // hybrid mode with the hash embedder still finds keyword hits
    assert.equal((await s.search('kayak'))[0].node.title, 'Morning kayak');
    // edits and deletes are reflected in the index
    await apply(s, [{ op: 'updateNode', id: r.idMap['tmp:t'], patch: { title: 'Morning canoe', notes: '' } }]);
    const afterEdit = (await s.search('kayak', { mode: 'keyword' })).find((h) => h.node.id === r.idMap['tmp:t']);
    assert.equal(afterEdit?.matched, 'entry', 'the old title is gone from the index; only its log entry still says kayak');
    assert.equal((await s.search('canoe', { mode: 'keyword' }))[0].node.title, 'Morning canoe');
    await apply(s, [{ op: 'deleteNode', id: r.idMap['tmp:e'] }]);
    assert.ok(!titles(await s.search('plunge')).includes('Cold plunge'));
  });
});

test('search by meaning with the local model: "jogging" finds "Run a 10k"', async () => {
  await withStorage(
    async (box) => {
      const s = box.storage;
      const r = await apply(s, [
        { op: 'createNode', tempId: 'tmp:run', title: 'Run a 10k', kind: 'goal', notes: 'Training plan for the spring race' },
        { op: 'createNode', tempId: 'tmp:sleep', title: 'Sleep by 11', kind: 'habit' },
        { op: 'createNode', tempId: 'tmp:budget', title: 'Monthly budget review', kind: 'practice', notes: 'Go through spending' },
        { op: 'createNode', tempId: 'tmp:person', title: 'Maya', kind: 'person' },
        { op: 'addEntry', nodeId: 'tmp:person', date: '2025-05-01', text: 'Cycled to the lake and back before breakfast' },
      ]);
      const hits = await s.search('jogging', { mode: 'meaning' });
      assert.equal(hits[0].node.id, r.idMap['tmp:run'], `got ${titles(hits).join(', ')}`);
      const hybrid = await s.search('jogging');
      assert.equal(hybrid[0].node.id, r.idMap['tmp:run']);
      assert.equal((await s.search('jogging', { mode: 'keyword' })).length, 0, 'no shared words, so keyword finds nothing');

      // meaning through a log entry returns its node
      const viaEntry = await s.search('a bike ride early in the day', { mode: 'meaning' });
      const maya = viaEntry.find((h) => h.node.id === r.idMap['tmp:person']);
      assert.ok(maya, `got ${titles(viaEntry).join(', ')}`);
      assert.equal(maya.matched, 'entry');
      assert.match(maya.entry!.text, /Cycled/);

      // vectors are recomputed after an edit
      await apply(s, [{ op: 'updateNode', id: r.idMap['tmp:budget'], patch: { title: 'Swimming lessons', notes: 'Pool on Tuesdays' } }]);
      assert.equal((await s.search('doing laps in the pool', { mode: 'meaning' }))[0].node.id, r.idMap['tmp:budget']);
    },
    { embed: 'local' },
  );
});

// ------------------------------------------------------------------ traversal

test('neighbours follow user links only: citations and log entries never connect nodes', async () => {
  await withStorage(async (box) => {
    const s = box.storage;
    const src = await s.addSource({ title: 'Quiz', text: 'one shared source', kind: 'paste' });
    const cite = { sourceId: src.source.id, quote: 'one shared' };
    const r = await apply(s, [
      { op: 'createNode', tempId: 'tmp:a', title: 'A', kind: 'note' },
      { op: 'createNode', tempId: 'tmp:b', title: 'B', kind: 'note' },
      { op: 'createNode', tempId: 'tmp:c', title: 'C', kind: 'note' },
      { op: 'createNode', tempId: 'tmp:d', title: 'D', kind: 'note', cite },
      { op: 'createNode', tempId: 'tmp:e', title: 'E', kind: 'note', cite },
      { op: 'createNode', tempId: 'tmp:f', title: 'F', kind: 'note' },
      { op: 'createLink', from: 'tmp:a', to: 'tmp:b', type: 'SUPPORTS' },
      { op: 'createLink', from: 'tmp:c', to: 'tmp:b', type: 'BLOCKS' },
      { op: 'addEntry', nodeId: 'tmp:a', date: '2025-01-01', text: 'entry on A', cite },
      { op: 'addEntry', nodeId: 'tmp:f', date: '2025-01-01', text: 'entry on F', cite },
    ]);
    const id = (t: string) => r.idMap[`tmp:${t}`];
    const names = async (start: string, depth: number) => (await s.neighbours(id(start), depth)).nodes.map((n) => n.title).sort();

    assert.deepEqual(await names('a', 1), ['A', 'B']);
    assert.deepEqual(await names('a', 2), ['A', 'B', 'C']);
    assert.deepEqual(await names('a', 3), ['A', 'B', 'C']);
    assert.deepEqual(await names('d', 3), ['D'], 'D and E cite the same source but are not neighbours');
    assert.deepEqual(await names('f', 3), ['F'], 'F shares a source with A through entries but is not a neighbour');
    const g = await s.neighbours(id('a'), 3);
    assert.equal(g.links.length, 2);
    assert.ok(g.links.every((l) => ['SUPPORTS', 'BLOCKS'].includes(l.type)));
    assert.equal(await s.findPath(id('d'), id('e')), null);
    assert.equal(await s.findPath(id('a'), id('f')), null);
    assert.equal((await s.findPath(id('a'), id('c')))?.nodes.length, 3);

    // the trap is real: a plain variable-length query would join D and E through the shared source
    const q = await s.query(`MATCH (d:Thing {id: '${id('d')}'})-[*1..2]-(e:Thing {id: '${id('e')}'}) RETURN count(e) AS c`);
    assert.ok((q.rows[0].c as number) > 0);

    // limit keeps the start node and is a hard cap
    assert.equal((await s.neighbours(id('a'), 3, { limit: 2 })).nodes.length, 2);
    await rejects(s.neighbours('n_missing0', 1), 'not_found');
  });
});

test('areas end paths and stop expansion unless throughAreas is set', async () => {
  await withStorage(async (box) => {
    const s = box.storage;
    const work = await area(s, 'Work');
    const r = await apply(s, [
      { op: 'createNode', tempId: 'tmp:x1', title: 'X1', kind: 'goal' },
      { op: 'createNode', tempId: 'tmp:x2', title: 'X2', kind: 'goal' },
      { op: 'createNode', tempId: 'tmp:y', title: 'Y', kind: 'note' },
      { op: 'createNode', tempId: 'tmp:z', title: 'Z', kind: 'note' },
      { op: 'createLink', from: 'tmp:x1', to: work, type: 'PART_OF' },
      { op: 'createLink', from: 'tmp:x2', to: work, type: 'PART_OF' },
    ]);
    const id = (t: string) => r.idMap[`tmp:${t}`];
    assert.equal(await s.findPath(id('x1'), id('x2')), null, 'both are in Work, which explains nothing');
    const through = await s.findPath(id('x1'), id('x2'), { throughAreas: true });
    assert.deepEqual(through?.nodes.map((n) => n.title), ['X1', 'Work', 'X2']);
    assert.equal(through?.links.length, 2);
    // an area may be the start or the end
    assert.deepEqual((await s.findPath(id('x1'), work))?.nodes.map((n) => n.title), ['X1', 'Work']);
    assert.deepEqual((await s.findPath(work, id('x2')))?.nodes.map((n) => n.title), ['Work', 'X2']);

    // a real chain is found, and the shortest one wins
    await apply(s, [
      { op: 'createLink', from: id('x1'), to: id('y'), type: 'TRIGGERS' },
      { op: 'createLink', from: id('y'), to: id('z'), type: 'TRIGGERS' },
      { op: 'createLink', from: id('z'), to: id('x2'), type: 'TRIGGERS' },
    ]);
    const p = await s.findPath(id('x1'), id('x2'));
    assert.deepEqual(p?.nodes.map((n) => n.title), ['X1', 'Y', 'Z', 'X2']);
    assert.equal(p?.links.length, 3);
    p!.links.forEach((l, i) => assert.ok([p!.nodes[i].id, p!.nodes[i + 1].id].every((n) => [l.from, l.to].includes(n))));
    assert.equal(await s.findPath(id('x1'), id('x2'), { maxHops: 2 }), null);
    assert.deepEqual((await s.findPath(id('x1'), id('x1')))?.nodes.length, 1);
    assert.equal(await s.findPath(id('y'), id('x1')).then((x) => x?.nodes.length), 2);

    // neighbours: an area is shown but does not flood the result with its other members
    const near = (await s.neighbours(id('x1'), 2)).nodes.map((n) => n.title).sort();
    assert.deepEqual(near, ['Work', 'X1', 'Y', 'Z'], 'X2 is three hops away through Z, and Work does not lead on to it');
    await apply(s, [{ op: 'deleteNode', id: id('z') }]);
    assert.deepEqual((await s.neighbours(id('x1'), 2)).nodes.map((n) => n.title).sort(), ['Work', 'X1', 'Y']);
    assert.deepEqual((await s.neighbours(id('x1'), 2, { throughAreas: true })).nodes.map((n) => n.title).sort(), ['Work', 'X1', 'X2', 'Y']);
    assert.ok((await s.neighbours(work, 1)).nodes.length >= 3);
  });
});

test('areaId is the nearest area, ties go to the first title, and degree counts links', async () => {
  await withStorage(async (box) => {
    const s = box.storage;
    const health = await area(s, 'Health');
    const work = await area(s, 'Work');
    const money = await area(s, 'Money');
    const r = await apply(s, [
      { op: 'createNode', tempId: 'tmp:both', title: 'Both', kind: 'goal' },
      { op: 'createNode', tempId: 'tmp:far', title: 'Far', kind: 'note' },
      { op: 'createNode', tempId: 'tmp:far2', title: 'Far2', kind: 'note' },
      { op: 'createNode', tempId: 'tmp:alone', title: 'Alone', kind: 'note' },
      { op: 'createNode', tempId: 'tmp:near', title: 'Near', kind: 'note' },
      { op: 'createLink', from: 'tmp:both', to: work, type: 'PART_OF' },
      { op: 'createLink', from: 'tmp:both', to: health, type: 'PART_OF' },
      { op: 'createLink', from: 'tmp:far', to: 'tmp:both', type: 'RELATES_TO' },
      { op: 'createLink', from: 'tmp:far2', to: 'tmp:far', type: 'RELATES_TO' },
      { op: 'createLink', from: 'tmp:far2', to: money, type: 'PART_OF' },
      { op: 'createLink', from: 'tmp:near', to: money, type: 'PART_OF' },
    ]);
    const get = async (t: string) => (await s.getNodes([r.idMap[`tmp:${t}`]]))[0];
    assert.equal((await get('both')).areaId, health, 'Health comes before Work');
    assert.equal((await get('far')).areaId, health, 'two hops from Health and Work, one fewer than Money');
    assert.equal((await get('far2')).areaId, money, 'one hop from Money beats three from Health');
    assert.equal((await get('alone')).areaId, null);
    assert.equal((await get('near')).areaId, money);
    assert.equal((await get('both')).degree, 3);
    assert.equal((await get('alone')).degree, 0);
    assert.equal((await s.getNodes([work]))[0].areaId, work);
    // the cache follows writes
    await apply(s, [{ op: 'createLink', from: r.idMap['tmp:alone'], to: work, type: 'PART_OF' }]);
    assert.equal((await get('alone')).areaId, work);
    const listed = await s.listNodes({ areaId: work });
    assert.ok(listed.some((n) => n.title === 'Alone') && listed.every((n) => n.areaId === work));
    assert.equal((await s.listNodes({ areaId: 'none' })).length, 0);
    await apply(s, [{ op: 'createNode', title: 'Unfiled', kind: 'note', status: 'active' }]);
    assert.deepEqual((await s.listNodes({ areaId: 'none' })).map((n) => n.title), ['Unfiled']);
    assert.deepEqual((await s.listNodes({ status: 'active' })).map((n) => n.title), ['Unfiled']);
    assert.ok((await s.listNodes({ status: 'none' })).every((n) => n.status === null));
    assert.equal((await s.listNodes({ status: 'none', areaId: 'none' })).length, 0);
    assert.equal((await s.listNodes({ kind: 'AREA' })).length, 10);
    assert.deepEqual((await s.listNodes({ kind: 'goal' })).map((n) => n.title), ['Both']);
    const unlinked = await s.listNodes({ unlinked: true });
    assert.ok(unlinked.every((n) => n.degree === 0));
    assert.ok(unlinked.some((n) => n.title === 'Unfiled'));
    assert.ok(!unlinked.some((n) => n.title === 'Alone' || n.title === 'Both'));
    assert.deepEqual((await s.listNodes({ unlinked: true, kind: 'note' })).map((n) => n.title), ['Unfiled']);
    assert.deepEqual((await s.listNodes({ unlinked: true, status: 'active' })).map((n) => n.title), ['Unfiled']);
    assert.equal((await s.listNodes({ unlinked: true, kind: 'goal' })).length, 0);
  });
});

test('overview returns every area plus the most connected nodes, never the whole graph', async () => {
  await withStorage(async (box) => {
    const s = box.storage;
    const hub = await apply(s, [{ op: 'createNode', tempId: 'tmp:hub', title: 'Hub', kind: 'project' }]);
    const hubId = hub.idMap['tmp:hub'];
    const ops: Op[] = [];
    for (let i = 0; i < 30; i++) {
      ops.push({ op: 'createNode', tempId: `tmp:${i}`, title: `Leaf ${i}`, kind: 'note' });
      ops.push({ op: 'createLink', from: `tmp:${i}`, to: hubId, type: 'PART_OF' });
    }
    await apply(s, ops);
    const o = await s.overview({ limit: 5 });
    assert.equal(o.nodes.filter((n) => n.kind === 'area').length, 10);
    assert.equal(o.nodes.length, 15);
    assert.ok(o.nodes.some((n) => n.title === 'Hub'));
    const ids = new Set(o.nodes.map((n) => n.id));
    assert.ok(o.links.every((l) => ids.has(l.from) && ids.has(l.to)));
    assert.equal((await s.overview()).nodes.length, 41, 'default limit is 150, so everything fits here');
    assert.equal((await s.overview({ limit: 0 })).nodes.length, 10);
  });
});

// ------------------------------------------------------------------ read-only query

test('query is read-only, plain JSON, capped, and never returns vectors', async () => {
  await withStorage(async (box) => {
    const s = box.storage;
    await apply(s, [
      { op: 'createNode', tempId: 'tmp:a', title: 'Alpha', kind: 'note', notes: 'secret words' },
      { op: 'createNode', tempId: 'tmp:b', title: 'Beta', kind: 'note' },
      { op: 'createLink', from: 'tmp:a', to: 'tmp:b', type: 'SUPPORTS', note: 'n' },
    ]);
    const before = await counts(s);
    for (const q of [
      "CREATE (n:Thing {id: 'x', title: 'bad'})",
      "MATCH (n:Thing {title: 'Alpha'}) SET n.title = 'changed'",
      "MATCH (n:Thing {title: 'Alpha'}) DELETE n",
      "MATCH (n:Thing {title: 'Alpha'}) DETACH DELETE n",
      "MATCH (n:Thing {title: 'Alpha'}) REMOVE n.notes",
      "MERGE (n:Thing {id: 'm'})",
    ]) {
      await rejects(s.query(q), 'invalid');
    }
    await rejects(s.query('MATCH (n RETURN n'), 'invalid');
    await rejects(s.query('   '), 'invalid');
    assert.deepEqual(await counts(s), before);
    assert.equal((await s.getNodes([(await s.search('Alpha', { mode: 'keyword' }))[0].node.id]))[0].title, 'Alpha');

    const r = await s.query('MATCH (a:Thing)-[r]->(b:Thing) RETURN a, r, b');
    assert.equal(r.rows.length, 1);
    const text = JSON.stringify(r.rows);
    assert.doesNotMatch(text, /embedding|searchText/);
    assert.deepEqual(JSON.parse(text), r.rows, 'plain JSON survives a round trip');
    const row = r.rows[0] as { a: { title: string }; r: { _type: string; note: string }; b: { title: string } };
    assert.equal(row.a.title, 'Alpha');
    assert.equal(row.b.title, 'Beta');
    assert.equal(row.r._type, 'SUPPORTS');
    assert.equal(row.r.note, 'n');

    const v = await s.query('MATCH (n:Thing {title: "Alpha"}) RETURN n.embedding AS vec, n.title AS title');
    assert.deepEqual(v.columns, ['title']);
    assert.deepEqual(v.rows, [{ title: 'Alpha' }]);
    const sneaky = await s.query('MATCH (n:Thing {title: "Alpha"}) RETURN n.embedding AS innocent, properties(n) AS p');
    assert.doesNotMatch(JSON.stringify(sneaky.rows), /embedding|searchText/);
    assert.ok(!('innocent' in sneaky.rows[0]));

    const capped = await s.query('MATCH (n:Thing) RETURN n.title AS t', { maxRows: 3 });
    assert.equal(capped.rows.length, 3);
    assert.equal(capped.truncated, true);
    assert.equal((await s.query('MATCH (n:Thing {kind: "area"}) RETURN n.title AS t', { maxRows: 50 })).truncated, false);
    assert.equal((await s.query('RETURN 1 + 1 AS two')).rows[0].two, 2);

    await rejects(s.query('UNWIND range(1, 1500) AS a UNWIND range(1, 1500) AS b RETURN sum(a * b) AS s', { timeoutMs: 5 }), 'invalid', /longer than/);
    // storage still works after a timeout
    assert.equal((await s.query('RETURN 1 AS one')).rows[0].one, 1);
  });
});

test('describeSchema lists what is in use, and its examples run', async () => {
  await withStorage(async (box) => {
    const s = box.storage;
    await apply(s, [
      { op: 'createNode', tempId: 'tmp:a', title: 'Fix', kind: 'practice' },
      { op: 'createNode', tempId: 'tmp:b', title: 'Problem', kind: 'pattern' },
      { op: 'createLink', from: 'tmp:a', to: 'tmp:b', type: 'ADDRESSES' },
    ]);
    const text = await s.describeSchema();
    assert.match(text, /\(:Thing \{id, title, kind, notes, status/);
    assert.match(text, /ENTRY_OF/);
    assert.match(text, /FROM_SOURCE/);
    assert.match(text, /ADDRESSES \(1\)/);
    assert.match(text, /practice \(1\)/);
    assert.match(text, /area \(10\)/);
    assert.ok(text.length < 4000);
    for (const e of EXAMPLE_QUERIES) {
      assert.ok(text.includes(e.cypher), e.question);
      await s.query(e.cypher); // throws if the engine refuses it
    }
    assert.equal((await s.query(EXAMPLE_QUERIES[0].cypher)).rows.length, 1);
  });
});

// ------------------------------------------------------------------ undo

test('undo of a delete restores the node, links, log entries and citations with the same ids', async () => {
  await withStorage(async (box) => {
    const s = box.storage;
    const { source } = await s.addSource({ title: 'Journal', text: 'I ran 5 km and felt good. The goal matters.', kind: 'paste' });
    const made = await apply(s, [
      { op: 'createNode', tempId: 'tmp:g', title: 'Zephyr goal', kind: 'goal', notes: 'keep going', cite: { sourceId: source.id, quote: 'The goal matters' } },
      { op: 'createNode', tempId: 'tmp:o', title: 'Other node', kind: 'note' },
      { op: 'createNode', tempId: 'tmp:p', title: 'Third node', kind: 'note' },
      { op: 'createLink', from: 'tmp:g', to: 'tmp:o', type: 'SUPPORTS', note: 'out' },
      { op: 'createLink', from: 'tmp:p', to: 'tmp:g', type: 'BLOCKS', note: 'in' },
      { op: 'addEntry', nodeId: 'tmp:g', date: '2025-02-01', text: 'quokka sighting', value: 5, unit: 'km', cite: { sourceId: source.id, quote: 'I ran 5 km' } },
      { op: 'addEntry', nodeId: 'tmp:g', date: '2025-02-02', text: 'second entry' },
    ]);
    const gid = made.idMap['tmp:g'];
    const oid = made.idMap['tmp:o'];
    const snapshot = JSON.stringify(await s.getNode(gid));
    const otherBefore = JSON.stringify(await s.getNode(oid));
    const before = await counts(s);

    const del = await apply(s, [{ op: 'deleteNode', id: gid }], 'Delete the goal');
    assert.equal(await s.getNode(gid), null);
    assert.equal((await s.getNode(oid))!.links.length, 0);
    assert.equal((await counts(s)).entries, before.entries - 2);
    assert.deepEqual(titles(await s.search('Zephyr')), []);
    assert.deepEqual(titles(await s.search('quokka')), []);
    assert.equal((await s.listSources())[0].nodeCount, 0);

    const undone = await s.undo(del.change.id);
    assert.equal(undone.undone, true);
    assert.ok(undone.undoneAt);
    assert.equal(JSON.stringify(await s.getNode(gid)), snapshot, 'node, links, entries and citations come back exactly');
    assert.equal(JSON.stringify(await s.getNode(oid)), otherBefore);
    assert.deepEqual(await counts(s), { ...before, changes: before.changes + 1 });
    assert.equal(titles(await s.search('Zephyr'))[0], 'Zephyr goal');
    assert.equal((await s.search('quokka'))[0].node.id, gid);
    const sources = await s.listSources();
    assert.equal(sources[0].nodeCount, 1);
    assert.equal(sources[0].entryCount, 1);
    assert.equal((await s.getNode(gid))!.citations[0].quote, 'The goal matters');

    await rejects(s.undo(del.change.id), 'conflict', /already/);
    await rejects(s.undo('c_nothing0'), 'not_found');
    const seed = (await s.listChanges({ limit: 100 })).find((c) => c.actor === 'setup')!;
    await rejects(s.undo(seed.id), 'conflict');
  });
});

test('undo of an AI-style group change with tempIds removes everything it made', async () => {
  await withStorage(async (box) => {
    const s = box.storage;
    const { source } = await s.addSource({ title: 'Quiz', text: 'Fear of undefined situations drives the loop. Two versions help.', kind: 'paste' });
    const mind = await area(s, 'Mind');
    const manual = await apply(s, [{ op: 'createNode', title: 'Existing note', kind: 'note' }]);
    const before = await counts(s);
    const r = await s.applyChange({
      actor: 'ai',
      summary: 'Ingest: Quiz',
      sourceId: source.id,
      ops: [
        { op: 'createNode', tempId: 'tmp:fear', title: 'Fear of undefined situations', kind: 'insight', cite: { sourceId: source.id, quote: 'Fear of undefined situations' } },
        { op: 'createNode', tempId: 'tmp:two', title: 'Two versions', kind: 'playbook', cite: { sourceId: source.id, quote: 'Two versions help' } },
        { op: 'createNode', tempId: 'tmp:loop', title: 'Fail-fast loop', kind: 'practice' },
        { op: 'createLink', from: 'tmp:two', to: 'tmp:fear', type: 'ADDRESSES' },
        { op: 'createLink', from: 'tmp:loop', to: 'tmp:fear', type: 'addresses' },
        { op: 'createLink', from: 'tmp:fear', to: mind, type: 'PART_OF' },
        { op: 'addEntry', nodeId: 'tmp:loop', date: '2025-03-03', text: 'Corrected in 4 minutes', value: 4, unit: 'min', cite: { sourceId: source.id, quote: 'loop' } },
        { op: 'updateNode', id: manual.change.counts.nodes ? (await s.search('Existing note', { mode: 'keyword' }))[0].node.id : '', patch: { notes: 'touched by ai' } },
        { op: 'addCitation', nodeId: 'tmp:loop', cite: { sourceId: source.id, quote: 'Fail-fast' } },
      ],
    });
    assert.deepEqual(Object.keys(r.idMap).sort(), ['tmp:fear', 'tmp:loop', 'tmp:two']);
    assert.equal(r.change.actor, 'ai');
    assert.equal(r.change.sourceId, source.id);
    assert.deepEqual(r.change.counts, { nodes: 3, links: 3, entries: 1 });
    assert.ok(r.touched.includes(r.idMap['tmp:fear']));
    assert.deepEqual(
      { ...(await counts(s)), changes: 0, embedded: 0 },
      { nodes: before.nodes + 3, links: 3, entries: 1, changes: 0, embedded: 0 },
    );
    const fear = (await s.getNode(r.idMap['tmp:fear']))!;
    assert.equal(fear.links.length, 3);
    assert.equal(fear.citations.length, 1);
    assert.equal((await s.listSources())[0].nodeCount, 3);

    await s.undo(r.change.id);
    assert.deepEqual(await counts(s), { ...before, changes: before.changes + 1 });
    for (const id of Object.values(r.idMap)) assert.equal(await s.getNode(id), null);
    assert.deepEqual(titles(await s.search('Fear undefined situations')), []);
    const existing = (await s.search('Existing note', { mode: 'keyword' }))[0].node;
    assert.equal((await s.getNode(existing.id))!.node.notes, '', 'the AI edit to an existing node is undone too');
    const src = (await s.listSources())[0];
    assert.equal(src.nodeCount, 0);
    assert.equal(src.entryCount, 0);
    assert.equal((await s.getNode(mind))!.links.length, 0);
  });
});

test('a group change that fails in the middle leaves nothing behind', async () => {
  await withStorage(async (box) => {
    const s = box.storage;
    const { source } = await s.addSource({ title: 'S', text: 'some text to cite', kind: 'paste' });
    const first = await apply(s, [
      { op: 'createNode', tempId: 'tmp:keep', title: 'Existing', kind: 'note' },
      { op: 'addEntry', nodeId: 'tmp:keep', date: '2025-01-01', text: 'old entry' },
    ]);
    const keep = first.idMap['tmp:keep'];
    const before = await counts(s);
    const detailBefore = JSON.stringify(await s.getNode(keep));
    const sourcesBefore = JSON.stringify(await s.listSources());

    const good: Op[] = [
      { op: 'createNode', tempId: 'tmp:a', title: 'Quasar ghost', kind: 'note', cite: { sourceId: source.id, quote: 'some text' } },
      { op: 'createNode', tempId: 'tmp:b', title: 'Pulsar ghost', kind: 'note' },
      { op: 'createLink', from: 'tmp:a', to: 'tmp:b', type: 'RELATES_TO' },
      { op: 'createLink', from: 'tmp:a', to: keep, type: 'RELATES_TO' },
      { op: 'addEntry', nodeId: 'tmp:a', date: '2025-06-01', text: 'ghost entry' },
      { op: 'updateNode', id: keep, patch: { title: 'Renamed existing', notes: 'changed' } },
      { op: 'addEntry', nodeId: keep, date: '2025-06-02', text: 'another ghost entry', cite: { sourceId: source.id, quote: 'cite' } },
      { op: 'deleteEntry', id: (await s.getNode(keep))!.entries[0].id },
    ];
    const failures: [string, Op, StorageError['code']][] = [
      ['unknown node', { op: 'updateNode', id: 'n_doesnotx', patch: { title: 'x' } }, 'not_found'],
      ['bad link type', { op: 'createLink', from: 'tmp:a', to: 'tmp:b', type: 'ENTRY_OF' }, 'invalid'],
      ['bad date', { op: 'addEntry', nodeId: keep, date: 'yesterday', text: 'x' }, 'invalid'],
      ['unknown source', { op: 'addCitation', nodeId: keep, cite: { sourceId: 's_nosuch00', quote: 'q' } }, 'not_found'],
      ['unknown tempId', { op: 'createLink', from: 'tmp:zzz', to: keep, type: 'RELATES_TO' }, 'invalid'],
      ['delete twice', { op: 'deleteNode', id: keep }, 'not_found'],
    ];
    for (const [name, bad, code] of failures) {
      const ops = name === 'delete twice' ? [...good, { op: 'deleteNode', id: keep } as Op, bad] : [...good, bad];
      await rejects(apply(s, ops, `fails: ${name}`), code);
      assert.deepEqual(await counts(s), before, name);
      assert.equal(JSON.stringify(await s.getNode(keep)), detailBefore, `${name}: the existing node is untouched`);
      assert.equal(JSON.stringify(await s.listSources()), sourcesBefore, `${name}: citations are untouched`);
      assert.deepEqual(await s.search('ghost'), [], `${name}: no search index entries were left`);
      assert.deepEqual(await s.search('ghost', { mode: 'keyword' }), []);
      assert.equal((await s.search('Renamed', { mode: 'keyword' })).length, 0);
      assert.equal((await s.query("MATCH (e:Entry) WHERE e.text CONTAINS 'ghost' RETURN count(e) AS c")).rows[0].c, 0, name + ' ' + JSON.stringify((await s.query("MATCH (e:Entry) RETURN e.text AS t, e.nodeId AS n")).rows));
    }
    // and the same ops without the bad one do work afterwards
    const ok = await apply(s, good);
    assert.equal(ok.change.counts.nodes, 2);
    assert.equal((await s.search('Quasar', { mode: 'keyword' }))[0].node.title, 'Quasar ghost');
  });
});

test('undo is refused, and changes nothing, when a later edit makes it unsafe', async () => {
  await withStorage(async (box) => {
    const s = box.storage;
    const mk = await apply(s, [{ op: 'createNode', tempId: 'tmp:n', title: 'Original', kind: 'note' }]);
    const n = mk.idMap['tmp:n'];
    const link = await apply(s, [{ op: 'createLink', from: n, to: await area(s, 'Home'), type: 'PART_OF' }]);
    const before = await counts(s);
    await rejects(s.undo(mk.change.id), 'conflict');
    assert.deepEqual(await counts(s), before);
    assert.equal((await s.getNode(n))!.node.title, 'Original');
    assert.equal((await s.listChanges())[1].undone, false);

    await s.undo(link.change.id);
    await s.undo(mk.change.id);
    assert.equal(await s.getNode(n), null);

    // two edits to one node: the older cannot be undone first
    const m = await apply(s, [{ op: 'createNode', tempId: 'tmp:m', title: 'First', kind: 'note' }]);
    const id = m.idMap['tmp:m'];
    const e1 = await apply(s, [{ op: 'updateNode', id, patch: { title: 'Second' } }]);
    const e2 = await apply(s, [{ op: 'updateNode', id, patch: { title: 'Third' } }]);
    await rejects(s.undo(e1.change.id), 'conflict', /edited after/);
    assert.equal((await s.getNode(id))!.node.title, 'Third');
    await s.undo(e2.change.id);
    assert.equal((await s.getNode(id))!.node.title, 'Second');
    await s.undo(e1.change.id);
    assert.equal((await s.getNode(id))!.node.title, 'First');
    assert.equal(titles(await s.search('First', { mode: 'keyword' }))[0], 'First');
  });
});

test('mergeNodes moves links, entries and citations, drops self-links and duplicates, and undoes exactly', async () => {
  await withStorage(async (box) => {
    const s = box.storage;
    const { source } = await s.addSource({ title: 'Src', text: 'alpha beta gamma delta', kind: 'paste' });
    const r = await apply(s, [
      { op: 'createNode', tempId: 'tmp:k', title: 'Keep me', kind: 'goal', notes: 'keeper notes', cite: { sourceId: source.id, quote: 'alpha' } },
      { op: 'createNode', tempId: 'tmp:r', title: 'Remove me', kind: 'goal', notes: 'duplicate notes', cite: { sourceId: source.id, quote: 'beta' } },
      { op: 'createNode', tempId: 'tmp:x', title: 'X', kind: 'note' },
      { op: 'createNode', tempId: 'tmp:y', title: 'Y', kind: 'note' },
      { op: 'createNode', tempId: 'tmp:z', title: 'Z', kind: 'note' },
      { op: 'createLink', from: 'tmp:k', to: 'tmp:x', type: 'SUPPORTS' },
      { op: 'createLink', from: 'tmp:r', to: 'tmp:x', type: 'SUPPORTS' }, // exact duplicate once moved
      { op: 'createLink', from: 'tmp:r', to: 'tmp:k', type: 'RELATES_TO' }, // self-link once moved
      { op: 'createLink', from: 'tmp:r', to: 'tmp:y', type: 'BLOCKS', note: 'moves' },
      { op: 'createLink', from: 'tmp:z', to: 'tmp:r', type: 'ADDRESSES' },
      { op: 'createLink', from: 'tmp:r', to: 'tmp:x', type: 'TRIGGERS' }, // same pair, other type: kept
      { op: 'addEntry', nodeId: 'tmp:r', date: '2025-01-05', text: 'entry one', cite: { sourceId: source.id, quote: 'gamma' } },
      { op: 'addEntry', nodeId: 'tmp:r', date: '2025-01-06', text: 'entry two', value: 3, unit: 'x' },
      { op: 'addEntry', nodeId: 'tmp:k', date: '2025-01-07', text: 'keeper entry' },
    ]);
    const id = (t: string) => r.idMap[`tmp:${t}`];
    const snap = async () => JSON.stringify([await s.getNode(id('k')), await s.getNode(id('r')), await s.getNode(id('x')), await s.getNode(id('y')), await s.getNode(id('z')), await s.listSources()]);
    const before = await snap();
    const countsBefore = await counts(s);

    const merge = await apply(s, [{ op: 'mergeNodes', keepId: id('k'), removeId: id('r') }], 'Merge');
    assert.equal(await s.getNode(id('r')), null);
    const k = (await s.getNode(id('k')))!;
    assert.equal(k.node.notes, 'keeper notes\n\nduplicate notes');
    assert.equal(k.entries.length, 3);
    assert.deepEqual(k.entries.map((e) => e.nodeId), [id('k'), id('k'), id('k')]);
    assert.deepEqual(k.links.map((l) => `${l.direction} ${l.type} ${l.other.title}`).sort(), ['in ADDRESSES Z', 'out BLOCKS Y', 'out SUPPORTS X', 'out TRIGGERS X']);
    assert.equal(k.links.find((l) => l.type === 'BLOCKS')?.note, 'moves');
    assert.deepEqual(k.citations.map((c) => c.quote).sort(), ['alpha', 'beta']);
    assert.equal((await s.listSources())[0].entryCount, 1);
    assert.equal((await s.getNode(id('x')))!.node.degree, 2);
    assert.equal((await counts(s)).links, countsBefore.links - 2);
    assert.equal((await s.search('duplicate', { mode: 'keyword' }))[0].node.id, id('k'), 'the merged notes are searchable on the kept node');
    assert.deepEqual(titles(await s.search('Remove me', { mode: 'keyword' })), []);
    assert.equal((await s.search('entry two', { mode: 'keyword' }))[0].node.id, id('k'));
    await rejects(apply(s, [{ op: 'mergeNodes', keepId: id('k'), removeId: id('k') }]), 'invalid');

    await s.undo(merge.change.id);
    assert.equal(await snap(), before, 'every node, link, entry and citation is back as it was');
    assert.deepEqual((await counts(s)).links, countsBefore.links);
    assert.equal((await s.search('Remove me', { mode: 'keyword' }))[0].node.id, id('r'));
    assert.equal((await s.search('entry two', { mode: 'keyword' }))[0].node.id, id('r'));
  });
});

// ------------------------------------------------------------------ sources, documents

test('the same source text is recognised, and sources report who cites them', async () => {
  await withStorage(async (box) => {
    const s = box.storage;
    const a = await s.addSource({ title: 'First', text: '  Line one\r\nLine two  \n', kind: 'paste' });
    assert.equal(a.duplicate, false);
    assert.match(a.source.id, /^s_[0-9a-z]{8}$/);
    assert.match(a.source.hash, /^[0-9a-f]{64}$/);
    const b = await s.addSource({ title: 'Again', text: 'Line one\nLine two', kind: 'file', filename: 'x.txt' });
    assert.equal(b.duplicate, true);
    assert.equal(b.source.id, a.source.id);
    assert.equal(b.source.title, 'First');
    const c = await s.addSource({ title: 'Other', text: 'Line one\nLine three', kind: 'file', filename: 'o.md' });
    assert.equal(c.duplicate, false);
    assert.equal(c.source.filename, 'o.md');
    assert.equal(a.source.filename, null);
    assert.equal((await s.getSource(a.source.id))!.text, '  Line one\r\nLine two  \n', 'kept verbatim');
    assert.equal(await s.getSource('s_missing0'), null);
    await rejects(s.addSource({ title: 'x', text: '   ', kind: 'paste' }), 'invalid');

    await apply(s, [
      { op: 'createNode', tempId: 'tmp:n', title: 'N1', kind: 'note', cite: { sourceId: a.source.id, quote: 'Line one' } },
      { op: 'createNode', tempId: 'tmp:m', title: 'N2', kind: 'note', cite: { sourceId: a.source.id, quote: 'Line two' } },
      { op: 'addEntry', nodeId: 'tmp:n', date: '2025-01-01', text: 'e', cite: { sourceId: a.source.id, quote: 'Line one' } },
      { op: 'addCitation', nodeId: 'tmp:n', cite: { sourceId: a.source.id, quote: 'Line one' } }, // already there: skipped
    ]);
    const list = await s.listSources();
    assert.equal(list.length, 2);
    const first = list.find((x) => x.id === a.source.id)!;
    assert.deepEqual([first.nodeCount, first.entryCount, first.chars], [2, 1, 23]);
    assert.ok(!('text' in first));
    assert.deepEqual([list.find((x) => x.id === c.source.id)!.nodeCount, list.find((x) => x.id === c.source.id)!.entryCount], [0, 0]);
    assert.equal((await s.getNode((await s.search('N1', { mode: 'keyword' }))[0].node.id))!.citations.length, 1);
  });
});

test('small documents: put, get, replace, list newest first, delete', async () => {
  await withStorage(async (box) => {
    const s = box.storage;
    await s.putDoc('proposals', 'p1', { n: 1 });
    await s.putDoc('proposals', 'p2', { n: 2 });
    await s.putDoc('threads', 't1', { t: 'x' });
    assert.deepEqual(await s.getDoc('proposals', 'p1'), { n: 1 });
    assert.equal(await s.getDoc('proposals', 'nope'), null);
    await s.putDoc('proposals', 'p1', { n: 11 });
    assert.deepEqual(await s.listDocs('proposals'), [{ n: 11 }, { n: 2 }]);
    assert.deepEqual(await s.listDocs('proposals', { limit: 1 }), [{ n: 11 }]);
    await s.deleteDoc('proposals', 'p2');
    assert.deepEqual(await s.listDocs('proposals'), [{ n: 11 }]);
    assert.deepEqual(await s.listDocs('threads'), [{ t: 'x' }]);
    const again = await box.reopen();
    assert.deepEqual(await again.getDoc('proposals', 'p1'), { n: 11 });
  });
});

// ------------------------------------------------------------------ tracking

test('series groups numbers by unit, oldest first; the digest names neglected areas', async () => {
  await withStorage(async (box) => {
    const s = box.storage;
    const health = await area(s, 'Health');
    const r = await apply(s, [
      { op: 'createNode', tempId: 'tmp:loop', title: 'Fail-fast loop', kind: 'practice' },
      { op: 'createNode', tempId: 'tmp:old', title: 'Old project', kind: 'project' },
      { op: 'createLink', from: 'tmp:loop', to: health, type: 'PART_OF' },
      { op: 'addEntry', nodeId: 'tmp:loop', date: '2025-03-10', text: 'second', value: 8, unit: 'min' },
      { op: 'addEntry', nodeId: 'tmp:loop', date: '2025-01-10', text: 'first', value: 12, unit: 'min' },
      { op: 'addEntry', nodeId: 'tmp:loop', date: '2025-02-10', text: 'mood', value: 7, unit: '/10' },
      { op: 'addEntry', nodeId: 'tmp:loop', date: '2025-02-11', text: 'no number' },
    ]);
    const series = await s.series(r.idMap['tmp:loop']);
    assert.equal(series.length, 2);
    const min = series.find((x) => x.unit === 'min')!;
    assert.deepEqual(min.points.map((p) => [p.date, p.value, p.text]), [['2025-01-10', 12, 'first'], ['2025-03-10', 8, 'second']]);
    assert.ok(min.points.every((p) => p.entryId.startsWith('e_')));
    assert.equal(series.find((x) => x.unit === '/10')!.points.length, 1);
    assert.deepEqual(await s.series(r.idMap['tmp:old']), []);
    await rejects(s.series('n_nothere0'), 'not_found');

    const tl = await s.timeline({ nodeId: r.idMap['tmp:loop'] });
    assert.deepEqual(tl.map((e) => e.date), ['2025-03-10', '2025-02-11', '2025-02-10', '2025-01-10']);
    assert.equal(tl[0].nodeTitle, 'Fail-fast loop');
    assert.equal(tl[0].nodeKind, 'practice');
    assert.equal((await s.timeline({ from: '2025-02-01', to: '2025-02-28' })).length, 2);
    assert.equal((await s.timeline({ limit: 1 })).length, 1);

    // the digest for the period that holds the entries
    const d = await s.digest('2025-02-01', '2025-03-31');
    assert.equal(d.entries.length, 3);
    assert.equal(d.summary, null);
    assert.deepEqual(d.byArea.map((a) => [a.area.title, a.entries]), [['Health', 3]]);
    assert.equal(d.neglected.length, 9);
    assert.ok(d.neglected.every((a) => a.title !== 'Health'));
    assert.ok(d.neglected.some((a) => a.title === 'Work'));

    // changes and created nodes are counted for today; the setup change is not
    const today = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const day = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
    const week = await s.digest(day, day);
    assert.equal(week.changes, 1);
    assert.deepEqual(week.nodesCreated.map((n) => n.title).sort(), ['Fail-fast loop', 'Old project']);
    assert.ok(week.byArea.some((a) => a.area.title === 'Health' && a.nodesTouched >= 1));
    assert.ok(!week.neglected.some((a) => a.title === 'Health'));
    await s.undo((await s.listChanges())[0].id);
    assert.equal((await s.digest(day, day)).changes, 0, 'an undone change does not count');
    await rejects(s.digest('2025-05-01', '2025-04-01'), 'invalid');
  });
});

test('timeline and listChanges filter and page cleanly', async () => {
  await withStorage(async (box) => {
    const s = box.storage;
    const health = await area(s, 'Health');
    const work = await area(s, 'Work');
    await apply(s, [
      { op: 'createNode', tempId: 'tmp:loop', title: 'Fail-fast loop', kind: 'practice' },
      { op: 'createLink', from: 'tmp:loop', to: health, type: 'PART_OF' },
      { op: 'addEntry', nodeId: 'tmp:loop', date: '2025-03-10', text: 'fourth' },
      { op: 'addEntry', nodeId: 'tmp:loop', date: '2025-02-11', text: 'third' },
      { op: 'addEntry', nodeId: 'tmp:loop', date: '2025-02-10', text: 'second' },
      { op: 'addEntry', nodeId: 'tmp:loop', date: '2025-01-10', text: 'first' },
    ], 'User added practice entries');
    await apply(s, [
      { op: 'createNode', tempId: 'tmp:wtask', title: 'Ship v1', kind: 'task' },
      { op: 'createNode', tempId: 'tmp:loose', title: 'Loose thought', kind: 'note' },
      { op: 'createLink', from: 'tmp:wtask', to: work, type: 'PART_OF' },
      { op: 'addEntry', nodeId: 'tmp:wtask', date: '2025-03-12', text: 'tagged' },
      { op: 'addEntry', nodeId: 'tmp:loose', date: '2025-03-11', text: 'unfiled' },
    ], 'AI added work and loose entries', 'ai');

    assert.deepEqual((await s.timeline({ limit: 2, offset: 2 })).map((e) => e.date), ['2025-03-10', '2025-02-11']);
    assert.deepEqual((await s.timeline({ areaId: health })).map((e) => e.date), ['2025-03-10', '2025-02-11', '2025-02-10', '2025-01-10']);
    assert.deepEqual((await s.timeline({ areaId: work })).map((e) => e.nodeTitle), ['Ship v1']);
    assert.deepEqual((await s.timeline({ areaId: 'none' })).map((e) => e.nodeTitle), ['Loose thought']);
    assert.deepEqual((await s.timeline({ kind: 'Task' })).map((e) => e.nodeTitle), ['Ship v1']);
    assert.deepEqual(await s.timeline({ areaId: work, kind: 'practice' }), []);
    assert.deepEqual((await s.timeline({ areaId: health, limit: 2, offset: 2 })).map((e) => e.date), ['2025-02-10', '2025-01-10']);

    const aiChanges = await s.listChanges({ actor: 'ai' });
    assert.equal(aiChanges.length, 1);
    assert.equal(aiChanges[0].summary, 'AI added work and loose entries');
    assert.equal((await s.listChanges({ q: 'LOOSE' })).length, 1);
    assert.equal((await s.listChanges({ actor: 'user', q: 'loose' })).length, 0);
    const page1 = await s.listChanges({ limit: 1, offset: 0 });
    const page2 = await s.listChanges({ limit: 1, offset: 1 });
    assert.notEqual(page1[0].id, page2[0].id);

    // Over 200 matching nodes exercises the batched scan path in GrafeoStorage.timeline.
    const bulkOps: Op[] = [];
    for (let i = 0; i < 205; i++) {
      bulkOps.push({ op: 'createNode', tempId: `tmp:b${i}`, title: `Bulk ${i}`, kind: 'habit' });
      bulkOps.push({ op: 'createLink', from: `tmp:b${i}`, to: health, type: 'PART_OF' });
    }
    bulkOps.push({ op: 'addEntry', nodeId: 'tmp:b0', date: '2025-04-01', text: 'bulk one' });
    bulkOps.push({ op: 'addEntry', nodeId: 'tmp:b1', date: '2025-04-02', text: 'bulk two' });
    await apply(s, bulkOps, 'Bulk health habits');
    assert.deepEqual((await s.timeline({ areaId: health, kind: 'habit', limit: 1, offset: 1 })).map((e) => e.text), ['bulk one']);
  });
});

test('the digest says what moved per area: new nodes, tasks marked done, links made', async () => {
  await withStorage(async (box) => {
    const s = box.storage;
    const health = await area(s, 'Health');
    const work = await area(s, 'Work');
    const r = await apply(s, [
      { op: 'createNode', tempId: 'tmp:dentist', title: 'Book dentist', kind: 'task', status: 'active' },
      { op: 'createNode', tempId: 'tmp:report', title: 'Send report', kind: 'task' },
      { op: 'createNode', tempId: 'tmp:old', title: 'Already finished', kind: 'task', status: 'done' },
      { op: 'createNode', tempId: 'tmp:goal', title: 'Get fit', kind: 'goal' },
      { op: 'createNode', tempId: 'tmp:loose', title: 'Loose note', kind: 'note' },
      { op: 'createLink', from: 'tmp:dentist', to: health, type: 'PART_OF' },
      { op: 'createLink', from: 'tmp:report', to: work, type: 'PART_OF' },
      { op: 'createLink', from: 'tmp:old', to: work, type: 'PART_OF' },
      { op: 'createLink', from: 'tmp:goal', to: health, type: 'PART_OF' },
    ]);
    const id = (k: string) => r.idMap[`tmp:${k}`];
    await apply(s, [
      { op: 'updateNode', id: id('dentist'), patch: { status: 'done' } },
      { op: 'updateNode', id: id('goal'), patch: { status: 'done' } },
      { op: 'updateNode', id: id('old'), patch: { status: 'done', notes: 'edited' } },
      { op: 'createLink', from: id('report'), to: id('goal'), type: 'SUPPORTS' },
    ]);

    const day = localDate(new Date());
    const d = await s.digest(day, day);
    assert.equal(d.linksMade, 5);
    assert.deepEqual(d.moved.map((m) => m.area?.title ?? null), ['Health', 'Work', null]);
    const [h, w, none] = d.moved;
    assert.deepEqual(h.added.map((n) => n.title).sort(), ['Book dentist', 'Get fit']);
    assert.deepEqual(h.closed.map((n) => n.title), ['Book dentist'], 'a goal is not a task, and a task already done was not finished now');
    assert.equal(h.linkCount, 3, 'a link between two areas counts in both');
    assert.deepEqual(w.closed, []);
    assert.equal(w.linkCount, 3);
    assert.deepEqual(none.added.map((n) => n.title), ['Loose note']);

    // Reopened tasks and undone changes drop out.
    await apply(s, [{ op: 'updateNode', id: id('dentist'), patch: { status: 'active' } }]);
    assert.deepEqual((await s.digest(day, day)).moved.flatMap((m) => m.closed), []);
    await s.undo((await s.listChanges())[0].id);
    assert.equal((await s.digest(day, day)).moved[0].closed.length, 1);
    await s.undo((await s.listChanges({ limit: 5 }))[1].id);
    const back = await s.digest(day, day);
    assert.deepEqual(back.moved.flatMap((m) => m.closed), []);
    assert.equal(back.linksMade, 4);

    const past = await s.digest('2025-02-01', '2025-02-28');
    assert.deepEqual([past.moved, past.linksMade], [[], 0]);
  });
});

// ------------------------------------------------------------------ safety

test('backup writes the engine copy and readable text files, and prunes only old dated folders', async () => {
  await withStorage(async (box) => {
    const s = box.storage;
    const { source } = await s.addSource({ title: 'Journal', text: 'Journal text with ünïcode', kind: 'paste' });
    const r = await apply(s, [
      { op: 'createNode', tempId: 'tmp:a', title: 'Backed up', kind: 'note', notes: 'line\nbreak', cite: { sourceId: source.id, quote: 'Journal' } },
      { op: 'createNode', tempId: 'tmp:b', title: 'Linked', kind: 'note' },
      { op: 'createLink', from: 'tmp:a', to: 'tmp:b', type: 'SUPPORTS', note: 'n' },
      { op: 'addEntry', nodeId: 'tmp:a', date: '2025-01-01', text: 'an entry', value: 2.5, unit: 'h' },
    ]);
    await s.putDoc('proposals', 'p1', { hello: 'world' });

    const root = backupDir();
    mkdirSync(join(root, '2020-01-01_000000', 'engine'), { recursive: true });
    writeFileSync(join(root, '2020-01-01_000000', 'engine', 'old.bin'), 'old');
    mkdirSync(join(root, 'notes-from-me'), { recursive: true });
    writeFileSync(join(root, 'notes-from-me', 'keep.txt'), 'mine');
    writeFileSync(join(root, '2020-01-01_000000.txt'), 'not a folder');
    mkdirSync(join(root, '2020-13-45_999999x'), { recursive: true });
    const recent = join(root, stamp(new Date(Date.now() - 86_400_000)));
    mkdirSync(recent, { recursive: true });

    const b = await s.backup();
    assert.ok(b.dir.startsWith(root));
    assert.match(b.dir, /[\\/]\d{4}-\d{2}-\d{2}_\d{6}$/);
    for (const f of ['nodes.jsonl', 'links.jsonl', 'entries.jsonl', 'sources.jsonl', 'citations.jsonl', 'changes.jsonl']) {
      assert.ok(b.files.includes(f), f);
      assert.ok(existsSync(join(b.dir, f)), f);
    }
    assert.ok(existsSync(join(b.dir, 'engine', 'backup_manifest.json')), 'the engine backup is there');

    const read = (f: string) => readFileSync(join(b.dir, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
    const nodes = read('nodes.jsonl');
    assert.equal(nodes.length, 12);
    assert.deepEqual(nodes.find((n) => n.id === r.idMap['tmp:a']), {
      id: r.idMap['tmp:a'], title: 'Backed up', kind: 'note', notes: 'line\nbreak', status: '', due: null, createdAt: r.change.createdAt, updatedAt: r.change.createdAt, hiddenFrom: [],
    });
    const links = read('links.jsonl');
    assert.equal(links.length, 1);
    assert.equal(links[0].from, r.idMap['tmp:a']);
    assert.equal(links[0].to, r.idMap['tmp:b']);
    assert.equal(links[0].type, 'SUPPORTS');
    assert.equal(read('entries.jsonl')[0].value, 2.5);
    assert.equal(read('sources.jsonl')[0].text, 'Journal text with ünïcode');
    assert.deepEqual(read('citations.jsonl').map((c) => [c.holderId, c.quote]), [[r.idMap['tmp:a'], 'Journal']]);
    const changes = read('changes.jsonl');
    assert.equal(changes.length, 2);
    assert.equal(changes[1].summary, 'test change');
    assert.ok(Array.isArray((changes[1].ops as { ops: unknown[] }).ops));
    assert.equal(read('docs.jsonl')[0].collection, 'proposals');
    for (const f of b.files.filter((x) => x.endsWith('.jsonl'))) assert.doesNotMatch(readFileSync(join(b.dir, f), 'utf8'), /embedding|searchText/, f);

    assert.equal(existsSync(join(root, '2020-01-01_000000')), false, 'the old dated folder was pruned');
    assert.ok(existsSync(join(root, 'notes-from-me', 'keep.txt')), 'other folders are never touched');
    assert.ok(existsSync(join(root, '2020-01-01_000000.txt')), 'files are never touched');
    assert.ok(existsSync(join(root, '2020-13-45_999999x')));
    assert.ok(existsSync(recent), 'a recent dated folder is kept');

    const b2 = await s.backup(); // same second or not, it must not reuse a folder
    assert.notEqual(b2.dir, b.dir);
    assert.ok(existsSync(b.dir));
  });
});

test('data survives closing and reopening: indexes, history and undo still work', async () => {
  await withStorage(async (box) => {
    const s = box.storage;
    const r = await apply(s, [
      { op: 'createNode', tempId: 'tmp:a', title: 'Persistent walrus', kind: 'note', notes: 'tusks' },
      { op: 'addEntry', nodeId: 'tmp:a', date: '2025-01-01', text: 'saw an narwhal' },
      { op: 'createLink', from: 'tmp:a', to: await area(s, 'Play'), type: 'PART_OF' },
    ]);
    const id = r.idMap['tmp:a'];
    const snapshot = JSON.stringify(await s.getNode(id));
    const s2 = await box.reopen();
    assert.equal(JSON.stringify(await s2.getNode(id)), snapshot);
    assert.equal((await s2.meta()).stats.changes, 2);
    assert.equal((await s2.search('walrus', { mode: 'keyword' }))[0].node.id, id);
    assert.equal((await s2.search('narwhal', { mode: 'keyword' }))[0].matched, 'entry');
    assert.equal((await s2.search('walrus tusks'))[0].node.id, id);
    const more = await apply(s2, [{ op: 'createNode', title: 'After reopen narwhal', kind: 'note' }]);
    assert.equal((await s2.search('narwhal', { mode: 'keyword' })).length, 2);
    await s2.undo(r.change.id);
    assert.equal(await s2.getNode(id), null);
    const changes = await s2.listChanges();
    assert.deepEqual(changes.slice(0, 2).map((c) => [c.id, c.undone]), [[more.change.id, false], [r.change.id, true]]);
  });
});

test('moving a node into a group (new link, old link removed) is one change, and undo puts it back', async () => {
  await withStorage(async ({ storage: s }) => {
    await s.init();
    const work = (await s.meta()).areas.find((x) => x.title === 'Work')!;
    const made = await apply(s, [
      { op: 'createNode', tempId: 'tmp:a', title: 'Ticket triage', kind: 'practice' },
      { op: 'createLink', from: 'tmp:a', to: work.id, type: 'PART_OF' },
    ]);
    const nodeId = made.idMap['tmp:a'];
    const oldLink = (await s.getNode(nodeId))!.links.find((l) => l.other.id === work.id)!;
    const moved = await apply(s, [
      { op: 'createNode', tempId: 'tmp:g', title: 'Support', kind: 'group' },
      { op: 'createLink', from: 'tmp:g', to: work.id, type: 'PART_OF' },
      { op: 'createLink', from: nodeId, to: 'tmp:g', type: 'PART_OF' },
      { op: 'deleteLink', id: oldLink.id },
    ], 'Organise: Work', 'ai');
    const group = moved.idMap['tmp:g'];
    let d = (await s.getNode(nodeId))!;
    assert.deepEqual(d.links.map((l) => l.other.id), [group]);
    assert.equal(d.node.areaId, work.id, 'still coloured as Work through its group');
    assert.deepEqual((await s.meta()).groups.map((g) => g.title), ['Support']);
    await s.undo(moved.change.id);
    d = (await s.getNode(nodeId))!;
    assert.deepEqual(d.links.map((l) => l.other.id), [work.id]);
    assert.equal(await s.getNode(group), null);
    assert.deepEqual((await s.meta()).groups, []);
  });
});

test('changing embedding vector size resets mismatched vectors on reopen and via resetVectors', async () => {
  const { getSettings, saveSettings } = await import('../config.ts');
  await withStorage(async (box) => {
    const s = box.storage;
    const r = await apply(s, [{ op: 'createNode', tempId: 'tmp:a', title: 'Morning walk', kind: 'habit', notes: 'Around the park' }]);
    const id = r.idMap['tmp:a'];
    assert.equal((await s.nodeVectors!([id])).get(id)!.length, 384);

    // Runtime reset to 16 dimensions clears old vectors and lets new writes index at 16.
    saveSettings({ embed: { ...getSettings().embed, dims: 16 } });
    await s.resetVectors!(16);
    assert.equal((await s.nodeVectors!([id])).size, 0);
    await apply(s, [{ op: 'updateNode', id, patch: { notes: 'Around the park daily' } }]);
    assert.equal((await s.nodeVectors!([id])).get(id)!.length, 16);

    // Reopening with another dimension (e.g. edited settings.json while stopped) also recovers cleanly.
    saveSettings({ embed: { ...getSettings().embed, dims: 8 } });
    const s2 = await box.reopen();
    assert.equal((await s2.nodeVectors!([id])).size, 0);
    await apply(s2, [{ op: 'createNode', tempId: 'tmp:b', title: 'Evening stretch', kind: 'habit' }]);
    assert.equal((await s2.search('Evening stretch')).length >= 1, true);
  });
});
