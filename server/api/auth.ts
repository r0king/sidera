// Sign-in routes and the guard that puts the whole API behind them. See server/auth/auth.ts for how it works.
import { Hono } from 'hono';
import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { ApiError, AuthStatus, TokenView } from '../../shared/types.ts';
import {
  AuthError, authEnabled, bearer, checkToken, clearPassword, createToken, issueSession, listTokens, MIN_PASSWORD, noteFailure, noteSuccess,
  passwordMatches, retryAfterSeconds, revokeToken, SESSION_COOKIE, SESSION_DAYS, sessionValid, setPassword, signOutEverywhere,
} from '../auth/auth.ts';

export type Principal = { kind: 'open' } | { kind: 'session' } | { kind: 'token'; token: TokenView };

/** Who is asking, or null when sign-in is on and they have neither a session nor a token. */
export function principalOf(c: Context): Principal | null {
  if (!authEnabled()) return { kind: 'open' };
  if (sessionValid(getCookie(c, SESSION_COOKIE))) return { kind: 'session' };
  const token = checkToken(bearer(c.req.header('authorization')));
  return token ? { kind: 'token', token } : null;
}

/** A token never reaches these, whatever its scope: they change who can read the graph or what runs on a schedule. */
const SESSION_ONLY = ['/api/ai/keys', '/api/ai/settings', '/api/embed', '/api/privacy', '/api/schedule', '/api/push', '/api/auth'];

const unauthorized = (c: Context) =>
  c.json<ApiError>({ error: 'Sign in to use Sidera.', code: 'unauthorized' }, 401, { 'www-authenticate': 'Bearer realm="sidera"' });

/** Runs before every /api route. Sign-in routes check for themselves. */
export function authGuard(): MiddlewareHandler {
  return async (c, next) => {
    const path = c.req.path;
    if (path === '/api/auth/status' || path === '/api/auth/login' || path === '/api/auth/logout') return next();
    const who = principalOf(c);
    if (!who) return unauthorized(c);
    if (who.kind === 'token') {
      if (SESSION_ONLY.some((p) => path === p || path.startsWith(p + '/'))) {
        return c.json<ApiError>({ error: 'This needs you signed in on the page, not a token.', code: 'forbidden' }, 403);
      }
      const read = c.req.method === 'GET' || c.req.method === 'HEAD';
      if (!read && who.token.scope !== 'write') {
        return c.json<ApiError>({ error: 'This token can only read.', code: 'forbidden' }, 403);
      }
    }
    return next();
  };
}

function secure(c: Context): boolean {
  return c.req.header('x-forwarded-proto') === 'https' || new URL(c.req.url).protocol === 'https:';
}

function startSession(c: Context) {
  const s = issueSession();
  setCookie(c, SESSION_COOKIE, s.value, { httpOnly: true, sameSite: 'Strict', secure: secure(c), path: '/', maxAge: s.maxAge });
}

function status(c: Context): AuthStatus {
  const who = principalOf(c);
  return { enabled: authEnabled(), authed: who !== null, sessionDays: SESSION_DAYS, minPassword: MIN_PASSWORD };
}

async function body(c: Context): Promise<Record<string, unknown>> {
  try {
    const b = await c.req.json();
    if (b && typeof b === 'object' && !Array.isArray(b)) return b as Record<string, unknown>;
  } catch { /* fall through */ }
  throw new AuthError('invalid', 400, 'Send a JSON object.');
}

/** Management routes need the person themselves: a session, or nothing at all while sign-in is off. */
function needPerson(c: Context) {
  const who = principalOf(c);
  if (!who) throw new AuthError('unauthorized', 401, 'Sign in to use Sidera.');
  if (who.kind === 'token') throw new AuthError('forbidden', 403, 'This needs you signed in on the page, not a token.');
}

export function authRoutes(): Hono {
  const app = new Hono();

  app.get('/api/auth/status', (c) => c.json(status(c)));

  app.post('/api/auth/login', async (c) => {
    if (!authEnabled()) return c.json(status(c));
    const wait = retryAfterSeconds();
    if (wait) {
      const mins = Math.ceil(wait / 60);
      return c.json<ApiError>({ error: `Too many wrong passwords. Try again in ${mins} ${mins === 1 ? 'minute' : 'minutes'}.`, code: 'rate_limited' }, 429, { 'retry-after': String(wait) });
    }
    const b = await body(c);
    if (!passwordMatches(b.password)) {
      noteFailure();
      return c.json<ApiError>({ error: 'That password is not right.', code: 'unauthorized' }, 401);
    }
    noteSuccess();
    startSession(c);
    return c.json<AuthStatus>({ enabled: true, authed: true, sessionDays: SESSION_DAYS, minPassword: MIN_PASSWORD });
  });

  app.post('/api/auth/logout', (c) => {
    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    return c.json<AuthStatus>({ enabled: authEnabled(), authed: !authEnabled(), sessionDays: SESSION_DAYS, minPassword: MIN_PASSWORD });
  });

  app.put('/api/auth/password', async (c) => {
    needPerson(c);
    const b = await body(c);
    if (authEnabled()) {
      if (retryAfterSeconds()) throw new AuthError('rate_limited', 429, 'Too many wrong passwords. Try again in a few minutes.');
      if (!passwordMatches(b.current)) {
        noteFailure();
        throw new AuthError('unauthorized', 401, 'The current password is not right.');
      }
      noteSuccess();
    }
    setPassword(b.next);
    startSession(c); // this device stays signed in; every other one is signed out
    return c.json(status(c));
  });

  app.delete('/api/auth/password', async (c) => {
    needPerson(c);
    const b = await body(c);
    if (retryAfterSeconds()) throw new AuthError('rate_limited', 429, 'Too many wrong passwords. Try again in a few minutes.');
    if (!passwordMatches(b.current)) {
      noteFailure();
      throw new AuthError('unauthorized', 401, 'The current password is not right.');
    }
    noteSuccess();
    clearPassword();
    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    return c.json(status(c));
  });

  app.post('/api/auth/signout-all', (c) => {
    needPerson(c);
    signOutEverywhere();
    if (authEnabled()) startSession(c);
    return c.json(status(c));
  });

  app.get('/api/auth/tokens', (c) => {
    needPerson(c);
    return c.json(listTokens());
  });

  app.post('/api/auth/tokens', async (c) => {
    needPerson(c);
    const b = await body(c);
    return c.json(createToken(b.name, b.scope));
  });

  app.delete('/api/auth/tokens/:id', (c) => {
    needPerson(c);
    if (!revokeToken(c.req.param('id'))) throw new AuthError('not_found', 404, 'No such token.');
    return c.json({ ok: true as const });
  });

  return app;
}
