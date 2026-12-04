import '../ai/testing/env.ts';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { Proposal } from '../../shared/types.ts';
import { FakeStorage } from '../ai/testing/fake-storage.ts';
import { clearPassword, createToken, resetAuthCache } from '../auth/auth.ts';
import { saveSettings } from '../config.ts';
import { buildApp } from '../main.ts';
import { toolNames } from './mcp.ts';

let storage: FakeStorage;
let app: ReturnType<typeof buildApp>;
let read: string;
let write: string;

beforeEach(() => {
  clearPassword();
  resetAuthCache();
  saveSettings({ privacy: { aiSeesAll: false } });
  storage = new FakeStorage();
  storage.addNode({ id: 'n_pub00001', title: 'Learn Spanish', kind: 'goal', notes: 'Twenty minutes a day.' });
  storage.addNode({ id: 'n_priv0001', title: 'Therapy notes', kind: 'note', notes: 'Very personal.', hiddenFrom: ['ai'] });
  app = buildApp({ storage });
  read = createToken('Reader', 'read').token;
  write = createToken('Writer', 'write').token;
});

let id = 0;
const rpc = (method: string, params?: unknown, token: string | null = read, headers: Record<string, string> = {}) =>
  app.request('/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
  });
const result = async (r: Response) => ((await r.json()) as any).result;
const callTool = async (name: string, args: unknown, token = read) => {
  const res = await result(await rpc('tools/call', { name, arguments: args }, token));
  return { isError: !!res.isError, text: res.content[0].text as string, data: res.isError ? null : JSON.parse(res.content[0].text) };
};

test('no token, or a wrong one, is refused with a pointer to where to make one', async () => {
  const none = await rpc('ping', undefined, null);
  assert.equal(none.status, 401);
  assert.match(none.headers.get('www-authenticate') ?? '', /Bearer/);
  assert.match(((await none.json()) as any).error.message, /More > Security/);
  assert.equal((await rpc('ping', undefined, 'sdt_nope')).status, 401);
  assert.equal((await rpc('ping', undefined, 'not-even-a-token')).status, 401);
});

test('a token works for MCP even while Sidera has no password, and the password does not replace it', async () => {
  assert.equal((await rpc('ping')).status, 200);
  const { setPassword } = await import('../auth/auth.ts');
  setPassword('correct horse battery');
  assert.equal((await rpc('ping')).status, 200, 'tokens are checked, not the cookie');
  const viaCookie = await app.request('/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(viaCookie.status, 401);
});

test('initialize, ping and notifications follow the protocol', async () => {
  const init = await result(await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } }));
  assert.equal(init.protocolVersion, '2025-03-26');
  assert.equal(init.serverInfo.name, 'sidera');
  assert.ok(init.capabilities.tools);
  assert.match(init.instructions, /private/i);
  assert.equal((await result(await rpc('initialize', { protocolVersion: '1999-01-01' }))).protocolVersion, '2025-06-18', 'an unknown version gets the newest one we speak');
  assert.deepEqual(await result(await rpc('ping')), {});

  const note = await app.request('/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${read}` }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
  assert.equal(note.status, 202);
  assert.equal(await note.text(), '');

  const unknown = (await (await rpc('resources/list')).json()) as any;
  assert.equal(unknown.error.code, -32601);
  const batch = (await (await app.request('/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${read}` }, body: JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 2, method: 'ping' }]) })).json()) as any[];
  assert.deepEqual(batch.map((b) => b.id), [1, 2]);
  assert.equal((await app.request('/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${read}` }, body: '{oops' })).status, 400);
});

test('GET and DELETE are told this server answers POST only', async () => {
  for (const method of ['GET', 'DELETE']) {
    const r = await app.request('/mcp', { method });
    assert.equal(r.status, 405);
    assert.equal(r.headers.get('allow'), 'POST');
  }
});

test('tools/list: read tokens get the read tools with schemas; write tokens also get propose_changes', async () => {
  const names = (list: any) => list.tools.map((t: any) => t.name).sort();
  const asRead = await result(await rpc('tools/list'));
  assert.deepEqual(names(asRead), ['find_path', 'get_node', 'graph_overview', 'graph_query', 'neighbours', 'search', 'timeline']);
  for (const t of asRead.tools) {
    assert.equal(t.inputSchema.type, 'object', t.name);
    assert.equal(t.inputSchema.$schema, undefined);
    assert.equal(t.annotations.readOnlyHint, true);
    assert.ok(t.description.length > 20);
  }
  const asWrite = await result(await rpc('tools/list', undefined, write));
  assert.deepEqual(names(asWrite), [...names(asRead), 'propose_changes'].sort());
  assert.equal(asWrite.tools.find((t: any) => t.name === 'propose_changes').annotations.readOnlyHint, false);
  assert.deepEqual((await toolNames({ storage }, 'read')).includes('propose_changes'), false);
});

test('reading: search and get_node work, and a private node is hidden from the client exactly as from Claude', async () => {
  const found = await callTool('search', { query: 'Spanish' });
  assert.equal(found.data.results[0].id, 'n_pub00001');

  const pub = await callTool('get_node', { id: 'n_pub00001' });
  assert.equal(pub.data.node?.title ?? pub.data.title, 'Learn Spanish');

  const priv = await callTool('get_node', { id: 'n_priv0001' });
  assert.ok(!priv.text.includes('Therapy notes') && !priv.text.includes('Very personal'), priv.text);
  const hits = await callTool('search', { query: 'Therapy' });
  assert.ok(!hits.text.includes('Therapy notes') && !hits.text.includes('Very personal'));

  const overview = await callTool('graph_overview', {});
  assert.ok(overview.data.areas.length >= 1);
  assert.ok(overview.data.stats.nodes >= 2);

  // "Claude sees everything" lifts the marks for an MCP client too, because it is the same AI audience.
  saveSettings({ privacy: { aiSeesAll: true } });
  assert.ok((await callTool('get_node', { id: 'n_priv0001' })).text.includes('Therapy notes'));
});

test('a bad call is a tool error the client can read, not a crash; an unknown tool is a protocol error', async () => {
  const bad = await callTool('get_node', { id: 42 });
  assert.equal(bad.isError, true);
  assert.match(bad.text, /Invalid arguments/);
  const missing = await callTool('get_node', { id: 'n_doesnotexist' });
  assert.ok(missing.isError || /not found|no such|error/i.test(missing.text), missing.text);
  const unknown = (await (await rpc('tools/call', { name: 'delete_everything', arguments: {} })).json()) as any;
  assert.equal(unknown.error.code, -32602);
});

test('writing: a read token cannot propose; a write token puts a checklist in the Inbox and writes NOTHING', async () => {
  const input = {
    newNodes: [{ ref: 'tmp:trip', title: 'Trip to Lisbon', kind: 'event', notes: 'Booked for May.', area: 'Growth' }],
    links: [{ from: 'tmp:trip', to: 'n_pub00001', type: 'SUPPORTS' }],
  };
  const denied = (await (await rpc('tools/call', { name: 'propose_changes', arguments: input })).json()) as any;
  assert.equal(denied.error.code, -32602, 'a read token is told the tool does not exist');

  const before = storage.count();
  const res = await callTool('propose_changes', input, write);
  assert.equal(res.data.recorded, true);
  assert.deepEqual(storage.count(), before, 'the graph is untouched');
  assert.match(res.data.note, /Inbox/);

  const p = await storage.getDoc<Proposal>('proposals', res.data.proposalId);
  assert.ok(p);
  assert.equal(p.kind, 'external');
  assert.equal(p.status, 'ready');
  assert.equal(p.sourceTitle, 'From Writer');
  assert.ok(p.items.some((i) => i.label.includes('Trip to Lisbon')));
  assert.equal(p.sourceId, null);
});

test('proposing about a private node cannot change what the AI may not read', async () => {
  const res = await callTool('propose_changes', { edits: [{ id: 'n_priv0001', title: 'Renamed by a client', appendNotes: 'leak' }] }, write);
  const p = res.data.recorded ? await storage.getDoc<Proposal>('proposals', res.data.proposalId) : null;
  const edits = (p?.items ?? []).filter((i) => i.group === 'edit');
  assert.equal(edits.length, 0, 'title and notes of a private node are not editable by the AI side');
});

test('MCP refuses other sites like the API does', async () => {
  const r = await rpc('ping', undefined, read, { origin: 'https://evil.example' });
  assert.equal(r.status, 403);
});
