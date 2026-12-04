// Picks the storage engine named in settings. Another engine means another file implementing Storage.
import { getSettings } from '../config.ts';
import { GrafeoStorage } from './grafeo.ts';
import { StorageError } from './types.ts';
import type { Storage } from './types.ts';

export function createStorage(): Storage {
  const engine: string = getSettings().storage.engine;
  if (engine === 'grafeo') return new GrafeoStorage();
  throw new StorageError('invalid', `There is no storage engine called "${engine}". Use "grafeo".`);
}

export { StorageError } from './types.ts';
export type { Storage } from './types.ts';
