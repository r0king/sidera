// Cached conversation starters: generated quickly from the graph and saved in the doc store
// (plus memory) so opening Talk shows ready-to-tap questions without waiting on an AI call.
// Picks nodes/areas with the fewest added entries to check up on, alongside the most connected nodes.
import type { GraphNode, StarterQuestions, TalkStarter } from '../../shared/types.ts';
import { getSettings } from '../config.ts';
import { canSee } from '../privacy.ts';
import type { Storage } from '../storage/types.ts';
import { listMemory } from './memory.ts';
import { oneLine } from './text.ts';

const CACHE_COLLECTION = 'cache';
const CACHE_DOC_ID = 'talk_starters';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const WHO = 'ai' as const;
const CHECKUP_KINDS = new Set(['habit', 'goal', 'project', 'task', 'person', 'event', 'practice']);

interface CachedDoc extends StarterQuestions {
  signature: string;
  offset: number;
}

const memCache = new WeakMap<Storage, CachedDoc>();

/** Words the person asked not to be asked about in chat memory, e.g. "do not ask about work". */
function avoidedTerms(): string[] {
  const out: string[] = [];
  for (const m of listMemory()) {
    const match = /\b(?:not\s+ask\s+about|don't\s+ask\s+about|never\s+ask\s+about|avoid\s+asking\s+about|skip)\s+([^.,;!\n]+)/i.exec(m.text);
    if (!match) continue;
    const phrase = match[1]
      .replace(/\b(?:on\s+weekends?|for\s+now|please|anymore|lately)\b/gi, '')
      .trim()
      .toLowerCase();
    if (phrase.length >= 2) out.push(phrase);
  }
  return out;
}

function isAvoided(title: string, avoided: string[]): boolean {
  if (!avoided.length) return false;
  const low = title.toLowerCase();
  return avoided.some((term) => low.includes(term) || term.includes(low));
}

function questionForLeast(n: GraphNode, variant: number): string {
  const t = oneLine(n.title, 48);
  switch (n.kind) {
    case 'habit':
      return variant % 2 === 0 ? `How has "${t}" been going lately?` : `Have you kept up with "${t}" recently?`;
    case 'goal':
      return variant % 2 === 0 ? `Any movement on "${t}" lately?` : `How are you feeling about "${t}" right now?`;
    case 'project':
      return variant % 2 === 0 ? `How is "${t}" coming along?` : `What's the latest on "${t}"?`;
    case 'task':
      return variant % 2 === 0 ? `Have you had a chance to look at "${t}"?` : `Where are things at with "${t}"?`;
    case 'person':
      return variant % 2 === 0 ? `Anything new with ${t} lately?` : `Have you caught up with ${t} recently?`;
    case 'event':
      return `How are things shaping up for "${t}"?`;
    default:
      return `How are things going with "${t}" lately?`;
  }
}

function questionForConnected(n: GraphNode, variant: number): string {
  const t = oneLine(n.title, 48);
  return variant % 2 === 0
    ? `"${t}" ties into a lot right now — how is it going?`
    : `A lot links back to "${t}" — anything new there?`;
}

function questionForQuietArea(area: GraphNode, variant: number): string {
  const t = oneLine(area.title, 36);
  return variant % 2 === 0
    ? `You haven't logged much in ${t} lately — anything on your mind there?`
    : `${t} has been quiet recently — how are things going in that area?`;
}

async function computeSignature(storage: Storage): Promise<string> {
  const meta = await storage.meta();
  const mem = listMemory().map((m) => m.id).join(',');
  const privacy = getSettings().privacy.aiSeesAll ? '1' : '0';
  return `${meta.stats.nodes}:${meta.stats.entries}:${meta.stats.links}:${privacy}:${mem}`;
}

async function buildStarters(storage: Storage, offset: number, signature: string): Promise<CachedDoc> {
  const [nodes, meta, entries] = await Promise.all([
    storage.listNodes({ limit: 2000 }),
    storage.meta(),
    storage.timeline({ limit: 2000 }),
  ]);

  const avoided = avoidedTerms();
  const visibleNodes = nodes.filter((n) => canSee(WHO, n));
  const areaById = new Map(meta.areas.filter((a) => canSee(WHO, a)).map((a) => [a.id, a]));

  // Count log entries and latest entry date per node and per area.
  const entryCounts = new Map<string, number>();
  const lastEntryDate = new Map<string, string>();
  const areaEntryCounts = new Map<string, number>();
  for (const e of entries) {
    entryCounts.set(e.nodeId, (entryCounts.get(e.nodeId) ?? 0) + 1);
    if (!lastEntryDate.has(e.nodeId)) lastEntryDate.set(e.nodeId, e.date);
  }
  const visibleById = new Map(visibleNodes.map((n) => [n.id, n]));
  for (const [nodeId, count] of entryCounts) {
    const areaId = visibleById.get(nodeId)?.areaId;
    if (areaId && areaById.has(areaId)) {
      areaEntryCounts.set(areaId, (areaEntryCounts.get(areaId) ?? 0) + count);
    }
  }

  const areaHasNodes = new Set<string>();
  for (const n of visibleNodes) {
    if (n.kind !== 'area' && n.kind !== 'group' && n.areaId) areaHasNodes.add(n.areaId);
  }

  const allowedNode = (n: GraphNode) => {
    if (n.kind === 'area' || n.kind === 'group') return false;
    if (n.status === 'done' || n.status === 'rejected') return false;
    if (isAvoided(n.title, avoided)) return false;
    const area = n.areaId ? areaById.get(n.areaId) : undefined;
    if (area && isAvoided(area.title, avoided)) return false;
    return true;
  };

  const activePool = visibleNodes.filter(allowedNode);

  // 1. Least-added entries: prioritise check-up kinds, fewest entries, oldest last entry / update.
  const leastCandidates = [...activePool]
    .filter((n) => CHECKUP_KINDS.has(n.kind) || activePool.length <= 5)
    .sort((a, b) => {
      const ca = entryCounts.get(a.id) ?? 0;
      const cb = entryCounts.get(b.id) ?? 0;
      if (ca !== cb) return ca - cb;
      const da = lastEntryDate.get(a.id) ?? '';
      const db = lastEntryDate.get(b.id) ?? '';
      if (da !== db) return da < db ? -1 : 1;
      if (a.updatedAt !== b.updatedAt) return a.updatedAt < b.updatedAt ? -1 : 1;
      return a.title.localeCompare(b.title);
    });

  // 2. Most-connected active nodes: highest degree first.
  const connectedCandidates = [...activePool]
    .filter((n) => n.degree > 0)
    .sort((a, b) => {
      if (b.degree !== a.degree) return b.degree - a.degree;
      const ca = entryCounts.get(a.id) ?? 0;
      const cb = entryCounts.get(b.id) ?? 0;
      if (ca !== cb) return ca - cb;
      return b.updatedAt.localeCompare(a.updatedAt);
    });

  // 3. Quiet areas: areas with the fewest entries (only once the graph has some nodes).
  const quietAreaCandidates = activePool.length === 0
    ? []
    : [...areaById.values()]
        .filter((a) => !isAvoided(a.title, avoided))
        .filter((a) => (areaHasNodes.size ? areaHasNodes.has(a.id) : true))
        .sort((a, b) => {
          const ca = areaEntryCounts.get(a.id) ?? 0;
          const cb = areaEntryCounts.get(b.id) ?? 0;
          if (ca !== cb) return ca - cb;
          return a.title.localeCompare(b.title);
        });

  const talk: TalkStarter[] = [];
  const usedNodes = new Set<string>();

  const pickRotated = <T>(list: T[], step: number, filter: (item: T) => boolean): T | undefined => {
    const pool = list.filter(filter);
    if (!pool.length) return undefined;
    const windowSize = Math.min(pool.length, 5);
    return pool[step % windowSize];
  };

  // Pick up to 2 least-logged nodes to check up on.
  for (let slot = 0; slot < 2; slot++) {
    const n = pickRotated(leastCandidates, offset + slot, (x) => !usedNodes.has(x.id));
    if (!n) break;
    usedNodes.add(n.id);
    const count = entryCounts.get(n.id) ?? 0;
    talk.push({
      id: `st_least_${n.id}`,
      question: questionForLeast(n, offset + slot),
      kind: 'least_entries',
      reason: count === 0 ? 'No entries yet' : `${count} ${count === 1 ? 'entry' : 'entries'}`,
      nodeId: n.id,
    });
  }

  // Pick 1 most-connected node (distinct from already picked ones).
  const topConn = pickRotated(connectedCandidates, offset, (x) => !usedNodes.has(x.id));
  if (topConn) {
    usedNodes.add(topConn.id);
    talk.push({
      id: `st_conn_${topConn.id}`,
      question: questionForConnected(topConn, offset),
      kind: 'most_connected',
      reason: 'Most connected',
      nodeId: topConn.id,
    });
  }

  // Pick 1 quiet area so the user also has an area-level check-in option.
  const quietArea = pickRotated(quietAreaCandidates, offset, (a) => !usedNodes.has(a.id));
  if (quietArea && talk.length < 4) {
    usedNodes.add(quietArea.id);
    talk.push({
      id: `st_area_${quietArea.id}`,
      question: questionForQuietArea(quietArea, offset),
      kind: 'quiet_area',
      reason: 'Quiet area',
      nodeId: quietArea.id,
    });
  }

  // Empty/brand-new or tiny graph fallback: friendly, low-pressure conversation starters.
  const generals: TalkStarter[] = [
    { id: 'st_gen_day', question: 'How is your day going so far?', kind: 'general', reason: 'Easy start' },
    { id: 'st_gen_mind', question: 'What has been on your mind lately?', kind: 'general', reason: 'Easy start' },
    { id: 'st_gen_week', question: 'Anything you want to keep track of this week?', kind: 'general', reason: 'Easy start' },
  ];
  for (const g of generals) {
    if (talk.length >= 3) break;
    if (!talk.some((s) => s.id === g.id)) talk.push(g);
  }

  // Ask-mode cached questions (read-only queries over the graph).
  const ask: string[] = [];
  const pushAsk = (q: string) => {
    if (!ask.includes(q) && ask.length < 3) ask.push(q);
  };
  if (connectedCandidates[0]) pushAsk(`What is connected to ${oneLine(connectedCandidates[0].title, 40)}?`);
  if (leastCandidates[0]) pushAsk(`What do I have on ${oneLine(leastCandidates[0].title, 40)}?`);
  if (visibleNodes.some((n) => n.status === 'rejected')) pushAsk('What fixes have I already rejected?');
  pushAsk('What open tasks or goals need attention?');
  pushAsk('What happened this week?');

  return { talk, ask, generatedAt: new Date().toISOString(), signature, offset };
}

function toPublic(doc: CachedDoc): StarterQuestions {
  return { talk: doc.talk, ask: doc.ask, generatedAt: doc.generatedAt };
}

function isFresh(doc: CachedDoc | null | undefined, signature: string): boolean {
  if (!doc || doc.signature !== signature) return false;
  const age = Date.now() - Date.parse(doc.generatedAt);
  return Number.isFinite(age) && age >= 0 && age < CACHE_TTL_MS;
}

/** Returns cached starter questions immediately; builds and caches them on miss or graph change. */
export async function getTalkStarters(storage: Storage): Promise<StarterQuestions> {
  const signature = await computeSignature(storage);
  const mem = memCache.get(storage);
  if (mem && isFresh(mem, signature)) return toPublic(mem);

  const stored = await storage.getDoc<CachedDoc>(CACHE_COLLECTION, CACHE_DOC_ID);
  if (stored && isFresh(stored, signature)) {
    memCache.set(storage, stored);
    return toPublic(stored);
  }

  const next = await buildStarters(storage, stored?.offset ?? mem?.offset ?? 0, signature);
  memCache.set(storage, next);
  await storage.putDoc(CACHE_COLLECTION, CACHE_DOC_ID, next);
  return toPublic(next);
}

/** Rotates to a fresh set of starter questions from the graph and updates the cache. */
export async function refreshTalkStarters(storage: Storage): Promise<StarterQuestions> {
  const signature = await computeSignature(storage);
  const prev = memCache.get(storage) ?? (await storage.getDoc<CachedDoc>(CACHE_COLLECTION, CACHE_DOC_ID));
  const next = await buildStarters(storage, (prev?.offset ?? 0) + 1, signature);
  memCache.set(storage, next);
  await storage.putDoc(CACHE_COLLECTION, CACHE_DOC_ID, next);
  return toPublic(next);
}
