// Checks what each built-in provider would put on the wire, with fetch replaced so nothing leaves the machine.
import './testing/env.ts';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { generateText, tool } from 'ai';
import { z } from 'zod';
import type { AiProfile } from '../../shared/types.ts';
import { setKey } from '../config.ts';
import { buildModel } from './providers.ts';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

interface Captured { url: string; headers: Record<string, string>; body: any }

async function capture(profile: AiProfile): Promise<Captured> {
  let seen: Captured | null = null;
  globalThis.fetch = (async (input: any, init: any) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => { headers[k.toLowerCase()] = v; });
    seen = { url: String(input?.url ?? input), headers, body: JSON.parse(String(init?.body ?? '{}')) };
    // an error response ends the call quickly; only the request matters here
    return new Response(JSON.stringify({ error: { message: 'stub' } }), { status: 400, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const { model, providerOptions } = buildModel(profile);
  await generateText({
    model, providerOptions, maxRetries: 0, maxOutputTokens: 321, system: 'sys',
    messages: [{ role: 'user', content: 'hi' }],
    tools: { ping: tool({ description: 'd', inputSchema: z.object({ word: z.string() }), execute: async () => 'x' }) },
  }).catch(() => {});
  assert.ok(seen, 'a request was made');
  return seen;
}

test('anthropic: Messages endpoint, x-api-key header, tools, token cap, provider options', async () => {
  setKey('ANTHROPIC_API_KEY', 'sk-ant-wire-test-0123456789');
  const c = await capture({ name: 'a', provider: 'anthropic', api: 'messages', model: 'claude-sonnet-5-5', keyEnv: 'ANTHROPIC_API_KEY', options: { thinking: { type: 'enabled', budgetTokens: 2048 } } });
  assert.match(c.url, /api\.anthropic\.com\/v1\/messages$/);
  assert.equal(c.headers['x-api-key'], 'sk-ant-wire-test-0123456789');
  assert.equal(c.body.model, 'claude-sonnet-5-5');
  assert.equal(c.body.tools[0].name, 'ping');
  assert.ok(c.body.system);
  // the provider itself rewrites 'enabled' to 'adaptive' for claude-sonnet-5-5, which proves the option arrived
  assert.deepEqual(c.body.thinking, { type: 'adaptive' }, 'profile.options reach the provider under providerOptions.anthropic');
  assert.equal(c.body.max_tokens, 321);
});

test('openai responses and chat-completions hit different endpoints with a bearer key', async () => {
  setKey('OPENAI_API_KEY', 'sk-openai-wire-test-0123456789');
  const base = { provider: 'openai', model: 'some-model', keyEnv: 'OPENAI_API_KEY' };
  const r = await capture({ name: 'r', api: 'responses', ...base });
  assert.match(r.url, /api\.openai\.com\/v1\/responses$/);
  assert.equal(r.headers.authorization, 'Bearer sk-openai-wire-test-0123456789');
  assert.equal(r.body.max_output_tokens, 321);
  assert.equal(r.body.tools[0].name, 'ping');
  const c = await capture({ name: 'c', api: 'chat-completions', ...base });
  assert.match(c.url, /api\.openai\.com\/v1\/chat\/completions$/);
  assert.equal(c.body.tools[0].function.name, 'ping');
});

test('openai-compatible: posts to the base URL, with no Authorization header when there is no key', async () => {
  const c = await capture({ name: 'ollama', provider: 'openai-compatible', api: 'chat-completions', model: 'llama3', baseURL: 'http://localhost:11434/v1' });
  assert.equal(c.url, 'http://localhost:11434/v1/chat/completions');
  assert.equal(c.headers.authorization, undefined);
  assert.equal(c.body.model, 'llama3');
  assert.equal(c.body.tools[0].function.name, 'ping');
  setKey('OPENROUTER_API_KEY', 'sk-or-wire-test-0123456789');
  const k = await capture({ name: 'or', provider: 'openai-compatible', api: 'chat-completions', model: 'm', baseURL: 'https://openrouter.ai/api/v1', keyEnv: 'OPENROUTER_API_KEY' });
  assert.equal(k.url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(k.headers.authorization, 'Bearer sk-or-wire-test-0123456789');
});
