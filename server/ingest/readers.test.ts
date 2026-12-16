import '../ai/testing/env.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AiError } from '../ai/errors.ts';
import { readSource, registerReader, supportedExtensions } from './readers.ts';

test('pasted text (no filename): line endings normalised, BOM and NULs stripped', () => {
  assert.equal(readSource('﻿one\r\ntwo\rthree\u0000\n'), 'one\ntwo\nthree\n');
});

test('.txt and .md are read; Markdown is kept as is apart from line endings and BOM', () => {
  const md = '﻿# Title\r\n\r\n| a | b |\r\n|---|---|\r\n| 1 | 2 |\r\n\r\n- item\r\n';
  assert.equal(readSource(md, 'notes.md'), '# Title\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n- item\n');
  assert.equal(readSource('a\r\nb', 'NOTES.TXT'), 'a\nb');
  assert.equal(readSource('x', 'x.markdown'), 'x');
});

test('an unsupported extension is invalid/400 and names the supported types', () => {
  try {
    readSource('PK', 'file.xlsx');
    assert.fail('should throw');
  } catch (e) {
    assert.ok(e instanceof AiError);
    assert.equal(e.code, 'invalid');
    assert.equal(e.status, 400);
    assert.match(e.message, /\.pdf/);
    assert.match(e.message, /\.txt/);
    assert.match(e.message, /\.md/);
  }
  assert.throws(() => readSource('x', 'README'), (e: AiError) => e.code === 'invalid');
});

test('a new reader is one registerReader call', () => {
  registerReader({ name: 'Custom', extensions: ['.custom'], read: (t) => t.split('\n').map((l) => l.replace(/,/g, ' | ')).join('\n') });
  assert.equal(readSource('a,b\nc,d', 'x.custom'), 'a | b\nc | d');
  assert.ok(supportedExtensions().includes('.custom'));
});
