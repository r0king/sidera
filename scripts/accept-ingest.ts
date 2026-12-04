// Acceptance run for ingest, against the configured provider and a real database.
//
//   node scripts/accept-ingest.ts <file> [--data <dir>] [--answers <json file>] [--accept] [--twice]
//
// Reads settings.json and .env as the app does (so a provider and key must be set up), but opens the
// database in --data (default: a fresh temporary folder), never your real data/ unless you pass it.
// --answers  a JSON file { "q1": "answer", "q2": "..." } used if the AI asks questions
// --accept   writes the whole proposal as one change
// --twice    (needs --accept) ingests the same file again and reports what the second run proposes
//            (expected: nothing new), then undoes the first change and prints node counts before and after
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const value = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const file = args.find((a, i) => !a.startsWith('--') && !(i > 0 && ['--data', '--answers'].includes(args[i - 1])));
if (!file) {
  console.error('Usage: node scripts/accept-ingest.ts <file> [--data <dir>] [--answers <json file>] [--accept] [--twice]');
  process.exit(2);
}
if (!file || (flag('--twice') && !flag('--accept'))) {
  console.error('--twice needs --accept, because the second run is compared against what the first one wrote.');
  process.exit(2);
}

const dataDir = value('--data') ? resolve(value('--data')!) : mkdtempSync(join(tmpdir(), 'sidera-accept-'));
process.env.SIDERA_DATA = dataDir; // must be set before config.ts is loaded

const { createStorage } = await import('../server/storage/index.ts');
const { readSource } = await import('../server/ingest/readers.ts');
const { answerQuestions, startIngest, waitForJob } = await import('../server/ai/ingest.ts');
const { acceptProposal, getProposal } = await import('../server/ai/proposals.ts');
const { getSettings } = await import('../server/config.ts');
type Proposal = NonNullable<Awaited<ReturnType<typeof getProposal>>>;

const storage = createStorage();
await storage.init();
console.log(`Data folder: ${dataDir}${value('--data') ? '' : '  (fresh, temporary)'}`);
const use = getSettings().ai.use;
console.log(`Provider for ingest: ${use.ingest || '(none set up: add one in Settings first)'}`);

const answerFile: Record<string, string> = value('--answers') ? JSON.parse(readFileSync(resolve(value('--answers')!), 'utf8')) : {};
const text = readSource(readFileSync(resolve(file), 'utf8'), basename(file));
console.log(`Source: ${basename(file)}, ${text.length} characters\n`);

async function run(label: string): Promise<{ proposal: Proposal; sourceId: string; seconds: number }> {
  const t0 = Date.now();
  let started: Awaited<ReturnType<typeof startIngest>>;
  try {
    started = await startIngest(storage, { text, filename: basename(file!) });
  } catch (e) {
    console.error(`Could not start: ${(e as Error).message}`);
    await storage.close();
    process.exit(1);
  }
  if (started.duplicate) console.log(`(${label}: the source was recognised as already stored)`);
  await waitForJob(started.proposalId);
  let p = (await getProposal(storage, started.proposalId))!;
  if (p.status === 'questions') {
    console.log('The AI asks:');
    for (const q of p.questions) console.log(`  ${q.id}: ${q.question}`);
    const given = Object.fromEntries(p.questions.filter((q) => answerFile[q.id] !== undefined).map((q) => [q.id, answerFile[q.id]]));
    if (!Object.keys(given).length) {
      console.log('\nNo answers were supplied. Re-run with --answers <json file> holding {"q1": "...", ...}.');
      await storage.close();
      process.exit(0);
    }
    for (const q of p.questions) console.log(`  -> ${q.id}: ${given[q.id] ?? '(unanswered)'}`);
    await answerQuestions(storage, p.id, given);
    await waitForJob(p.id);
    p = (await getProposal(storage, p.id))!;
  }
  return { proposal: p, sourceId: started.sourceId, seconds: (Date.now() - t0) / 1000 };
}

function print(p: Proposal, seconds: number) {
  if (p.status === 'failed') {
    console.log(`FAILED: ${p.error}`);
  }
  const groups: [string, string][] = [['node', 'New nodes'], ['edit', 'Edits and source quotes'], ['link', 'Links'], ['entry', 'Log entries']];
  for (const [g, title] of groups) {
    const items = p.items.filter((i) => i.group === g);
    console.log(`\n${title} (${items.length})`);
    for (const i of items) {
      console.log(`  - ${i.label}`);
      if (i.quote) console.log(`      quote:  "${i.quote.replace(/\s+/g, ' ').slice(0, 160)}"`);
      else console.log('      quote:  (none)');
      if (i.reason) console.log(`      reason: ${i.reason}`);
    }
  }
  const u = p.usage;
  console.log(`\nStatus: ${p.status}   Tokens in/out: ${u?.inputTokens ?? '?'}/${u?.outputTokens ?? '?'}   Steps: ${u?.steps ?? '?'}   Time: ${seconds.toFixed(1)}s`);
}

const before = (await storage.meta()).stats;
const first = await run('first run');
print(first.proposal, first.seconds);

if (flag('--accept') && first.proposal.status === 'ready') {
  const { result, proposal } = await acceptProposal(storage, first.proposal.id, first.proposal.items.map((i) => i.id));
  const after = (await storage.meta()).stats;
  console.log(`\nAccepted as one change ${proposal.changeId}: ${result.change.summary}`);
  console.log(`Graph: nodes ${before.nodes} -> ${after.nodes}, links ${before.links} -> ${after.links}, entries ${before.entries} -> ${after.entries}`);

  if (flag('--twice')) {
    console.log('\n--- second run of the same file ---');
    const second = await run('second run');
    print(second.proposal, second.seconds);
    const c = (g: string) => second.proposal.items.filter((i) => i.op.op === g).length;
    const newNodes = c('createNode'), newLinks = c('createLink'), newEntries = c('addEntry');
    console.log(`\nSecond run proposed ${newNodes} new nodes, ${newLinks} new links, ${newEntries} new entries (expected 0, 0, 0): ${newNodes + newLinks + newEntries === 0 ? 'OK' : 'NOT OK'}`);

    await storage.undo(result.change.id);
    const undone = (await storage.meta()).stats;
    console.log(`Undo of the first change: nodes ${after.nodes} -> ${undone.nodes}, links ${after.links} -> ${undone.links}, entries ${after.entries} -> ${undone.entries}`);
  }
}

await storage.close();
