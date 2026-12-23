// Reading a web page by its address. The pages come from a small server inside the test; nothing leaves this machine.
import '../ai/testing/env.ts';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { gzipSync } from 'node:zlib';
import type { ExtractedPage } from '../../shared/types.ts';
import { findPageUrl, withPage } from '../../web/src/pageLink.ts';
import { AiError } from '../ai/errors.ts';
import { htmlPage } from './html-page.ts';
import { decodePage, isPublicAddress, pageFormat, parsePageUrl, readPage } from './webpage.ts';
import type { PageOptions } from './webpage.ts';

const LONG = 'The tide tables for the bay were printed by hand until 1958, one sheet for every week of the year.';
const POST = `<html><head><title>Tides &amp; tables</title><style>p{}</style></head><body><nav><a href="/">Home</a></nav>
<article><h1>Tides</h1><p>${LONG}</p><p>${LONG}</p><p>${LONG}</p></article><footer>Cookie settings</footer></body></html>`;

let hits: string[] = [];
let cookies = 0;
const server = http.createServer((req, res) => {
  const path = req.url ?? '/';
  hits.push(path);
  if (req.headers.cookie) cookies++;
  const send = (status: number, headers: Record<string, string>, body: string | Buffer = '') => { res.writeHead(status, headers); res.end(body); };
  const html = { 'content-type': 'text/html; charset=utf-8' };
  if (path === '/post') return send(200, { ...html, 'set-cookie': 'a=b' }, POST);
  if (path === '/gzip') return send(200, { ...html, 'content-encoding': 'gzip' }, gzipSync(POST));
  if (path === '/bomb') return send(200, { ...html, 'content-encoding': 'gzip' }, gzipSync(Buffer.alloc(3_000_000, 97)));
  if (path === '/moved') return send(302, { location: '/post#part' });
  if (path === '/loop') return send(302, { location: '/loop' });
  if (path === '/to-file') return send(302, { location: 'file:///C:/Windows/win.ini' });
  if (path === '/to-private') return send(302, { location: 'http://127.0.0.2:4680/api/overview' });
  if (path === '/plain/notes%20one.txt') return send(200, { 'content-type': 'text/plain' }, 'Just a line.');
  if (path === '/picture') return send(200, { 'content-type': 'image/png' }, 'x');
  if (path === '/shell') return send(200, html, '<title>App</title><div id="root"></div><script>go()</script>');
  if (path === '/locked') return send(403, html, 'no');
  if (path === '/broken') return send(500, html, 'no');
  if (path === '/slow') return; // never answers
  if (path === '/awkward') return send(200, html, '<'.repeat(400_000));
  return send(404, html, 'no');
});
let base = '';
before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => { server.closeAllConnections(); server.close(); });

const local: PageOptions = { allowAddress: (ip) => ip === '127.0.0.1' };
const read = (path: string, opts: PageOptions = {}) => readPage(base + path, { ...local, ...opts });
const refused = (p: Promise<unknown>, code: string, match: RegExp) =>
  assert.rejects(p, (e: unknown) => {
    assert.ok(e instanceof AiError, String(e));
    assert.equal(e.code, code, e.message);
    assert.match(e.message, match);
    return true;
  });

test('a web page comes back as its title and main text, without menus or footers', async () => {
  const page = await read('/post');
  assert.equal(page.title, 'Tides & tables');
  assert.equal(page.reader, 'Web page');
  assert.equal(page.url, `${base}/post`);
  assert.ok(page.text.startsWith('# Tides\n\nThe tide tables'), page.text);
  assert.doesNotMatch(page.text, /Home|Cookie/);
  assert.equal(page.chars, page.text.length);
});

test('compressed pages, redirects and plain text files work, and no cookies are sent back', async () => {
  assert.equal((await read('/gzip')).title, 'Tides & tables');
  assert.equal((await read('/moved')).url, `${base}/post`, 'the final address, without the #part');
  const plain = await read('/plain/notes%20one.txt');
  assert.deepEqual([plain.title, plain.text, plain.reader], ['notes one.txt', 'Just a line.', 'Plain text']);
  assert.equal(cookies, 0);
});

test('pages that cannot be read say why', async () => {
  await refused(read('/nowhere'), 'page_failed', /not found/);
  await refused(read('/locked'), 'page_failed', /paste it here/);
  await refused(read('/broken'), 'page_failed', /error \(500\)/);
  await refused(read('/loop'), 'page_failed', /keeps sending/);
  await refused(read('/shell'), 'page_failed', /almost no text/);
  await refused(read('/picture'), 'invalid', /image\/png/);
  await refused(read('/bomb', { maxBytes: 1_048_576 }), 'invalid', /too big. The limit is 1 MB/);
  await refused(read('/slow', { timeoutMs: 200 }), 'page_failed', /too long/);
});

test('a page that ties the reader up is given up on, and the server stays free meanwhile', async () => {
  let ticks = 0;
  const timer = setInterval(() => ticks++, 20);
  await refused(read('/awkward', { readTimeoutMs: 600 }), 'page_failed', /too complicated/);
  clearInterval(timer);
  assert.ok(ticks >= 5, `only ${ticks} ticks`);
});

test('this machine and private networks are never contacted, by number, by name or by redirect', async () => {
  hits = [];
  const port = new URL(base).port;
  await refused(readPage(`${base}/post`), 'invalid', /private network/);
  await refused(readPage(`http://localhost:${port}/post`), 'invalid', /private network/);
  await refused(readPage(`http://2130706433:${port}/post`), 'invalid', /private network/);
  await refused(readPage(`http://[::1]:${port}/post`), 'invalid', /private network/);
  await refused(readPage(`http://[::ffff:127.0.0.1]:${port}/post`), 'invalid', /private network/);
  assert.deepEqual(hits, []);
  await refused(read('/to-private'), 'invalid', /private network/);
  await refused(read('/to-file'), 'invalid', /http/);
});

test('which addresses count as public', () => {
  for (const ip of ['8.8.8.8', '93.184.215.14', '172.32.0.1', '100.128.0.1', '2606:4700::1111']) assert.equal(isPublicAddress(ip), true, ip);
  for (const ip of ['0.0.0.0', '10.1.2.3', '100.100.100.100', '127.0.0.1', '169.254.169.254', '172.16.0.1', '192.168.1.1', '224.0.0.1', '255.255.255.255',
    '::', '::1', 'fe80::1', 'fd7a:115c:a1e0::1', '::ffff:10.0.0.1', '64:ff9b::a00:1', '2002:7f00:1::', '2001::1', 'example.com']) assert.equal(isPublicAddress(ip), false, ip);
});

test('addresses, formats and character sets', () => {
  assert.equal(parsePageUrl(' https://example.com/a#b ').href, 'https://example.com/a');
  for (const bad of ['', 'example.com', 'ftp://example.com/a', 'file:///c:/x', 'https://me:secret@example.com/']) assert.throws(() => parsePageUrl(bad), AiError, bad);
  const at = (p: string) => new URL(p, 'https://example.com');
  assert.equal(pageFormat('text/html; charset=utf-8', at('/x.php')), '.html');
  assert.equal(pageFormat('application/octet-stream', at('/report.PDF')), '.pdf');
  assert.equal(pageFormat('', at('/story')), '.html');
  assert.throws(() => pageFormat('application/octet-stream', at('/setup.exe')), /cannot|not a page/);
  const latin = new Uint8Array([0x63, 0x61, 0x66, 0xe9]);
  assert.equal(decodePage(latin, 'text/html; charset=ISO-8859-1'), 'café');
  assert.equal(decodePage(new Uint8Array([...new TextEncoder().encode('<meta charset="windows-1252">'), 0xe9]), 'text/html').at(-1), 'é');
  assert.equal(decodePage(new TextEncoder().encode('café'), 'text/html; charset=nonsense'), 'café');
});

test('the main part of a page is used only when it really holds the text', () => {
  assert.equal(htmlPage('<main><p>Hi</p></main><div>Everything else</div>').source.includes('Everything else'), true);
  const long = `<p>${LONG}</p>`.repeat(3);
  assert.equal(htmlPage(`<div>Teaser</div><main>${long}</main>`).source.includes('Teaser'), false);
  assert.equal(htmlPage(`<article>${long}</article><article>${long}Second</article>`).source.includes('Second'), true);
});

test('a lone link in the Add box is spotted, and the page takes its place under your own words', () => {
  assert.equal(findPageUrl('https://example.com/a?b=1'), 'https://example.com/a?b=1');
  assert.equal(findPageUrl('Read this (https://example.com/a).'), 'https://example.com/a');
  assert.equal(findPageUrl('https://en.wikipedia.org/wiki/Tide_(sea)'), 'https://en.wikipedia.org/wiki/Tide_(sea)');
  assert.equal(findPageUrl('Great article\nhttps://example.com/a'), 'https://example.com/a');
  for (const none of ['', 'example.com', 'https://', 'https://a.com https://b.com', `https://a.com ${'word '.repeat(200)}`]) assert.equal(findPageUrl(none), null, none);
  const page: ExtractedPage = { url: 'https://example.com/a', title: 'Great article', text: 'Body.', chars: 5, reader: 'Web page' };
  assert.equal(withPage('Great article\nFor the trip\nhttps://example.com/a', 'https://example.com/a', page), 'For the trip\n\nGreat article\nhttps://example.com/a\n\nBody.');
  assert.equal(withPage('https://example.com/a', 'https://example.com/a', page), 'Great article\nhttps://example.com/a\n\nBody.');
});
