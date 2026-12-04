// Acceptance run for ask, against the configured provider and a real database.
//
//   node scripts/accept-ask.ts "<question>" [--data <dir>]
//
// Reads settings.json and .env as the app does. --data is the database folder to ask (default: a fresh,
// empty temporary folder, so for a real check first fill one with accept-ingest.ts --data <dir> --accept).
// Prints each tool step, the answer, and the nodes it cites. Asking saves a chat thread in that database.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AskEvent } from '../shared/types.ts';

const args = process.argv.slice(2);
const dataFlag = args.indexOf('--data');
const dataArg = dataFlag >= 0 ? args[dataFlag + 1] : undefined;
const question = args.find((a, i) => !a.startsWith('--') && !(dataFlag >= 0 && i === dataFlag + 1));
if (!question) {
  console.error('Usage: node scripts/accept-ask.ts "<question>" [--data <dir>]');
  process.exit(2);
}

const dataDir = dataArg ? resolve(dataArg) : mkdtempSync(join(tmpdir(), 'sidera-accept-'));
process.env.SIDERA_DATA = dataDir; // must be set before config.ts is loaded

const { createStorage } = await import('../server/storage/index.ts');
const { startAsk } = await import('../server/ai/ask.ts');
const { getSettings } = await import('../server/config.ts');

const storage = createStorage();
await storage.init();
console.log(`Data folder: ${dataDir}${dataArg ? '' : '  (fresh and empty: pass --data <dir> to ask a real graph)'}`);
console.log(`Provider for ask: ${getSettings().ai.use.ask || '(none set up: add one in Settings first)'}`);
console.log(`\nQuestion: ${question}\n`);

const t0 = Date.now();
let stream: ReadableStream<Uint8Array>;
try {
  stream = await startAsk(storage, { question });
} catch (e) {
  console.error(`Could not start: ${(e as Error).message}`);
  await storage.close();
  process.exit(1);
}
const reader = stream.getReader();
const decoder = new TextDecoder();
let buffer = '';
let answer = '';
let step = 0;
let done: Extract<AskEvent, { type: 'done' }> | null = null;
let failed: string | null = null;

for (;;) {
  const { value, done: end } = await reader.read();
  if (end) break;
  buffer += decoder.decode(value, { stream: true });
  let cut: number;
  while ((cut = buffer.indexOf('\n\n')) >= 0) {
    const frame = buffer.slice(0, cut);
    buffer = buffer.slice(cut + 2);
    if (!frame.startsWith('data: ')) continue;
    const ev = JSON.parse(frame.slice(6)) as AskEvent;
    if (ev.type === 'tool') console.log(`  step ${++step}: ${ev.name}: ${ev.summary}${ev.nodeIds.length ? `  [${ev.nodeIds.length} node${ev.nodeIds.length === 1 ? '' : 's'}]` : ''}`);
    else if (ev.type === 'text') answer += ev.delta;
    else if (ev.type === 'proposal') console.log(`  proposal raised: ${ev.proposalId} (review it in the app; nothing was written)`);
    else if (ev.type === 'done') done = ev;
    else if (ev.type === 'error') failed = ev.message;
  }
}

console.log(`\nAnswer:\n${(done?.message.text ?? answer).trim() || '(none)'}`);
if (failed) console.log(`\nFAILED: ${failed}`);
if (done) {
  console.log('\nCited nodes:');
  if (!done.message.citations.length) console.log('  (none)');
  for (const c of done.message.citations) console.log(`  ${c.id}  ${c.title} (${c.kind}${c.status ? ', ' + c.status : ''})`);
  console.log(`\nNodes read while answering: ${done.message.visited.length}`);
}
console.log(`Time: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
await storage.close();
