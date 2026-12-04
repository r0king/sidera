// The AI provider plug point. A factory turns an AiProfile plus its key into an AI SDK language model.
// Ingest, ask, capture and digest only ever see the model it returns, so switching the active
// profile in Settings needs no code change, and a new provider is one registerProvider call.
import { createAnthropic } from '@ai-sdk/anthropic';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { generateText, isStepCount, tool } from 'ai';
import type { LanguageModel } from 'ai';
import { z } from 'zod';
import type { AiProfile, AiSettings } from '../../shared/types.ts';
import { getKey, getSettings } from '../config.ts';
import { AiError, explainError, invalid, noProvider } from './errors.ts';

type CallProviderOptions = NonNullable<Parameters<typeof generateText>[0]['providerOptions']>;
export type AiJob = 'ingest' | 'ask' | 'capture' | 'digest';
export type ModelFactory = (profile: AiProfile, key: string | null) => LanguageModel;

export interface ProviderMeta {
  /** Key under providerOptions where this provider reads its own settings. Defaults to the provider name. */
  optionsKey?: string;
  /** Whether a call without a key is certain to fail. Local servers set this to false. */
  keyRequired?: boolean;
}

interface Registered { factory: ModelFactory; optionsKey: string; keyRequired: boolean }
const registry = new Map<string, Registered>();

export function registerProvider(name: string, factory: ModelFactory, meta: ProviderMeta = {}): void {
  registry.set(name, { factory, optionsKey: meta.optionsKey ?? name, keyRequired: meta.keyRequired ?? false });
}

export function listProviders(): string[] {
  return [...registry.keys()];
}

function unsupported(profile: AiProfile, allowed: string[]): AiError {
  return invalid(
    `The "${profile.provider}" provider does not support the "${profile.api}" API style (profile "${profile.name}"). Use ${allowed.join(' or ')}.`,
  );
}

// ---------------------------------------------------------------- built in

registerProvider('anthropic', (profile, key) => {
  if (profile.api !== 'messages') throw unsupported(profile, ['messages']);
  const provider = createAnthropic({ apiKey: key ?? undefined, ...(profile.baseURL ? { baseURL: profile.baseURL } : {}) });
  return provider(profile.model);
}, { optionsKey: 'anthropic', keyRequired: true });

registerProvider('openai', (profile, key) => {
  if (profile.api !== 'responses' && profile.api !== 'chat-completions') throw unsupported(profile, ['responses', 'chat-completions']);
  const provider = createOpenAI({ apiKey: key ?? undefined, ...(profile.baseURL ? { baseURL: profile.baseURL } : {}) });
  return profile.api === 'responses' ? provider.responses(profile.model) : provider.chat(profile.model);
}, { optionsKey: 'openai', keyRequired: true });

registerProvider('openai-compatible', (profile, key) => {
  if (profile.api !== 'chat-completions') throw unsupported(profile, ['chat-completions']);
  if (!profile.baseURL) throw invalid(`Profile "${profile.name}" needs a base URL, for example http://localhost:11434/v1.`);
  const provider = createOpenAICompatible({ name: profile.name || 'openai-compatible', baseURL: profile.baseURL, ...(key ? { apiKey: key } : {}) });
  return provider.chatModel(profile.model);
}, { optionsKey: 'openaiCompatible', keyRequired: false });

// ---------------------------------------------------------------- presets

export const presets: AiProfile[] = [
  { name: 'claude', provider: 'anthropic', api: 'messages', model: 'claude-sonnet-5-5', keyEnv: 'ANTHROPIC_API_KEY' },
  { name: 'openai-responses', provider: 'openai', api: 'responses', model: '', keyEnv: 'OPENAI_API_KEY' },
  { name: 'openai-chat', provider: 'openai', api: 'chat-completions', model: '', keyEnv: 'OPENAI_API_KEY' },
  { name: 'openrouter', provider: 'openai-compatible', api: 'chat-completions', model: '', baseURL: 'https://openrouter.ai/api/v1', keyEnv: 'OPENROUTER_API_KEY' },
  { name: 'ollama', provider: 'openai-compatible', api: 'chat-completions', model: '', baseURL: 'http://localhost:11434/v1' },
  { name: 'lm-studio', provider: 'openai-compatible', api: 'chat-completions', model: '', baseURL: 'http://localhost:1234/v1' },
];

// ---------------------------------------------------------------- resolving

export interface ResolvedModel {
  model: LanguageModel;
  profile: AiProfile;
  /** Pass straight to generateText / streamText as `providerOptions`. Undefined when the profile has none. */
  providerOptions: CallProviderOptions | undefined;
  limits: AiSettings['limits'];
}

/** Builds the model for one profile. Throws plain, actionable errors. Never returns or logs the key. */
export function buildModel(profile: AiProfile): { model: LanguageModel; providerOptions: ResolvedModel['providerOptions'] } {
  const reg = registry.get(profile.provider);
  if (!reg) {
    throw invalid(`Profile "${profile.name}" uses the unknown provider "${profile.provider}". Known providers: ${listProviders().join(', ')}.`);
  }
  if (!profile.model) throw noProvider(`Profile "${profile.name}" has no model name yet. Open Settings and fill it in.`);
  const key = getKey(profile.keyEnv);
  if (reg.keyRequired && !key) {
    throw noProvider(`Profile "${profile.name}" has no API key${profile.keyEnv ? ` (${profile.keyEnv})` : ''}. Add the key in Settings.`);
  }
  const model = reg.factory(profile, key);
  const providerOptions = profile.options && Object.keys(profile.options).length
    ? ({ [reg.optionsKey]: profile.options } as CallProviderOptions)
    : undefined;
  return { model, providerOptions };
}

export function resolveModel(job: AiJob): ResolvedModel {
  const settings = getSettings().ai;
  const name = settings.use[job];
  if (!name) throw noProvider(`No AI provider is set up for ${job}. Open Settings, add a provider, and choose it for ${job}.`);
  const profile = settings.profiles.find((p) => p.name === name);
  if (!profile) throw noProvider(`The profile "${name}" chosen for ${job} no longer exists. Open Settings and choose another.`);
  const { model, providerOptions } = buildModel(profile);
  return { model, profile, providerOptions, limits: settings.limits };
}

// ---------------------------------------------------------------- connection test

const lastTests = new Map<string, { ok: boolean; message: string; at: string }>();

export function lastTest(name: string) {
  return lastTests.get(name) ?? null;
}

/** One tiny request that must end in one tool call. Records and returns the result. */
export async function testProfile(profile: AiProfile): Promise<{ ok: boolean; message: string }> {
  let result: { ok: boolean; message: string };
  try {
    const { model, providerOptions } = buildModel(profile);
    let called = false;
    const res = await generateText({
      model,
      providerOptions,
      maxOutputTokens: 300,
      maxRetries: 1,
      stopWhen: isStepCount(1),
      toolChoice: 'required',
      system: 'You are a connection check. Call the ping tool once.',
      messages: [{ role: 'user', content: 'Call the ping tool with the word "ok".' }],
      tools: {
        ping: tool({
          description: 'Reports that the connection works.',
          inputSchema: z.object({ word: z.string() }),
          execute: async () => { called = true; return 'pong'; },
        }),
      },
    });
    const calls = res.steps.flatMap((s) => s.toolCalls);
    if (called || calls.length > 0) {
      result = { ok: true, message: `Connected. ${profile.model} answered with a tool call.` };
    } else {
      result = { ok: false, message: `The model ${profile.model} answered but did not call the tool. It may be too weak at tool use for Sidera.` };
    }
  } catch (e) {
    result = { ok: false, message: explainError(e, { model: profile.model, baseURL: profile.baseURL, provider: profile.provider }) };
  }
  lastTests.set(profile.name, { ...result, at: new Date().toISOString() });
  return result;
}
