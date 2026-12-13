// The read-only tools: search, get_node, neighbours, find_path, timeline, graph_query.
// Results are kept small on purpose: notes are trimmed, lists are capped, embeddings never appear.
import { z } from 'zod';
import type { Audience, GraphNode, GraphLink } from '../../../shared/types.ts';
import {
  addPrivateText, canSee, emptyPrivateText, hiddenIds, redactDetail, redactHits, redactPath, redactRows, redactSubgraph, redactTimeline,
} from '../../privacy.ts';
import type { PrivateText } from '../../privacy.ts';
import type { Storage } from '../../storage/types.ts';
import { StorageError } from '../../storage/types.ts';
import { oneLine, trim } from '../text.ts';
import { READ_JOBS, registerTool } from './registry.ts';

const ID_LIKE = /^n_[a-z0-9]+$/;

/** Everything these tools return goes to the AI provider, so every result is redacted for this audience. */
const WHO: Audience = 'ai';

/** The ids among `ids` that WHO may not read. */
async function hiddenAmong(storage: Storage, ids: string[]): Promise<Set<string>> {
  const unique = [...new Set(ids)];
  return hiddenIds(WHO, unique.length ? await storage.getNodes(unique) : []);
}

/** The text of every node hidden from WHO, so raw query results can be checked against it. */
export async function privateText(storage: Storage): Promise<PrivateText> {
  const out = emptyPrivateText();
  const all = await storage.listNodes({ limit: 5000 });
  for (const n of all) {
    if (canSee(WHO, n)) continue;
    const d = await storage.getNode(n.id);
    addPrivateText(out, n, d?.entries ?? [], d?.citations ?? []);
  }
  return out;
}

function lite(n: GraphNode) {
  return { id: n.id, title: n.title, kind: n.kind, status: n.status, ...(n.due ? { due: n.due } : {}), degree: n.degree };
}
function liteLink(l: GraphLink) {
  return { from: l.from, to: l.to, type: l.type, ...(l.note ? { note: trim(l.note, 120) } : {}) };
}

registerTool({
  name: 'search',
  description:
    'Keyword and meaning search over node titles, notes and log entries. Returns up to 10 nodes with a short snippet. ' +
    'Use it first, with a few different phrasings, to find nodes the text or question is about.',
  input: z.object({
    query: z.string().describe('Words to look for.'),
    kinds: z.array(z.string()).nullish().describe('Only nodes of these kinds.'),
    limit: z.number().int().min(1).max(10).nullish(),
  }),
  jobs: READ_JOBS,
  async execute(ctx, input) {
    const want = input.limit ?? 8;
    // A hit on hidden text is dropped (the match itself would tell), so ask for extra to keep the page full.
    const found = await ctx.storage.search(input.query, { limit: Math.min(100, want * 3), mode: 'hybrid', kinds: input.kinds ?? undefined });
    const hits = redactHits(WHO, found).slice(0, want);
    const results = hits.slice(0, 10).map((h) => ({
      ...lite(h.node),
      score: Math.round(h.score * 100) / 100,
      matched: h.matched,
      snippet: trim(h.snippet, 200),
      ...(h.entry ? { entryDate: h.entry.date } : {}),
    }));
    return { output: { results }, touched: results.map((r) => r.id), summary: `Searched "${trim(input.query, 60)}"` };
  },
});

registerTool({
  name: 'get_node',
  description: 'One node in full: notes, its links (with the node at the other end), recent log entries, and the source quotes it came from.',
  input: z.object({ id: z.string().describe('A node id such as n_ab12cd34.') }),
  jobs: READ_JOBS,
  async execute(ctx, input) {
    const raw = await ctx.storage.getNode(input.id);
    if (!raw) return { output: { error: `No node with id ${input.id}.` }, summary: `Looked for ${input.id} (not found)` };
    const d = redactDetail(WHO, raw, await hiddenAmong(ctx.storage, raw.links.map((l) => l.other.id)));
    const priv = !canSee(WHO, raw.node);
    const out = {
      id: d.node.id, title: d.node.title, kind: d.node.kind, status: d.node.status,
      ...(d.node.due ? { due: d.node.due } : {}),
      ...(priv ? { private: true, areaId: raw.node.areaId, note: 'This is private. You may link to it by id, and add log entries to it, but you cannot read it or change its title, kind or notes.' } : {}),
      notes: trim(d.node.notes, 1500),
      links: d.links.slice(0, 40).map((l) => ({
        type: l.type, direction: l.direction, other: { id: l.other.id, title: l.other.title, kind: l.other.kind, status: l.other.status },
        ...(l.note ? { note: trim(l.note, 120) } : {}),
      })),
      linksTotal: d.links.length,
      entries: d.entries.slice(0, 15).map((e) => ({ date: e.date, text: trim(e.text, 200), value: e.value, unit: e.unit })),
      entriesTotal: d.entries.length,
      sources: d.citations.slice(0, 5).map((c) => ({ sourceId: c.sourceId, source: c.sourceTitle, quote: trim(c.quote, 160) })),
    };
    return { output: out, touched: [d.node.id], summary: `Read "${raw.node.title}"` };
  },
});

registerTool({
  name: 'neighbours',
  description: 'Nodes within 1 to 3 links of a node, with the links among them. Use it to walk the graph outward from a node you found.',
  input: z.object({
    id: z.string(),
    depth: z.number().int().min(1).max(3).nullish().describe('Hops to walk. Default 1.'),
    limit: z.number().int().min(1).max(40).nullish(),
  }),
  jobs: READ_JOBS,
  async execute(ctx, input) {
    const limit = input.limit ?? 30;
    const sub = redactSubgraph(WHO, await ctx.storage.neighbours(input.id, input.depth ?? 1, { limit }));
    const nodes = sub.nodes.slice(0, 40).map(lite);
    const links = sub.links.slice(0, 80).map(liteLink);
    const start = sub.nodes.find((n) => n.id === input.id);
    return {
      output: { nodes, links, truncated: sub.nodes.length > nodes.length || sub.links.length > links.length },
      touched: nodes.map((n) => n.id),
      summary: `Looked around "${start?.title ?? input.id}"${(input.depth ?? 1) > 1 ? ` (${input.depth} hops)` : ''}`,
    };
  },
});

registerTool({
  name: 'find_path',
  description: 'The shortest chain of links between two nodes, or null when they are not connected. Area nodes are skipped by default.',
  input: z.object({ from: z.string(), to: z.string(), maxHops: z.number().int().min(1).max(6).nullish() }),
  jobs: READ_JOBS,
  async execute(ctx, input) {
    const found = await ctx.storage.findPath(input.from, input.to, { maxHops: input.maxHops ?? 4 });
    const p = found && redactPath(WHO, found);
    if (!p) return { output: { path: null }, summary: `Looked for a path (none found)` };
    const nodes = p.nodes.map(lite);
    return {
      output: { path: { nodes, links: p.links.map(liteLink) } },
      touched: nodes.map((n) => n.id),
      summary: `Followed a path: ${p.nodes.map((n) => n.title).join(' → ')}`.slice(0, 160),
    };
  },
});

registerTool({
  name: 'timeline',
  description: 'Dated log entries, newest first, optionally limited to a date range or one node.',
  input: z.object({
    from: z.string().nullish().describe('YYYY-MM-DD, inclusive.'),
    to: z.string().nullish().describe('YYYY-MM-DD, inclusive.'),
    nodeId: z.string().nullish(),
    limit: z.number().int().min(1).max(40).nullish(),
  }),
  jobs: READ_JOBS,
  async execute(ctx, input) {
    const rows = await ctx.storage.timeline({
      from: input.from ?? undefined, to: input.to ?? undefined, nodeId: input.nodeId ?? undefined, limit: input.limit ?? 25,
    });
    const hidden = await hiddenAmong(ctx.storage, rows.map((e) => e.nodeId));
    const entries = redactTimeline(rows, hidden).slice(0, 40).map((e) => ({
      nodeId: e.nodeId, node: e.nodeTitle, date: e.date, text: trim(e.text, 200), value: e.value, unit: e.unit,
    }));
    const range = input.from || input.to ? ` ${input.from ?? '…'} to ${input.to ?? '…'}` : '';
    return { output: { entries }, touched: [...new Set(entries.map((e) => e.nodeId))], summary: `Read the timeline${range}` };
  },
});

registerTool({
  name: 'graph_query',
  description: async (ctx) => {
    let schema = '';
    try { schema = await ctx.storage.describeSchema(); } catch { /* the tool still works without the description */ }
    return (
      'Runs one read-only Cypher query, for pattern questions the other tools cannot answer (counts, "every node with status rejected", etc.). ' +
      'The database refuses any write. If the query fails you get the error text back: correct it and try again. ' +
      'Return node ids (n.id) so they can be cited.\n\nGraph schema:\n' + trim(schema, 3000)
    );
  },
  input: z.object({ cypher: z.string().describe('A read-only Cypher query.') }),
  jobs: READ_JOBS,
  async execute(ctx, input) {
    try {
      const res = await ctx.storage.query(input.cypher, { timeoutMs: ctx.limits.queryTimeoutMs, maxRows: Math.min(ctx.limits.queryMaxRows, 100) });
      // Raw Cypher can reach any text in the database, so every value is checked against what is hidden.
      const safe = redactRows(res.rows.slice(0, 50), await privateText(ctx.storage));
      const rows = safe.map((r) => {
        const o: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(r)) o[k] = typeof v === 'string' ? trim(v, 200) : v;
        return o;
      });
      const ids = new Set<string>();
      for (const r of rows) for (const v of Object.values(r)) if (typeof v === 'string' && ID_LIKE.test(v)) ids.add(v);
      return {
        output: { columns: res.columns, rows, truncated: res.truncated || res.rows.length > rows.length },
        touched: [...ids].slice(0, 40),
        summary: `Ran a graph query (${rows.length} row${rows.length === 1 ? '' : 's'})`,
      };
    } catch (e) {
      const message = e instanceof StorageError || e instanceof Error ? e.message : String(e);
      return { output: { error: message }, summary: `Graph query failed: ${oneLine(message, 60)}` };
    }
  },
});
