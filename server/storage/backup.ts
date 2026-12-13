// Backups: the engine's own backup plus a plain-text export that can be read without the database.
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GrafeoDB } from '@grafeo-db/js';
import { backupDir, getSettings } from '../config.ts';
import { rows } from './prims.ts';
import type { Tx } from './prims.ts';
import { readHiddenFrom, stamp } from './util.ts';

const DATED = /^(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})(\d{2})$/;

const EXPORTS: { file: string; query: string; shape?: (r: Record<string, unknown>) => Record<string, unknown> }[] = [
  {
    file: 'nodes.jsonl',
    query: 'MATCH (n:Thing) RETURN n.id AS id, n.title AS title, n.kind AS kind, n.notes AS notes, n.status AS status, n.due AS due, n.createdAt AS createdAt, n.updatedAt AS updatedAt, n.hiddenFrom AS hiddenFrom ORDER BY n.createdAt, n.id',
    shape: (r) => ({ ...r, due: r.due || null, hiddenFrom: readHiddenFrom(r.hiddenFrom) }),
  },
  {
    file: 'links.jsonl',
    query: 'MATCH (a:Thing)-[r]->(b:Thing) RETURN r.id AS id, a.id AS src, b.id AS dst, type(r) AS type, r.note AS note, r.createdAt AS createdAt ORDER BY r.createdAt, r.id',
    shape: (r) => ({ id: r.id, from: r.src, to: r.dst, type: r.type, note: r.note, createdAt: r.createdAt }),
  },
  {
    file: 'entries.jsonl',
    query: 'MATCH (e:Entry) RETURN e.id AS id, e.nodeId AS nodeId, e.date AS date, e.text AS text, e.value AS value, e.unit AS unit, e.createdAt AS createdAt ORDER BY e.date, e.createdAt, e.id',
  },
  {
    file: 'sources.jsonl',
    query: 'MATCH (s:Source) RETURN s.id AS id, s.title AS title, s.kind AS kind, s.filename AS filename, s.hash AS hash, s.createdAt AS createdAt, s.text AS text ORDER BY s.createdAt, s.id',
  },
  {
    file: 'changes.jsonl',
    query: 'MATCH (c:Change) RETURN c.id AS id, c.seq AS seq, c.actor AS actor, c.summary AS summary, c.createdAt AS createdAt, c.undone AS undone, c.undoneAt AS undoneAt, c.sourceId AS sourceId, c.ops AS ops, c.inverse AS inverse ORDER BY c.seq',
    shape: (r) => ({ ...r, ops: safeParse(r.ops), inverse: safeParse(r.inverse) }),
  },
  {
    file: 'docs.jsonl',
    query: 'MATCH (d:Doc) RETURN d.collection AS collection, d.id AS id, d.json AS json ORDER BY d.collection, d.id',
    shape: (r) => ({ collection: r.collection, id: r.id, value: safeParse(r.json) }),
  },
];

function safeParse(s: unknown): unknown {
  try {
    return JSON.parse(String(s));
  } catch {
    return s;
  }
}

export async function runBackup(db: GrafeoDB, tx: Tx): Promise<{ dir: string; files: string[] }> {
  const parent = backupDir();
  mkdirSync(parent, { recursive: true });
  // Two backups in the same second must not share a folder.
  let when = new Date();
  let dir = join(parent, stamp(when));
  while (existsSync(dir)) {
    when = new Date(when.getTime() + 1000);
    dir = join(parent, stamp(when));
  }
  mkdirSync(dir);
  const files: string[] = [];

  db.backupFull(join(dir, 'engine'));
  files.push('engine');

  for (const ex of EXPORTS) {
    const lines = (await rows(tx, ex.query)).map((r) => JSON.stringify(ex.shape ? ex.shape(r) : r));
    writeFileSync(join(dir, ex.file), lines.length ? lines.join('\n') + '\n' : '', 'utf8');
    files.push(ex.file);
  }
  const cites: string[] = [];
  for (const label of ['Thing', 'Entry']) {
    for (const r of await rows(tx, `MATCH (h:${label})-[c:FROM_SOURCE]->(s:Source) RETURN h.id AS holderId, c.quote AS quote, s.id AS sourceId ORDER BY h.id, s.id`)) {
      cites.push(JSON.stringify({ holderId: r.holderId, holderKind: label === 'Thing' ? 'node' : 'entry', sourceId: r.sourceId, quote: r.quote }));
    }
  }
  writeFileSync(join(dir, 'citations.jsonl'), cites.length ? cites.join('\n') + '\n' : '', 'utf8');
  files.push('citations.jsonl');

  prune(parent, dir);
  return { dir, files };
}

/** Removes dated backup folders older than the keep window. Anything not named like a dated folder is left alone. */
function prune(parent: string, current: string) {
  const keepDays = getSettings().backup.keepDays;
  if (!(keepDays > 0)) return;
  const cutoff = Date.now() - keepDays * 86_400_000;
  for (const name of readdirSync(parent)) {
    const m = DATED.exec(name);
    if (!m) continue;
    const full = join(parent, name);
    if (full === current) continue;
    let isDir = false;
    try { isDir = statSync(full).isDirectory(); } catch { /* vanished */ }
    if (!isDir) continue;
    const at = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])).getTime();
    if (at < cutoff) rmSync(full, { recursive: true, force: true });
  }
}
