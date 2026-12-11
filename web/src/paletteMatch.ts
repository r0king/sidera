// Ranks the command palette's actions against what was typed. Pure (no DOM), so the server tests can check it.

export interface Matchable {
  label: string;
  /** Other words that should find this action, such as "capture" for Add. */
  keywords?: string;
}

function words(s: string): string[] {
  return s
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/**
 * How well an action fits the typed text; lower is better, null is no match.
 * Every typed word has to start a word of the label or keywords.
 * 0: the label starts with the text. 1: every word is in the label. 2: some only in the keywords.
 */
export function actionScore(query: string, a: Matchable): number | null {
  const q = query.trim().toLowerCase();
  if (!q) return 2;
  const labelWords = words(a.label);
  const keyWords = words(a.keywords ?? '');
  let inKeywordsOnly = false;
  for (const w of words(q)) {
    if (labelWords.some((x) => x.startsWith(w))) continue;
    if (keyWords.some((x) => x.startsWith(w))) {
      inKeywordsOnly = true;
      continue;
    }
    return null;
  }
  if (a.label.toLowerCase().startsWith(q)) return 0;
  return inKeywordsOnly ? 2 : 1;
}

/** The actions that fit the typed text, best first, keeping the given order among equals. Empty text returns them all. */
export function matchActions<T extends Matchable>(query: string, actions: T[], limit = Infinity): T[] {
  const scored: { a: T; s: number; i: number }[] = [];
  actions.forEach((a, i) => {
    const s = actionScore(query, a);
    if (s !== null) scored.push({ a, s, i });
  });
  scored.sort((x, y) => x.s - y.s || x.i - y.i);
  return scored.slice(0, limit).map((x) => x.a);
}
