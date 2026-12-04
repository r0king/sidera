// Settings, paths and keys. Nothing here talks to the database or to an AI provider.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AiSettings, MemoryNote, PrivacySettings, ScheduleSettings } from '../shared/types.ts';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// Tests point these at a temporary folder so they never touch real data.
export const paths = {
  get data() { return resolve(process.env.SIDERA_DATA ?? resolve(ROOT, 'data')); },
  get settings() { return resolve(process.env.SIDERA_SETTINGS ?? resolve(ROOT, 'settings.json')); },
  get env() { return resolve(process.env.SIDERA_ENV ?? resolve(ROOT, '.env')); },
  get webDist() { return resolve(process.env.SIDERA_WEB ?? resolve(ROOT, 'web', 'dist')); },
  /** The search model is large and identical for every data folder, so it is cached once. */
  get models() { return resolve(process.env.SIDERA_MODELS ?? resolve(ROOT, 'data', 'models')); },
};

export interface Settings {
  port: number;
  /**
   * Extra names or addresses the page may be opened under, besides localhost. The server still listens on
   * this machine only; something else (such as `tailscale serve`) has to forward to it.
   */
  allowedHosts: string[];
  /** Seeded as area nodes the first time the database is created. Editing this later does not rename existing areas. */
  areas: string[];
  storage: { engine: 'grafeo' };
  embed: {
    /** 'local' runs a small model on this machine. 'hash' is a meaningless but instant stand-in for tests. */
    provider: 'local' | 'hash';
    model: string;
    dims: number;
  };
  backup: {
    /** Null means <data>/backups. Point it at a synced folder to keep a copy off this disk. */
    dir: string | null;
    keepDays: number;
    everyHours: number;
  };
  ai: AiSettings;
  schedule: ScheduleSettings;
  privacy: PrivacySettings;
  /** Standing notes the AI keeps in mind across talks. Kept in settings so they survive a new thread. */
  memory: MemoryNote[];
}

const everyDay = [0, 1, 2, 3, 4, 5, 6];

/** Every check-in starts switched off: nothing runs or notifies until the person turns one on. */
export const defaultSchedule: ScheduleSettings = {
  paused: false,
  talk: { autoApply: false, about: '' },
  checkins: [
    { id: 'k_morning0', name: 'Morning plan', kind: 'talk', enabled: false, time: '08:30', days: [1, 2, 3, 4, 5], focus: 'What is on today, and the one thing that matters most.', notify: true },
    { id: 'k_evening0', name: 'Evening review', kind: 'talk', enabled: false, time: '21:00', days: everyDay, focus: 'How the day went: what got done, what slipped, anything worth remembering, and how you feel.', notify: true },
    { id: 'k_weekrev0', name: 'Weekly review', kind: 'talk', enabled: false, time: '18:00', days: [0], focus: 'The week as a whole: progress on goals, people, health, and what to change next week.', notify: true },
    { id: 'k_digest00', name: 'Weekly digest', kind: 'digest', enabled: false, time: '09:00', days: [0], focus: '', notify: true },
  ],
};


export const defaultSettings: Settings = {
  port: 4680,
  allowedHosts: [],
  areas: ['Health', 'Mind', 'Work', 'Money', 'Relationships', 'Family', 'Home', 'Play', 'Growth', 'Meaning'],
  storage: { engine: 'grafeo' },
  embed: { provider: 'local', model: 'Xenova/all-MiniLM-L6-v2', dims: 384 },
  backup: { dir: null, keepDays: 14, everyHours: 24 },
  ai: {
    profiles: [],
    use: { ingest: '', ask: '', capture: '', digest: '' },
    limits: { maxSteps: 24, maxOutputTokens: 16000, chunkChars: 8000, secondLooks: 1, queryTimeoutMs: 5000, queryMaxRows: 200 },
  },
  schedule: defaultSchedule,
  privacy: { aiSeesAll: false },
  memory: [],
};

let cached: Settings | null = null;

function merge<T>(base: T, over: unknown): T {
  if (over === undefined || over === null) return base;
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return over as T;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(over as Record<string, unknown>)) {
    out[k] = k in out ? merge(out[k], v) : v;
  }
  return out as T;
}

/** Reads settings.json over the defaults. Creates the file on first run. */
export function getSettings(): Settings {
  if (cached) return cached;
  if (existsSync(paths.settings)) {
    cached = merge(defaultSettings, JSON.parse(readFileSync(paths.settings, 'utf8')));
  } else {
    cached = structuredClone(defaultSettings);
    if (process.env.SIDERA_EMBED === 'hash') cached.embed.provider = 'hash';
    writeSettingsFile(cached);
  }
  if (process.env.SIDERA_EMBED === 'hash' || process.env.SIDERA_EMBED === 'local') {
    cached = { ...cached, embed: { ...cached.embed, provider: process.env.SIDERA_EMBED } };
  }
  if (process.env.SIDERA_PORT) cached = { ...cached, port: Number(process.env.SIDERA_PORT) };
  return cached;
}

function writeSettingsFile(s: Settings) {
  mkdirSync(dirname(paths.settings), { recursive: true });
  writeFileSync(paths.settings, JSON.stringify(s, null, 2) + '\n', 'utf8');
}

/** Shallow-merges a patch into settings and writes the file. */
export function saveSettings(patch: Partial<Settings>): Settings {
  const next = { ...getSettings(), ...patch };
  writeSettingsFile(next);
  cached = null;
  return getSettings();
}

/** For tests: forget the cached settings so the next read comes from disk. */
export function resetSettingsCache() {
  cached = null;
}

export function backupDir(): string {
  const dir = getSettings().backup.dir;
  if (!dir) return resolve(paths.data, 'backups');
  return isAbsolute(dir) ? dir : resolve(ROOT, dir);
}

// ---------------------------------------------------------------- keys
// Keys live in .env, are read into this process only, and are never sent to the page.

let envLoaded = false;

function parseEnv(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out.set(line.slice(0, eq).trim(), value);
  }
  return out;
}

function loadEnv() {
  if (envLoaded) return;
  envLoaded = true;
  if (!existsSync(paths.env)) return;
  for (const [k, v] of parseEnv(readFileSync(paths.env, 'utf8'))) {
    // The file wins, so a key saved from the settings screen takes effect at once.
    process.env[k] = v;
  }
}

const KEY_NAME = /^[A-Z][A-Z0-9_]{2,63}$/;

export function getKey(keyEnv: string | undefined): string | null {
  if (!keyEnv) return null;
  loadEnv();
  const v = process.env[keyEnv];
  return v && v.trim() ? v.trim() : null;
}

/** Writes or removes one key in .env. An empty value removes it. */
export function setKey(keyEnv: string, value: string) {
  if (!KEY_NAME.test(keyEnv)) throw new Error('Key names must be UPPER_SNAKE_CASE, for example ANTHROPIC_API_KEY.');
  if (/[\r\n]/.test(value)) throw new Error('A key cannot contain a line break.');
  loadEnv();
  const current = existsSync(paths.env) ? parseEnv(readFileSync(paths.env, 'utf8')) : new Map<string, string>();
  const trimmed = value.trim();
  if (trimmed) {
    current.set(keyEnv, trimmed);
    process.env[keyEnv] = trimmed;
  } else {
    current.delete(keyEnv);
    delete process.env[keyEnv];
  }
  const body = ['# Sidera keys. Never commit or share this file.', ...[...current].map(([k, v]) => `${k}=${v}`)].join('\n') + '\n';
  mkdirSync(dirname(paths.env), { recursive: true });
  writeFileSync(paths.env, body, 'utf8');
}

/** For tests. */
export function resetEnvCache() {
  envLoaded = false;
}
