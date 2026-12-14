// Plain words for accepted proposals. No React and no browser APIs, so the tests can run it too.
import type { Change, Op, Proposal } from '../../shared/types.ts';

/** Short toast text after accepting a proposal, e.g. "Added 12 things." */
export function acceptToastText(counts: Change['counts'], kind: Proposal['kind'], ops: Op[] = []): string {
  if (kind === 'organise') {
    if (counts.links > 0) return `Moved ${counts.links} ${counts.links === 1 ? 'thing' : 'things'} into groups.`;
    if (counts.nodes > 0) return `Added ${counts.nodes} ${counts.nodes === 1 ? 'group' : 'groups'}.`;
  }
  const added = counts.nodes + counts.links + counts.entries;
  if (added > 0) return `Added ${added} ${added === 1 ? 'thing' : 'things'}.`;
  const edits = ops.filter((o) => o.op === 'updateNode' || o.op === 'updateLink' || o.op === 'updateEntry').length;
  if (edits > 0) return `Saved ${edits} ${edits === 1 ? 'edit' : 'edits'}.`;
  return 'Changes written.';
}
