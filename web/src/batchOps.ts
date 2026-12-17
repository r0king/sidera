// Pure planners for batch actions in the Nodes list. No React or browser APIs, so unit tests can run them too.
import type { Audience, GraphNode, NodeDetail, Op, Status } from '../../shared/types.ts';

export interface BatchPlan {
  ops: Op[];
  summary: string;
  toast: string;
  skippedAreas: number;
  noopReason?: string;
}

const STATUS_WORDS: Record<Status, { verb: string; adj: string }> = {
  done: { verb: 'Marked', adj: 'done' },
  rejected: { verb: 'Dropped', adj: 'dropped' },
  active: { verb: 'Marked', adj: 'active' },
  paused: { verb: 'Paused', adj: 'paused' },
};

function pluralNodes(n: number): string {
  return `${n} ${n === 1 ? 'node' : 'nodes'}`;
}

function areaSkipNote(skippedAreas: number): string {
  return skippedAreas > 0 ? ` (${skippedAreas} ${skippedAreas === 1 ? 'area' : 'areas'} skipped)` : '';
}

export function batchStatusPlan(nodes: GraphNode[], status: Status | null): BatchPlan {
  const eligible = nodes.filter((n) => n.kind !== 'area');
  const skippedAreas = nodes.length - eligible.length;
  if (eligible.length === 0) {
    return { ops: [], summary: '', toast: '', skippedAreas, noopReason: 'Areas do not have a task status.' };
  }
  const todo = eligible.filter((n) => n.status !== status);
  if (todo.length === 0) {
    const label = status ? STATUS_WORDS[status].adj : 'without a status';
    return {
      ops: [],
      summary: '',
      toast: '',
      skippedAreas,
      noopReason: `All selected nodes are already ${label}.`,
    };
  }
  const ops: Op[] = todo.map((n) => ({ op: 'updateNode', id: n.id, patch: { status } }));
  const target = todo.length === 1 ? `"${todo[0].title}"` : pluralNodes(todo.length);
  let summary: string;
  if (status === 'rejected') summary = `Dropped ${target}`;
  else if (status === 'paused') summary = `Paused ${target}`;
  else if (status === null) summary = `Cleared status of ${target}`;
  else summary = `${STATUS_WORDS[status].verb} ${target} ${STATUS_WORDS[status].adj}`;
  return { ops, summary, toast: `${summary}${areaSkipNote(skippedAreas)}.`, skippedAreas };
}

export function batchPrivacyPlan(nodes: GraphNode[], hideFromAi: boolean): BatchPlan {
  const hasOwn = (n: GraphNode) => (n.hiddenFrom ?? []).includes('ai');
  const todo = nodes.filter((n) => (hideFromAi ? !hasOwn(n) : hasOwn(n)));
  if (todo.length === 0) {
    if (!hideFromAi && nodes.some((n) => (n.hiddenEffective ?? []).includes('ai'))) {
      return {
        ops: [],
        summary: '',
        toast: '',
        skippedAreas: 0,
        noopReason: 'Selected nodes are hidden because their area is hidden from the AI.',
      };
    }
    return {
      ops: [],
      summary: '',
      toast: '',
      skippedAreas: 0,
      noopReason: hideFromAi ? 'All selected nodes are already hidden from the AI.' : 'All selected nodes are already visible to the AI.',
    };
  }
  const ops: Op[] = todo.map((n) => {
    const cur = n.hiddenFrom ?? [];
    const next: Audience[] = hideFromAi ? ([...cur, 'ai'] as Audience[]).sort() : cur.filter((a) => a !== 'ai');
    return { op: 'updateNode', id: n.id, patch: { hiddenFrom: next } };
  });
  const target = todo.length === 1 ? `"${todo[0].title}"` : pluralNodes(todo.length);
  const summary = hideFromAi ? `Hid ${target} from the AI` : `Let the AI see ${target} again`;
  return { ops, summary, toast: `${summary}.`, skippedAreas: 0 };
}

export function batchAreaPlan(
  details: NodeDetail[],
  areaIds: Set<string>,
  targetArea: { id: string; title: string } | null,
): BatchPlan {
  const eligible = details.filter((d) => d.node.kind !== 'area');
  const skippedAreas = details.length - eligible.length;
  if (eligible.length === 0) {
    return { ops: [], summary: '', toast: '', skippedAreas, noopReason: 'Areas cannot be moved into another area.' };
  }
  const ops: Op[] = [];
  let moved = 0;
  let firstTitle = '';
  for (const d of eligible) {
    const areaLinks = d.links.filter((l) => l.direction === 'out' && l.type === 'PART_OF' && areaIds.has(l.other.id));
    if (targetArea) {
      const hasTarget = areaLinks.some((l) => l.other.id === targetArea.id);
      const stale = areaLinks.filter((l) => l.other.id !== targetArea.id);
      if (hasTarget && stale.length === 0) continue;
      for (const l of stale) ops.push({ op: 'deleteLink', id: l.id });
      if (!hasTarget) ops.push({ op: 'createLink', from: d.node.id, to: targetArea.id, type: 'PART_OF' });
      if (moved === 0) firstTitle = d.node.title;
      moved++;
    } else {
      if (areaLinks.length === 0) continue;
      for (const l of areaLinks) ops.push({ op: 'deleteLink', id: l.id });
      if (moved === 0) firstTitle = d.node.title;
      moved++;
    }
  }
  if (moved === 0) {
    return {
      ops: [],
      summary: '',
      toast: '',
      skippedAreas,
      noopReason: targetArea ? `All selected nodes are already in ${targetArea.title}.` : 'None of the selected nodes are linked directly to an area.',
    };
  }
  const target = moved === 1 ? `"${firstTitle}"` : pluralNodes(moved);
  const summary = targetArea ? `Moved ${target} to ${targetArea.title}` : `Removed ${target} from ${moved === 1 ? 'its area' : 'their areas'}`;
  return { ops, summary, toast: `${summary}${areaSkipNote(skippedAreas)}.`, skippedAreas };
}
