// Acceptance run for talk, against the configured provider and a real database.
//
//   node scripts/accept-talk.ts [--data <dir>] [--message "<text>"] [--auto]
//
// Reads settings.json (as a temporary copy, so --auto never changes it) and .env as the app does.
// Turn 1: the AI opens the conversation. Turn 2 (with --message): the person says it, in the same thread.
// --auto turns on talk auto-apply for this run, so what the AI proposes is written at once (and is undoable).
// Without it, proposals are only saved as checklists. Use a COPY of a database: talking saves threads,
// proposals and a source in it, and --auto writes to the graph.
import { copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AskEvent, Proposal } from '../shared/types.ts';

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const dataArg = flag('--data');
const message = flag('--message');
const auto = args.includes('--auto');

const scratch = mkdtempSync(join(tmpdir(), 'sidera-accept-talk-'));
const dataDir = dataArg ? resolve(dataArg) : join(scratch, 'data');
process.env.SIDERA_DATA = dataDir; // must be set before config.ts is loaded
const realSettings = resolve(import.meta.dirname, '..', 'settings.json');
const settingsCopy = join(scratch, 'settings.json');
if (existsSync(realSettings)) copyFileSync(realSettings, settingsCopy);
else writeFileSync(settingsCopy, '{}');
const parsed = JSON.parse(readFileSync(settingsCopy, 'utf8'));
parsed.schedule = { ...(parsed.schedule ?? {}), talk: { about: '', ...(parsed.schedule?.talk ?? {}), autoApply: auto } };
writeFileSync(settingsCopy, JSON.stringify(parsed, null, 2));
process.env.SIDERA_SETTINGS = settingsCopy;

const { createStorage } = await import('../server/storage/index.ts');
const { startTalk } = await import('../server/ai/talk.ts');
const { getSettings } = await import('../server/config.ts');

const storage = createStorage();
await storage.init();
console.log(`Data folder: ${dataDir}${dataArg ? '' : '  (fresh and empty: pass --data <dir> to talk to a real graph)'}`);
console.log(`Provider for talk (the "ask" profile): ${getSettings().ai.use.ask || '(none set up: add one in Settings first)'}`);
console.log(`Auto-apply: ${auto ? 'on' : 'off'}`);

async function turn(label: string, body: { message?: string; threadId?: string }): Promise<{ threadId: string | null; failed: boolean }> {
  console.log(`\n=== ${label} ===`);
  if (body.message) console.log(`You: ${body.message}\n`);
  const t0 = Date.now();
  let stream: ReadableStream<Uint8Array>;
  try {
    stream = await startTalk(storage, body);
  } catch (e) {
    console.error(`Could not start: ${(e as Error).message}`);
    return { threadId: null, failed: true };
  }
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let reply = '';
  let step = 0;
  let threadId: string | null = body.threadId ?? null;
  let failed = false;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let cut: number;
    while ((cut = buffer.indexOf('\n\n')) >= 0) {
      const frame = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      if (!frame.startsWith('data: ')) continue;
      const ev = JSON.parse(frame.slice(6)) as AskEvent;
      if (ev.type === 'thread') {
        threadId = ev.threadId;
        console.log(`  thread ${ev.threadId}, user message stored: ${ev.userMessage ? 'yes' : 'no (the AI opens)'}`);
      } else if (ev.type === 'tool') {
        console.log(`  step ${++step}: ${ev.name}: ${ev.summary}${ev.nodeIds.length ? `  [${ev.nodeIds.length} node${ev.nodeIds.length === 1 ? '' : 's'}]` : ''}`);
      } else if (ev.type === 'text') {
        reply += ev.delta;
      } else if (ev.type === 'proposal') {
        const p = await storage.getDoc<Proposal>('proposals', ev.proposalId);
        console.log(`  proposal ${ev.proposalId} (${p?.kind}, ${p?.status}), saved as a checklist; nothing written:`);
        for (const i of p?.items ?? []) console.log(`    - ${i.label}${i.quote ? `   [quote: "${i.quote}"]` : ''}`);
      } else if (ev.type === 'applied') {
        const p = await storage.getDoc<Proposal>('proposals', ev.applied.proposalId);
        console.log(`  APPLIED: ${ev.applied.summary} (change ${ev.applied.changeId}, undoable)`);
        for (const i of p?.items ?? []) console.log(`    - ${i.label}${i.quote ? `   [quote: "${i.quote}"]` : ''}`);
      } else if (ev.type === 'done') {
        reply = ev.message.text;
      } else if (ev.type === 'error') {
        failed = true;
        console.log(`  FAILED: ${ev.message}`);
      }
    }
  }
  console.log(`\nAI: ${reply.trim() || '(nothing)'}`);
  console.log(`(${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  return { threadId, failed };
}

const opening = await turn('The AI opens', {});
if (message && opening.threadId && !opening.failed) {
  await turn('The person speaks', { message, threadId: opening.threadId });
}
await storage.close();
