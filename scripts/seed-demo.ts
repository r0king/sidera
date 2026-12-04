// Fills a database with a synthetic but plausible graph, for testing the map at scale.
//
//   node scripts/seed-demo.ts <dataDir> [nodes=3000]
//
// Refuses to run if <dataDir> already holds a database. Uses the instant "hash" embedder unless
// SIDERA_EMBED=local is set, so the meaning search in a seeded database is not meaningful.
// Afterwards it reports how long creation took and how fast the main reads are.
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Op } from '../shared/types.ts';

const dataDir = process.argv[2] ? resolve(process.argv[2]) : '';
const total = Number(process.argv[3] ?? 3000);
if (!dataDir || !Number.isInteger(total) || total < 1) {
  console.error('Usage: node scripts/seed-demo.ts <dataDir> [nodes=3000]');
  process.exit(2);
}
if (existsSync(join(dataDir, 'sidera.grafeo'))) {
  console.error(`Refusing to seed ${dataDir}: it already contains a database. Pick an empty folder.`);
  process.exit(2);
}
mkdirSync(dataDir, { recursive: true });
process.env.SIDERA_DATA = dataDir;
process.env.SIDERA_SETTINGS = join(dataDir, 'settings.json');
process.env.SIDERA_EMBED ??= 'hash';

const { createStorage } = await import('../server/storage/index.ts');

// A small deterministic random generator, so two runs build the same graph.
let seed = 20250101;
const rand = () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 2 ** 32;
};
const pick = <T>(a: readonly T[]): T => a[Math.floor(rand() * a.length)];

const KINDS: { kind: string; weight: number; titles: string[]; unit?: [string, number, number] }[] = [
  { kind: 'goal', weight: 14, titles: ['Run a 10k', 'Read twelve books', 'Save an emergency fund', 'Learn conversational Spanish', 'Ship the side project', 'Cook five new recipes', 'Swim a mile', 'Finish the course'], unit: ['km', 2, 12] },
  { kind: 'habit', weight: 14, titles: ['Sleep by 11', 'Morning walk', 'Weekly review', 'Stretch after work', 'Phone away at dinner', 'Journal before bed', 'Drink water', 'Cold shower'], unit: ['hours', 5, 9] },
  { kind: 'project', weight: 10, titles: ['Kitchen renovation', 'Website redesign', 'Tax filing', 'Garden beds', 'Home network', 'Photo archive'] },
  { kind: 'person', weight: 12, titles: ['Alex', 'Priya', 'Jordan', 'Sam', 'Maya', 'Chen', 'Dana', 'Luca', 'Noor', 'Tomas'] },
  { kind: 'event', weight: 6, titles: ['Quarterly demo', 'Family dinner', 'Dentist visit', 'Conference talk', 'Trip planning'] },
  { kind: 'trait', weight: 5, titles: ['Logic-first', 'Quick to commit', 'Avoids small talk', 'Needs a plan', 'Learns by building'] },
  { kind: 'pattern', weight: 7, titles: ['Thought-to-body handoff', 'Late-night scrolling', 'Overcommitting on Mondays', 'Skipping lunch', 'Perfectionist rewrite'] },
  { kind: 'insight', weight: 8, titles: ['Fear of undefined situations', 'Rest makes the work better', 'Small steps beat big plans', 'Mood follows sleep', 'Say no earlier'] },
  { kind: 'practice', weight: 8, titles: ['Fail-fast loop', 'Two-minute rule', 'Timeboxing', 'Rubber duck', 'Weekly reset'], unit: ['min', 2, 30] },
  { kind: 'playbook', weight: 4, titles: ['Two versions', 'Pre-meeting checklist', 'Hard conversation script', 'Travel packing'] },
  { kind: 'note', weight: 12, titles: ['Idea', 'Reminder', 'Quote', 'Question', 'Observation', 'Link to follow up'] },
];
const WEIGHT = KINDS.reduce((a, k) => a + k.weight, 0);
const pickKind = () => {
  let r = rand() * WEIGHT;
  for (const k of KINDS) if ((r -= k.weight) < 0) return k;
  return KINDS[0];
};
const LINK_TYPES = [['SUPPORTS', 30], ['RELATES_TO', 25], ['PART_OF', 12], ['TRIGGERS', 8], ['BLOCKS', 8], ['EXPLAINS', 7], ['ADDRESSES', 6], ['APPLIES', 4]] as const;
const pickLinkType = () => {
  let r = rand() * LINK_TYPES.reduce((a, t) => a + t[1], 0);
  for (const [t, w] of LINK_TYPES) if ((r -= w) < 0) return t;
  return 'RELATES_TO';
};
const STATUSES = [null, null, 'active', 'active', 'paused', 'done', 'rejected'] as const;
const WORDS = ['morning', 'weekly', 'deep', 'quick', 'slow', 'shared', 'daily', 'quiet', 'bold', 'simple', 'small', 'long', 'early', 'late'];
const NOTE_BITS = ['came up again this week', 'worth revisiting after the holidays', 'felt easier than expected', 'needs a clearer first step', 'linked to how I slept', 'a good example of the pattern'];

function dateAgo(days: number): string {
  const d = new Date(Date.now() - days * 86_400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const ms = (t: number) => Math.round((performance.now() - t) * 10) / 10;
async function time<T>(label: string, runs: number, fn: () => Promise<T>): Promise<T> {
  let out!: T;
  const times: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t = performance.now();
    out = await fn();
    times.push(performance.now() - t);
  }
  const sorted = [...times].sort((a, b) => a - b);
  const fmt = (n: number) => `${Math.round(n * 100) / 100} ms`;
  console.log(`  ${label.padEnd(34)} first ${fmt(times[0])}   median ${fmt(sorted[Math.floor(sorted.length / 2)])}   worst ${fmt(sorted[sorted.length - 1])}   (${runs} runs)`);
  return out;
}

const storage = createStorage();
const t0 = performance.now();
await storage.init();
const areas = (await storage.meta()).areas.map((a) => a.id);
const known: string[] = []; // real ids of nodes created so far
const degree = new Map<string, number>();
const BATCH = 100;
let links = 0;
let entries = 0;
const tCreate = performance.now();

for (let done = 0; done < total; done += BATCH) {
  const n = Math.min(BATCH, total - done);
  const ops: Op[] = [];
  const temp: string[] = [];
  for (let i = 0; i < n; i++) {
    const k = pickKind();
    const tmp = `tmp:${i}`;
    const base = pick(k.titles);
    const title = k.kind === 'person' ? `${base} ${done + i}` : `${pick(WORDS)} ${base.toLowerCase()} ${done + i}`;
    ops.push({ op: 'createNode', tempId: tmp, title: k.kind === 'person' ? title : title[0].toUpperCase() + title.slice(1), kind: k.kind, notes: rand() < 0.6 ? `${base} ${pick(NOTE_BITS)}.` : '', status: pick(STATUSES) });
    // every node belongs to an area; most also link to earlier nodes, favouring well-connected ones
    ops.push({ op: 'createLink', from: tmp, to: pick(areas), type: 'PART_OF' });
    links++;
    const extra = rand() < 0.15 ? 0 : 1 + Math.floor(rand() * 3);
    for (let j = 0; j < extra; j++) {
      const pool = temp.length > 0 && rand() < 0.3 ? temp : known;
      if (pool.length === 0) continue;
      let target = pick(pool);
      if (pool === known && rand() < 0.5) {
        const other = pick(pool);
        if ((degree.get(other) ?? 0) > (degree.get(target) ?? 0)) target = other; // mild preference for hubs
      }
      if (target === tmp) continue;
      ops.push({ op: 'createLink', from: tmp, to: target, type: pickLinkType() });
      links++;
      if (!target.startsWith('tmp:')) degree.set(target, (degree.get(target) ?? 0) + 1);
    }
    if (k.unit && rand() < 0.35) {
      const [unit, lo, hi] = k.unit;
      const count = 3 + Math.floor(rand() * 6);
      for (let e = 0; e < count; e++) {
        const value = Math.round((lo + rand() * (hi - lo)) * 10) / 10;
        ops.push({ op: 'addEntry', nodeId: tmp, date: dateAgo(Math.floor(rand() * 180)), text: `${pick(['Did', 'Logged', 'Managed', 'Tried'])} ${value} ${unit}`, value, unit });
        entries++;
      }
    }
    temp.push(tmp);
  }
  const r = await storage.applyChange({ actor: 'user', summary: `Seed nodes ${done + 1}-${done + n}`, ops });
  for (const id of Object.values(r.idMap)) known.push(id);
}
const createMs = performance.now() - tCreate;
await storage.close();

console.log(`Seeded ${dataDir}`);
console.log(`  ${total} nodes, ${links} links, ${entries} log entries created in ${(createMs / 1000).toFixed(1)} s (${Math.round(total / (createMs / 1000))} nodes/s, ${Math.ceil(total / BATCH)} changes of up to ${BATCH} nodes)`);
console.log(`  embeddings: ${process.env.SIDERA_EMBED}${process.env.SIDERA_EMBED === 'hash' ? ' (instant but meaningless; search by meaning will not mean anything here)' : ''}`);

// Reopen from disk, as the server would after a restart, then time the reads the page and the AI depend on.
const s = createStorage();
const tOpen = performance.now();
await s.init();
console.log(`  reopen + load into memory: ${ms(tOpen)} ms`);
const meta = await s.meta();
console.log(`  graph now: ${meta.stats.nodes} nodes, ${meta.stats.links} links, ${meta.stats.entries} entries, ${meta.stats.changes} changes`);
const hub = (await s.overview({ limit: 1 })).nodes.find((n) => n.kind !== 'area')!;
const someNode = (await s.listNodes({ kind: 'goal', limit: 50 }))[25];
console.log('Timings:');
await time('overview (150 + areas)', 20, () => s.overview());
await time(`neighbours depth 2 (hub, deg ${hub.degree})`, 20, () => s.neighbours(hub.id, 2));
await time('neighbours depth 3 (hub)', 20, () => s.neighbours(hub.id, 3));
await time('search "morning run" (hybrid)', 20, () => s.search('morning run'));
await time('search "sleep" (keyword)', 20, () => s.search('sleep', { mode: 'keyword' }));
await time('getNode (hub)', 50, () => s.getNode(hub.id));
await time('getNode (a goal with entries)', 50, () => s.getNode(someNode.id));
await time('findPath (two goals)', 20, async () => s.findPath(someNode.id, hub.id));
await time('listNodes kind=goal limit 200', 20, () => s.listNodes({ kind: 'goal' }));
const t1 = performance.now();
await s.applyChange({ actor: 'user', summary: 'one more', ops: [{ op: 'createNode', tempId: 'tmp:x', title: 'One more', kind: 'note' }, { op: 'createLink', from: 'tmp:x', to: hub.id, type: 'RELATES_TO' }] });
console.log(`  one node and one link written after seeding: ${ms(t1)} ms`);
await time('after a write: first overview', 1, () => s.overview());
await s.close();
console.log(`Total ${((performance.now() - t0) / 1000).toFixed(1)} s. To look at it: SIDERA_DATA=${dataDir} SIDERA_SETTINGS=${join(dataDir, 'settings.json')} node server/main.ts`);
