// An MCP server (Model Context Protocol, "Streamable HTTP", stateless) so other AI tools, such as Claude
// Code or Claude Desktop, can read the graph and hand it proposals.
//
// Rules that match the rest of Sidera:
//   - Every call needs an API token (Authorization: Bearer sdt_...), made on the page under More > Security.
//   - What an MCP client reads goes to an AI, so the same private marks apply as for Claude in talk and ask
//     (and the "Claude sees everything" switch lifts them the same way).
//   - Nothing is ever written. propose_changes puts a checklist in the Inbox, for the person to accept.
import { Hono } from 'hono';
import type { Context } from 'hono';
import { z } from 'zod';
import type { GraphNode, Proposal, TokenView } from '../../shared/types.ts';
import { listToolDefs } from '../ai/tools/index.ts';
import type { ToolContext, ToolDef } from '../ai/tools/index.ts';
import { buildItems, newProposal, saveProposal } from '../ai/proposals.ts';
import { scrub } from '../ai/errors.ts';
import { newProposalId, oneLine, today } from '../ai/text.ts';
import { bearer, checkToken } from '../auth/auth.ts';
import { getSettings } from '../config.ts';
import type { AppContext } from '../context.ts';
import { canSee, privateTitle } from '../privacy.ts';
import { recentChangesDef, sourceExcerptDef } from './history-tools.ts';

export const SERVER_INFO = { name: 'sidera', version: '1.0.0' };
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const INSTRUCTIONS =
  "Sidera is the person's private life graph: nodes (people, projects, goals, events, notes...) joined by typed links, with dated log entries. " +
  'Start with graph_overview, then search and get_node. recent_changes shows what is new, and get_source_excerpt quotes where a node came from. Write nothing yourself: propose_changes puts a checklist in their Inbox and they decide. ' +
  'Some nodes are private and appear only as "Private <kind>"; never try to work around that.';

/**
 * The tools an MCP client sees from the AI's own registry: the read tools and propose_changes. The overview
 * (below), recent_changes and get_source_excerpt (history-tools.ts) are for MCP clients only.
 */
const EXPOSED = ['search', 'get_node', 'neighbours', 'find_path', 'timeline', 'graph_query', 'propose_changes'];

interface McpTool {
  name: string;
  description: string;
  inputSchema: unknown;
  readOnly: boolean;
}

const jsonSchema = (s: z.ZodType) => {
  const { $schema: _drop, ...rest } = z.toJSONSchema(s) as Record<string, unknown>;
  return rest;
};

const overviewDef: ToolDef = {
  name: 'graph_overview',
  description: 'The shape of the graph: its areas and groups, the kinds of node and link types in use, and totals. Call this first.',
  input: z.object({}),
  jobs: [],
  async execute(ctx) {
    const m = await ctx.storage.meta();
    const title = (n: GraphNode) => (canSee('ai', n) ? n.title : privateTitle(n.kind));
    return {
      output: {
        areas: m.areas.map((a) => ({ id: a.id, title: title(a), nodes: a.degree })),
        groups: (m.groups ?? []).map((g) => ({ id: g.id, title: title(g), area: m.areas.find((a) => a.id === g.areaId)?.title ?? null, nodes: g.degree })),
        kinds: m.kinds, linkTypes: m.linkTypes, stats: m.stats,
      },
      summary: 'Looked at the graph overview',
    };
  },
};

function defs(): Map<string, ToolDef> {
  const out = new Map<string, ToolDef>([overviewDef, recentChangesDef, sourceExcerptDef].map((d) => [d.name, d as ToolDef]));
  for (const d of listToolDefs()) if (EXPOSED.includes(d.name)) out.set(d.name, d);
  return out;
}

async function describeTools(ctx: ToolContext, scope: TokenView['scope']): Promise<McpTool[]> {
  const out: McpTool[] = [];
  for (const d of defs().values()) {
    const write = d.name === 'propose_changes';
    if (write && scope !== 'write') continue; // a read token does not even see it
    const description = typeof d.description === 'function' ? await d.description(ctx) : d.description;
    out.push({
      name: d.name,
      description: write ? `${description} In this client nothing is written: the checklist waits in the person's Inbox in Sidera.` : description,
      inputSchema: jsonSchema(d.input),
      readOnly: !write,
    });
  }
  return out;
}

function toolContext(ctx: AppContext, token: TokenView): ToolContext {
  const tc: ToolContext = { storage: ctx.storage, today: today(), limits: getSettings().ai.limits, visited: [] };
  tc.propose = async (input) => {
    const built = await buildItems(ctx.storage, [input], { sourceId: null, sourceText: null });
    if (!built.items.length) return { recorded: false, note: 'Nothing new to propose: everything is already in the graph or could not be placed.', dropped: built.notes };
    const p: Proposal = newProposal({
      id: newProposalId(), kind: 'external', sourceTitle: oneLine(`From ${token.name}`, 80), profile: `mcp: ${token.name}`,
      status: 'ready', items: built.items,
    });
    await saveProposal(ctx.storage, p);
    return {
      recorded: true, proposalId: p.id, items: built.items.length, dropped: built.notes,
      note: "The checklist is in the person's Inbox. Nothing has been written; they will accept or discard it.",
    };
  };
  return tc;
}

// ---------------------------------------------------------------- JSON-RPC

type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
type RpcOut = { jsonrpc: '2.0'; id: string | number | null; result?: unknown; error?: { code: number; message: string } };

const fail = (id: Rpc['id'], code: number, message: string): RpcOut => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

async function handle(ctx: AppContext, token: TokenView, msg: Rpc): Promise<RpcOut | null> {
  const id = msg.id;
  const isNotification = id === undefined;
  if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return isNotification ? null : fail(id, -32600, 'Not a JSON-RPC 2.0 request.');
  if (isNotification) return null; // notifications/initialized, notifications/cancelled: nothing to do
  const ok = (result: unknown): RpcOut => ({ jsonrpc: '2.0', id: id ?? null, result });

  switch (msg.method) {
    case 'initialize': {
      const asked = typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : '';
      return ok({
        protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      });
    }
    case 'ping':
      return ok({});
    case 'tools/list': {
      const tools = await describeTools(toolContext(ctx, token), token.scope);
      return ok({
        tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: t.readOnly, destructiveHint: false, openWorldHint: false } })),
      });
    }
    case 'tools/call': {
      const name = typeof msg.params?.name === 'string' ? msg.params.name : '';
      const def = defs().get(name);
      if (!def || (name === 'propose_changes' && token.scope !== 'write')) return fail(id, -32602, `Unknown tool "${name}".`);
      const parsed = def.input.safeParse(msg.params?.arguments ?? {});
      if (!parsed.success) return ok({ isError: true, content: [{ type: 'text', text: `Invalid arguments: ${scrub(parsed.error.message).slice(0, 600)}` }] });
      try {
        const res = await def.execute(toolContext(ctx, token), parsed.data as never);
        return ok({ content: [{ type: 'text', text: JSON.stringify(res.output) }] });
      } catch (e) {
        return ok({ isError: true, content: [{ type: 'text', text: scrub((e as Error)?.message ?? String(e)).slice(0, 600) }] });
      }
    }
    default:
      return fail(id, -32601, `Method not found: ${msg.method}`);
  }
}

export function mcpRoutes(ctx: AppContext): Hono {
  const app = new Hono();

  const refuse = (c: Context, status: 401 | 405 | 400, message: string) =>
    c.json({ jsonrpc: '2.0', id: null, error: { code: status === 401 ? -32001 : -32600, message } }, status, status === 401 ? { 'www-authenticate': 'Bearer realm="sidera"' } : status === 405 ? { allow: 'POST' } : {});

  app.post('/mcp', async (c) => {
    const token = checkToken(bearer(c.req.header('authorization')));
    if (!token) return refuse(c, 401, 'Send an API token: Authorization: Bearer sdt_... (make one in Sidera under More > Security).');
    let payload: unknown;
    try { payload = await c.req.json(); } catch { return c.json(fail(null, -32700, 'Parse error: send JSON.'), 400); }
    if (Array.isArray(payload)) {
      if (!payload.length || payload.length > 20) return c.json(fail(null, -32600, 'A batch holds 1 to 20 requests.'), 400);
      const outs = (await Promise.all(payload.map((m) => handle(ctx, token, m as Rpc)))).filter((o): o is RpcOut => o !== null);
      return outs.length ? c.json(outs) : c.body(null, 202);
    }
    if (!payload || typeof payload !== 'object') return c.json(fail(null, -32600, 'Not a JSON-RPC request.'), 400);
    const out = await handle(ctx, token, payload as Rpc);
    return out ? c.json(out) : c.body(null, 202);
  });

  // No server-sent stream and no sessions: a client that probes with GET or DELETE is told so.
  app.get('/mcp', (c) => refuse(c, 405, 'Sidera answers MCP over POST only.'));
  app.delete('/mcp', (c) => refuse(c, 405, 'Sidera keeps no MCP sessions.'));

  return app;
}

/** For tests and the command-line bridge: the names a client of this scope sees. */
export async function toolNames(ctx: AppContext, scope: TokenView['scope']): Promise<string[]> {
  const tools = await describeTools(toolContext(ctx, { id: 'k_test', name: 'test', scope, createdAt: '', lastUsedAt: null }), scope);
  return tools.map((t) => t.name);
}
