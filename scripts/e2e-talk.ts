// A real end-to-end talk through the page at phone size, against a running Sidera and the real AI provider.
//
//   node scripts/e2e-talk.ts --url http://localhost:4690 [--out <dir>] [--message "<text>"]
//
// Point it at a server started on a THROWAWAY data folder (SIDERA_DATA, SIDERA_PORT): it writes a
// talk thread and a proposal there. Costs tokens.
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright-core';

// The callbacks below run inside the browser, where these exist.
declare const document: any;
declare const window: any;

const args = process.argv.slice(2);
const value = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const url = value('--url');
if (!url) {
  console.error('Usage: node scripts/e2e-talk.ts --url http://localhost:<port> [--out <dir>] [--message "<text>"]');
  process.exit(2);
}
const out = resolve(value('--out') ?? join(tmpdir(), 'sidera-ui', 'e2e'));
const message = value('--message') ?? 'I finished the slides for Friday and ran 4 km this morning.';
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
const page = await context.newPage();
const problems: string[] = [];
page.on('pageerror', (e) => problems.push('page error: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') problems.push('console: ' + m.text()); });

const step = async (name: string, fn: () => Promise<void>) => {
  const t = Date.now();
  try { await fn(); console.log(`ok   ${name} (${((Date.now() - t) / 1000).toFixed(1)}s)`); }
  catch (e) { console.log(`FAIL ${name}: ${(e as Error).message.split('\n')[0]}`); problems.push(name); }
};
const shot = (name: string) => page.screenshot({ path: join(out, name + '.png') });
/** Waits until the streamed answer has finished: the live bubble is gone and a new assistant bubble exists. */
const settled = async (bubblesBefore: number) => {
  await page.waitForFunction((n) => {
    const live = document.querySelector('[data-testid="live-answer"]');
    const looking = document.querySelector('[data-testid="looking"]');
    return !live && !looking && document.querySelectorAll('[data-testid="chat"] .bubble').length > n;
  }, bubblesBefore, { timeout: 180_000 });
};
const bubbles = () => page.evaluate(() => document.querySelectorAll('[data-testid="chat"] .bubble').length);
const chatText = () => page.evaluate(() => document.querySelector('[data-testid="chat"]')?.innerText ?? '');

await step('page opens on Talk', async () => {
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-testid="talk"]', { timeout: 20_000 });
  await shot('01-open');
});

await step('"What\'s new?" makes the AI open the talk', async () => {
  const before = await bubbles();
  await page.click('[data-testid="chip-whatsnew"]');
  await settled(before);
  await shot('02-ai-opened');
  const text = await chatText();
  if (text.trim().length < 20) throw new Error('the opening is empty');
  console.log('     AI: ' + text.trim().replace(/\s+/g, ' ').slice(0, 300));
});

await step('a message gets a reply and a suggestion', async () => {
  const before = await bubbles();
  await page.fill('[data-testid="talk-input"]', message);
  await page.click('[data-testid="send"]');
  await settled(before + 1);
  await page.waitForTimeout(500);
  await shot('03-reply');
  const text = await chatText();
  console.log('     chat: ' + text.trim().replace(/\s+/g, ' ').slice(-500));
  const proposal = await page.$('[data-testid="proposal-inline"]');
  const applied = await page.$('[data-testid="applied"]');
  if (!proposal && !applied) throw new Error('no suggestion card and no applied line appeared');
  console.log('     ' + (proposal ? 'a suggestion card is waiting for review' : 'changes were applied'));
});

await step('Accept all writes it', async () => {
  const btn = await page.$('[data-testid="proposal-accept-all"]');
  if (!btn) { console.log('     (nothing to accept: auto-apply is on)'); return; }
  const before = await (await fetch(url + '/api/meta')).json() as { stats: { nodes: number; entries: number; changes: number } };
  await btn.click();
  await page.waitForFunction(() => !document.querySelector('[data-testid="proposal-accept-all"]'), undefined, { timeout: 30_000 });
  await page.waitForTimeout(600);
  const after = await (await fetch(url + '/api/meta')).json() as typeof before;
  await shot('04-accepted');
  console.log(`     changes ${before.stats.changes} -> ${after.stats.changes}, nodes ${before.stats.nodes} -> ${after.stats.nodes}, entries ${before.stats.entries} -> ${after.stats.entries}`);
  if (after.stats.changes !== before.stats.changes + 1) throw new Error('no change was written');
});

await step('no sideways scrolling', async () => {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  if (wide) throw new Error('the page is wider than the screen');
});

await step('the talk is listed and reopens after a reload', async () => {
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('[data-testid="talk"]');
  await page.click('[data-testid="past-talks"]');
  await page.waitForSelector('[data-testid="past-row"]', { timeout: 10_000 });
  await shot('05-past-talks');
  await page.click('[data-testid="past-row"]');
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="chat"] .bubble').length >= 2, undefined, { timeout: 10_000 });
  await shot('06-reopened');
});

await browser.close();
console.log(`Screenshots: ${out}`);
if (problems.length) { console.log('PROBLEMS:\n  ' + problems.join('\n  ')); process.exit(1); }
console.log('OK');
