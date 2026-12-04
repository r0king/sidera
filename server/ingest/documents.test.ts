import '../ai/testing/env.ts';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { AiError } from '../ai/errors.ts';
import { htmlToText } from './documents.ts';
import { extractFile, readSource, supportedExtensions } from './readers.ts';

// ---------------------------------------------------------------- made-up files, built in memory

/** A one-file PDF with real text on each page, or pages with nothing on them. */
function makePdf(pages: string[]): Uint8Array {
  const objects: string[] = [];
  const kids = pages.map((_, i) => `${3 + i * 2} 0 R`).join(' ');
  objects.push('<< /Type /Catalog /Pages 2 0 R >>');
  objects.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  const fontId = 3 + pages.length * 2;
  pages.forEach((text, i) => {
    const lines = text.split('\n').filter(Boolean);
    const stream = lines.length
      ? `BT /F1 12 Tf 72 720 Td 14 TL ${lines.map((l) => `(${l.replace(/[\\()]/g, '\\$&')}) Tj T*`).join(' ')} ET`
      : '';
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${4 + i * 2} 0 R /Resources << /Font << /F1 ${fontId} 0 R >> >> >>`);
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

/** A minimal .docx: a heading, a paragraph, a two-item list and a small table. */
async function makeDocx(): Promise<Uint8Array> {
  const require = createRequire(import.meta.url);
  const JSZip = require('jszip');
  const zip = new JSZip();
  const p = (text: string, style?: string, list = false) =>
    `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${list ? '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>' : ''}</w:pPr><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
  const cell = (text: string) => `<w:tc>${p(text)}</w:tc>`;
  zip.file('[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
    + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
    + '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
    + '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>');
  zip.file('_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/_rels/document.xml.rels',
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
    + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>');
  zip.file('word/styles.xml',
    '<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
    + '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>');
  zip.file('word/numbering.xml',
    '<?xml version="1.0" encoding="UTF-8"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
    + '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>'
    + '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>');
  zip.file('word/document.xml',
    '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
    + p('Garden plan', 'Heading1') + p('Tomatoes go in after the last frost &amp; before June.')
    + p('Buy seed trays', undefined, true) + p('Ask Priya about compost', undefined, true)
    + `<w:tbl><w:tr>${cell('Bed')}${cell('Crop')}</w:tr><w:tr>${cell('North')}${cell('Beans')}</w:tr></w:tbl>`
    + '</w:body></w:document>');
  return zip.generateAsync({ type: 'uint8array' });
}

const isInvalid = (re: RegExp) => (e: unknown) => e instanceof AiError && e.code === 'invalid' && e.status === 400 && re.test(e.message);

// ---------------------------------------------------------------- tests

test('the readers list every supported type', () => {
  const exts = supportedExtensions();
  for (const e of ['.txt', '.md', '.markdown', '.pdf', '.docx', '.doc', '.html', '.htm']) assert.ok(exts.includes(e), e);
});

test('PDF: text comes out page by page, in order', async () => {
  const pdf = makePdf(['Quarterly review\nRevenue grew 12 percent (north region).', 'Next steps\nHire two engineers by March.']);
  const { text, reader } = await extractFile(pdf, 'Review.PDF');
  assert.equal(reader, 'PDF');
  assert.match(text, /Quarterly review/);
  assert.match(text, /Revenue grew 12 percent \(north region\)\./);
  assert.ok(text.indexOf('Quarterly review') < text.indexOf('Next steps'));
  assert.match(text, /Hire two engineers by March\./);
  assert.ok(!text.includes('\r'));
});

test('PDF: a scan with no text, and a file that is not a PDF, are refused in plain words', async () => {
  await assert.rejects(extractFile(makePdf(['', '']), 'scan.pdf'), isInvalid(/no text in it \(2 pages\).*scan/));
  await assert.rejects(extractFile(new TextEncoder().encode('this is not a pdf at all'), 'fake.pdf'), isInvalid(/could not open this PDF/));
});

test('Word .docx: headings, paragraphs, list items and table rows keep their structure', async () => {
  const { text, reader } = await extractFile(await makeDocx(), 'plan.docx');
  assert.equal(reader, 'Word');
  assert.match(text, /^# Garden plan$/m);
  assert.match(text, /Tomatoes go in after the last frost & before June\./);
  assert.match(text, /^- Buy seed trays$/m);
  assert.match(text, /^- Ask Priya about compost$/m);
  assert.match(text, /^\| Bed \| Crop \|$/m);
  assert.match(text, /^\| North \| Beans \|$/m);
});

test('Word: a file that is not a real document is refused in plain words', async () => {
  await assert.rejects(extractFile(new TextEncoder().encode('not a zip'), 'broken.docx'), isInvalid(/could not open this Word file/));
  await assert.rejects(extractFile(new TextEncoder().encode('not an old word file'), 'broken.doc'), isInvalid(/could not open this Word file/));
});

test('HTML: tags go, structure and entities stay, scripts and styles are dropped', async () => {
  const html = '<html><head><title>x</title><style>p{color:red}</style></head><body><h2>Trip&nbsp;notes</h2>'
    + '<p>Left at 9&#58;30 &amp; arrived by noon.<br>Lunch was &quot;fine&quot;.</p><script>alert(1)</script>'
    + '<ul><li>Pack boots</li><li>Call Sam</li></ul><table><tr><th>Day</th><th>Km</th></tr><tr><td>Sat</td><td>14</td></tr></table></body></html>';
  const text = htmlToText(html);
  assert.equal(text, '## Trip notes\n\nLeft at 9:30 & arrived by noon.\nLunch was "fine".\n\n- Pack boots\n- Call Sam\n\n| Day | Km |\n| Sat | 14 |');
  const viaFile = await extractFile(new TextEncoder().encode(html), 'trip.htm');
  assert.equal(viaFile.text, text);
  assert.equal(viaFile.reader, 'Web page');
});

test('text files go through the same door; bytes that are not text are refused', async () => {
  const r = await extractFile(new TextEncoder().encode('﻿line one\r\nline two'), 'notes.txt');
  assert.deepEqual(r, { text: 'line one\nline two', reader: 'Plain text' });
  await assert.rejects(extractFile(new Uint8Array([0xff, 0xfe, 0x00, 0xd8]), 'odd.md'), isInvalid(/not text Sidera can read/));
  await assert.rejects(extractFile(new Uint8Array([1, 2, 3]), 'photo.png'), isInvalid(/cannot read "\.png" files/));
});

test('text already taken out of a document is only cleaned when it is ingested under that filename', () => {
  assert.equal(readSource('Quarterly review\r\nRevenue grew', 'Review.pdf'), 'Quarterly review\nRevenue grew');
  assert.equal(readSource('# Garden plan', 'plan.docx'), '# Garden plan');
});
