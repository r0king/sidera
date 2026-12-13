// "What moved" in a digest period: new nodes, tasks finished and links made, sorted by area.
// Pure functions, so every storage engine builds the same lists from its own data.
import type { DigestLink, DigestMove, NodeRef } from '../../shared/types.ts';
import type { Prim } from './prims.ts';

/** The kinds that count as tasks. */
export const TASK_KINDS = ['task', 'issue'];
/** How many links one area lists; `linkCount` still says how many there were. */
export const LINKS_PER_AREA = 100;

/** The nodes a change moved to done, read from the reversing steps stored with it (old values in `set`, new in `expect`). */
export function movedToDone(inverse: Prim[][]): string[] {
  const out: string[] = [];
  for (const steps of inverse) {
    for (const s of steps) if (s.p === 'setNode' && s.expect?.status === 'done' && s.set.status !== 'done') out.push(s.id);
  }
  return out;
}

export interface MoveInput {
  added: NodeRef[];
  closed: NodeRef[];
  links: DigestLink[];
  /** The id of a node's area, or nothing when it is not connected to one. */
  areaOf(id: string): string | null | undefined;
  areas: NodeRef[];
}

/** One group per area where something happened, busiest first; things with no area come last. */
export function whatMoved({ added, closed, links, areaOf, areas }: MoveInput): DigestMove[] {
  const byId = new Map(areas.map((a) => [a.id, a]));
  const groups = new Map<string, DigestMove>();
  const slot = (areaId: string | null | undefined): DigestMove => {
    const area = (areaId && byId.get(areaId)) || null;
    const key = area?.id ?? '';
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { area, added: [], closed: [], links: [], linkCount: 0 }));
    return g;
  };
  for (const n of added) slot(areaOf(n.id)).added.push(n);
  for (const n of closed) slot(areaOf(n.id)).closed.push(n);
  for (const l of links) {
    // A link between two areas moved both; an end with no area adds nothing when the other has one.
    const ends = [...new Set([areaOf(l.from.id), areaOf(l.to.id)])].filter((a): a is string => !!a && byId.has(a));
    for (const g of ends.length ? ends.map(slot) : [slot(null)]) {
      g.linkCount++;
      if (g.links.length < LINKS_PER_AREA) g.links.push(l);
    }
  }
  const size = (g: DigestMove) => g.added.length + g.closed.length + g.linkCount;
  return [...groups.values()].sort((a, b) =>
    Number(!a.area) - Number(!b.area) || size(b) - size(a) || (a.area?.title ?? '').localeCompare(b.area?.title ?? ''));
}
