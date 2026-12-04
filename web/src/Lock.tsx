// A small padlock beside the name of a node that is hidden from the AI. Not used on the map.
import type { GraphNode, Op } from '../../shared/types.ts';
import { graph } from './store.ts';

export const isHiddenFromAi = (n: Pick<GraphNode, 'hiddenEffective'> | null | undefined): boolean => !!n?.hiddenEffective?.includes('ai');

export function Lock({ what = 'Hidden from the AI' }: { what?: string }) {
  return (
    <span className="lock" role="img" aria-label={what} title={what} data-testid="lock">
      <svg viewBox="0 0 16 16" width="1em" height="1em" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3.25" y="7" width="9.5" height="6.5" rx="1.6" />
        <path d="M5.25 7V5.3a2.75 2.75 0 0 1 5.5 0V7" />
      </svg>
    </span>
  );
}

/** Whether a proposed step touches a node (already loaded on the page) that is hidden from the AI. */
export function opTouchesHidden(op: Op): boolean {
  const ids: string[] = [];
  if (op.op === 'updateNode' || op.op === 'deleteNode') ids.push(op.id);
  else if (op.op === 'createLink') ids.push(op.from, op.to);
  else if (op.op === 'addEntry' || op.op === 'addCitation') ids.push(op.nodeId);
  return ids.some((id) => isHiddenFromAi(graph.nodes.get(id)));
}
