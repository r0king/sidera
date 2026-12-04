// A scripted language model for tests. The handler sees each model call (which tools are on offer,
// what the conversation contains) and answers with text and/or tool calls. No network.
import { MockLanguageModelV4, simulateReadableStream } from 'ai/test';
import type { AiProfile } from '../../../shared/types.ts';
import { getSettings, saveSettings } from '../../config.ts';
import { registerProvider } from '../providers.ts';

export interface ModelCall {
  /** 1-based count of calls made to this model. */
  n: number;
  /** Names of the tools offered in this call. */
  tools: string[];
  /** The whole prompt as JSON text, for substring checks. */
  prompt: string;
  /** The tool definitions offered (names, descriptions, schemas) as JSON text. */
  toolText: string;
  /** The system prompt. */
  system: string;
  maxOutputTokens: number | undefined;
  providerOptions: unknown;
}

export interface ModelStep {
  text?: string;
  calls?: { name: string; input: unknown }[];
}

export type Handler = (call: ModelCall) => ModelStep | Promise<ModelStep>;

const usage = {
  inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 20, text: 20, reasoning: 0 },
};

export function scripted(handler: Handler, modelId = 'mock-model') {
  let n = 0;
  const calls: ModelCall[] = [];
  const decide = async (opts: any): Promise<ModelStep> => {
    const system = (opts.prompt as any[]).filter((m) => m.role === 'system').map((m) => m.content).join('\n');
    const call: ModelCall = {
      n: ++n, tools: (opts.tools ?? []).map((t: any) => t.name), prompt: JSON.stringify(opts.prompt), toolText: JSON.stringify(opts.tools ?? []), system,
      maxOutputTokens: opts.maxOutputTokens, providerOptions: opts.providerOptions,
    };
    calls.push(call);
    return handler(call);
  };
  let id = 0;
  const toolCalls = (step: ModelStep) => (step.calls ?? []).map((c) => ({
    type: 'tool-call' as const, toolCallId: `call_${++id}`, toolName: c.name, input: JSON.stringify(c.input),
  }));
  const finish = (step: ModelStep) => ({ unified: step.calls?.length ? 'tool-calls' : 'stop', raw: undefined });
  const model = new MockLanguageModelV4({
    modelId,
    doGenerate: (async (opts: any) => {
      const step = await decide(opts);
      const content: any[] = [];
      if (step.text) content.push({ type: 'text', text: step.text });
      content.push(...toolCalls(step));
      return { content, finishReason: finish(step), usage, warnings: [] };
    }) as any,
    doStream: (async (opts: any) => {
      const step = await decide(opts);
      const chunks: any[] = [{ type: 'stream-start', warnings: [] }];
      if (step.text) {
        const mid = Math.max(1, Math.floor(step.text.length / 2));
        chunks.push({ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: step.text.slice(0, mid) });
        if (step.text.length > mid) chunks.push({ type: 'text-delta', id: 't', delta: step.text.slice(mid) });
        chunks.push({ type: 'text-end', id: 't' });
      }
      chunks.push(...toolCalls(step), { type: 'finish', finishReason: finish(step), usage });
      return { stream: simulateReadableStream({ chunks }) };
    }) as any,
  });
  return { model, calls };
}

/**
 * Registers a provider called "mock" whose models come from `models`, and points every job at one
 * profile of it. Switching the active profile is then the same settings change a person makes.
 */
export function useMock(models: Record<string, ReturnType<typeof scripted>['model']>, active = Object.keys(models)[0], opts: { options?: Record<string, unknown> } = {}) {
  registerProvider('mock', (profile: AiProfile) => {
    const m = models[profile.model];
    if (!m) throw new Error(`mock has no model "${profile.model}"`);
    return m;
  }, { optionsKey: 'mock' });
  const profiles: AiProfile[] = Object.keys(models).map((name) => ({ name, provider: 'mock', api: 'chat-completions', model: name, ...(opts.options ? { options: opts.options } : {}) }));
  const base = getSettings().ai;
  saveSettings({
    ai: { ...base, profiles, use: { ingest: active, ask: active, capture: active, digest: active } },
  });
}

export function clearProviders() {
  const base = getSettings().ai;
  saveSettings({ ai: { ...base, profiles: [], use: { ingest: '', ask: '', capture: '', digest: '' } } });
}
