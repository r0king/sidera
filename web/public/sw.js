// Sidera service worker. Keeps the app shell for a fast start and shows notifications.
// It never caches or touches /api/*: the graph always comes live from the server.
const VERSION = 'sidera-v1';
const SHELL = 'shell-' + VERSION;
const ASSETS = 'assets-' + VERSION;

self.addEventListener('install', (event) => {
  event.waitUntil(
    fetch(new Request('/', { cache: 'reload' }))
      .then(async (res) => {
        if (!res.ok) return;
        const html = await res.clone().text();
        const shell = await caches.open(SHELL);
        await shell.put('/', res);
        const urls = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
        if (urls.length) {
          const assets = await caches.open(ASSETS);
          await Promise.all(urls.map((u) => assets.add(u).catch(() => undefined)));
        }
      })
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL && k !== ASSETS).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  if (req.mode === 'navigate') {
    // Network first, so a new build shows at once; the cached shell only when the server cannot be reached.
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(SHELL).then((c) => c.put('/', copy));
            return res;
          }
          if (res.status >= 500) {
            return caches.match('/').then((r) => r || res);
          }
          return res;
        })
        .catch(() => caches.match('/').then((r) => r || Response.error())),
    );
    return;
  }

  if (url.pathname.startsWith('/assets/')) {
    // File names carry a hash, so a cached copy is never stale.
    event.respondWith(
      caches.open(ASSETS).then((c) =>
        c.match(req).then(
          (hit) =>
            hit ||
            fetch(req).then((res) => {
              if (res.ok) c.put(req, res.clone());
              return res;
            }),
        ),
      ),
    );
  }
});

self.addEventListener('push', (event) => {
  let p = {};
  try {
    p = event.data ? event.data.json() : {};
  } catch (e) {
    p = { title: 'Sidera', body: event.data ? event.data.text() : '' };
  }
  const title = p.title || 'Sidera';
  event.waitUntil(
    self.registration.showNotification(title, {
      body: p.body || '',
      tag: p.tag || 'sidera',
      icon: p.icon || '/icons/icon-192.png',
      badge: p.badge || '/icons/badge-96.png',
      data: { url: (p.data && p.data.url) || p.url || '/' },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if (new URL(c.url).origin === self.location.origin && 'focus' in c) {
          c.postMessage({ type: 'navigate', url });
          return c.focus();
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});
