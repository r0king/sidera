// The compact picture of the graph a talk starts from, so the AI can ask good questions without a
// dozen tool calls. Built from storage on every turn and kept under BRIEFING_CHARS.
import type { GraphNode } from '../../shared/types.ts';
import { canSee, privateTitle } from '../privacy.ts';
import type { Storage } from '../storage/types.ts';
import { addDays, oneLine } from './text.ts';

export const BRIEFING_CHARS = 4000;
const OPEN_KINDS = ['task', 'goal', 'habit', 'project', 'event'];
const MAX_OPEN = 24;
const MAX_ENTRIES = 12;

const isOpen = (n: GraphNode) => n.status === null || n.status === 'active';

/** The briefing goes to the AI provider, so it is written for this audience. */
const WHO = 'ai' as const;

function section(title: string, lines: string[], maxChars: number): string {
  if (!lines.length) return `${title}\n(none)`;
  const out: string[] = [];
  let used = 0;
  for (const l of lines) {
    if (used + l.length + 1 > maxChars) { out.push(`(and ${lines.length - out.length} more)`); break; }
    out.push(l);
    used += l.length + 1;
  }
  return `${title}\n${out.join('\n')}`;
}

export async function talkBriefing(storage: Storage, date: string): Promise<string> {
  const from = addDays(date, -6);
  const [digest, meta, ...kinds] = await Promise.all([
    storage.digest(from, date),
    storage.meta(),
    ...OPEN_KINDS.map((kind) => storage.listNodes({ kind, limit: 100 })),
  ]);
  // Things hidden from the AI are left out of the briefing altogether: it would only be asked about them.
  const open = kinds.flat().filter((n) => canSee(WHO, n)).filter(isOpen).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1)).slice(0, MAX_OPEN);
  const hiddenAreas = new Set(meta.areas.filter((a) => !canSee(WHO, a)).map((a) => a.id));
  const recentAll = await storage.timeline({ limit: MAX_ENTRIES * 4 });
  const owners = await storage.getNodes([...new Set(recentAll.map((e) => e.nodeId))]);
  const unseen = new Set(owners.filter((n) => !canSee(WHO, n)).map((n) => n.id));
  const recent = recentAll.filter((e) => !unseen.has(e.nodeId)).slice(0, MAX_ENTRIES);

  const numbers = `Last 7 days (${from} to ${date}): ${digest.changes} change${digest.changes === 1 ? '' : 's'}, ${digest.nodesCreated.length} new node${digest.nodesCreated.length === 1 ? '' : 's'}, ${digest.entries.length} log entr${digest.entries.length === 1 ? 'y' : 'ies'}.`;
  const openLines = open.map((n) => `- [${n.kind}] ${oneLine(n.title, 70)} (${n.id})${n.status ? ', ' + n.status : ''}${n.due ? ', due ' + n.due : ''}`);
  const entryLines = recent.map((e) => `- ${e.date} ${oneLine(e.nodeTitle, 40)} (${e.nodeId}): ${oneLine(e.text, 100)}${e.value !== null && e.value !== undefined ? ` [${e.value}${e.unit ? ' ' + e.unit : ''}]` : ''}`);
  const quiet = digest.neglected.map((a) => (hiddenAreas.has(a.id) ? privateTitle('area') : a.title)).join(', ') || 'none';

  const text = [
    numbers,
    section('Open things (most recently updated first):', openLines, 1600),
    section('Latest log entries:', entryLines, 1500),
    `Areas with no activity in the last 7 days: ${oneLine(quiet, 300)}`,
  ].join('\n\n');
  return text.length > BRIEFING_CHARS ? text.slice(0, BRIEFING_CHARS - 1) + '…' : text;
}
