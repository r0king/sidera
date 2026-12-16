// Readers for structured text formats: CSV/TSV tables, JSON/JSONL notes and saved .eml emails.
// Each turns the file's bytes into clean Markdown or plain text for ingest, and is loaded only
// when a file of that kind arrives.
import { AiError } from '../ai/errors.ts';
import { htmlToText } from './documents.ts';

const invalid = (message: string) => new AiError('invalid', 400, message);

function tidy(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/\u0000/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function decodeUtf8(bytes: Uint8Array, kind: string): string {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw invalid(`This ${kind} file is not UTF-8 text Sidera can read. Save it as UTF-8 and try again.`);
  }
  return text.replace(/^\uFEFF/, '').replace(/\u0000/g, '').replace(/\r\n?/g, '\n');
}

// ---------------------------------------------------------------- CSV / TSV

function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function readDelimited(bytes: Uint8Array, delimiter: string, kind: string): string {
  const text = decodeUtf8(bytes, kind);
  const rows = parseDelimited(text, delimiter).filter((r) => r.some((c) => c.trim().length > 0));
  if (rows.length === 0) throw invalid(`This ${kind} file has no rows in it.`);

  const cols = Math.max(...rows.map((r) => r.length));
  const cell = (v: string) => v.replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|');
  const formatRow = (r: string[]) => `| ${Array.from({ length: cols }, (_, i) => cell(r[i] ?? '')).join(' | ')} |`;
  const sep = `| ${Array.from({ length: cols }, () => '---').join(' | ')} |`;
  return [formatRow(rows[0]), sep, ...rows.slice(1).map(formatRow)].join('\n');
}

export function readCsv(bytes: Uint8Array): string {
  return readDelimited(bytes, ',', 'CSV');
}

export function readTsv(bytes: Uint8Array): string {
  return readDelimited(bytes, '\t', 'TSV');
}

// ---------------------------------------------------------------- JSON / JSONL

const TITLE_KEYS = ['title', 'name', 'subject', 'heading'];
const BODY_KEYS = new Set(['body', 'content', 'notes', 'note', 'text', 'description', 'summary']);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isPrimitive(v: unknown): v is string | number | boolean {
  return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';
}

function isEmptyJson(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === 'string') return !v.trim();
  if (Array.isArray(v)) return v.every(isEmptyJson);
  if (isPlainObject(v)) return Object.values(v).every(isEmptyJson);
  return false;
}

function findTitleEntry(obj: Record<string, unknown>): [string, string] | null {
  for (const wanted of TITLE_KEYS) {
    for (const [k, v] of Object.entries(obj)) {
      if (k.toLowerCase() === wanted && typeof v === 'string') {
        const clean = v.trim();
        if (clean && !clean.includes('\n')) return [k, clean];
      }
    }
  }
  return null;
}

function formatInlinePrimitiveArray(arr: unknown[]): string | null {
  const vals = arr.filter((x) => !isEmptyJson(x));
  if (vals.length === 0) return '';
  if (!vals.every(isPrimitive)) return null;
  const strs = vals.map((v) => String(v).trim());
  if (strs.some((s) => s.includes('\n') || s.length > 80)) return null;
  return strs.join(', ');
}

function formatJsonObject(obj: Record<string, unknown>, level: number): string {
  const lines: string[] = [];
  const titleEntry = findTitleEntry(obj);
  if (titleEntry) {
    lines.push(`${'#'.repeat(Math.min(level, 6))} ${titleEntry[1]}`);
  }

  const meta: string[] = [];
  const longProse: { key: string; text: string; isBody: boolean }[] = [];
  const nested: string[] = [];

  for (const [key, raw] of Object.entries(obj)) {
    if (titleEntry && key === titleEntry[0]) continue;
    if (isEmptyJson(raw)) continue;

    if (typeof raw === 'string') {
      const clean = tidy(raw);
      const isBody = BODY_KEYS.has(key.toLowerCase());
      if (clean.includes('\n') || (isBody && clean.length > 80) || clean.length > 140) {
        longProse.push({ key, text: clean, isBody });
      } else {
        meta.push(`${key}: ${clean}`);
      }
      continue;
    }

    if (typeof raw === 'number' || typeof raw === 'boolean') {
      meta.push(`${key}: ${String(raw)}`);
      continue;
    }

    if (Array.isArray(raw)) {
      const inline = formatInlinePrimitiveArray(raw);
      if (inline !== null) {
        if (inline) meta.push(`${key}: ${inline}`);
      } else {
        const body = formatJsonArray(raw, level + 1);
        if (body) nested.push(`${'#'.repeat(Math.min(level + 1, 6))} ${key}\n\n${body}`);
      }
      continue;
    }

    if (isPlainObject(raw)) {
      const body = formatJsonObject(raw, level + 1);
      if (body) nested.push(`${'#'.repeat(Math.min(level + 1, 6))} ${key}\n\n${body}`);
    }
  }

  if (meta.length) lines.push(meta.join('\n'));
  const showProseHeading = longProse.length > 1 || longProse.some((p) => !p.isBody);
  for (const p of longProse) {
    lines.push(showProseHeading ? `**${p.key}:**\n${p.text}` : p.text);
  }
  for (const n of nested) lines.push(n);

  return lines.join('\n\n');
}

function formatJsonArray(arr: unknown[], level: number): string {
  const items = arr.filter((x) => !isEmptyJson(x));
  if (items.length === 0) return '';
  if (items.every(isPrimitive)) {
    return items.map((x) => `- ${tidy(String(x))}`).join('\n');
  }
  const blocks = items.map((item) => formatJsonValue(item, Math.max(level, 2))).filter(Boolean);
  const multiLine = blocks.some((b) => b.includes('\n'));
  return blocks.join(blocks.length > 1 && multiLine ? '\n\n---\n\n' : '\n\n');
}

function formatJsonValue(value: unknown, level: number): string {
  if (isEmptyJson(value)) return '';
  if (isPrimitive(value)) return tidy(String(value));
  if (Array.isArray(value)) return formatJsonArray(value, level);
  if (isPlainObject(value)) return formatJsonObject(value, level);
  return '';
}

export function readJson(bytes: Uint8Array): string {
  const text = decodeUtf8(bytes, 'JSON').trim();
  if (!text) throw invalid('This JSON file is empty.');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw invalid('Sidera could not open this JSON file. It is not valid JSON.');
  }
  const out = tidy(formatJsonValue(parsed, 1));
  if (!out) throw invalid('This JSON file has no text in it.');
  return out;
}

export function readJsonl(bytes: Uint8Array): string {
  const text = decodeUtf8(bytes, 'JSONL');
  const lines = text.split('\n');
  const records: unknown[] = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw) continue;
    try {
      records.push(JSON.parse(raw));
    } catch {
      throw invalid(`Sidera could not open this JSONL file (line ${i + 1} is not valid JSON).`);
    }
  }
  if (records.length === 0) throw invalid('This JSONL file has no entries in it.');
  const out = tidy(formatJsonArray(records, 2));
  if (!out) throw invalid('This JSONL file has no text in it.');
  return out;
}

// ---------------------------------------------------------------- Email (.eml)

const EMAIL_HEADER_HINTS = new Set([
  'from', 'to', 'cc', 'bcc', 'subject', 'date', 'message-id', 'mime-version',
  'content-type', 'received', 'return-path', 'reply-to',
]);

function decodeCharset(bytes: Uint8Array, charset: string): string {
  const label = charset.trim().toLowerCase() || 'utf-8';
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

function decodeHeaderWords(value: string): string {
  const collapsed = value.replace(/\?=\s+=\?/g, '?==?');
  return collapsed.replace(/=\?([^?]+)\?([bqBQ])\?([^?]*)\?=/g, (_whole, charset: string, enc: string, payload: string) => {
    try {
      if (enc.toUpperCase() === 'B') {
        const bytes = Uint8Array.from(Buffer.from(payload, 'base64'));
        return decodeCharset(bytes, charset);
      }
      const q = payload.replace(/_/g, ' ');
      const out: number[] = [];
      for (let i = 0; i < q.length; i++) {
        if (q[i] === '=' && /^[0-9a-fA-F]{2}$/.test(q.slice(i + 1, i + 3))) {
          out.push(parseInt(q.slice(i + 1, i + 3), 16));
          i += 2;
        } else {
          out.push(q.charCodeAt(i) & 0xff);
        }
      }
      return decodeCharset(Uint8Array.from(out), charset);
    } catch {
      return _whole;
    }
  });
}

function parseHeaderParams(raw: string): { main: string; params: Record<string, string> } {
  const parts: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '"' && raw[i - 1] !== '\\') {
      inQuotes = !inQuotes;
      cur += ch;
    } else if (ch === ';' && !inQuotes) {
      parts.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur) parts.push(cur);

  const main = (parts[0] ?? '').trim().toLowerCase();
  const params: Record<string, string> = {};
  for (const part of parts.slice(1)) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim().toLowerCase().replace(/\*$/, '');
    let val = part.slice(eq + 1).trim();
    if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
      val = val.slice(1, -1).replace(/\\(.)/g, '$1');
    }
    if (key && !(key in params)) params[key] = val;
  }
  return { main, params };
}

function parseHeaders(rawHeaders: string): Map<string, string> {
  const bytes = Uint8Array.from(rawHeaders, (c) => c.charCodeAt(0) & 0xff);
  let decoded: string;
  try {
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    decoded = new TextDecoder('latin1').decode(bytes);
  }
  const unfolded = decoded.replace(/\n[ \t]+/g, ' ');
  const headers = new Map<string, string>();
  for (const line of unfolded.split('\n')) {
    const m = /^([!#$%&'*+\-.^_`|~0-9A-Za-z]+):\s*(.*)$/.exec(line);
    if (!m) continue;
    const name = m[1].toLowerCase();
    if (!headers.has(name)) headers.set(name, m[2].trim());
  }
  return headers;
}

function decodeTransferEncoding(rawBody: string, encoding: string): Uint8Array {
  const enc = encoding.trim().toLowerCase();
  if (enc === 'base64') {
    const clean = rawBody.replace(/[^A-Za-z0-9+/=]/g, '');
    return Uint8Array.from(Buffer.from(clean, 'base64'));
  }
  if (enc === 'quoted-printable') {
    const unwrapped = rawBody.replace(/=\n/g, '');
    const out: number[] = [];
    for (let i = 0; i < unwrapped.length; i++) {
      if (unwrapped[i] === '=' && /^[0-9a-fA-F]{2}$/.test(unwrapped.slice(i + 1, i + 3))) {
        out.push(parseInt(unwrapped.slice(i + 1, i + 3), 16));
        i += 2;
      } else {
        out.push(unwrapped.charCodeAt(i) & 0xff);
      }
    }
    return Uint8Array.from(out);
  }
  return Uint8Array.from(rawBody, (c) => c.charCodeAt(0) & 0xff);
}

function splitMultipart(rawBody: string, boundary: string): string[] {
  const marker = `--${boundary}`;
  const close = `${marker}--`;
  const parts: string[] = [];
  let current: string[] | null = null;

  for (const line of rawBody.split('\n')) {
    const trimmed = line.replace(/[ \t]+$/, '');
    if (trimmed === close) {
      if (current) parts.push(current.join('\n'));
      break;
    }
    if (trimmed === marker) {
      if (current) parts.push(current.join('\n'));
      current = [];
      continue;
    }
    if (current) current.push(line);
  }
  return parts;
}

function splitEmailRaw(raw: string): { headers: Map<string, string>; body: string } {
  const sep = raw.indexOf('\n\n');
  if (sep < 0) return { headers: parseHeaders(raw), body: '' };
  return { headers: parseHeaders(raw.slice(0, sep)), body: raw.slice(sep + 2) };
}

interface ExtractedEmail {
  plain: string[];
  html: string[];
  body: string[];
  attachments: string[];
}

function extractEmailPart(raw: string, depth: number): ExtractedEmail {
  const out: ExtractedEmail = { plain: [], html: [], body: [], attachments: [] };
  if (depth > 10) return out;

  const { headers, body } = splitEmailRaw(raw);
  const ct = parseHeaderParams(headers.get('content-type') ?? 'text/plain');
  const cd = parseHeaderParams(headers.get('content-disposition') ?? '');
  const cte = headers.get('content-transfer-encoding') ?? '';
  const filename = decodeHeaderWords(cd.params.filename || ct.params.name || '').trim();

  if (ct.main.startsWith('multipart/') && ct.params.boundary) {
    const children = splitMultipart(body, ct.params.boundary).map((p) => extractEmailPart(p, depth + 1));
    if (ct.main === 'multipart/alternative') {
      const plain = children.flatMap((c) => c.plain).filter(Boolean);
      const html = children.flatMap((c) => c.html).filter(Boolean);
      if (plain.length) {
        out.plain.push(...plain);
        out.body.push(...plain);
      } else {
        out.html.push(...html);
        out.body.push(...html);
      }
    } else {
      for (const c of children) {
        out.plain.push(...c.plain);
        out.html.push(...c.html);
        out.body.push(...c.body);
      }
    }
    for (const c of children) out.attachments.push(...c.attachments);
    return out;
  }

  if (cd.main === 'attachment' || (filename && ct.main !== 'text/plain' && ct.main !== 'text/html')) {
    if (filename) out.attachments.push(filename);
    return out;
  }

  if (ct.main === 'message/rfc822') {
    const innerBytes = decodeTransferEncoding(body, cte);
    const innerRaw = new TextDecoder('latin1').decode(innerBytes).replace(/\r\n?/g, '\n');
    const nested = formatEmailRaw(innerRaw, depth + 1);
    if (nested) {
      out.plain.push(nested);
      out.body.push(nested);
    }
    return out;
  }

  const decodedBytes = decodeTransferEncoding(body, cte);
  const decodedText = decodeCharset(decodedBytes, ct.params.charset ?? 'utf-8');
  if (ct.main === 'text/html') {
    const text = htmlToText(decodedText);
    if (text) {
      out.html.push(text);
      out.body.push(text);
    }
  } else if (ct.main === 'text/plain' || ct.main === '') {
    const text = tidy(decodedText);
    if (text) {
      out.plain.push(text);
      out.body.push(text);
    }
  }
  return out;
}

function formatEmailRaw(raw: string, depth: number): string {
  const { headers } = splitEmailRaw(raw);
  if (depth === 0 && ![...headers.keys()].some((k) => EMAIL_HEADER_HINTS.has(k))) {
    throw invalid('Sidera could not open this email file. It does not look like a saved .eml email.');
  }

  const headerLines: string[] = [];
  for (const [label, key] of [['Subject', 'subject'], ['From', 'from'], ['To', 'to'], ['Cc', 'cc'], ['Date', 'date']] as const) {
    const val = headers.get(key);
    if (!val) continue;
    const decoded = decodeHeaderWords(val).replace(/\s+/g, ' ').trim();
    if (decoded) headerLines.push(`${label}: ${decoded}`);
  }

  const extracted = extractEmailPart(raw, depth);
  const sections: string[] = [];
  if (headerLines.length) sections.push(headerLines.join('\n'));
  if (extracted.body.length) sections.push(tidy(extracted.body.join('\n\n')));
  if (extracted.attachments.length) {
    const unique = [...new Set(extracted.attachments)];
    sections.push(`Attachments: ${unique.join(', ')}`);
  }
  return tidy(sections.join('\n\n'));
}

export function readEml(bytes: Uint8Array): string {
  const start = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  const raw = new TextDecoder('latin1').decode(bytes.subarray(start)).replace(/\r\n?/g, '\n');
  const out = formatEmailRaw(raw, 0);
  if (!out) throw invalid('This email has no text in it.');
  return out;
}
