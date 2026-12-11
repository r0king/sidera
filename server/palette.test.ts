// The command palette's action matching (web/src/paletteMatch.ts): what typed text finds which action, and in what order.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actionScore, matchActions } from '../web/src/paletteMatch.ts';

const ACTIONS = [
  { label: 'Go to Talk', keywords: 'chat conversation' },
  { label: 'Go to Inbox', keywords: 'review proposals waiting' },
  { label: 'Add something', keywords: 'capture paste write note new' },
  { label: 'Open History', keywords: 'changes undo' },
  { label: 'Undo last change' },
  { label: 'Inbox rules' },
];

test('empty text lists every action in the given order', () => {
  assert.deepEqual(
    matchActions('', ACTIONS).map((a) => a.label),
    ACTIONS.map((a) => a.label),
  );
  assert.deepEqual(matchActions('   ', ACTIONS, 2).length, 2);
});

test('each typed word has to start a word of the label or keywords', () => {
  assert.equal(actionScore('inb', ACTIONS[1]), 1);
  assert.equal(actionScore('go inb', ACTIONS[1]), 1);
  assert.equal(actionScore('nbox', ACTIONS[1]), null, 'the middle of a word does not count');
  assert.equal(actionScore('inbox xyz', ACTIONS[1]), null, 'every word must match');
  assert.equal(actionScore('capture', ACTIONS[2]), 2, 'a keyword-only match ranks last');
  assert.equal(actionScore('UNDO', ACTIONS[4]), 0, 'case does not matter');
});

test('a label that starts with the text comes first, then label words, then keywords', () => {
  const got = matchActions('undo', ACTIONS).map((a) => a.label);
  assert.deepEqual(got, ['Undo last change', 'Open History']);
  const inbox = matchActions('inbox', ACTIONS).map((a) => a.label);
  assert.deepEqual(inbox, ['Inbox rules', 'Go to Inbox']);
});

test('the limit keeps only the best few', () => {
  assert.deepEqual(
    matchActions('go', ACTIONS, 1).map((a) => a.label),
    ['Go to Talk'],
  );
  assert.deepEqual(matchActions('nothing like this', ACTIONS), []);
});

test('letters with accents and digits are words too', () => {
  assert.equal(actionScore('café', { label: 'Open Café notes' }), 1);
  assert.equal(actionScore('3d', { label: 'Show the 3D map' }), 1);
});
