import './testing/env.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AiProfile } from '../../shared/types.ts';
import { getSettings, saveSettings, setKey } from '../config.ts';
import { scrub, explainError, AiError } from './errors.ts';
import { buildModel, lastTest, presets, registerProvider, resolveModel, testProfile } from './providers.ts';
import { clearProviders, scripted, useMock } from './testing/mock-model.ts';

function use(profiles: AiProfile[], active: string) {
  const base = getSettings().ai;
  saveSettings({ ai: { ...base, profiles, use: { ingest: active, ask: active, capture: active, digest: active } } });
}

test('no provider set up: a 409 no_provider error that points at Settings', () => {
  clearProviders();
  try {
    resolveModel('ingest');
    assert.fail('should have thrown');
  } catch (e) {
    assert.ok(e instanceof AiError);
    assert.equal(e.code, 'no_provider');
    assert.equal(e.status, 409);
    assert.match(e.message, /Settings/);
  }
});

test('a job pointing at a deleted profile is also no_provider', () => {
  use([], 'ghost');
  assert.throws(() => resolveModel('ask'), (e: AiError) => e.code === 'no_provider' && /ghost/.test(e.message));
});

test('anthropic messages builds the Anthropic Messages model and passes options under "anthropic"', () => {
  setKey('ANTHROPIC_API_KEY', 'sk-ant-test-0123456789');
  use([{ name: 'claude', provider: 'anthropic', api: 'messages', model: 'claude-sonnet-5-5', keyEnv: 'ANTHROPIC_API_KEY', options: { thinking: { type: 'adaptive' } } }], 'claude');
  const r = resolveModel('ingest');
  assert.equal((r.model as any).constructor.name, 'AnthropicLanguageModel');
  assert.equal((r.model as any).provider, 'anthropic.messages');
  assert.equal((r.model as any).modelId, 'claude-sonnet-5-5');
  assert.deepEqual(r.providerOptions, { anthropic: { thinking: { type: 'adaptive' } } });
  assert.equal(r.profile.name, 'claude');
});

test('openai responses and chat-completions build different classes from one provider', () => {
  setKey('OPENAI_API_KEY', 'sk-openai-test-0123456789');
  const base = { provider: 'openai', model: 'some-model', keyEnv: 'OPENAI_API_KEY' };
  const resp = buildModel({ name: 'r', api: 'responses', ...base }).model as any;
  const chat = buildModel({ name: 'c', api: 'chat-completions', ...base }).model as any;
  assert.equal(resp.constructor.name, 'OpenAIResponsesLanguageModel');
  assert.equal(resp.provider, 'openai.responses');
  assert.equal(chat.constructor.name, 'OpenAIChatLanguageModel');
  assert.equal(chat.provider, 'openai.chat');
});

test('openai-compatible needs a base URL, accepts no key, and passes options under "openaiCompatible"', () => {
  const p: AiProfile = { name: 'local', provider: 'openai-compatible', api: 'chat-completions', model: 'llama', baseURL: 'http://localhost:11434/v1', options: { user: 'x' } };
  const built = buildModel(p);
  assert.equal((built.model as any).constructor.name, 'OpenAICompatibleChatLanguageModel');
  assert.deepEqual(built.providerOptions, { openaiCompatible: { user: 'x' } });
  assert.throws(() => buildModel({ ...p, baseURL: undefined }), /base URL/);
});

test('unknown provider and unsupported API styles are clear errors', () => {
  assert.throws(() => buildModel({ name: 'x', provider: 'nope', api: 'messages', model: 'm' }), (e: AiError) => e.code === 'invalid' && /nope/.test(e.message) && /anthropic/.test(e.message));
  assert.throws(() => buildModel({ name: 'x', provider: 'anthropic', api: 'responses', model: 'm', keyEnv: 'ANTHROPIC_API_KEY' }), (e: AiError) => e.code === 'invalid' && /does not support/.test(e.message));
  assert.throws(() => buildModel({ name: 'x', provider: 'openai', api: 'messages', model: 'm', keyEnv: 'OPENAI_API_KEY' }), /does not support/);
  assert.throws(() => buildModel({ name: 'x', provider: 'openai-compatible', api: 'responses', model: 'm', baseURL: 'http://h/v1' }), /does not support/);
});

test('a missing key or model is no_provider and names the profile, not the key', () => {
  setKey('ANTHROPIC_API_KEY', '');
  assert.throws(() => buildModel({ name: 'claude', provider: 'anthropic', api: 'messages', model: 'm', keyEnv: 'ANTHROPIC_API_KEY' }), (e: AiError) => e.code === 'no_provider' && /claude/.test(e.message));
  assert.throws(() => buildModel({ name: 'o', provider: 'openai', api: 'responses', model: '', keyEnv: 'OPENAI_API_KEY' }), (e: AiError) => e.code === 'no_provider' && /model/.test(e.message));
});

test('a new provider is one registerProvider call and needs no other change', () => {
  const { model } = scripted(() => ({ text: 'hi' }));
  registerProvider('custom', () => model);
  const built = buildModel({ name: 'c', provider: 'custom', api: 'chat-completions', model: 'x' });
  assert.equal(built.model, model);
});

test('presets cover the six starting points; OpenAI models are left blank', () => {
  const byName = Object.fromEntries(presets.map((p) => [p.name, p]));
  assert.equal(byName['claude'].model, 'claude-sonnet-5-5');
  assert.equal(byName['claude'].keyEnv, 'ANTHROPIC_API_KEY');
  assert.equal(byName['openai-responses'].api, 'responses');
  assert.equal(byName['openai-chat'].api, 'chat-completions');
  assert.equal(byName['openai-responses'].model, '');
  assert.equal(byName['openrouter'].baseURL, 'https://openrouter.ai/api/v1');
  assert.equal(byName['ollama'].baseURL, 'http://localhost:11434/v1');
  assert.equal(byName['ollama'].keyEnv, undefined);
  assert.equal(byName['lm-studio'].baseURL, 'http://localhost:1234/v1');
});

test('testProfile: requires a tool call, reports success, remembers the result', async () => {
  const good = scripted((c) => (c.tools.includes('ping') ? { calls: [{ name: 'ping', input: { word: 'ok' } }] } : { text: 'x' }));
  useMock({ good: good.model });
  const profile = getSettings().ai.profiles[0];
  const res = await testProfile(profile);
  assert.equal(res.ok, true);
  assert.deepEqual(good.calls[0].tools, ['ping']);
  assert.equal(lastTest('good')?.ok, true);
});

test('testProfile: a model that answers without a tool call is reported as a failure in plain words', async () => {
  const lazy = scripted(() => ({ text: 'pong' }));
  useMock({ lazy: lazy.model });
  const res = await testProfile(getSettings().ai.profiles[0]);
  assert.equal(res.ok, false);
  assert.match(res.message, /without calling the tool/);
});

test('testProfile: provider errors become plain messages with no key and no stack', async () => {
  const bad = scripted(() => { throw Object.assign(new Error('Incorrect API key provided: sk-live-abcdef123456'), { statusCode: 401 }); });
  useMock({ bad: bad.model });
  const res = await testProfile(getSettings().ai.profiles[0]);
  assert.equal(res.ok, false);
  assert.match(res.message, /rejected the API key/);
  assert.doesNotMatch(res.message, /sk-live/);
  assert.doesNotMatch(res.message, /\n\s+at /);
  assert.equal(lastTest('bad')?.ok, false);
});

test('explainError covers model-not-found, rate limit, unreachable, and scrubs keys', () => {
  assert.match(explainError(Object.assign(new Error('nope'), { statusCode: 404 }), { model: 'gpt-x' }), /model "gpt-x" was not found/);
  assert.match(explainError(Object.assign(new Error('slow down'), { statusCode: 429 })), /limiting requests/);
  assert.match(explainError(new Error('fetch failed'), { baseURL: 'http://localhost:11434/v1' }), /Could not reach the provider at http:\/\/localhost:11434\/v1/);
  setKey('OPENAI_API_KEY', 'topsecretvalue-9876');
  use([{ name: 'o', provider: 'openai', api: 'responses', model: 'm', keyEnv: 'OPENAI_API_KEY' }], 'o');
  const msg = explainError(new Error('boom topsecretvalue-9876 and Bearer abcdefghij1234 and sk-zzzzzzzzzz'));
  assert.doesNotMatch(msg, /topsecretvalue|abcdefghij1234|sk-zzzz/);
  assert.equal(scrub('x-api-key: abcdefgh12345678'), 'x-api-key: [key hidden]');
  setKey('OPENAI_API_KEY', '');
});
