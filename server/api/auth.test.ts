import '../ai/testing/env.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { beforeEach, test } from 'node:test';
import type { ApiError, AuthStatus, TokenView } from '../../shared/types.ts';
import { FakeStorage } from '../ai/testing/fake-storage.ts';
import { checkToken, clearPassword, resetAuthCache } from '../auth/auth.ts';
import { paths } from '../config.ts';
import { buildApp } from '../main.ts';

const PW = 'correct horse battery';
let app: ReturnType<typeof buildApp>;

beforeEach(() => {
  clearPassword();
  resetAuthCache();
  app = buildApp({ storage: new FakeStorage() });
});

type Init = { method?: string; body?: unknown; cookie?: string; token?: string; headers?: Record<string, string> };
const call = (path: string, i: Init = {}) =>
  app.request(path, {
    method: i.method ?? (i.body === undefined ? 'GET' : 'POST'),
    headers: {
      ...(i.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(i.cookie ? { cookie: i.cookie } : {}),
      ...(i.token ? { authorization: `Bearer ${i.token}` } : {}),
      ...i.headers,
    },
    body: i.body === undefined ? undefined : JSON.stringify(i.body),
  });
const json = async <T>(r: Response) => (await r.json()) as T;
/** "sidera_session=abc; Path=/..." -> "sidera_session=abc" */
const cookieOf = (r: Response) => (r.headers.get('set-cookie') ?? '').split(';')[0];

async function lockWith(password = PW): Promise<string> {
  const r = await call('/api/auth/password', { method: 'PUT', body: { next: password } });
  assert.equal(r.status, 200);
  return cookieOf(r);
}

test('open by default: no password, no lock, and the status says so', async () => {
  const s = await json<AuthStatus>(await call('/api/auth/status'));
  assert.deepEqual([s.enabled, s.authed], [false, true]);
  assert.equal((await call('/api/meta')).status, 200);
});

test('setting a password: short ones are refused, then the whole API is locked and this device stays in', async () => {
  const short = await call('/api/auth/password', { method: 'PUT', body: { next: 'short' } });
  assert.equal(short.status, 400);
  assert.match((await json<ApiError>(short)).error, /at least 10/);
  assert.equal((await call('/api/meta')).status, 200, 'a refused password changes nothing');

  const cookie = await lockWith();
  assert.match(cookie, /^sidera_session=/);

  const anon = await call('/api/meta');
  assert.equal(anon.status, 401);
  assert.equal((await json<ApiError>(anon)).code, 'unauthorized');
  assert.equal((await call('/api/nodes')).status, 401);
  assert.equal((await call('/api/meta', { cookie })).status, 200);
  const s = await json<AuthStatus>(await call('/api/auth/status'));
  assert.deepEqual([s.enabled, s.authed], [true, false], 'the page can still ask, to know it must show the sign-in screen');
});

test('login: a wrong password is refused, the right one starts a session, logout ends it on this browser', async () => {
  await lockWith();
  const bad = await call('/api/auth/login', { body: { password: 'wrong wrong wrong' } });
  assert.equal(bad.status, 401);
  assert.equal(bad.headers.get('set-cookie'), null);

  const ok = await call('/api/auth/login', { body: { password: PW } });
  assert.equal(ok.status, 200);
  const raw = ok.headers.get('set-cookie')!;
  assert.match(raw, /HttpOnly/i);
  assert.match(raw, /SameSite=Strict/i);
  assert.doesNotMatch(raw, /Secure/i, 'plain http (localhost) must still work');
  assert.equal((await call('/api/meta', { cookie: cookieOf(ok) })).status, 200);

  const viaTailscale = await call('/api/auth/login', { body: { password: PW }, headers: { 'x-forwarded-proto': 'https' } });
  assert.match(viaTailscale.headers.get('set-cookie')!, /Secure/i);

  const out = await call('/api/auth/logout', { method: 'POST' });
  assert.match(out.headers.get('set-cookie')!, /sidera_session=;|Max-Age=0/i);
});

test('five wrong passwords lock login for a while, even for the right one', async () => {
  await lockWith();
  for (let i = 0; i < 5; i++) assert.equal((await call('/api/auth/login', { body: { password: 'nope nope nope' } })).status, 401);
  const blocked = await call('/api/auth/login', { body: { password: PW } });
  assert.equal(blocked.status, 429);
  assert.equal((await json<ApiError>(blocked)).code, 'rate_limited');
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);
});

test('a forged, tampered or expired session is not a session', async () => {
  const cookie = await lockWith();
  const [name, value] = cookie.split('=');
  const [exp, epoch, sig] = value.split('.');
  assert.equal((await call('/api/meta', { cookie: `${name}=${exp}.${epoch}.${sig.slice(0, -2)}xx` })).status, 401);
  assert.equal((await call('/api/meta', { cookie: `${name}=${Number(exp) + 99999}.${epoch}.${sig}` })).status, 401, 'a longer expiry breaks the signature');
  assert.equal((await call('/api/meta', { cookie: `${name}=${exp}.${Number(epoch) + 1}.${sig}` })).status, 401);
  assert.equal((await call('/api/meta', { cookie: `${name}=garbage` })).status, 401);
});

test('changing the password needs the current one and signs every other device out', async () => {
  const first = await lockWith();
  const refused = await call('/api/auth/password', { method: 'PUT', body: { current: 'not it at all', next: 'a brand new password' }, cookie: first });
  assert.equal(refused.status, 401);
  assert.equal((await call('/api/meta', { cookie: first })).status, 200, 'still signed in after a refusal');

  const changed = await call('/api/auth/password', { method: 'PUT', body: { current: PW, next: 'a brand new password' }, cookie: first });
  assert.equal(changed.status, 200);
  const second = cookieOf(changed);
  assert.equal((await call('/api/meta', { cookie: first })).status, 401, 'the old session is gone');
  assert.equal((await call('/api/meta', { cookie: second })).status, 200, 'this device got a new one');
  assert.equal((await call('/api/auth/login', { body: { password: PW } })).status, 401, 'the old password no longer works');
});

test('sign out everywhere keeps only this device', async () => {
  const a = await lockWith();
  const b = cookieOf(await call('/api/auth/login', { body: { password: PW } }));
  const r = await call('/api/auth/signout-all', { method: 'POST', cookie: a });
  assert.equal(r.status, 200);
  assert.equal((await call('/api/meta', { cookie: b })).status, 401);
  assert.equal((await call('/api/meta', { cookie: a })).status, 401);
  assert.equal((await call('/api/meta', { cookie: cookieOf(r) })).status, 200);
});

test('turning the password off needs the password, and opens Sidera again', async () => {
  const cookie = await lockWith();
  assert.equal((await call('/api/auth/password', { method: 'DELETE', body: { current: 'nope nope nope' }, cookie })).status, 401);
  assert.equal((await call('/api/meta')).status, 401);
  assert.equal((await call('/api/auth/password', { method: 'DELETE', body: { current: PW }, cookie })).status, 200);
  assert.equal((await call('/api/meta')).status, 200);
  assert.equal((await json<AuthStatus>(await call('/api/auth/status'))).enabled, false);
});

test('tokens: made by the person, shown once, stored only as a hash, scoped, and revocable', async () => {
  const cookie = await lockWith();
  assert.equal((await call('/api/auth/tokens')).status, 401, 'not without signing in');
  assert.equal((await call('/api/auth/tokens', { body: { name: '', scope: 'read' }, cookie })).status, 400);
  assert.equal((await call('/api/auth/tokens', { body: { name: 'x', scope: 'admin' }, cookie })).status, 400);

  const made = await json<{ token: string; view: TokenView }>(await call('/api/auth/tokens', { body: { name: 'Claude Code', scope: 'read' }, cookie }));
  assert.match(made.token, /^sdt_[A-Za-z0-9_-]{40,}$/);
  const write = await json<{ token: string; view: TokenView }>(await call('/api/auth/tokens', { body: { name: 'Scripts', scope: 'write' }, cookie }));

  const stored = readFileSync(`${paths.data}/auth.json`, 'utf8');
  assert.ok(!stored.includes(made.token) && !stored.includes(write.token), 'auth.json must not hold a token in clear');
  assert.ok(!stored.includes(PW), 'nor the password');

  const listed = await json<TokenView[]>(await call('/api/auth/tokens', { cookie }));
  assert.deepEqual(listed.map((t) => [t.name, t.scope]), [['Claude Code', 'read'], ['Scripts', 'write']]);
  assert.ok(!JSON.stringify(listed).includes('sdt_'));

  // read token: GET only
  assert.equal((await call('/api/meta', { token: made.token })).status, 200);
  const denied = await call('/api/changes', { body: { summary: 's', ops: [] }, token: made.token });
  assert.equal(denied.status, 403);
  assert.match((await json<ApiError>(denied)).error, /only read/);
  // write token: may change the graph, never who can read it or what runs
  assert.notEqual((await call('/api/changes', { body: { summary: 's', ops: [] }, token: write.token })).status, 403);
  for (const [method, path] of [['PUT', '/api/privacy'], ['PUT', '/api/ai/keys'], ['GET', '/api/embed/settings'], ['PUT', '/api/embed/settings'], ['PUT', '/api/schedule'], ['GET', '/api/auth/tokens'], ['PUT', '/api/auth/password']] as const) {
    const r = await call(path, { method, body: method === 'GET' ? undefined : {}, token: write.token });
    assert.equal(r.status, 403, `${method} ${path}`);
  }
  assert.equal((await call('/api/meta', { token: 'sdt_made-up' })).status, 401);
  assert.equal((await call('/api/meta', { token: write.token.replace(/^sdt_/, '') })).status, 401);

  assert.equal((await call(`/api/auth/tokens/${made.view.id}`, { method: 'DELETE', cookie })).status, 200);
  assert.equal((await call('/api/meta', { token: made.token })).status, 401, 'a revoked token stops at once');
  assert.equal(checkToken(made.token), null);
  assert.equal((await call(`/api/auth/tokens/${made.view.id}`, { method: 'DELETE', cookie })).status, 404);
});

test('every answer carries the safety headers, and the page itself is still served without signing in', async () => {
  await lockWith();
  const r = await call('/api/meta');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
  assert.notEqual((await call('/manifest.webmanifest')).status, 401);
});

test('another site cannot ride on a signed-in browser', async () => {
  const cookie = await lockWith();
  const r = await call('/api/meta', { cookie, headers: { origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
});
