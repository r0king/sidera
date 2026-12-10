// The installed-app manifest (web/public/manifest.webmanifest): its home-screen shortcuts and share target point at
// addresses the page understands, and every icon it names exists.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const PUBLIC = resolve(import.meta.dirname, '..', 'web', 'public');

interface Icon { src: string; sizes: string; type?: string }
interface Manifest {
  scope: string;
  start_url: string;
  icons: Icon[];
  share_target: { action: string; method: string };
  shortcuts: { name: string; short_name?: string; url: string; icons?: Icon[] }[];
}

const manifest = JSON.parse(readFileSync(join(PUBLIC, 'manifest.webmanifest'), 'utf8')) as Manifest;

test('the first home-screen shortcut is Add, which opens the add sheet', () => {
  const first = manifest.shortcuts[0];
  assert.ok(first, 'there are no shortcuts');
  assert.equal(first.short_name, 'Add');
  assert.equal(first.url, '/?add=1');
  assert.deepEqual(
    manifest.shortcuts.map((s) => s.url),
    ['/?add=1', '/?tab=talk', '/?tab=inbox'],
  );
});

test('every shortcut stays inside the app and has a short name that fits under an icon', () => {
  const names = new Set<string>();
  for (const s of manifest.shortcuts) {
    assert.ok(s.url.startsWith(manifest.scope), `${s.name} leaves the app scope`);
    assert.ok(s.name.trim().length > 0);
    assert.ok((s.short_name ?? s.name).length <= 12, `${s.name}: the short name is too long for a phone`);
    assert.ok(!names.has(s.url), `two shortcuts open ${s.url}`);
    names.add(s.url);
  }
  // Android shows at most four shortcuts.
  assert.ok(manifest.shortcuts.length <= 4);
});

test('every icon the manifest names is in web/public', () => {
  const icons = [...manifest.icons, ...manifest.shortcuts.flatMap((s) => s.icons ?? [])];
  for (const i of icons) assert.ok(existsSync(join(PUBLIC, i.src.replace(/^\//, ''))), `missing icon ${i.src}`);
});

test('the share target is a GET into the page, which opens the add sheet', () => {
  assert.equal(manifest.share_target.method, 'GET');
  assert.ok(manifest.share_target.action.startsWith(manifest.scope));
  assert.match(manifest.share_target.action, /[?&]share=1\b/);
});
