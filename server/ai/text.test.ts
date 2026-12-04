import './testing/env.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addDays, chunkText, findQuote, isDate, newProposalId, newThreadId } from './text.ts';

test('findQuote ignores whitespace and quote-mark style and returns the source wording', () => {
  const src = 'She said “use a linter,\n not a riddle” and left.';
  assert.equal(findQuote(src, 'use a linter, not a riddle'), 'use a linter,\n not a riddle');
  assert.equal(findQuote(src, '"use a linter,   not a riddle"'), '“use a linter,\n not a riddle”');
});

test('findQuote: curly and straight quotes match each other', () => {
  assert.ok(findQuote("it's fine", 'it’s fine'));
  assert.ok(findQuote('say “hi” now', 'say "hi" now'));
  assert.equal(findQuote('abc def', 'abc xyz'), null);
  assert.equal(findQuote('abc def', ''), null);
  assert.equal(findQuote('abc def', null), null);
});

test('chunkText: short text stays whole; long text splits on paragraphs within the limit', () => {
  assert.deepEqual(chunkText('hello', 100), ['hello']);
  const paras = Array.from({ length: 40 }, (_, i) => `Paragraph ${i} ` + 'word '.repeat(40).trim());
  const text = paras.join('\n\n');
  const pieces = chunkText(text, 1000);
  assert.ok(pieces.length > 1);
  for (const p of pieces) assert.ok(p.length <= 1000, `piece of ${p.length}`);
  // nothing lost, nothing cut mid-paragraph
  assert.equal(pieces.join('\n\n'), text);
});

test('chunkText: one huge paragraph is still split under the limit', () => {
  const text = 'Sentence number one is here. '.repeat(500);
  const pieces = chunkText(text, 2000);
  assert.ok(pieces.length >= 7);
  for (const p of pieces) assert.ok(p.length <= 2000);
  assert.equal(pieces.join(' ').replace(/\s+/g, ' '), text.trim().replace(/\s+/g, ' '));
});

test('ids and dates', () => {
  assert.match(newProposalId(), /^p_[a-z0-9]{8}$/);
  assert.match(newThreadId(), /^t_[a-z0-9]{8}$/);
  assert.ok(isDate('2026-11-25'));
  assert.ok(!isDate('2026-13-01'));
  assert.ok(!isDate('2026-02-30'));
  assert.ok(!isDate('tomorrow'));
  assert.equal(addDays('2026-11-25', -6), '2026-11-19');
});
