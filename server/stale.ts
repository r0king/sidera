// "Stale things": open tasks and issues nobody has touched for a while, so they can be closed, dropped or snoozed.
// Built only on Storage.listNodes, getNode and the small-docs store, so any storage engine gets it for free.
// Something with a due date is left out: it is not forgotten, the "Due soon" card and the timeline bring it up.
// A snooze is a doc, not a graph change: it hides the item from this list for a while and is not in History.
import type { GraphNode, StaleList, StaleSnooze, StaleThing } from '../shared/types.ts';
import type { Storage } from './storage/types.ts';
import { StorageError } from './storage/types.ts';

/** The kinds that count as things to do. */
export const STALE_KINDS = ['task', 'issue'];
/** How many days without a change before something counts as stale. */
export const STALE_DAYS = 14;
/** How long Snooze hides something, unless asked otherwise. */
export const SNOOZE_DAYS = 14;
const MAX_SNOOZE_DAYS = 365;
const COLLECTION = 'stale-snooze';
const LIMIT = 50;
const PAGE = 5000;
const DAY = 86_400_000;

type StaleStorage = Pick<Storage, 'listNodes' | 'getNode' | 'putDoc' | 'getDoc' | 'listDocs' | 'deleteDoc'>;

/** Open means not finished, not dropped, and not deliberately paused. */
function isOpen(n: GraphNode): boolean {
  return n.status === null || n.status === 'active';
}

/** Start of a YYYY-MM-DD day in this machine's time zone, in milliseconds. */
function dayStart(date: string): number {
  return new Date(`${date}T00:00:00`).getTime();
}

/** The last time anything happened to a node: an edit, a log entry (by when it was written or the day it is for), or a link. */
export async function lastTouched(storage: Pick<Storage, 'getNode'>, node: GraphNode, now: Date): Promise<number> {
  let last = Math.max(Date.parse(node.updatedAt), Date.parse(node.createdAt));
  const detail = await storage.getNode(node.id);
  for (const e of detail?.entries ?? []) last = Math.max(last, Date.parse(e.createdAt), dayStart(e.date));
  for (const l of detail?.links ?? []) last = Math.max(last, Date.parse(l.createdAt));
  // An entry dated in the future (a plan) counts as touched now, not later.
  return Math.min(last, now.getTime());
}

/** Snoozes still running, by node id. Ended ones are removed on the way. */
async function activeSnoozes(storage: StaleStorage, now: Date): Promise<Map<string, StaleSnooze>> {
  const out = new Map<string, StaleSnooze>();
  for (const s of await storage.listDocs<StaleSnooze>(COLLECTION, { limit: 100_000 })) {
    if (Date.parse(s.until) > now.getTime()) out.set(s.nodeId, s);
    else await storage.deleteDoc(COLLECTION, s.nodeId);
  }
  return out;
}

/** Open tasks and issues with nothing new for `days` days, longest untouched first. */
export async function staleThings(storage: StaleStorage, now = new Date(), opts: { days?: number; limit?: number } = {}): Promise<StaleList> {
  const days = opts.days ?? STALE_DAYS;
  const limit = opts.limit ?? LIMIT;
  const cutoff = now.getTime() - days * DAY;
  const snoozed = await activeSnoozes(storage, now);

  // updatedAt is never later than the last touch, so anything edited since the cutoff is skipped without a closer look.
  const candidates: GraphNode[] = [];
  for (const kind of STALE_KINDS) {
    for (let offset = 0; ; offset += PAGE) {
      const page = await storage.listNodes({ kind, limit: PAGE, offset });
      for (const n of page) if (isOpen(n) && !n.due && Date.parse(n.updatedAt) <= cutoff && !snoozed.has(n.id)) candidates.push(n);
      if (page.length < PAGE) break;
    }
  }

  const items: StaleThing[] = [];
  for (const node of candidates) {
    const last = await lastTouched(storage, node, now);
    if (last > cutoff) continue;
    items.push({ node, lastTouched: new Date(last).toISOString(), idleDays: Math.floor((now.getTime() - last) / DAY) });
  }
  items.sort((a, b) => (a.lastTouched < b.lastTouched ? -1 : a.lastTouched > b.lastTouched ? 1 : a.node.title.localeCompare(b.node.title)));
  return { days, total: items.length, snoozed: snoozed.size, items: items.slice(0, limit) };
}

/** Hides a node from the stale list for `days` days. Snoozing again replaces the earlier snooze. */
export async function snooze(storage: StaleStorage, nodeId: string, now = new Date(), days = SNOOZE_DAYS): Promise<StaleSnooze> {
  if (!Number.isInteger(days) || days < 1 || days > MAX_SNOOZE_DAYS) {
    throw new StorageError('invalid', `"days" must be a whole number from 1 to ${MAX_SNOOZE_DAYS}.`);
  }
  if (!(await storage.getNode(nodeId))) throw new StorageError('not_found', `There is no node with id ${nodeId}.`);
  const s: StaleSnooze = { nodeId, until: new Date(now.getTime() + days * DAY).toISOString() };
  await storage.putDoc(COLLECTION, nodeId, s);
  return s;
}

/** Ends a snooze early (Undo). Fine to call when there is none. */
export async function unsnooze(storage: StaleStorage, nodeId: string): Promise<void> {
  await storage.deleteDoc(COLLECTION, nodeId);
}
