// Restores a database from one of the dated backup folders into a NEW data folder.
//
//   node scripts/restore-backup.ts <backup folder> <new data folder>
//
// It never overwrites: the new data folder must not already hold a database. To use the restored
// copy, stop Sidera and either start it with SIDERA_DATA=<new data folder>, or move your current
// data folder aside and put the restored one in its place.
import { existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const [backupArg, targetArg] = process.argv.slice(2);
if (!backupArg || !targetArg) {
  console.error('Usage: node scripts/restore-backup.ts <backup folder> <new data folder>');
  process.exit(2);
}

const backup = resolve(backupArg);
const engineDir = existsSync(join(backup, 'engine')) ? join(backup, 'engine') : backup;
if (!existsSync(engineDir)) {
  console.error(`No backup found at ${backup}`);
  process.exit(1);
}

const target = resolve(targetArg);
const file = join(target, 'sidera.grafeo');
if (existsSync(file)) {
  console.error(`${target} already holds a database. Choose an empty folder; this script never overwrites.`);
  process.exit(1);
}
mkdirSync(target, { recursive: true });

const require = createRequire(import.meta.url);
const { GrafeoDB } = require('@grafeo-db/js') as { GrafeoDB: { restoreToEpoch(dir: string, epoch: number, out: string): void } };
// An epoch past the end of the chain restores the latest state the backup holds.
GrafeoDB.restoreToEpoch(engineDir, Number.MAX_SAFE_INTEGER, file);

// Open it through the normal storage code to prove it is usable, and report what is inside.
process.env.SIDERA_DATA = target;
const { createStorage } = await import('../server/storage/index.ts');
const storage = createStorage();
await storage.init();
const meta = await storage.meta();
await storage.close();
console.log(`Restored into ${target}`);
console.log(`Nodes ${meta.stats.nodes}, links ${meta.stats.links}, entries ${meta.stats.entries}, sources ${meta.stats.sources}, changes ${meta.stats.changes}`);
