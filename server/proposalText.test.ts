// Plain wording for accepted proposals (web/src/proposalText.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acceptToastText } from '../web/src/proposalText.ts';

test('acceptToastText counts added nodes, links and log entries with singular and plural wording', () => {
  assert.equal(acceptToastText({ nodes: 1, links: 0, entries: 0 }, 'ingest'), 'Added 1 thing.');
  assert.equal(acceptToastText({ nodes: 4, links: 5, entries: 3 }, 'ingest'), 'Added 12 things.');
  assert.equal(acceptToastText({ nodes: 0, links: 2, entries: 1 }, 'talk'), 'Added 3 things.');
  assert.equal(acceptToastText({ nodes: 0, links: 0, entries: 1 }, 'capture'), 'Added 1 thing.');
});

test('acceptToastText describes organise moves and groups cleanly', () => {
  assert.equal(acceptToastText({ nodes: 2, links: 10, entries: 0 }, 'organise'), 'Moved 10 things into groups.');
  assert.equal(acceptToastText({ nodes: 1, links: 1, entries: 0 }, 'organise'), 'Moved 1 thing into groups.');
  assert.equal(acceptToastText({ nodes: 2, links: 0, entries: 0 }, 'organise'), 'Added 2 groups.');
});

test('acceptToastText falls back to edits or a generic line when nothing new was created', () => {
  assert.equal(
    acceptToastText({ nodes: 0, links: 0, entries: 0 }, 'ingest', [{ op: 'updateNode', id: 'n_1', patch: { notes: 'hi' } }]),
    'Saved 1 edit.',
  );
  assert.equal(
    acceptToastText(
      { nodes: 0, links: 0, entries: 0 },
      'ask',
      [
        { op: 'updateNode', id: 'n_1', patch: { title: 'A' } },
        { op: 'updateLink', id: 'l_1', patch: { note: 'B' } },
      ],
    ),
    'Saved 2 edits.',
  );
  assert.equal(acceptToastText({ nodes: 0, links: 0, entries: 0 }, 'ingest', []), 'Changes written.');
});
