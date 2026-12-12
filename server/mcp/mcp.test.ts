import '../ai/testing/env.ts';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { Proposal } from '../../shared/types.ts';
import { FakeStorage } from '../ai/testing/fake-storage.ts';
import { clearPassword, createToken, resetAuthCache } from '../auth/auth.ts';
import { saveSettings } from '../config.ts';
import { buildApp } from '../main.ts';
import { withStorage } from '../storage/testkit.ts';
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
  assert.deepEqual(names(asRead), ['find_path', 'get_node', 'get_source_excerpt', 'graph_overview', 'graph_query', 'neighbours', 'recent_changes', 'search', 'timeline']);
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

// ---------------------------------------------------------------- recent_changes and get_source_excerpt

const TEXT = 'Monday. I want to practise Spanish every single day. Lisbon is booked for May, and I am looking forward to it.';
const QUOTE = 'practise Spanish every single day';

/** A source, and a node that quotes it, added the way an accepted proposal adds one. */
async function ingested(text = TEXT) {
  const { source } = await storage.addSource({ title: 'Diary', text, kind: 'paste' });
  const r = await storage.applyChange({
    actor: 'ai', summary: 'Added from: Diary (1 new)', sourceId: source.id,
    ops: [{ op: 'createNode', tempId: 'tmp:s', title: 'Spanish practice', kind: 'habit', cite: { sourceId: source.id, quote: QUOTE } }],
  });
  return { sourceId: source.id, nodeId: r.idMap['tmp:s'] };
}

test('recent_changes: newest first, with who, what and which nodes, and undone ones marked', async () => {
  const { sourceId, nodeId } = await ingested();
  const second = await storage.applyChange({ actor: 'user', summary: 'Set Learn Spanish to done', ops: [{ op: 'updateNode', id: 'n_pub00001', patch: { status: 'done' } }] });

  const all = (await callTool('recent_changes', {})).data;
  assert.equal(all.more, false);
  assert.deepEqual(all.changes.map((c: any) => c.summary), ['Set Learn Spanish to done', 'Added from: Diary (1 new)']);
  assert.equal(all.changes[0].by, 'person');
  assert.equal(all.changes[1].by, 'ai');
  assert.equal(all.changes[1].sourceId, sourceId);
  assert.deepEqual(all.changes[1].added, { nodes: 1, links: 0, entries: 0 });
  assert.deepEqual(all.changes[1].nodes, [{ id: nodeId, title: 'Spanish practice', kind: 'habit' }]);

  const one = (await callTool('recent_changes', { limit: 1 })).data;
  assert.equal(one.changes.length, 1);
  assert.equal(one.more, true);

  await storage.undo(second.change.id);
  assert.equal((await callTool('recent_changes', {})).data.changes[0].undone, true);
  assert.equal((await callTool('recent_changes', { since: '2000-01-01' })).data.changes.length, 2);
  assert.equal((await callTool('recent_changes', { since: '2999-01-01' })).data.changes.length, 0);
  assert.equal((await callTool('recent_changes', { since: 'last week' })).isError, true);
});

test('recent_changes never shows a summary about something private or removed, or one that names it', async () => {
  const apply = (summary: string, ops: any[]) => storage.applyChange({ actor: 'user', summary, ops });
  await apply('Edit Therapy notes', [{ op: 'updateNode', id: 'n_priv0001', patch: { notes: 'Very personal.' } }]);
  await apply('Linked Learn Spanish to Therapy notes', [{ op: 'createLink', from: 'n_pub00001', to: 'n_priv0001', type: 'RELATES_TO' }]);
  await apply('Noted after THERAPY\nnotes', [{ op: 'updateNode', id: 'n_pub00001', patch: { notes: 'Daily.' } }]);

  const res = await callTool('recent_changes', {});
  assert.ok(!/therapy/i.test(res.text) && !res.text.includes('Very personal'), res.text);
  for (const c of res.data.changes) {
    assert.equal(c.summary, null);
    assert.match(c.summaryNote, /private/);
  }
  assert.deepEqual(res.data.changes[2].nodes, [{ id: 'n_priv0001', title: 'Private note', kind: 'note' }]);

  storage.state.nodes.delete('n_priv0001');
  const gone = (await callTool('recent_changes', {})).data;
  assert.equal(gone.changes[2].summary, null, 'a removed node may have been private');

  saveSettings({ privacy: { aiSeesAll: true } });
  assert.equal((await callTool('recent_changes', {})).data.changes[2].summary, 'Edit Therapy notes');
});

test('get_source_excerpt quotes the passage word for word, with the text around it', async () => {
  const { sourceId, nodeId } = await ingested();
  const res = (await callTool('get_source_excerpt', { nodeId })).data;
  assert.equal(res.passages.length, 1);
  const p = res.passages[0];
  assert.equal(p.sourceId, sourceId);
  assert.equal(p.source, 'Diary');
  assert.equal(p.quote, QUOTE);
  assert.equal(p.before + p.quote + p.after, TEXT);

  const short = (await callTool('get_source_excerpt', { nodeId, context: 12 })).data.passages[0];
  assert.equal(short.before, '…I want to ', 'cut at a space');
  assert.equal(short.after, '. Lisbon is…');
  const bare = (await callTool('get_source_excerpt', { nodeId, context: 0 })).data.passages[0];
  assert.equal(bare.before, undefined);
  assert.equal(bare.surroundingText, undefined);

  assert.equal((await callTool('get_node', { id: nodeId })).data.sources[0].sourceId, sourceId);
  assert.deepEqual((await callTool('get_source_excerpt', { nodeId: 'n_pub00001' })).data.passages, []);
  const other = await callTool('get_source_excerpt', { nodeId: 'n_pub00001', sourceId });
  assert.deepEqual(other.data.passages, []);
  assert.ok(!other.text.includes('Diary') && !other.text.includes('Lisbon'), 'nothing about a source the node never quoted');
  assert.match((await callTool('get_source_excerpt', { nodeId: 'n_nothing1' })).data.error, /No node/);
});

test('get_source_excerpt keeps the text around a quote when anything private is connected to the source', async () => {
  const leaks = (t: string) => t.includes('Lisbon') || t.includes('Monday');
  const excerpt = async (nodeId: string) => callTool('get_source_excerpt', { nodeId });
  const assertQuoteOnly = async (nodeId: string, why: string) => {
    const res = await excerpt(nodeId);
    assert.equal(res.data.passages[0].quote, QUOTE, why);
    assert.ok(!leaks(res.text), why);
    assert.match(res.data.passages[0].surroundingText, /Not shown/);
  };

  // A private node quotes the same source.
  const a = await ingested();
  storage.state.cites.set('n_priv0001', [{ sourceId: a.sourceId, sourceTitle: 'Diary', quote: 'Lisbon is booked for May' }]);
  await assertQuoteOnly(a.nodeId, 'another node from this source is private');
  const own = await excerpt('n_priv0001');
  assert.deepEqual(own.data.passages, []);
  assert.ok(!own.text.includes('Lisbon') && !own.text.includes('Therapy'), own.text);
  storage.state.cites.delete('n_priv0001');
  assert.ok(leaks((await excerpt(a.nodeId)).text), 'open again once nothing private is connected');

  // The source names a private node, without quoting it.
  const b = await ingested(TEXT + ' See therapy\nnotes.');
  await assertQuoteOnly(b.nodeId, 'the text names a private node');

  // A node made from the source has since been removed.
  const c = await ingested(TEXT + ' Again.');
  const extra = await storage.applyChange({ actor: 'ai', summary: 'More', sourceId: c.sourceId, ops: [{ op: 'createNode', tempId: 'tmp:x', title: 'Gone', kind: 'note' }] });
  storage.state.nodes.delete(extra.idMap['tmp:x']);
  await assertQuoteOnly(c.nodeId, 'a node from this source is gone');

  saveSettings({ privacy: { aiSeesAll: true } });
  assert.ok(leaks((await excerpt(b.nodeId)).text));
});

test('both tools work on the real database, including quotes behind log entries', async () => {
  await withStorage(async (box) => {
    app = buildApp({ storage: box.storage });
    read = createToken('Real', 'read').token;
    const { source } = await box.storage.addSource({ title: 'Diary', text: TEXT, kind: 'paste' });
    const r = await box.storage.applyChange({
      actor: 'ai', summary: 'Added from: Diary', sourceId: source.id,
      ops: [
        { op: 'createNode', tempId: 'tmp:s', title: 'Spanish practice', kind: 'habit' },
        { op: 'addEntry', nodeId: 'tmp:s', date: '2026-05-04', text: 'Booked the trip.', cite: { sourceId: source.id, quote: 'Lisbon is booked for May' } },
      ],
    });
    const nodeId = r.idMap['tmp:s'];
    const changes = (await callTool('recent_changes', { limit: 1 })).data.changes;
    assert.equal(changes[0].summary, 'Added from: Diary');
    assert.deepEqual(changes[0].nodes.map((n: any) => n.id), [nodeId]);
    const passages = (await callTool('get_source_excerpt', { nodeId, sourceId: source.id })).data.passages;
    assert.equal(passages[0].quote, 'Lisbon is booked for May');
    assert.ok(passages[0].before.includes('Monday'));
    assert.deepEqual(await box.storage.sourceQuotes!(source.id), [{ nodeId, quote: 'Lisbon is booked for May' }]);
  });
});
