import './ai/testing/env.ts';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { FakeStorage } from './ai/testing/fake-storage.ts';
import { buildApp } from './main.ts';

const dist = mkdtempSync(join(tmpdir(), 'sidera-web-'));
process.env.SIDERA_WEB = dist;
mkdirSync(join(dist, 'assets'));
mkdirSync(join(dist, 'icons'));
writeFileSync(join(dist, 'index.html'), '<!doctype html><title>app</title>');
writeFileSync(join(dist, 'sw.js'), 'self.addEventListener("push", () => {});');
writeFileSync(join(dist, 'manifest.webmanifest'), '{"name":"Sidera"}');
writeFileSync(join(dist, 'assets', 'app-abc123.js'), 'export {};');
writeFileSync(join(dist, 'icons', 'icon-192.png'), 'png');

const app = buildApp({ storage: new FakeStorage() });

test('files are served with the right type, and only built assets are cached for good', async () => {
  const manifest = await app.request('/manifest.webmanifest');
  assert.equal(manifest.status, 200);
  assert.equal(manifest.headers.get('content-type'), 'application/manifest+json');
  assert.equal(manifest.headers.get('cache-control'), 'no-cache');
  const sw = await app.request('/sw.js');
  assert.equal(sw.status, 200);
  assert.match(sw.headers.get('content-type')!, /javascript/);
  assert.equal(sw.headers.get('cache-control'), 'no-cache');
  const asset = await app.request('/assets/app-abc123.js');
  assert.match(asset.headers.get('cache-control')!, /immutable/);
  assert.equal((await app.request('/icons/icon-192.png')).headers.get('content-type'), 'image/png');
});

test('a missing file with an extension is a 404; an address without one falls back to the page', async () => {
  assert.equal((await app.request('/icons/missing.png')).status, 404);
  assert.equal((await app.request('/sw.js.map')).status, 404);
  assert.equal((await app.request('/assets/gone-123.js')).status, 404);
  for (const path of ['/', '/map', '/inbox/some-thing', '/icons']) {
    const res = await app.request(path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get('content-type')!, /text\/html/);
    assert.match(await res.text(), /<title>app<\/title>/);
  }
  assert.equal((await app.request('/%E0%A4%A')).status, 404, 'a broken escape is not a crash');
});

test('the API answers its own errors, never the page', async () => {
  const res = await app.request('/api/nothing-here');
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: 'No such route.', code: 'not_found' });
  assert.equal((await app.request('/api/schedule')).status, 200);
});
