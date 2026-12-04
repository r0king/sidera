// Entry point: opens the database, mounts the API, serves the built page.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import type { MiddlewareHandler } from 'hono';
import type { ApiError } from '../shared/types.ts';
import { aiRoutes } from './api/ai.ts';
import { authGuard, authRoutes } from './api/auth.ts';
import { mcpRoutes } from './mcp/mcp.ts';
import { graphRoutes } from './api/graph.ts';
import { scheduleRoutes } from './api/schedule.ts';
import { getSettings, paths } from './config.ts';
import type { AppContext } from './context.ts';
import { startScheduler } from './schedule/scheduler.ts';
import { createStorage } from './storage/index.ts';
import { StorageError } from './storage/types.ts';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.map': 'application/json', '.webmanifest': 'application/manifest+json',
};

export function buildApp(ctx: AppContext): Hono {
  const app = new Hono();

  // The server listens on loopback only. It answers the API only when the address the browser used,
  // and the page making the request, are this machine or a name listed in settings.allowedHosts
  // (for example its Tailscale name). That stops another site open in the browser from reading or
  // changing the graph, including one that points its own domain at this machine.
  const allowed = new Set(['localhost', '127.0.0.1', '::1', ...getSettings().allowedHosts.map((h) => h.toLowerCase())]);
  const hostOf = (url: string): string | null => {
    try { return new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase(); } catch { return null; }
  };
  const hostCheck: MiddlewareHandler = async (c, next) => {
    const origin = c.req.header('origin');
    const hosts = [hostOf(c.req.url), ...(origin ? [hostOf(origin)] : [])];
    if (hosts.some((h) => !h || !allowed.has(h))) {
      return c.json<ApiError>({ error: 'Requests from other sites are refused.', code: 'invalid' }, 403);
    }
    await next();
  };
  // Headers for every answer: the page is never framed, never guessed at, and sends no referrer.
  app.use('*', async (c, next) => {
    await next();
    c.header('x-content-type-options', 'nosniff');
    c.header('x-frame-options', 'DENY');
    c.header('referrer-policy', 'no-referrer');
  });
  app.use('/api/*', hostCheck);
  app.use('/mcp', hostCheck);
  // With a password set, every API call needs a session or a token. The page itself (scripts, styles,
  // icons) holds no data, so it is served to anyone and shows the sign-in screen.
  app.use('/api/*', authGuard());

  app.route('/', authRoutes());
  app.route('/', mcpRoutes(ctx));

  app.route('/', graphRoutes(ctx));
  app.route('/', aiRoutes(ctx));
  app.route('/', scheduleRoutes(ctx));

  app.onError((err, c) => {
    if (err instanceof StorageError) {
      const status = err.code === 'not_found' ? 404 : err.code === 'conflict' ? 409 : err.code === 'invalid' ? 400 : 500;
      return c.json<ApiError>({ error: err.message, code: err.code }, status);
    }
    const coded = err as Error & { code?: string; status?: number };
    if (typeof coded.code === 'string' && typeof coded.status === 'number') {
      return c.json<ApiError>({ error: coded.message, code: coded.code }, coded.status as 400);
    }
    console.error(err);
    return c.json<ApiError>({ error: err.message || 'Something went wrong.', code: 'internal' }, 500);
  });

  app.notFound((c) => {
    if (c.req.path.startsWith('/api/')) return c.json<ApiError>({ error: 'No such route.', code: 'not_found' }, 404);
    return serveStatic(c.req.path);
  });

  return app;
}

function serveStatic(urlPath: string): Response {
  const dist = paths.webDist;
  if (!existsSync(dist)) {
    return new Response('The page has not been built yet. Run: npm run build', { status: 503, headers: { 'content-type': 'text/plain' } });
  }
  let decoded: string;
  try { decoded = decodeURIComponent(urlPath); } catch { return new Response('Not found', { status: 404 }); }
  let file = resolve(dist, '.' + decoded);
  if (file !== dist && !file.startsWith(dist + sep)) return new Response('Not found', { status: 404 });
  if (!existsSync(file) || statSync(file).isDirectory()) {
    // A missing file (it has an extension) is a 404; a page address like /map falls back to the app.
    if (extname(file) && !existsSync(file)) return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } });
    file = resolve(dist, 'index.html');
  }
  const type = MIME[extname(file)] ?? 'application/octet-stream';
  const cache = file.includes(`${sep}assets${sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache';
  return new Response(readFileSync(file), { headers: { 'content-type': type, 'cache-control': cache } });
}

async function main() {
  const settings = getSettings();
  const storage = createStorage();
  await storage.init();
  const ctx: AppContext = { storage };
  const app = buildApp(ctx);

  const server = serve({ fetch: app.fetch, port: settings.port, hostname: '127.0.0.1' }, (info) => {
    console.log(`Sidera is running at http://localhost:${info.port}`);
  });

  // Daily backup, plus one shortly after start so a fresh install is covered on day one.
  const runBackup = () => storage.backup().then((b) => console.log(`Backup written to ${b.dir}`), (e) => console.error('Backup failed:', e));
  const scheduler = startScheduler(ctx);
  const first = setTimeout(runBackup, 60_000);
  const timer = setInterval(runBackup, Math.max(1, settings.backup.everyHours) * 3_600_000);
  first.unref();
  timer.unref();

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    clearTimeout(first);
    clearInterval(timer);
    scheduler.stop();
    server.close();
    await storage.close().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

// Only start when run directly, so tests can import buildApp.
if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
