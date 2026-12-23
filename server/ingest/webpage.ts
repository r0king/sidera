// Reading a web page by its address: fetch it from this machine, then hand it to the ordinary readers.
//
// The address can come from anywhere (a shared link, a redirect on someone else's site), so only public
// internet addresses are ever contacted. This PC, the home network and the tailnet are refused, and the
// check is made on the address actually connected to, for every redirect. No cookies are sent.
import { lookup as dnsLookup } from 'node:dns';
import type { LookupAddress } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import type { LookupFunction } from 'node:net';
import { extname } from 'node:path';
import type { Readable } from 'node:stream';
import { Worker } from 'node:worker_threads';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import type { ExtractedPage } from '../../shared/types.ts';
import { AiError, invalid } from '../ai/errors.ts';
import { cleanText } from './readers.ts';

const MAX_REDIRECTS = 5;
/** A page with fewer visible characters than this is taken to be an empty shell. */
const MIN_PAGE_TEXT = 40;

export interface PageOptions {
  /** Which IP addresses may be contacted. Tests swap this to reach their own local server. */
  allowAddress?: (ip: string) => boolean;
  /** For the whole download, redirects included. */
  timeoutMs?: number;
  /** After decompression. */
  maxBytes?: number;
  /** For turning the downloaded page into text. */
  readTimeoutMs?: number;
}

const failed = (message: string) => new AiError('page_failed', 502, message);
const COPY_INSTEAD = 'Open it in your browser, copy the text and paste it here instead.';

// ---------------------------------------------------------------- which addresses are allowed

const blocked = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked.addSubnet(net, bits, 'ipv4');
// Tunnels that can carry a private IPv4 address inside a public-looking IPv6 one, and the documentation range.
for (const [net, bits] of [['2001::', 32], ['2001:db8::', 32], ['2002::', 16]] as const) blocked.addSubnet(net, bits, 'ipv6');
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');

/** True for an address on the public internet; false for this machine, a local network or a tailnet. */
export function isPublicAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) return !blocked.check(ip, 'ipv4');
  if (kind === 6) return globalV6.check(ip, 'ipv6') && !blocked.check(ip, 'ipv6');
  return false;
}

/** Checks and tidies an address typed or pasted by a person. */
export function parsePageUrl(raw: string): URL {
  let url: URL;
  try { url = new URL(raw.trim()); } catch { throw invalid('That is not a web address. It should start with http:// or https://.'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw invalid('Sidera can only read addresses that start with http:// or https://.');
  if (url.username || url.password) throw invalid('That address has a user name or password in it. Remove it and try again.');
  url.hash = '';
  return url;
}

const PRIVATE = 'ESIDERAPRIVATE';
const privateAddress = () => invalid('That address is on this computer or a private network. Sidera only reads pages on the public internet.');

// ---------------------------------------------------------------- download

interface Download { url: URL; bytes: Buffer; contentType: string }

/** One request, without following a redirect. The name is resolved and checked as part of connecting. */
function open(url: URL, allow: (ip: string) => boolean, signal: AbortSignal): Promise<http.IncomingMessage> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  // An address written as numbers is never looked up, so it is checked here.
  if (isIP(host) && !allow(host)) return Promise.reject(privateAddress());
  const lookup: LookupFunction = (name, options, callback) => {
    dnsLookup(name, { ...options, all: true }, (err, found) => {
      if (err) { callback(err, ''); return; }
      const ok = (found as LookupAddress[]).filter((a) => allow(a.address));
      if (!ok.length) callback(Object.assign(new Error('private address'), { code: PRIVATE }), '');
      else if (options.all) callback(null, ok);
      else callback(null, ok[0].address, ok[0].family);
    });
  };
  return new Promise((resolve, reject) => {
    const req = (url.protocol === 'https:' ? https : http).request(url, {
      lookup,
      signal,
      agent: false, // never reuse a connection that did not go through the check above
      headers: {
        'user-agent': 'Mozilla/5.0 (compatible; PageReader/1.0)',
        accept: 'text/html,application/xhtml+xml,application/pdf,text/plain;q=0.9,*/*;q=0.5',
        'accept-language': 'en;q=0.9,*;q=0.5',
        'accept-encoding': 'gzip, deflate, br',
      },
    }, resolve);
    req.on('error', reject);
    req.end();
  });
}

async function readBody(res: http.IncomingMessage, maxBytes: number): Promise<Buffer> {
  const encoding = (res.headers['content-encoding'] ?? '').trim().toLowerCase();
  const unzip = encoding === 'gzip' || encoding === 'x-gzip' ? createGunzip() : encoding === 'br' ? createBrotliDecompress() : encoding === 'deflate' ? createInflate() : null;
  let stream: Readable = res;
  if (unzip) {
    res.on('error', (e) => unzip.destroy(e));
    stream = res.pipe(unzip);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of stream) {
      size += (chunk as Buffer).length;
      if (size > maxBytes) throw invalid(`That page is too big. The limit is ${Math.round(maxBytes / 1_048_576)} MB.`);
      chunks.push(chunk as Buffer);
    }
  } finally {
    res.destroy();
  }
  return Buffer.concat(chunks);
}

async function download(start: URL, opts: PageOptions): Promise<Download> {
  const allow = opts.allowAddress ?? isPublicAddress;
  const signal = AbortSignal.timeout(opts.timeoutMs ?? 20_000);
  let url = start;
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const res = await open(url, allow, signal);
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.destroy();
        let next: URL;
        try { next = new URL(res.headers.location, url); } catch { throw failed('That page sends visitors on to an address that does not work.'); }
        url = parsePageUrl(next.href);
        continue;
      }
      if (status < 200 || status >= 300) {
        res.destroy();
        if (status === 404 || status === 410) throw failed('There is no page at that address (it was not found).');
        if (status === 401 || status === 402 || status === 403 || status === 429 || status === 451) throw failed(`That site did not let Sidera read the page (it may need you signed in). ${COPY_INSTEAD}`);
        throw failed(`That site answered with an error (${status}). Try again later.`);
      }
      return { url, bytes: await readBody(res, opts.maxBytes ?? 15 * 1_048_576), contentType: res.headers['content-type'] ?? '' };
    }
  } catch (e) {
    if (e instanceof AiError) throw e;
    const code = (e as { code?: string }).code ?? '';
    if (code === PRIVATE) throw privateAddress();
    if (signal.aborted) throw failed('That site took too long to answer. Try again later.');
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') throw failed(`Could not find the site "${url.hostname}". Check the address and your internet connection.`);
    if (/CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO/.test(code)) throw failed(`The secure connection to "${url.hostname}" could not be trusted. ${COPY_INSTEAD}`);
    throw failed(`Could not read the page from "${url.hostname}". Try again later.`);
  }
  throw failed('That address keeps sending visitors on to another one.');
}

// ---------------------------------------------------------------- what came back

const TYPES: Record<string, string> = {
  'text/html': '.html', 'application/xhtml+xml': '.html', 'application/pdf': '.pdf',
  'text/plain': '.txt', 'text/markdown': '.md', 'text/csv': '.csv', 'application/json': '.json',
};

/** Which reader a download goes to, as a file extension. The address only decides when the site does not say. */
export function pageFormat(contentType: string, url: URL): string {
  const type = contentType.split(';')[0].trim().toLowerCase();
  const ext = TYPES[type];
  if (ext) return ext;
  if (!type || type === 'application/octet-stream') {
    const byName = extname(url.pathname).toLowerCase();
    if (!byName) return '.html';
    if (byName === '.htm' || Object.values(TYPES).includes(byName)) return byName;
  }
  throw invalid(`That address is not a page Sidera can read${type ? ` (it is "${type}")` : ''}. It can read web pages, PDFs and plain text.`);
}

/** Decodes text the way a browser would: byte-order mark, then the site's header, then the page's own <meta>. */
export function decodePage(bytes: Uint8Array, contentType: string): string {
  const bom = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 'utf-8' : null;
  const named = /charset\s*=\s*["']?([\w.:-]+)/i;
  const label = bom ?? named.exec(contentType)?.[1] ?? named.exec(new TextDecoder('latin1').decode(bytes.subarray(0, 2048)))?.[1] ?? 'utf-8';
  try { return new TextDecoder(label).decode(bytes); } catch { return new TextDecoder('utf-8').decode(bytes); }
}

export interface PageJob { bytes: Uint8Array; contentType: string; ext: string }
export interface PageJobResult { title: string; text: string; reader: string }

/**
 * Reads the download in a worker thread that can be stopped. A page is written by a stranger, and an
 * awkward or hostile one could otherwise keep the whole server busy.
 */
function readInWorker(job: PageJob, timeoutMs: number): Promise<PageJobResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./page-worker.ts', import.meta.url), { workerData: job, resourceLimits: { maxOldGenerationSizeMb: 512 } });
    const stop = (done: () => void) => {
      clearTimeout(timer);
      done();
      void worker.terminate();
    };
    const timer = setTimeout(() => stop(() => reject(failed(`That page is too complicated to read. ${COPY_INSTEAD}`))), timeoutMs);
    worker.once('message', (m: { ok: PageJobResult } | { error: string }) => stop(() => ('ok' in m ? resolve(m.ok) : reject(invalid(m.error)))));
    worker.once('error', () => stop(() => reject(failed(`Sidera could not read that page. ${COPY_INSTEAD}`))));
    worker.once('exit', () => stop(() => reject(failed(`Sidera could not read that page. ${COPY_INSTEAD}`))));
  });
}

/** Fetches one public page (or PDF, or text file) and returns its text. Nothing is stored or sent to the AI. */
export async function readPage(address: string, opts: PageOptions = {}): Promise<ExtractedPage> {
  const got = await download(parsePageUrl(address), opts);
  const ext = pageFormat(got.contentType, got.url);
  const page = await readInWorker({ bytes: new Uint8Array(got.bytes), contentType: got.contentType, ext }, opts.readTimeoutMs ?? 20_000);
  const text = cleanText(page.text).trim();
  if (!text || (ext.startsWith('.htm') && text.replace(/\s/g, '').length < MIN_PAGE_TEXT)) {
    throw failed(`There is almost no text on that page. It may need you signed in, or build itself in the browser. ${COPY_INSTEAD}`);
  }
  let name = got.url.pathname.split('/').filter(Boolean).pop() ?? '';
  try { name = decodeURIComponent(name); } catch { /* keep it as written */ }
  return { url: got.url.href, title: page.title || name || got.url.hostname, text, chars: text.length, reader: page.reader };
}
