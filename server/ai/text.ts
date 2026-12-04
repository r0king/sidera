// Small text helpers: quote matching, chunking, trimming, ids, dates.

const SINGLE_QUOTES = /[‘’‚‛′´`]/g;
const DOUBLE_QUOTES = /[“”„‟″«»]/g;

function normChar(ch: string): string {
  return ch.replace(SINGLE_QUOTES, "'").replace(DOUBLE_QUOTES, '"');
}

/** Whitespace collapsed to single spaces, quote marks straightened, trimmed. */
export function normaliseForQuote(s: string): string {
  let out = '';
  let space = false;
  for (const ch of s) {
    if (/\s/.test(ch)) { space = true; continue; }
    if (space && out) out += ' ';
    space = false;
    out += normChar(ch);
  }
  return out;
}

/**
 * Finds `quote` in `source`, ignoring whitespace differences and quote-mark style.
 * Returns the passage exactly as written in the source, or null when it is not there.
 */
export function findQuote(source: string, quote: string | null | undefined): string | null {
  if (!quote) return null;
  const q = normaliseForQuote(quote);
  if (q.length < 3) return null;
  let norm = '';
  const starts: number[] = [];
  const ends: number[] = [];
  let pendingSpaceAt = -1;
  let i = 0;
  for (const ch of source) {
    const len = ch.length;
    if (/\s/.test(ch)) {
      if (pendingSpaceAt < 0) pendingSpaceAt = i;
      i += len;
      continue;
    }
    if (pendingSpaceAt >= 0 && norm) {
      norm += ' ';
      starts.push(pendingSpaceAt);
      ends.push(i);
    }
    pendingSpaceAt = -1;
    const n = normChar(ch);
    for (let k = 0; k < n.length; k++) { norm += n[k]; starts.push(i); ends.push(i + len); }
    i += len;
  }
  const at = norm.indexOf(q);
  if (at < 0) return null;
  return source.slice(starts[at], ends[at + q.length - 1]);
}

export function trim(s: string | null | undefined, n: number): string {
  const t = String(s ?? '');
  return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t;
}

export function oneLine(s: string, n = 80): string {
  return trim(s.replace(/\s+/g, ' ').trim(), n);
}

const B36 = 'abcdefghijklmnopqrstuvwxyz0123456789';
export function randomId(prefix: string, len = 8): string {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  let out = '';
  for (const b of bytes) out += B36[b % 36];
  return prefix + out;
}

export const newProposalId = () => randomId('p_');
export const newThreadId = () => randomId('t_');
export const newMessageId = () => randomId('m_');

/** Local calendar date as YYYY-MM-DD. */
export function today(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function isDate(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function addDays(date: string, days: number): string {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Splits text into pieces of at most `max` characters, on paragraph boundaries where possible.
 * A paragraph longer than `max` is split at line ends, then sentence ends, then by force.
 */
export function chunkText(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const paras = text.split(/\n[ \t]*\n/);
  const atoms: string[] = [];
  for (const p of paras) {
    if (p.length + 2 <= max) atoms.push(p + '\n\n');
    else for (const part of splitLong(p, max - 2)) atoms.push(part + '\n\n');
  }
  const pieces: string[] = [];
  let cur = '';
  for (const a of atoms) {
    if (cur && cur.length + a.length > max) { pieces.push(cur); cur = ''; }
    cur += a;
  }
  if (cur) pieces.push(cur);
  return pieces.map((p) => p.trim()).filter(Boolean);
}

function splitLong(p: string, max: number): string[] {
  const out: string[] = [];
  let rest = p;
  while (rest.length > max) {
    const window = rest.slice(0, max);
    let cut = window.lastIndexOf('\n') + 1;
    if (cut < max * 0.3) cut = Math.max(window.lastIndexOf('. '), window.lastIndexOf('? '), window.lastIndexOf('! ')) + 2;
    if (cut < max * 0.3) cut = window.lastIndexOf(' ') + 1;
    if (cut < max * 0.3) cut = max;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest) out.push(rest);
  return out;
}
