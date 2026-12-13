// Due dates: open tasks and issues with a day they are due, soonest first. The "Due soon" card and the
// timeline both read this. Built only on Storage.listNodes, so any storage engine gets it for free.
import type { DueList, DueThing, GraphNode } from '../shared/types.ts';
import type { Storage } from './storage/types.ts';

/** The kinds that are things to do, and so can be due. */
export const DUE_KINDS = ['task', 'issue'];
/** How far ahead "due soon" looks. Overdue things are always included. */
export const DUE_SOON_DAYS = 7;
const LIMIT = 100;
const PAGE = 5000;
const DAY = 86_400_000;

/** Open means not finished, not dropped, and not deliberately paused. */
function isOpen(n: GraphNode): boolean {
  return n.status === null || n.status === 'active';
}

/** Whole days from one YYYY-MM-DD to another. Counted in UTC, so a clock change cannot shift it. */
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);
}

/** Open tasks and issues that are overdue or due within `days` days of `today`, soonest first. */
export async function dueThings(
  storage: Pick<Storage, 'listNodes'>,
  today: string,
  opts: { days?: number; limit?: number } = {},
): Promise<DueList> {
  const days = opts.days ?? DUE_SOON_DAYS;
  const items: DueThing[] = [];
  for (const kind of DUE_KINDS) {
    for (let offset = 0; ; offset += PAGE) {
      const page = await storage.listNodes({ kind, limit: PAGE, offset });
      for (const node of page) {
        if (!node.due || !isOpen(node)) continue;
        const daysLeft = daysBetween(today, node.due);
        if (daysLeft <= days) items.push({ node, due: node.due, daysLeft });
      }
      if (page.length < PAGE) break;
    }
  }
  items.sort((a, b) => a.daysLeft - b.daysLeft || a.node.title.localeCompare(b.node.title));
  return { today, days, total: items.length, items: items.slice(0, opts.limit ?? LIMIT) };
}
