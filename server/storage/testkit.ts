// Helpers for tests: a fresh database in a temporary folder, removed afterwards.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetSettingsCache } from '../config.ts';
import type { Storage } from './types.ts';
import { createStorage } from './index.ts';

export interface Sandbox {
  dir: string;
  storage: Storage;
  /** Closes and reopens the same database folder. */
  reopen(): Promise<Storage>;
}

/** Points the app at a temporary data folder and settings file, then opens storage there. */
export async function withStorage(
  run: (box: Sandbox) => Promise<void>,
  opts: { embed?: 'hash' | 'local'; keepDays?: number } = {},
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'sidera-test-'));
  const saved = { d: process.env.SIDERA_DATA, s: process.env.SIDERA_SETTINGS, e: process.env.SIDERA_EMBED };
  process.env.SIDERA_DATA = dir;
  process.env.SIDERA_SETTINGS = join(dir, 'settings.json');
  process.env.SIDERA_EMBED = opts.embed ?? 'hash';
  resetSettingsCache();
  let storage = createStorage();
  const box: Sandbox = {
    dir,
    get storage() {
      return storage;
    },
    async reopen() {
      await storage.close();
      resetSettingsCache();
      storage = createStorage();
      await storage.init();
      return storage;
    },
  };
  try {
    await storage.init();
    await run(box);
  } finally {
    await storage.close().catch(() => {});
    process.env.SIDERA_DATA = saved.d;
    process.env.SIDERA_SETTINGS = saved.s;
    process.env.SIDERA_EMBED = saved.e;
    if (saved.d === undefined) delete process.env.SIDERA_DATA;
    if (saved.s === undefined) delete process.env.SIDERA_SETTINGS;
    if (saved.e === undefined) delete process.env.SIDERA_EMBED;
    resetSettingsCache();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
