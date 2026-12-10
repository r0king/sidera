// "On this day": what was logged and added on the same date in earlier weeks, months and years.
// Built only on Storage.timeline and Storage.listNodes, so any storage engine gets it for free.
import type { GraphNode, OnThisDay, OnThisDayGroup } from '../shared/types.ts';
import type { Storage } from './storage/types.ts';
import { addDays, checkDate, localDate } from './storage/util.ts';

/** How far back it looks: the same weekday 1 to 3 weeks ago, the same day 1 to 11 months ago, and 1 to 10 years ago. */
const WEEKS = 3;
const MONTHS = 11;
const YEARS = 10;
/** Kinds that only give the graph its shape; their creation day is not a memory. */
const STRUCTURE = new Set(['area', 'group']);
const PER_DAY = 8;
const PAGE = 5000;

export interface LookBack {
  date: string;
  label: string;
}

const p2 = (n: number) => String(n).padStart(2, '0');

/** The same day of the month `back` months before; null when that month has no such day (31 April, 29 February). */
function monthsBack(today: string, back: number): string | null {
  const [y, m, d] = today.split('-').map(Number);
  const total = y * 12 + (m - 1) - back;
  const yy = Math.floor(total / 12);
  const mm = (total % 12) + 1;
  const days = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
  return d > days ? null : `${yy}-${p2(mm)}-${p2(d)}`;
}

function ago(n: number, unit: string): string {
  return n === 1 ? `A ${unit} ago` : `${n} ${unit}s ago`;
}

/** The earlier dates to look at, nearest first. */
export function lookBackDates(today: string): LookBack[] {
  checkDate(today, 'The date');
  const out: LookBack[] = [];
  for (let k = 1; k <= WEEKS; k++) out.push({ date: addDays(today, -7 * k), label: ago(k, 'week') });
  for (let k = 1; k <= MONTHS; k++) {
    const date = monthsBack(today, k);
    if (date) out.push({ date, label: ago(k, 'month') });
  }
  for (let k = 1; k <= YEARS; k++) {
    const date = monthsBack(today, 12 * k);
    if (date) out.push({ date, label: ago(k, 'year') });
  }
  return out;
}

/** Every look-back date that has at least one log entry or new node, nearest first. */
export async function onThisDay(storage: Pick<Storage, 'timeline' | 'listNodes'>, today: string): Promise<OnThisDay> {
  const dates = lookBackDates(today);
  const byDate = new Map<string, GraphNode[]>(dates.map((d) => [d.date, []]));
  for (let offset = 0; ; offset += PAGE) {
    const page = await storage.listNodes({ limit: PAGE, offset });
    for (const n of page) {
      if (STRUCTURE.has(n.kind)) continue;
      byDate.get(localDate(n.createdAt))?.push(n);
    }
    if (page.length < PAGE) break;
  }

  const groups: OnThisDayGroup[] = [];
  for (const { date, label } of dates) {
    // One more than shown, to know whether there are more.
    const entries = await storage.timeline({ from: date, to: date, limit: PER_DAY + 1 });
    const nodes = (byDate.get(date) ?? []).sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
    if (entries.length === 0 && nodes.length === 0) continue;
    groups.push({
      date,
      label,
      entries: entries.slice(0, PER_DAY),
      nodes: nodes.slice(0, PER_DAY),
      more: entries.length > PER_DAY || nodes.length > PER_DAY,
    });
  }
  return { date: today, groups };
}
