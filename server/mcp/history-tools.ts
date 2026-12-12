// Two read tools for MCP clients only: recent_changes (what is new in the graph) and get_source_excerpt (the
// passage a node came from, so it can be quoted).
//
// Both hand out free text that is not tied to one node, so both fail closed: a change summary is shown only
// when every node the change touched is one the AI may read, and the text around a quote only when nothing
// private is connected to that source. A node that no longer exists counts as private, since there is no
// telling whether it was.
import { z } from 'zod';
import type { Audience, Change, GraphNode } from '../../shared/types.ts';
import { findQuote, isDate, trim } from '../ai/text.ts';
import { privateText } from '../ai/tools/read.ts';
import type { ToolDef } from '../ai/tools/index.ts';
import { audienceOpen, canSee, mentionsPrivate, privateTitle } from '../privacy.ts';
import type { PrivateText } from '../privacy.ts';
import type { Storage } from '../storage/types.ts';
import { localDate } from '../storage/util.ts';

const WHO: Audience = 'ai';

/** How far back the history is read, both for `since` and for the changes made from a source. */
const HISTORY = 1000;
const NODES_PER_CHANGE = 8;
const QUOTE_MAX = 2000;
const PASSAGES_MAX = 8;

const WITHHELD = 'Not shown: it involves something private, or something since removed.';

/** The nodes among `ids` that still exist, by id. */
async function existing(storage: Storage, ids: string[]): Promise<Map<string, GraphNode>> {
  const unique = [...new Set(ids)];
  return new Map((unique.length ? await storage.getNodes(unique) : []).map((n) => [n.id, n]));
}

/** True when every id is a node that still exists and that the AI may read. */
function allReadable(ids: string[], nodes: Map<string, GraphNode>): boolean {
  if (audienceOpen(WHO)) return true;
  return ids.every((id) => {
    const n = nodes.get(id);
    return !!n && canSee(WHO, n);
  });
}

// ---------------------------------------------------------------- recent_changes

const changedOn = (c: Change, since: string) => localDate(c.createdAt) >= since || (!!c.undoneAt && localDate(c.undoneAt) >= since);

const recentInput = z.object({
  since: z.string().refine(isDate, 'Use a date like 2026-05-31.').nullish().describe('YYYY-MM-DD, inclusive. Changes made or undone from that day on.'),
  limit: z.number().int().min(1).max(30).nullish().describe('Default 15.'),
});

export const recentChangesDef: ToolDef<typeof recentInput> = {
  name: 'recent_changes',
  description:
    'What changed in the graph lately, newest first: when, who made each change (the person, or the AI with their approval), ' +
    'a one-line summary, how much was added, and the nodes involved. Undone changes are marked. ' +
    'Pass `since` to ask what is new since a date.',
  input: recentInput,
  jobs: [],
  async execute(ctx, input) {
    const limit = input.limit ?? 15;
    const since = input.since ?? null;
    // One more than asked for, to know whether there is more.
    const read = await ctx.storage.listChanges({ limit: since ? HISTORY : limit + 1 });
    const found = since ? read.filter((c) => changedOn(c, since)) : read;
    const shown = found.slice(0, limit);

    const touched = (await ctx.storage.changeNodes?.(shown.map((c) => c.id))) ?? null;
    const nodes = await existing(ctx.storage, shown.flatMap((c) => touched?.get(c.id) ?? []));
    const hidden: PrivateText = await privateText(ctx.storage);

    const changes = shown.map((c) => {
      const ids = touched?.get(c.id);
      const open = audienceOpen(WHO) || (!!ids && allReadable(ids, nodes) && !mentionsPrivate(c.summary, hidden));
      const there = (ids ?? []).flatMap((id) => nodes.get(id) ?? []);
      return {
        id: c.id,
        at: c.createdAt,
        by: c.actor === 'user' ? 'person' : c.actor,
        ...(open ? { summary: trim(c.summary, 200) } : { summary: null, summaryNote: WITHHELD }),
        added: c.counts,
        ...(c.undone ? { undone: true, undoneAt: c.undoneAt } : {}),
        ...(c.sourceId ? { sourceId: c.sourceId } : {}),
        nodes: there.slice(0, NODES_PER_CHANGE).map((n) => ({ id: n.id, title: canSee(WHO, n) ? n.title : privateTitle(n.kind), kind: n.kind })),
        nodesTotal: there.length,
      };
    });
    return {
      output: { changes, more: found.length > shown.length },
      touched: [...new Set(changes.flatMap((c) => c.nodes.map((n) => n.id)))],
      summary: `Read the recent changes${since ? ` since ${since}` : ''}`,
    };
  },
};

// ---------------------------------------------------------------- get_source_excerpt

/** May the text around a quote be shown? Only when nothing private is connected to the source. */
async function surroundingsOpen(storage: Storage, sourceId: string, text: string, quotes: { nodeId: string }[] | null): Promise<boolean> {
  if (audienceOpen(WHO)) return true;
  if (!quotes || !storage.changeNodes) return false;
  const made = (await storage.listChanges({ limit: HISTORY })).filter((c) => c.sourceId === sourceId);
  const touched = await storage.changeNodes(made.map((c) => c.id));
  const ids = [...quotes.map((q) => q.nodeId), ...[...touched.values()].flat()];
  return allReadable(ids, await existing(storage, ids)) && !mentionsPrivate(text, await privateText(storage));
}

/** `n` characters either side of the passage, cut at a space so no word is split. */
function around(text: string, passage: string, n: number): { before: string; after: string } {
  const at = text.indexOf(passage);
  let before = text.slice(Math.max(0, at - n), at);
  if (at > n) before = '…' + before.slice(before.search(/\s/) + 1);
  const end = at + passage.length;
  let after = text.slice(end, end + n);
  if (end + n < text.length) after = after.slice(0, Math.max(0, after.search(/\s\S*$/))) + '…';
  return { before, after };
}

const excerptInput = z.object({
  nodeId: z.string().describe('A node id such as n_ab12cd34.'),
  sourceId: z.string().nullish().describe('Only this source (s_...), as listed by get_node or recent_changes. Includes quotes behind the node\'s log entries.'),
  context: z.number().int().min(0).max(600).nullish().describe('Characters of surrounding text on each side. Default 200.'),
});

export const sourceExcerptDef: ToolDef<typeof excerptInput> = {
  name: 'get_source_excerpt',
  description:
    'The passages a node came from, word for word, with where each one is from (what the person pasted, uploaded or said). ' +
    'Use it to quote them accurately. Adds some of the text around each passage when nothing private is connected to that source.',
  input: excerptInput,
  jobs: [],
  async execute(ctx, input) {
    const d = await ctx.storage.getNode(input.nodeId);
    if (!d) return { output: { error: `No node with id ${input.nodeId}.` }, summary: `Looked for ${input.nodeId} (not found)` };
    if (!canSee(WHO, d.node)) {
      return { output: { private: true, passages: [], note: 'This node is private, so its sources cannot be read.' }, touched: [d.node.id], summary: 'Asked for a private source' };
    }
    const width = input.context ?? 200;
    const sourceIds = input.sourceId ? [input.sourceId] : [...new Set(d.citations.map((c) => c.sourceId))];
    const passages: Record<string, unknown>[] = [];
    let more = false;

    for (const sourceId of sourceIds) {
      const all = (await ctx.storage.sourceQuotes?.(sourceId)) ?? null;
      const mine = all ? all.filter((q) => q.nodeId === d.node.id) : d.citations.filter((c) => c.sourceId === sourceId);
      // Nothing of this node's in that source: say nothing about it, not even its title.
      if (!mine.length) continue;
      const source = await ctx.storage.getSource(sourceId);
      if (!source) continue;
      const open = width > 0 && (await surroundingsOpen(ctx.storage, sourceId, `${source.title}\n${source.text}`, all));
      for (const quote of new Set(mine.map((q) => q.quote).filter((q) => q.trim()))) {
        if (passages.length >= PASSAGES_MAX) { more = true; break; }
        const exact = findQuote(source.text, quote);
        passages.push({
          sourceId, source: source.title, kind: source.kind, addedOn: localDate(source.createdAt),
          quote: trim(exact ?? quote, QUOTE_MAX),
          ...(open && exact ? around(source.text, exact, width) : {}),
          ...(width > 0 && !open ? { surroundingText: 'Not shown: something private, or since removed, is connected to this source.' } : {}),
        });
      }
    }
    return {
      output: { nodeId: d.node.id, title: d.node.title, passages, ...(more ? { more: true } : {}) },
      touched: [d.node.id],
      summary: `Quoted the sources of "${d.node.title}"`,
    };
  },
};
