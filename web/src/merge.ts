// Helpers for merging a node into another from any card or panel.
import type { GraphNode, Op } from '../../shared/types.ts';

/** Picks the explicit title when available, falling back to the loaded map graph. */
export function resolveMergeTitle(
  nodeId: string,
  title: string | undefined,
  nodes: ReadonlyMap<string, Pick<GraphNode, 'title'>>,
): string | null {
  return title ?? nodes.get(nodeId)?.title ?? null;
}

/** Builds the change summary, operation and toast wording for merging one node into another. */
export function buildMergeChange(
  fromId: string,
  fromTitle: string,
  keep: Pick<GraphNode, 'id' | 'title'>,
): { summary: string; ops: Op[]; toast: string } {
  const summary = `Merged "${fromTitle}" into "${keep.title}"`;
  return {
    summary,
    ops: [{ op: 'mergeNodes', keepId: keep.id, removeId: fromId }],
    toast: `${summary}.`,
  };
}

/** Computes the Simple-mode card/selection patch after a merge; returns null in Full mode. */
export function postMergePatch(
  uiMode: 'simple' | 'full',
  removedId: string,
  keptId: string,
  selectedId: string | null,
): { nodeCardId: string; selectedId?: null } | null {
  if (uiMode !== 'simple') return null;
  return selectedId === removedId ? { nodeCardId: keptId, selectedId: null } : { nodeCardId: keptId };
}
