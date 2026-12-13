// Plain words for due dates. No React and no browser APIs, so the tests can run it too.

/** The kinds that are things to do, and so can be due. The server's list is in server/due.ts. */
export const DUE_KINDS = ['task', 'issue'];

const noon = (date: string) => new Date(`${date}T12:00:00Z`);

/** A YYYY-MM-DD date `days` later. */
export function laterDate(date: string, days: number): string {
  const d = noon(date);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Days from `today` to `date`: 0 is today, below 0 is in the past. */
export function daysUntil(today: string, date: string): number {
  return Math.round((noon(date).getTime() - noon(today).getTime()) / 86_400_000);
}

/** "15 Dec", with the year when it is not this year's. */
export function dueDay(date: string, today: string): string {
  const year = date.slice(0, 4) === today.slice(0, 4) ? {} : ({ year: 'numeric' } as const);
  return noon(date).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC', ...year });
}

/** "3 days overdue", "due today", "due tomorrow", "due Friday", "due 15 Dec". */
export function dueWords(date: string, today: string): string {
  const left = daysUntil(today, date);
  if (left < -60) return `overdue since ${dueDay(date, today)}`;
  if (left < -1) return `${-left} days overdue`;
  if (left === -1) return 'due yesterday';
  if (left === 0) return 'due today';
  if (left === 1) return 'due tomorrow';
  if (left < 7) return `due ${noon(date).toLocaleDateString(undefined, { weekday: 'long', timeZone: 'UTC' })}`;
  return `due ${dueDay(date, today)}`;
}
