import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApiError, ExportFormatInfo, GraphExport } from '../shared/types.ts';
import { FakeStorage } from './ai/testing/fake-storage.ts';
import { buildExport, exportFile, listExporters, registerExporter, toCsv, toMarkdown } from './export.ts';
import { buildApp } from './main.ts';
import { StorageError } from './storage/types.ts';
import { withStorage } from './storage/testkit.ts';

const NOW = new Date('2026-12-13T12:00:00');

/** Two areas, a group with a node in it, a private person, and links that cross areas. */
function graph() {
  const fs = new FakeStorage(['Health', 'Work']);
  const health = fs.byTitle('Health')!;
  const work = fs.byTitle('Work')!;
  const add = (title: string, kind: string, area: { id: string }, extra: { notes?: string; hiddenFrom?: ('ai' | 'share')[] } = {}) => {
    const n = fs.addNode({ title, kind, ...extra });
    const link = fs.addLink(n.id, area.id, 'PART_OF');
    return { n, link };
  };
  const demo = add('Demo', 'event', work, { notes: '# Plan\nOne full run.' }).n;
  const clients = add('Clients', 'group', work).n;
  const acme = fs.addNode({ title: 'Acme', kind: 'project' });
  fs.addLink(acme.id, clients.id, 'PART_OF');
  const boss = add('The Boss', 'person', work, { hiddenFrom: ['ai'], notes: 'Secret opinions' }).n;
  const sleep = add('Sleep by 11', 'habit', health).n;
  fs.addLink(sleep.id, demo.id, 'SUPPORTS', 'rested');
  fs.addLink(boss.id, demo.id, 'TRIGGERS');
  fs.addEntry(demo.id, '2026-12-12', 'Full run', 19, 'min');
  fs.addEntry(demo.id, '2026-12-01', 'First try');
  fs.addEntry(boss.id, '2026-12-02', 'Argued about scope');
  fs.state.cites.set(demo.id, [
    { sourceId: 's_1', sourceTitle: 'journal', quote: 'The demo is Friday.' },
    { sourceId: 's_1', sourceTitle: 'journal', quote: 'The Boss wants it sooner.' },
  ]);
  return { fs, health, work, demo, clients, acme, boss, sleep };
}

const titles = (d: GraphExport) => d.nodes.map((n) => n.title).sort();

test('an area holds its own nodes, with their log, quotes and links out to other areas', async () => {
  const g = graph();
  const d = await buildExport(g.fs, { nodeId: g.work.id, now: NOW });
  assert.equal(d.scope?.title, 'Work');
  assert.deepEqual(titles(d), ['Acme', 'Clients', 'Demo', 'The Boss', 'Work']);
  assert.equal(d.nodes[0].title, 'Work', 'the area comes first');
  const demo = d.nodes.find((n) => n.title === 'Demo')!;
  assert.deepEqual(demo.log.map((e) => e.date), ['2026-12-01', '2026-12-12']);
  assert.equal(demo.quotes.length, 2);
  // The habit in Health is named so the link to it can be read, but is not exported.
  assert.deepEqual(d.outside.map((n) => n.title), ['Sleep by 11']);
  assert.ok(d.links.some((l) => l.from === g.sleep.id && l.to === g.demo.id && l.note === 'rested'));
  assert.equal(new Set(d.links.map((l) => `${l.from} ${l.type} ${l.to}`)).size, d.links.length, 'no link twice');
});

test('a group holds what is filed under it', async () => {
  const g = graph();
  const d = await buildExport(g.fs, { nodeId: g.clients.id, now: NOW });
  assert.deepEqual(titles(d), ['Acme', 'Clients']);
  assert.equal(d.nodes[0].title, 'Clients');
  assert.deepEqual(d.outside.map((n) => n.title), ['Work']);
});

test('leaving out private things drops their nodes, links and any quote that names them', async () => {
  const g = graph();
  const whole = await buildExport(g.fs, { now: NOW });
  assert.equal(whole.nodes.length, 7);
  assert.equal(whole.nodes.find((n) => n.title === 'The Boss')!.private, true);

  const d = await buildExport(g.fs, { leaveOutPrivate: true, now: NOW });
  assert.equal(d.privateLeftOut, true);
  assert.equal(d.nodes.length, 6);
  const text = JSON.stringify(d) + toMarkdown(d);
  for (const secret of ['The Boss', 'Secret opinions', 'Argued about scope', g.boss.id]) assert.ok(!text.includes(secret), secret);
  assert.deepEqual(d.nodes.find((n) => n.title === 'Demo')!.quotes.map((q) => q.quote), ['The demo is Friday.']);
});

test('a private area cannot be exported with private things left out, and only areas and groups go on their own', async () => {
  const g = graph();
  g.work.hiddenFrom = ['ai'];
  const invalid = (e: unknown) => e instanceof StorageError && e.code === 'invalid';
  await assert.rejects(buildExport(g.fs, { nodeId: g.work.id, leaveOutPrivate: true }), invalid);
  await assert.rejects(buildExport(g.fs, { nodeId: g.demo.id }), invalid);
  await assert.rejects(buildExport(g.fs, { nodeId: 'n_missing' }), (e) => e instanceof StorageError && e.code === 'not_found');
  // The area's mark covers what is in it.
  const d = await buildExport(g.fs, { leaveOutPrivate: true });
  assert.deepEqual(titles(d), ['Health', 'Sleep by 11']);
});

test('the Markdown reads as a document and notes cannot fake a section', async () => {
  const g = graph();
  const md = toMarkdown(await buildExport(g.fs, { nodeId: g.work.id, now: NOW }));
  assert.match(md, /^# Sidera: Work\n\nExported on 2026-12-13\. 5 things, \d+ links, 3 log entries\./);
  assert.match(md, /\n## Work\n/);
  assert.match(md, /\n### Demo\n\n\*event\*\n\n\\# Plan\nOne full run\.\n/);
  assert.match(md, /- part of: Work\n/);
  assert.match(md, /- Sleep by 11 → supports: this \(rested\)\n/);
  assert.match(md, /- 2026-12-12: Full run \(19 min\)\n/);
  assert.match(md, /> The demo is Friday\.\n>\n> from journal\n/);
  assert.match(md, /\*person, private\*/);
});

test('the file is named after what was asked for, in either format', async () => {
  const g = graph();
  const area = await buildExport(g.fs, { nodeId: g.health.id, now: NOW });
  assert.equal(exportFile(area, 'markdown').filename, 'sidera-health-2026-12-13.md');
  const json = exportFile(await buildExport(g.fs, { now: NOW }), 'json');
  assert.equal(json.filename, 'sidera-everything-2026-12-13.json');
  assert.equal((JSON.parse(json.body) as GraphExport).nodes.length, 7);
  g.health.title = 'Santé & “soins” / 2';
  assert.equal(exportFile(await buildExport(g.fs, { nodeId: g.health.id, now: NOW }), 'markdown').filename, 'sidera-sante-soins-2-2026-12-13.md');
  g.health.title = '健康';
  assert.equal(exportFile(await buildExport(g.fs, { nodeId: g.health.id, now: NOW }), 'markdown').filename, 'sidera-area-2026-12-13.md');
});

test('GET /api/export downloads the file from a real database', async () => {
  await withStorage(async ({ storage }) => {
    const app = buildApp({ storage });
    const work = (await storage.listNodes({ kind: 'area' })).find((a) => a.title === 'Work')!;
    await storage.applyChange({
      actor: 'user',
      summary: 'Add a task',
      ops: [
        { op: 'createNode', tempId: 'tmp:t', title: 'Send the invoice', kind: 'task', status: 'active' },
        { op: 'createLink', from: 'tmp:t', to: work.id, type: 'PART_OF' },
        { op: 'addEntry', nodeId: 'tmp:t', date: '2026-12-10', text: 'Drafted it' },
      ],
    });
    const before = (await storage.listChanges()).length;

    const md = await app.request(`/api/export?node=${work.id}`);
    assert.equal(md.status, 200);
    assert.match(md.headers.get('content-type')!, /^text\/markdown/);
    assert.match(md.headers.get('content-disposition')!, /^attachment; filename="sidera-work-\d{4}-\d{2}-\d{2}\.md"$/);
    const text = await md.text();
    assert.match(text, /### Send the invoice/);
    assert.match(text, /- 2026-12-10: Drafted it/);

    const formatsRes = await app.request('/api/export/formats');
    assert.equal(formatsRes.status, 200);
    const formats = (await formatsRes.json()) as ExportFormatInfo[];
    assert.deepEqual(formats.map((f) => f.id), ['markdown', 'json', 'csv']);

    const csvRes = await app.request(`/api/export?node=${work.id}&format=csv`);
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.headers.get('content-type')!, /^text\/csv/);
    assert.match(csvRes.headers.get('content-disposition')!, /^attachment; filename="sidera-work-\d{4}-\d{2}-\d{2}\.csv"$/);
    const csvBytes = new Uint8Array(await csvRes.arrayBuffer());
    assert.deepEqual([...csvBytes.slice(0, 3)], [0xef, 0xbb, 0xbf], 'UTF-8 BOM for spreadsheets');
    const csvText = new TextDecoder('utf-8').decode(csvBytes);
    assert.match(csvText, /^date,area,node,kind,status,value,unit,text,node_id\n/);
    assert.match(csvText, /2026-12-10,Work,Send the invoice,task,active,,,Drafted it,/);

    const json = await app.request('/api/export?format=json');
    const data = (await json.json()) as GraphExport;
    assert.ok(data.nodes.some((n) => n.title === 'Send the invoice' && n.areaId === work.id));
    assert.ok(data.nodes.some((n) => n.title === 'Health'), 'the whole graph');

    for (const bad of ['format=pdf', 'private=no']) {
      const res = await app.request(`/api/export?${bad}`);
      assert.equal(res.status, 400, bad);
      assert.equal(((await res.json()) as ApiError).code, 'invalid');
    }
    assert.equal((await app.request('/api/export?node=n_missing')).status, 404);
    assert.equal((await storage.listChanges()).length, before, 'exporting writes nothing');
  });
});

test('CSV export builds a spreadsheet table of log entries and numbers, oldest first', async () => {
  const g = graph();
  const loose = g.fs.addNode({ title: 'Run, "morning"\nloop', kind: 'habit', status: 'active' });
  g.fs.addEntry(loose.id, '2026-12-05', 'Cold, "windy"\n5k', 0, 'km');
  g.fs.addEntry(g.acme.id, '2026-12-03', 'Kickoff call', -2.5, 'hrs');

  const csvFile = exportFile(await buildExport(g.fs, { now: NOW }), 'csv');
  assert.equal(csvFile.filename, 'sidera-everything-2026-12-13.csv');
  assert.equal(csvFile.contentType, 'text/csv; charset=utf-8');
  assert.ok(csvFile.body.startsWith('\uFEFFdate,area,node,kind,status,value,unit,text,node_id\n'));

  const body = csvFile.body.slice(1);
  // Check chronological order: 12-01, 12-02 (Boss), 12-03 (Acme in group -> area Work), 12-05 (no area), 12-12.
  const idx01 = body.indexOf('2026-12-01,Work,Demo,event,,');
  const idx02 = body.indexOf('2026-12-02,Work,The Boss,person,,');
  const idx03 = body.indexOf('2026-12-03,Work,Acme,project,,');
  const idx05 = body.indexOf('2026-12-05,,"Run, ""morning""\nloop",habit,active,0,km,"Cold, ""windy""\n5k",');
  const idx12 = body.indexOf('2026-12-12,Work,Demo,event,,19,min,Full run,');
  assert.ok(idx01 >= 0 && idx02 > idx01 && idx03 > idx02 && idx05 > idx03 && idx12 > idx05);
  assert.ok(body.includes(',-2.5,hrs,Kickoff call,'));

  // Leaving out private things drops The Boss's entry from the CSV as well.
  const safeCsv = toCsv(await buildExport(g.fs, { leaveOutPrivate: true, now: NOW }));
  assert.ok(!safeCsv.includes('The Boss'));
  assert.ok(!safeCsv.includes('Argued about scope'));

  // Empty log produces a valid header-only CSV.
  const emptyFs = new FakeStorage(['Health']);
  assert.equal(toCsv(await buildExport(emptyFs, { now: NOW })), '\uFEFFdate,area,node,kind,status,value,unit,text,node_id\n');
});

test('a new export format is one registerExporter call and works through GET /api/export', async () => {
  await withStorage(async ({ storage }) => {
    registerExporter({
      id: 'tsv',
      label: 'TSV',
      hint: 'Tab-separated log.',
      extension: '.tsv',
      contentType: 'text/tab-separated-values; charset=utf-8',
      render: (d) => d.nodes.map((n) => `${n.id}\t${n.title}`).join('\n') + '\n',
    });
    assert.ok(listExporters().some((e) => e.id === 'tsv' && e.label === 'TSV'));

    const app = buildApp({ storage });
    const formatsRes = await app.request('/api/export/formats');
    const formats = (await formatsRes.json()) as ExportFormatInfo[];
    assert.ok(formats.some((f) => f.id === 'tsv'));

    const tsvRes = await app.request('/api/export?format=tsv');
    assert.equal(tsvRes.status, 200);
    assert.match(tsvRes.headers.get('content-type')!, /^text\/tab-separated-values/);
    assert.match(tsvRes.headers.get('content-disposition')!, /^attachment; filename="sidera-everything-\d{4}-\d{2}-\d{2}\.tsv"$/);
    assert.match(await tsvRes.text(), /\tHealth\n/);

    // Re-registering replaces the existing exporter rather than duplicating it.
    registerExporter({
      id: 'TSV',
      label: 'TSV2',
      hint: 'Updated.',
      extension: 'tsv',
      contentType: 'text/tab-separated-values; charset=utf-8',
      render: () => 'ok\n',
    });
    assert.equal(listExporters().filter((e) => e.id === 'tsv').length, 1);
    assert.equal(listExporters().find((e) => e.id === 'tsv')?.label, 'TSV2');

    assert.throws(() => registerExporter({ id: ' ', label: 'X', hint: 'X', extension: 'x', contentType: 'text/plain', render: () => '' }), StorageError);
    assert.throws(() => registerExporter({ id: 'bad', label: 'X', hint: 'X', extension: '.', contentType: 'text/plain', render: () => '' }), StorageError);
  });
});
