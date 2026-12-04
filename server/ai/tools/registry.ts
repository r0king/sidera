// The tool registry. A tool is one object: name, description, zod input, an execute function, and the
// jobs it is offered to. Add a tool by calling registerTool once; nothing else changes.
import { tool } from 'ai';
import type { ToolSet } from 'ai';
import type { z } from 'zod';
import type { AiSettings } from '../../../shared/types.ts';
import type { Storage } from '../../storage/types.ts';
import { scrub } from '../errors.ts';
import type { ProposeInput } from './propose-schema.ts';

export type ToolJob = 'ingest' | 'capture' | 'ask' | 'talk';

export interface ToolEvent { name: string; summary: string; nodeIds: string[] }

/** What every tool call sees. One per run. */
export interface ToolContext {
  storage: Storage;
  /** YYYY-MM-DD, given to the model so relative dates can be resolved. */
  today: string;
  limits: AiSettings['limits'];
  /** Node ids touched so far, in first-touched order, no repeats. Feeds "show path" in ask. */
  visited: string[];
  /** Called after every tool call. */
  onTool?: (event: ToolEvent) => void;
  /** Set by the job that offers propose_changes. Returns what the model is told. */
  propose?: (input: ProposeInput) => Promise<unknown>;
  /** Set by talk. Saves one standing note to the person's chat memory. */
  remember?: (text: string) => Promise<{ saved: boolean; note: string; text?: string }>;
  /** Set by ingest. Records the questions; the run stops after the call. */
  askUser?: (questions: string[]) => unknown;
}

export interface ToolResult {
  output: unknown;
  /** Node ids this call read or returned. */
  touched?: string[];
  /** Short human summary for the ask page, e.g. `Searched "CEO"`. */
  summary: string;
}

export interface ToolDef<S extends z.ZodType = z.ZodType> {
  name: string;
  description: string | ((ctx: ToolContext) => string | Promise<string>);
  input: S;
  jobs: ToolJob[];
  execute: (ctx: ToolContext, input: z.infer<S>) => Promise<ToolResult>;
}

const registry = new Map<string, ToolDef>();

export function registerTool<S extends z.ZodType>(def: ToolDef<S>): void {
  registry.set(def.name, def as unknown as ToolDef);
}

export function listToolDefs(job?: ToolJob): ToolDef[] {
  return [...registry.values()].filter((d) => !job || d.jobs.includes(job));
}

export const READ_JOBS: ToolJob[] = ['ingest', 'capture', 'ask', 'talk'];

function note(ctx: ToolContext, ids: string[] | undefined) {
  for (const id of ids ?? []) if (!ctx.visited.includes(id)) ctx.visited.push(id);
}

/** Builds the AI SDK tool set for one job. A failing tool returns its error text so the model can recover. */
export async function buildTools(job: ToolJob, ctx: ToolContext, keep?: (name: string) => boolean): Promise<ToolSet> {
  const out: ToolSet = {};
  // Calls the model makes together run one after another, so the page sees them in the order they were made.
  let queue: Promise<unknown> = Promise.resolve();
  const runOne = async (def: ToolDef, input: unknown): Promise<unknown> => {
    try {
      const res = await def.execute(ctx, input as never);
      note(ctx, res.touched);
      ctx.onTool?.({ name: def.name, summary: res.summary, nodeIds: [...new Set(res.touched ?? [])] });
      return res.output;
    } catch (e) {
      const message = scrub((e as Error)?.message ?? String(e));
      ctx.onTool?.({ name: def.name, summary: `${def.name} failed: ${message.slice(0, 80)}`, nodeIds: [] });
      return { error: message };
    }
  };
  for (const def of listToolDefs(job)) {
    if (keep && !keep(def.name)) continue;
    const description = typeof def.description === 'function' ? await def.description(ctx) : def.description;
    out[def.name] = tool({
      description,
      inputSchema: def.input,
      execute: (input: unknown) => {
        const run = queue.then(() => runOne(def, input));
        queue = run;
        return run;
      },
    } as never);
  }
  return out;
}
