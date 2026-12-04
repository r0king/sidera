// Kills a writer mid-run and checks that nothing acknowledged is lost and nothing is half-applied.
//
//   node scripts/crash-test.ts [rounds=3]
//
// Each round starts a child process that applies changes in a loop on a temporary database and
// prints the id of each change after applyChange resolved. The parent kills the child hard at a
// random moment, reopens the database and checks it. Every round continues on the same database,
// so reopening after a crash and writing again is covered too. Exit code 0 means every round passed.
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const SELF = resolve(import.meta.filename);

async function useDataDir(dir: string) {
  process.env.SIDERA_DATA = dir;
  process.env.SIDERA_SETTINGS = join(dir, 'settings.json');
  process.env.SIDERA_EMBED = 'hash';
  const { resetSettingsCache } = await import('../server/config.ts');
  resetSettingsCache();
  const { createStorage } = await import('../server/storage/index.ts');
  return createStorage();
}

// ------------------------------------------------------------------ child: write until killed

async function child(dir: string, round: number) {
  const s = await useDataDir(dir);
  await s.init();
  const areas = (await s.meta()).areas;
  let source = (await s.listSources())[0]?.id;
  if (!source) source = (await s.addSource({ title: 'Crash source', text: 'Passage used for citations.', kind: 'paste' })).source.id;
  process.stdout.write('ready\n');
  for (let i = 0; ; i++) {
    const r = await s.applyChange({
      actor: 'user',
      summary: `crash ${round}-${i}`,
      ops: [
        { op: 'createNode', tempId: 'tmp:n', title: `Crash node ${round} ${i}`, kind: 'crash', notes: `written in round ${round}`, cite: { sourceId: source, quote: 'Passage' } },
        { op: 'createLink', from: 'tmp:n', to: areas[i % areas.length].id, type: 'PART_OF' },
        { op: 'createLink', from: 'tmp:n', to: areas[(i + 1) % areas.length].id, type: 'RELATES_TO', note: 'second' },
        { op: 'addEntry', nodeId: 'tmp:n', date: '2025-01-01', text: `entry ${round} ${i}`, value: i, unit: 'x' },
      ],
    });
    process.stdout.write(`ok ${r.change.id} ${r.idMap['tmp:n']} ${round} ${i}\n`);
  }
}

// ------------------------------------------------------------------ parent: kill, reopen, verify

interface Acked { changeId: string; nodeId: string; round: number; i: number }

async function runChild(dir: string, round: number): Promise<Acked[]> {
  const proc = spawn(process.execPath, [SELF, 'child', dir, String(round)], {
    env: { ...process.env, SIDERA_DATA: dir, SIDERA_SETTINGS: join(dir, 'settings.json'), SIDERA_EMBED: 'hash' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const acked: Acked[] = [];
  let killedAt = 0;
  const exited = new Promise<void>((done) => proc.on('exit', () => done()));
  const lines = createInterface({ input: proc.stdout });
  lines.on('line', (line) => {
    const p = line.split(' ');
    if (p[0] === 'ok') acked.push({ changeId: p[1], nodeId: p[2], round: Number(p[3]), i: Number(p[4]) });
    // Kill a random short while after the first acknowledged change, while writes are still streaming.
    if (p[0] === 'ok' && !killedAt) {
      killedAt = Date.now();
      setTimeout(() => proc.kill('SIGKILL'), 40 + Math.floor(Math.random() * 500));
    }
  });
  const guard = setTimeout(() => proc.kill('SIGKILL'), 60_000);
  await exited;
  clearTimeout(guard);
  await new Promise((r) => setTimeout(r, 50));
  return acked;
}

async function verify(dir: string, acked: Acked[], allAcked: Acked[], round: number) {
  const s = await useDataDir(dir);
  const t = Date.now();
  await s.init();
  const reopenMs = Date.now() - t;

  // Everything that was acknowledged is there, in full.
  const changes = [];
  for (let offset = 0; ; offset += 500) {
    const page = await s.listChanges({ limit: 500, offset });
    changes.push(...page);
    if (page.length < 500) break;
  }
  const ids = new Set(changes.map((c) => c.id));
  for (const a of allAcked) {
    assert.ok(ids.has(a.changeId), `change ${a.changeId} was acknowledged but is missing after the crash`);
    const d = await s.getNode(a.nodeId);
    assert.ok(d, `node ${a.nodeId} is missing`);
    assert.equal(d.node.title, `Crash node ${a.round} ${a.i}`);
    assert.equal(d.links.length, 2, `node ${a.nodeId} should have both links`);
    assert.equal(d.entries.length, 1, `node ${a.nodeId} should have its entry`);
    assert.equal(d.entries[0].text, `entry ${a.round} ${a.i}`);
    assert.equal(d.citations.length, 1, `node ${a.nodeId} should have its citation`);
  }

  // Nothing is half-applied: every committed change made exactly its one node, two links, one entry, one citation.
  const mine = changes.filter((c) => c.summary.startsWith('crash '));
  const k = mine.length;
  assert.ok(k >= allAcked.length);
  assert.ok(k - allAcked.length <= 1, `at most the one in-flight change may be committed without being acknowledged (found ${k - allAcked.length})`);
  assert.ok(mine.every((c) => c.counts.nodes === 1 && c.counts.links === 2 && c.counts.entries === 1 && !c.undone));
  const afterCrash = changes.filter((c) => c.summary === 'after the crash').length;
  assert.equal(afterCrash, round - 1, 'the checks of earlier rounds left their own change behind');
  const m = await s.meta();
  assert.deepEqual([m.stats.nodes, m.stats.links, m.stats.entries, m.stats.changes], [10 + k, 2 * k, k, 1 + k + afterCrash], 'counts match the committed changes');
  const one = async (q: string) => (await s.query(q)).rows[0].c as number;
  assert.equal(await one('MATCH (e:Entry)-[:ENTRY_OF]->(n:Thing) WHERE e.nodeId = n.id RETURN count(e) AS c'), k, 'every entry belongs to a node');
  assert.equal(await one('MATCH (n:Thing)-[:FROM_SOURCE]->(s:Source) RETURN count(n) AS c'), k, 'every citation is attached');
  assert.equal(await one('MATCH (a)-[r]->(b) RETURN count(r) AS c'), 2 * k + k + k, 'no stray relationships');
  assert.equal(await one('MATCH (n:Thing) WHERE n.embedding IS NOT NULL RETURN count(n) AS c'), 10 + k, 'every node has its vector');
  assert.equal(await one('MATCH (e:Entry) WHERE e.embedding IS NOT NULL RETURN count(e) AS c'), k, 'every entry has its vector');

  // The search indexes came back too.
  if (allAcked.length) {
    const last = allAcked[allAcked.length - 1];
    const hit = await s.search(`Crash node ${last.round} ${last.i}`, { mode: 'keyword' });
    assert.ok(hit.some((h) => h.node.id === last.nodeId), 'keyword search finds the last acknowledged node');
    const viaEntry = await s.search(`entry ${last.round} ${last.i}`, { mode: 'keyword' });
    assert.ok(viaEntry.some((h) => h.node.id === last.nodeId), 'keyword search finds it through its entry');
    const byMeaning = await s.search(`Crash node ${last.round} ${last.i}`, { mode: 'meaning', limit: 10 });
    assert.ok(byMeaning.some((h) => h.node.id === last.nodeId), 'vector search finds it');
  }

  // And the database is writable and undoable after the crash.
  const next = await s.applyChange({ actor: 'user', summary: 'after the crash', ops: [{ op: 'createNode', title: 'After the crash', kind: 'note' }] });
  await s.undo(next.change.id);
  await s.close();
  console.log(`round ${round}: killed after ${acked.length} acknowledged changes; ${k} committed in total; reopened in ${reopenMs} ms; all checks passed`);
}

async function parent(rounds: number) {
  const dir = mkdtempSync(join(tmpdir(), 'sidera-crash-'));
  const all: Acked[] = [];
  try {
    for (let round = 1; round <= rounds; round++) {
      const acked = await runChild(dir, round);
      assert.ok(acked.length > 0, 'the child did not write anything before it was killed');
      all.push(...acked);
      await verify(dir, acked, all, round);
    }
    console.log(`PASS: ${rounds} hard kills, ${all.length} acknowledged changes, nothing lost, nothing half-applied`);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

const [mode, dir, round] = process.argv.slice(2);
if (mode === 'child') {
  child(dir, Number(round)).catch((e) => {
    console.error(e);
    process.exit(1);
  });
} else {
  parent(Number(mode) || 3).then(
    () => process.exit(0),
    (e) => {
      console.error('FAIL:', e);
      process.exit(1);
    },
  );
}
