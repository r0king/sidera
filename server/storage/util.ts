// Small helpers shared by the storage files: ids, normalising and checking input, dates.
import { createHash, randomInt } from 'node:crypto';
import type { Audience, Status } from '../../shared/types.ts';
import { AUDIENCES } from '../privacy.ts';
import { StorageError } from './types.ts';

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

export function newId(prefix: 'n_' | 'l_' | 'e_' | 's_' | 'c_', taken?: (id: string) => boolean): string {
  for (;;) {
    let s = prefix;
    for (let i = 0; i < 8; i++) s += ALPHABET[randomInt(36)];
    if (!taken || !taken(s)) return s;
  }
}

export const STATUSES: readonly string[] = ['active', 'paused', 'done', 'rejected'];
export const RESERVED_LINK_TYPES = new Set(['ENTRY_OF', 'FROM_SOURCE']);
const LINK_TYPE = /^[A-Z][A-Z0-9_]*$/;

export function invalid(message: string): never {
  throw new StorageError('invalid', message);
}

export function normLinkType(raw: unknown): string {
  if (typeof raw !== 'string') invalid('A link needs a type, for example SUPPORTS.');
  const t = (raw as string).trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (!LINK_TYPE.test(t)) {
    invalid(`"${(raw as string).trim()}" is not a usable link type. Use letters, numbers and underscores, starting with a letter, for example PART_OF.`);
  }
  if (RESERVED_LINK_TYPES.has(t)) invalid(`${t} is used by Sidera itself and cannot be a link type.`);
  return t;
}

export function normKind(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) invalid('A node needs a kind, for example goal or note.');
  const k = (raw as string).trim().toLowerCase();
  if (k.length > 60) invalid('A kind can be at most 60 characters.');
  return k;
}

export function normTitle(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) invalid('A node needs a title.');
  const t = (raw as string).trim();
  if (t.length > 500) invalid('A title can be at most 500 characters. Put the rest in the notes.');
  return t;
}

export function normNotes(raw: unknown): string {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') invalid('Notes must be text.');
  return raw as string;
}

export function normStatus(raw: unknown): Status | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string' || !STATUSES.includes(raw)) {
    invalid(`Status must be one of ${STATUSES.join(', ')}, or empty.`);
  }
  return raw as Status;
}

/** A due date from a change: a real YYYY-MM-DD day, or empty for none. */
export function normDue(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === '') return null;
  return checkDate(raw, 'A due date');
}

/** Checks a hiddenFrom value from a change: a list of known audiences, none twice. Returns it sorted. */
export function normHiddenFrom(raw: unknown): Audience[] {
  if (!Array.isArray(raw)) invalid('hiddenFrom must be a list, for example ["ai"] or [].');
  const seen = new Set<string>();
  for (const a of raw as unknown[]) {
    if (typeof a !== 'string' || !AUDIENCES.includes(a as Audience)) invalid(`hiddenFrom can only hold ${AUDIENCES.map((x) => `"${x}"`).join(' and ')}.`);
    if (seen.has(a as string)) invalid(`hiddenFrom names "${a}" twice.`);
    seen.add(a as string);
  }
  return [...seen].sort() as Audience[];
}

/** What is stored on the node: JSON text. A missing or unreadable value (a database from before the mark) is []. */
export function readHiddenFrom(raw: unknown): Audience[] {
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? (v.filter((a) => AUDIENCES.includes(a)).sort() as Audience[]) : [];
  } catch {
    return [];
  }
}

export function normNote(raw: unknown): string {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') invalid('A link note must be text.');
  return (raw as string).trim();
}

export function checkDate(raw: unknown, what = 'Date'): string {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) invalid(`${what} must look like 2025-03-31.`);
  const d = new Date(`${raw}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== raw) invalid(`${raw} is not a real date.`);
  return raw as string;
}

export function normValue(raw: unknown): number | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) invalid('A log number must be a finite number.');
  return raw as number;
}

export function normUnit(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') invalid('A unit must be text, for example km.');
  const u = (raw as string).trim();
  return u ? u : null;
}

export const nowIso = () => new Date().toISOString();

const p2 = (n: number) => String(n).padStart(2, '0');

/** The calendar date on this machine, YYYY-MM-DD. Accepts a Date or an ISO timestamp. */
export function localDate(d: Date | string): string {
  const x = typeof d === 'string' ? new Date(d) : d;
  return `${x.getFullYear()}-${p2(x.getMonth() + 1)}-${p2(x.getDate())}`;
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function stamp(d = new Date()): string {
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
}

export function hashText(text: string): string {
  const normalised = text.replace(/\r\n?/g, '\n').trim();
  return createHash('sha256').update(normalised, 'utf8').digest('hex');
}

/** Converts what the engine hands back (BigInt, typed arrays) into plain JSON values. */
export function plain(v: unknown): unknown {
  if (typeof v === 'bigint') return Number(v);
  if (v === null || typeof v !== 'object') return v;
  if (v instanceof Date) return v.toISOString();
  if (ArrayBuffer.isView(v)) return Array.from(v as unknown as ArrayLike<number>, Number);
  if (Array.isArray(v)) return v.map(plain);
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) out[k] = plain(x);
  return out;
}

export function embedTextOf(title: string, notes: string): string {
  const t = notes.trim() ? `${title}. ${notes.trim()}` : title;
  return t.length > 2000 ? t.slice(0, 2000) : t;
}
