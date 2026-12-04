// Organise: the nodes filed straight under one area (or group) are sorted into sub-groups. The AI
// only suggests the grouping; the result is an ordinary checklist, and accepting it is one undoable
// change that adds the groups and moves each ticked node from the area into its group.
import { generateText, tool } from 'ai';
import { z } from 'zod';
import type { GraphNode, NodeDetail, Op, Proposal, ProposalItem } from '../../shared/types.ts';
import { canSee, privateTitle } from '../privacy.ts';
import type { Storage } from '../storage/types.ts';
import { invalid, notFound } from './errors.ts';
import { CANCELLED, failMessage, launch, persist, tallyOf } from './ingest.ts';
import { ORGANISE_SYSTEM } from './prompts.ts';
import { newProposal, saveProposal } from './proposals.ts';
import { resolveModel } from './providers.ts';
import type { ResolvedModel } from './providers.ts';
import { newProposalId, oneLine, trim } from './text.ts';

/** Fewer direct members than this and there is nothing worth sorting. */
export const MIN_TO_ORGANISE = 6;

export const organiseSchema = z.object({
  groups: z.array(z.object({
    title: z.string().nullish().describe('Name of a new group, two or three words. Leave null when useNode is given.'),
    useNode: z.string().nullish().describe('Id of a listed node or existing group that should be the group itself, instead of a new one.'),
    notes: z.string().nullish().describe('One sentence on what the group holds.'),
    inside: z.string().nullish().describe('Only for a group inside another group: that group\'s title, or its useNode id.'),
    members: z.array(z.string()).describe('Ids of the listed nodes that go in this group.'),
  })).max(30),
});
type OrganiseInput = z.infer<typeof organiseSchema>;

interface Member { node: GraphNode; detail: NodeDetail; partOfIds: string[] }

/** The nodes linked PART_OF straight into the target, with the links that file them there. */
async function directMembers(storage: Storage, target: NodeDetail): Promise<{ members: Member[]; groups: GraphNode[] }> {
  const ids = new Map<string, string[]>();
  for (const l of target.links) {
    if (l.type !== 'PART_OF' || l.direction !== 'in' || l.other.kind === 'area') continue;
    const a = ids.get(l.other.id) ?? [];
    a.push(l.id);
    ids.set(l.other.id, a);
  }
  const members: Member[] = [];
  const groups: GraphNode[] = [];
  for (const [id, partOfIds] of ids) {
    const detail = await storage.getNode(id);
    if (!detail) continue;
    if (detail.node.kind === 'group') groups.push(detail.node);
    else members.push({ node: detail.node, detail, partOfIds });
  }
  return { members, groups };
}

function describe(m: Member, targetId: string): string {
  if (!canSee('ai', m.node)) return `- ${m.node.id}: ${privateTitle(m.node.kind)} (${m.node.kind})`;
  const near = m.detail.links
    .filter((l) => l.other.id !== targetId && l.other.kind !== 'area')
    .slice(0, 5)
    .map((l) => `${l.type.toLowerCase()} ${l.other.title}`);
  const notes = m.node.notes ? ` — ${oneLine(m.node.notes, 140)}` : '';
  return `- ${m.node.id}: ${m.node.title} (${m.node.kind})${notes}${near.length ? ` [${near.join('; ')}]` : ''}`;
}

export async function startOrganise(storage: Storage, targetId: string): Promise<{ proposalId: string }> {
  const target = await storage.getNode(targetId);
  if (!target) throw notFound('No such node.');
  const { members } = await directMembers(storage, target);
  if (members.length < MIN_TO_ORGANISE) {
    throw invalid(`Only ${members.length} nodes are filed straight under ${target.node.title}, so there is nothing to sort.`);
  }
  const resolved = resolveModel('ingest');
  const p = newProposal({
    id: newProposalId(), kind: 'organise', sourceTitle: `Sort ${target.node.title} into groups`, profile: resolved.profile.name,
    progress: { step: `Sorting ${members.length} nodes`, done: 0, total: 2 },
  });
  await saveProposal(storage, p);
  launch(storage, p.id, async () => {
    try {
      await runOrganise(storage, resolved, p, targetId);
    } catch (e) {
      if (e === CANCELLED) throw e;
      p.status = 'failed';
      p.error = failMessage(e, resolved);
      p.progress = null;
      await persist(storage, p).catch(() => {});
    }
  });
  return { proposalId: p.id };
}

async function runOrganise(storage: Storage, resolved: ResolvedModel, p: Proposal, targetId: string): Promise<void> {
  const target = await storage.getNode(targetId);
  if (!target) throw notFound('The node being organised is gone.');
  const { members, groups } = await directMembers(storage, target);
  const name = canSee('ai', target.node) ? target.node.title : privateTitle(target.node.kind);
  const message = [
    `Sort the nodes filed straight under the ${target.node.kind} "${name}" into groups. Call organise once.`,
    '',
    groups.length ? `Groups already inside it (reuse one with useNode):\n${groups.map((g) => `- ${g.id}: ${canSee('ai', g) ? g.title : privateTitle('group')}`).join('\n')}\n` : '',
    `The ${members.length} nodes (id: title (kind) — notes [some links]):`,
    ...members.map((m) => describe(m, targetId)),
  ].join('\n');

  const tally = tallyOf(p);
  const res = await generateText({
    model: resolved.model,
    providerOptions: resolved.providerOptions as never,
    system: ORGANISE_SYSTEM,
    messages: [{ role: 'user', content: message }],
    tools: { organise: tool({ description: 'Hand the person the grouping as a checklist.', inputSchema: organiseSchema }) },
    toolChoice: { type: 'tool', toolName: 'organise' },
    maxOutputTokens: resolved.limits.maxOutputTokens,
  });
  tally.inputTokens += res.usage.inputTokens ?? 0;
  tally.outputTokens += res.usage.outputTokens ?? 0;
  tally.steps += res.steps.length;
  const call = res.toolCalls.find((c) => c.toolName === 'organise');
  if (!call) throw invalid('The AI did not return a grouping. Try again, or choose a model that is better at calling tools.');
  const parsed = organiseSchema.safeParse(call.input);
  if (!parsed.success) throw invalid('The AI returned a grouping in the wrong shape. Try again.');

  p.items = organiseItems(target.node, members, groups, parsed.data);
  if (!p.items.length) throw invalid('The AI found no useful groups for these nodes.');
  p.status = 'ready';
  p.progress = null;
  p.error = null;
  p.usage = tally;
  await persist(storage, p);
}

/** Turns the model's grouping into checklist items. Anything it got wrong is dropped, never guessed at. */
export function organiseItems(target: GraphNode, members: Member[], existing: GraphNode[], input: OrganiseInput): ProposalItem[] {
  const byId = new Map(members.map((m) => [m.node.id, m]));
  const existingById = new Map(existing.map((g) => [g.id, g]));
  let counter = 0;
  const nextId = () => `i${++counter}`;
  const shown = (n: GraphNode) => n.title;

  // 1. Decide what each group is: an existing node, or a new one.
  interface Plan { key: string; ref: string; title: string; isNew: boolean; notes: string; inside: string | null; members: string[] }
  const plans: Plan[] = [];
  const usedAsGroup = new Set<string>();
  for (const [i, g] of input.groups.entries()) {
    const use = g.useNode?.trim();
    if (use && (byId.has(use) || existingById.has(use))) {
      if (usedAsGroup.has(use)) continue;
      usedAsGroup.add(use);
      const node = byId.get(use)?.node ?? existingById.get(use)!;
      plans.push({ key: use, ref: use, title: shown(node), isNew: false, notes: '', inside: g.inside?.trim() || null, members: g.members });
      continue;
    }
    const title = trim(g.title?.trim() ?? '', 80);
    if (!title) continue;
    if (plans.some((x) => x.isNew && x.title.toLowerCase() === title.toLowerCase())) continue;
    plans.push({ key: title.toLowerCase(), ref: `tmp:group${i + 1}`, title, isNew: true, notes: trim(g.notes?.trim() ?? '', 600), inside: g.inside?.trim() || null, members: g.members });
  }

  // 2. Members: each node once, never a node that is itself a group here.
  const taken = new Set<string>();
  const kept = new Map<Plan, Member[]>();
  for (const plan of plans) {
    const list: Member[] = [];
    for (const raw of plan.members) {
      const id = raw.trim();
      const m = byId.get(id);
      if (!m || taken.has(id) || usedAsGroup.has(id)) continue;
      taken.add(id);
      list.push(m);
    }
    kept.set(plan, list);
  }

  // 3. Nesting, one level deep: a group may sit inside another group that is not itself inside one.
  const find = (s: string) => plans.find((x) => x.ref === s || x.key === s.toLowerCase());
  const parentOf = new Map<Plan, Plan>();
  for (const plan of plans) {
    if (!plan.inside) continue;
    const parent = find(plan.inside);
    if (!parent || parent === plan || parent.inside) continue;
    parentOf.set(plan, parent);
  }
  // A group with nothing in it, and no group inside it, is left out.
  const live = plans.filter((x) => (kept.get(x)?.length ?? 0) > 0 || [...parentOf.values()].includes(x));
  const isLive = new Set(live);

  const items: ProposalItem[] = [];
  for (const plan of live) {
    const list = kept.get(plan) ?? [];
    const parent = parentOf.get(plan);
    const home = parent && isLive.has(parent) ? parent : null;
    if (plan.isNew) {
      const op: Op = { op: 'createNode', tempId: plan.ref, title: plan.title, kind: 'group', notes: plan.notes };
      items.push({ id: nextId(), group: 'node', op, quote: null, reason: plan.notes || null, label: `New group: ${plan.title} (${list.length} ${list.length === 1 ? 'node' : 'nodes'})`, selected: true });
      const to = home ? home.ref : target.id;
      items.push({
        id: nextId(), group: 'link', op: { op: 'createLink', from: plan.ref, to, type: 'PART_OF' }, quote: null, reason: null,
        label: `${plan.title} —PART_OF→ ${home ? home.title : shown(target)}`, selected: true,
      });
    } else if (home) {
      // An existing node used as a group moves too, when it sits inside another group.
      const self = byId.get(plan.ref);
      items.push({
        id: nextId(), group: 'link', op: { op: 'createLink', from: plan.ref, to: home.ref, type: 'PART_OF' }, quote: null, reason: null,
        label: `Move ${plan.title} into ${home.title}`, selected: true, ...(self ? { replacesLinkIds: self.partOfIds } : {}),
      });
    }
    for (const m of list) {
      if (m.detail.links.some((l) => l.direction === 'out' && l.type === 'PART_OF' && l.other.id === plan.ref)) continue;
      items.push({
        id: nextId(), group: 'link', op: { op: 'createLink', from: m.node.id, to: plan.ref, type: 'PART_OF' }, quote: null, reason: null,
        label: `Move ${shown(m.node)} into ${plan.title}`, selected: true, replacesLinkIds: m.partOfIds,
      });
    }
  }
  return items;
}
