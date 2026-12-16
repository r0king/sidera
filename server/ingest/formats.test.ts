import '../ai/testing/env.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AiError } from '../ai/errors.ts';
import { extractFile, readSource, supportedExtensions } from './readers.ts';

const enc = (s: string) => new TextEncoder().encode(s);
const isInvalid = (re: RegExp) => (e: unknown) => e instanceof AiError && e.code === 'invalid' && e.status === 400 && re.test(e.message);

test('supportedExtensions includes CSV, TSV, JSON, JSONL and EML', () => {
  const exts = supportedExtensions();
  for (const e of ['.csv', '.tsv', '.json', '.jsonl', '.eml']) assert.ok(exts.includes(e), e);
});

test('CSV: parses quotes, embedded commas and newlines, ragged rows, pipes and BOM into a Markdown table', async () => {
  const csv = '\uFEFFDate,Activity,"Notes, raw",Rating\r\n'
    + '2026-12-01,"Run, 5k","Felt ""steady""\nafter rain",4|5\r\n'
    + ',,,\r\n'
    + '2026-12-02,Walk\r\n';
  const { text, reader } = await extractFile(enc(csv), 'runs.CSV');
  assert.equal(reader, 'CSV table');
  assert.equal(text, [
    '| Date | Activity | Notes, raw | Rating |',
    '| --- | --- | --- | --- |',
    '| 2026-12-01 | Run, 5k | Felt "steady" after rain | 4\\|5 |',
    '| 2026-12-02 | Walk |  |  |',
  ].join('\n'));
  // Ingesting the extracted text again keeps it intact without re-parsing.
  assert.equal(readSource(text, 'runs.csv'), text);
});

test('TSV: handles tabs, unquoted mid-field quotes, and quoted tabs', async () => {
  const tsv = 'Item\tNote\tQty\nCoffee\tshe said "strong"\t2\n"Tea\tgreen"\tloose leaf\t1\n';
  const { text, reader } = await extractFile(enc(tsv), 'pantry.tsv');
  assert.equal(reader, 'TSV table');
  assert.equal(text, [
    '| Item | Note | Qty |',
    '| --- | --- | --- |',
    '| Coffee | she said "strong" | 2 |',
    '| Tea green | loose leaf | 1 |',
  ].join('\n'));
});

test('CSV/TSV: empty tables and invalid UTF-8 are refused in plain words', async () => {
  await assert.rejects(extractFile(enc('\n  , \n'), 'empty.csv'), isInvalid(/no rows/));
  await assert.rejects(extractFile(new Uint8Array([0xff, 0xfe, 0x00, 0xd8]), 'bad.tsv'), isInvalid(/not UTF-8/));
});

test('JSON: formats notes, keeps 0 and false, drops null/empty, and handles BOM', async () => {
  const json = '\uFEFF' + JSON.stringify([
    {
      title: 'Morning routine',
      date: '2026-12-10',
      tags: ['health', 'habit'],
      retries: 0,
      done: false,
      archived: null,
      emptyList: [],
      notes: 'Walked 4 km before breakfast.\nSlept seven hours and felt focused.',
    },
    {
      name: 'Call Sam',
      meta: { area: 'Family', priority: 1 },
    },
  ]);
  const { text, reader } = await extractFile(enc(json), 'notes.json');
  assert.equal(reader, 'JSON notes');
  assert.match(text, /^## Morning routine$/m);
  assert.match(text, /^date: 2026-12-10$/m);
  assert.match(text, /^tags: health, habit$/m);
  assert.match(text, /^retries: 0$/m);
  assert.match(text, /^done: false$/m);
  assert.ok(!text.includes('archived'));
  assert.ok(!text.includes('emptyList'));
  assert.match(text, /Walked 4 km before breakfast\.\nSlept seven hours and felt focused\./);
  assert.match(text, /\n---\n/);
  assert.match(text, /^## Call Sam$/m);
  assert.match(text, /^### meta$/m);
  assert.match(text, /^area: Family$/m);
  assert.equal(readSource(text, 'notes.json'), text);
});

test('JSONL: formats one entry per line and skips blank lines', async () => {
  const jsonl = '{"title":"Day 1","note":"Started stretching"}\n\n{"title":"Day 2","note":"Knee felt better"}\n';
  const { text, reader } = await extractFile(enc(jsonl), 'log.jsonl');
  assert.equal(reader, 'JSONL notes');
  assert.match(text, /^## Day 1$/m);
  assert.match(text, /^note: Started stretching$/m);
  assert.match(text, /^## Day 2$/m);
  assert.match(text, /^note: Knee felt better$/m);
});

test('JSON/JSONL: invalid syntax and empty inputs are refused in plain words', async () => {
  await assert.rejects(extractFile(enc('{bad json'), 'broken.json'), isInvalid(/not valid JSON/));
  await assert.rejects(extractFile(enc('{}'), 'empty.json'), isInvalid(/no text/));
  await assert.rejects(extractFile(enc('{"a":1}\n{oops}\n'), 'bad.jsonl'), isInvalid(/line 2 is not valid JSON/));
  await assert.rejects(extractFile(enc('\n  \n'), 'blank.jsonl'), isInvalid(/no entries/));
});

test('EML: reads plain headers, folded headers and RFC 2047 encoded words', async () => {
  const eml = [
    'From: =?UTF-8?Q?Ren=C3=A9?= <rene@example.com>',
    'To: Royal <royal@example.com>',
    'Subject: =?UTF-8?B?Q2Fmw6kgbWVldGluZw==?=',
    '  notes',
    'Date: Tue, 15 Dec 2026 09:30:00 +0000',
    'Content-Type: text/plain; charset="utf-8"',
    '',
    'Let us meet at 10am near the station.',
    '',
    'Cheers,',
    'Rene',
  ].join('\r\n');
  const { text, reader } = await extractFile(enc(eml), 'meet.eml');
  assert.equal(reader, 'Email');
  assert.match(text, /^Subject: Café meeting notes$/m);
  assert.match(text, /^From: René <rene@example\.com>$/m);
  assert.match(text, /^To: Royal <royal@example\.com>$/m);
  assert.match(text, /^Date: Tue, 15 Dec 2026 09:30:00 \+0000$/m);
  assert.match(text, /Let us meet at 10am near the station\./);
  assert.equal(readSource(text, 'meet.eml'), text);
});

test('EML: multipart/alternative prefers plain text, or falls back to HTML converted to Markdown', async () => {
  const both = [
    'From: sam@example.com',
    'Subject: Weekend hike',
    'MIME-Version: 1.0',
    'Content-Type: multipart/alternative; boundary="alt123"',
    '',
    '--alt123',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'Plain trail notes here.',
    '--alt123',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<h1>HTML version</h1><p>Should not duplicate.</p>',
    '--alt123--',
  ].join('\r\n');
  const resBoth = await extractFile(enc(both), 'hike.eml');
  assert.match(resBoth.text, /Plain trail notes here\./);
  assert.ok(!resBoth.text.includes('Should not duplicate'));

  const htmlOnly = [
    'From: sam@example.com',
    'Subject: Trip plan',
    'MIME-Version: 1.0',
    'Content-Type: multipart/alternative; boundary="b2"',
    '',
    '--b2',
    'Content-Type: text/plain; charset=utf-8',
    '',
    '   ',
    '--b2',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<h2>Route</h2><ul><li>North ridge</li><li>Camp by lake</li></ul>',
    '--b2--',
  ].join('\r\n');
  const resHtml = await extractFile(enc(htmlOnly), 'trip.eml');
  assert.match(resHtml.text, /^## Route$/m);
  assert.match(resHtml.text, /^- North ridge$/m);
});

test('EML: decodes quoted-printable, iso-8859-1, base64, attachments and embedded message/rfc822', async () => {
  const qpLatin1 = 'Caf=E9 at =\r\n9pm.\r\n';
  const b64Utf8 = Buffer.from('Second note — all clear.', 'utf8').toString('base64');
  const eml = Buffer.from([
    'From: alex@example.com',
    'Subject: Receipts and forward',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="mix99"',
    '',
    '--mix99',
    'Content-Type: text/plain; charset=iso-8859-1',
    'Content-Transfer-Encoding: quoted-printable',
    '',
    qpLatin1,
    '--mix99',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64Utf8,
    '--mix99',
    'Content-Type: message/rfc822',
    '',
    'From: boss@example.com',
    'Subject: Earlier note',
    '',
    'Please archive this.',
    '--mix99',
    'Content-Type: application/pdf; name="receipt.pdf"',
    'Content-Disposition: attachment; filename="receipt.pdf"',
    'Content-Transfer-Encoding: base64',
    '',
    'JVBERi0xLjQK',
    '--mix99--',
  ].join('\r\n'), 'latin1');

  const { text } = await extractFile(eml, 'bundle.eml');
  assert.match(text, /Café at 9pm\./);
  assert.match(text, /Second note — all clear\./);
  assert.match(text, /Subject: Earlier note/);
  assert.match(text, /Please archive this\./);
  assert.match(text, /Attachments: receipt\.pdf/);
  assert.ok(!text.includes('JVBERi0xLjQK'));
});

test('EML: non-email files are refused in plain words', async () => {
  await assert.rejects(extractFile(enc('just some random text without headers'), 'bad.eml'), isInvalid(/does not look like a saved \.eml/));
});
