// Who may use Sidera. One person, so: one password, sessions in a signed cookie, and API tokens for
// other programs (MCP clients, scripts). Nothing here talks to the graph.
//
// State lives in <data>/auth.json (the data folder is never shared). With no password set, Sidera is
// open to anyone who can reach it, exactly as before; setting one turns the lock on for the whole API.
//   - password: scrypt hash with its own salt. Never stored or logged in clear.
//   - session:  "<expiry>.<epoch>.<hmac>" in an HttpOnly, SameSite=Strict cookie. Raising `epoch` (change
//               of password, "sign out everywhere") invalidates every session at once.
//   - token:    "sdt_" + 32 random bytes. Only its SHA-256 is stored, so a leaked auth.json yields no token.
import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { TokenScope, TokenView } from '../../shared/types.ts';
import { paths } from '../config.ts';

interface TokenRec {
  id: string;
  name: string;
  scope: TokenScope;
  /** sha256 hex of the token. */
  hash: string;
  createdAt: string;
  lastUsedAt: string | null;
}

interface AuthFile {
  v: 1;
  password: { salt: string; hash: string } | null;
  /** Signs session cookies. Made once, never leaves this file. */
  secret: string;
  /** Raised to sign every session out. */
  epoch: number;
  tokens: TokenRec[];
}

export const SESSION_COOKIE = 'sidera_session';
export const SESSION_DAYS = 30;
export const MIN_PASSWORD = 10;
const MAX_PASSWORD = 200;
export const TOKEN_PREFIX = 'sdt_';

const file = () => resolve(paths.data, 'auth.json');

let cache: { mtime: number; data: AuthFile } | null = null;

function fresh(): AuthFile {
  return { v: 1, password: null, secret: randomBytes(32).toString('base64url'), epoch: 1, tokens: [] };
}

/** Reads auth.json, picking up changes made by another process (the command-line tool) on the next call. */
function load(): AuthFile {
  const f = file();
  if (!existsSync(f)) {
    if (!cache || cache.mtime !== -1) cache = { mtime: -1, data: fresh() };
    return cache.data;
  }
  const mtime = statSync(f).mtimeMs;
  if (cache && cache.mtime === mtime) return cache.data;
  const raw = JSON.parse(readFileSync(f, 'utf8')) as Partial<AuthFile>;
  const base = fresh();
  const data: AuthFile = {
    v: 1,
    password: raw.password ?? null,
    secret: raw.secret || base.secret,
    epoch: typeof raw.epoch === 'number' ? raw.epoch : 1,
    tokens: Array.isArray(raw.tokens) ? raw.tokens : [],
  };
  cache = { mtime, data };
  return data;
}

function save(data: AuthFile) {
  const f = file();
  mkdirSync(dirname(f), { recursive: true });
  const tmp = f + '.tmp';
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  renameSync(tmp, f);
  cache = { mtime: statSync(f).mtimeMs, data };
}

/** For tests: forget what was read. */
export function resetAuthCache() {
  cache = null;
  failures.length = 0;
}

// ---------------------------------------------------------------- password

export function authEnabled(): boolean {
  return load().password !== null;
}

function hashPassword(password: string, salt: string): string {
  return scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }).toString('base64url');
}

export function checkPasswordRules(password: unknown): string {
  if (typeof password !== 'string') throw new AuthError('invalid', 400, 'Send the password as text.');
  if (password.length < MIN_PASSWORD) throw new AuthError('invalid', 400, `Use at least ${MIN_PASSWORD} characters. A few words in a row is easy to remember and hard to guess.`);
  if (password.length > MAX_PASSWORD) throw new AuthError('invalid', 400, `Use at most ${MAX_PASSWORD} characters.`);
  return password;
}

/** Sets or changes the password. Every existing session is signed out. */
export function setPassword(password: unknown): void {
  const pw = checkPasswordRules(password);
  const data = load();
  const salt = randomBytes(16).toString('base64url');
  save({ ...data, password: { salt, hash: hashPassword(pw, salt) }, epoch: data.epoch + 1 });
}

/** Turns the lock off (and signs every session out). Tokens are kept but stop being checked until a password is set again. */
export function clearPassword(): void {
  const data = load();
  save({ ...data, password: null, epoch: data.epoch + 1 });
}

export function signOutEverywhere(): void {
  const data = load();
  save({ ...data, epoch: data.epoch + 1 });
}

function equal(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function passwordMatches(password: unknown): boolean {
  const p = load().password;
  if (!p || typeof password !== 'string' || password.length > MAX_PASSWORD) return false;
  return equal(hashPassword(password, p.salt), p.hash);
}

// ---------------------------------------------------------------- wrong-password limit

const WINDOW_MS = 15 * 60_000;
const MAX_FAILURES = 5;
const failures: number[] = [];

/** Seconds to wait before another try is allowed, or 0. One person owns this, so the limit is global. */
export function retryAfterSeconds(now = Date.now()): number {
  while (failures.length && now - failures[0] > WINDOW_MS) failures.shift();
  if (failures.length < MAX_FAILURES) return 0;
  return Math.max(1, Math.ceil((failures[0] + WINDOW_MS - now) / 1000));
}
export function noteFailure(now = Date.now()) {
  failures.push(now);
}
export function noteSuccess() {
  failures.length = 0;
}

// ---------------------------------------------------------------- sessions

const sign = (secret: string, body: string) => createHmac('sha256', secret).update(body).digest('base64url');

export function issueSession(now = Date.now()): { value: string; maxAge: number } {
  const d = load();
  const exp = Math.floor(now / 1000) + SESSION_DAYS * 86400;
  const body = `${exp}.${d.epoch}`;
  return { value: `${body}.${sign(d.secret, body)}`, maxAge: SESSION_DAYS * 86400 };
}

export function sessionValid(value: string | undefined, now = Date.now()): boolean {
  if (!value) return false;
  const parts = value.split('.');
  if (parts.length !== 3) return false;
  const d = load();
  if (!equal(parts[2], sign(d.secret, `${parts[0]}.${parts[1]}`))) return false;
  return Number(parts[1]) === d.epoch && Number(parts[0]) * 1000 > now;
}

// ---------------------------------------------------------------- tokens

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const view = (t: TokenRec): TokenView => ({ id: t.id, name: t.name, scope: t.scope, createdAt: t.createdAt, lastUsedAt: t.lastUsedAt });

export function listTokens(): TokenView[] {
  return load().tokens.map(view);
}

/** Makes a token. The only time it can be read in clear is the value this returns. */
export function createToken(name: unknown, scope: unknown): { token: string; view: TokenView } {
  const n = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : '';
  if (!n) throw new AuthError('invalid', 400, 'Give the token a name, such as "Claude Code on my laptop".');
  if (n.length > 60) throw new AuthError('invalid', 400, 'Keep the name under 60 characters.');
  if (scope !== 'read' && scope !== 'write') throw new AuthError('invalid', 400, 'The scope must be "read" or "write".');
  const data = load();
  if (data.tokens.length >= 50) throw new AuthError('invalid', 400, 'There are already 50 tokens. Remove ones you no longer use.');
  const token = TOKEN_PREFIX + randomBytes(32).toString('base64url');
  const rec: TokenRec = { id: 'k_' + randomBytes(4).toString('hex'), name: n, scope, hash: sha(token), createdAt: new Date().toISOString(), lastUsedAt: null };
  save({ ...data, tokens: [...data.tokens, rec] });
  return { token, view: view(rec) };
}

export function revokeToken(id: string): boolean {
  const data = load();
  if (!data.tokens.some((t) => t.id === id)) return false;
  save({ ...data, tokens: data.tokens.filter((t) => t.id !== id) });
  return true;
}

let lastTouched = 0;

/** The token a request carries, or null. Records "last used" at most once a minute, so a busy client does not rewrite the file. */
export function checkToken(raw: string | undefined | null, now = Date.now()): TokenView | null {
  if (!raw || !raw.startsWith(TOKEN_PREFIX) || raw.length > 200) return null;
  const h = sha(raw);
  const data = load();
  const rec = data.tokens.find((t) => equal(t.hash, h));
  if (!rec) return null;
  if (now - lastTouched > 60_000) {
    lastTouched = now;
    rec.lastUsedAt = new Date(now).toISOString();
    try { save(data); } catch { /* "last used" is a nicety */ }
  }
  return view(rec);
}

export function bearer(header: string | undefined): string | null {
  const m = /^Bearer\s+(\S+)$/i.exec(header ?? '');
  return m ? m[1] : null;
}

// ---------------------------------------------------------------- errors

export class AuthError extends Error {
  code: string;
  status: number;
  constructor(code: string, status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
