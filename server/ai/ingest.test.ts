import './testing/env.ts';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { Proposal } from '../../shared/types.ts';
import { AiError } from './errors.ts';
import { answerQuestions, failStaleRunning, startCapture, startIngest } from './ingest.ts';
import { acceptProposal, discardProposal, getProposal } from './proposals.ts';
import { brain, counts, finished, sampleProposal, SAMPLE_TEXT, setLimits } from './testing/brain.ts';
import { FakeStorage } from './testing/fake-storage.ts';
import { clearProviders, scripted, useMock } from './testing/mock-model.ts';
import type { ProposeInput } from './tools/propose-schema.ts';

let storage: FakeStorage;
beforeEach(() => {
  storage = new FakeStorage();
  setLimits({ maxSteps: 24, maxOutputTokens: 16000, chunkChars: 24000, secondLooks: 0 });
});

async function ingest(text: string, input: { title?: string; filename?: string } = {}) {
  const started = await startIngest(storage, { text, ...input });
  return { ...started, proposal: await finished(storage, started.proposalId) };
}

test('no provider: ingest fails at once with no_provider and stores nothing', async () => {
  clearProviders();
  await assert.rejects(startIngest(storage, { text: 'hello' }), (e: AiError) => e.code === 'no_provider' && e.status === 409);
  assert.equal(storage.sources.size, 0);
  assert.equal((await storage.listDocs('proposals')).length, 0);
});

test('full ingest with a questions round: asks once, stops at "questions", continues after answers', async () => {
  const m = scripted(brain({ questions: ['Does "Sam" mean you?', 'When is "Monday"?'], propose: () => sampleProposal() }));
  useMock({ m: m.model });

  const started = await startIngest(storage, { text: SAMPLE_TEXT, title: 'Coaching call' });
  assert.match(started.proposalId, /^p_[a-z0-9]{8}$/);
  assert.equal(started.duplicate, false);
  // returned at once with a saved, running proposal
  const first = await finished(storage, started.proposalId);
  assert.equal(first.status, 'questions');
  assert.equal(first.kind, 'ingest');
  assert.equal(first.sourceId, started.sourceId);
  assert.equal(first.sourceTitle, 'Coaching call');
  assert.deepEqual(first.questions.map((q) => [q.id, q.answer]), [['q1', null], ['q2', null]]);
  assert.equal(first.items.length, 0);
  assert.equal((await storage.getSource(started.sourceId))?.text, SAMPLE_TEXT);

  const updated = await answerQuestions(storage, started.proposalId, { q1: 'Yes, Sam is me.', q2: '2026-11-23' });
  assert.equal(updated.status, 'running');
  const done = await finished(storage, started.proposalId);
  assert.equal(done.status, 'ready');
  assert.equal(done.error, null);
  assert.equal(done.progress, null);
  assert.deepEqual(done.questions.map((q) => q.answer), ['Yes, Sam is me.', '2026-11-23']);

  // the answers and today's date reached the model; questions were asked exactly once
  const proposePass = m.calls.filter((c) => c.tools.includes('propose_changes'));
  assert.ok(proposePass.length >= 2);
  assert.match(proposePass[0].prompt, /Yes, Sam is me\./);
  assert.match(proposePass[0].prompt, /Today is \d{4}-\d{2}-\d{2}/);
  assert.equal(m.calls.filter((c) => c.tools.includes('ask_user')).length, 1);
  assert.ok(!proposePass[0].tools.includes('ask_user'));

  // usage and steps recorded
  assert.ok(done.usage);
  assert.equal(done.usage.inputTokens, 100 * m.calls.length);
  assert.equal(done.usage.outputTokens, 20 * m.calls.length);
  assert.ok(done.usage.steps >= 3);

  // answering twice is a conflict
  await assert.rejects(answerQuestions(storage, started.proposalId, {}), (e: AiError) => e.code === 'conflict' && e.status === 409);
});

test('no questions: goes straight to the proposal; items have server-built labels, groups, selected, unique ids', async () => {
  useMock({ m: scripted(brain({ propose: () => sampleProposal() })).model });
  const { proposal } = await ingest(SAMPLE_TEXT);
  assert.equal(proposal.status, 'ready');
  const labels = proposal.items.map((i) => `${i.group}|${i.label}`);
  assert.ok(labels.includes('node|New habit: Weekly review'), labels.join('\n'));
  assert.ok(labels.includes('node|New practice: Sunday slot'));
  assert.ok(labels.includes('link|Sunday slot —ADDRESSES→ Weekly review'));
  assert.ok(labels.includes('link|Weekly review —SUPPORTS→ Garden project'));
  assert.ok(labels.includes('link|Weekly review —PART_OF→ Growth'), 'area becomes a PART_OF link');
  assert.ok(labels.includes('link|Garden project —PART_OF→ Work'));
  assert.ok(labels.includes('entry|Log on Weekly review, 2026-11-24: Coaching call: the review keeps slipping.'));
  assert.equal(new Set(proposal.items.map((i) => i.id)).size, proposal.items.length);
  assert.ok(proposal.items.every((i) => i.selected === true));
  assert.deepEqual(counts(proposal), { nodes: 3, links: 4, entries: 1, edits: 0 });
  const area = proposal.items.find((i) => i.label === 'Weekly review —PART_OF→ Growth')!;
  assert.deepEqual(area.op, { op: 'createLink', from: 'tmp:review', to: storage.byTitle('Growth')!.id, type: 'PART_OF' });
  // nothing was written by ingest itself
  assert.equal(storage.applied.length, 0);
  assert.equal(storage.count().nodes, 0);
});

test('quote validation: a quote not in the source is removed and the reason says so; whitespace and quote marks are forgiven', async () => {
  const p = sampleProposal();
  p.newNodes![0].quote = 'the weekly review habit  keeps slipping\nbecause it has no fixed slot'; // whitespace differs
  p.newNodes![1].quote = 'Put the review on Saturday morning'; // invented
  p.newNodes![2].quote = 'ship the “garden project'; // not present at all (stray quote mark)
  p.links![0].quote = '“Put the review on Sunday evening, before dinner,” she said'; // curly vs straight
  useMock({ m: scripted(brain({ propose: () => p })).model });
  const { proposal } = await ingest(SAMPLE_TEXT);
  const byLabel = (l: string) => proposal.items.find((i) => i.label === l)!;

  const review = byLabel('New habit: Weekly review');
  assert.equal(review.quote, 'the weekly review habit keeps slipping because it has no fixed slot');

  const sunday = byLabel('New practice: Sunday slot');
  assert.equal(sunday.quote, null);
  assert.match(sunday.reason!, /not found in the source/);
  assert.match(sunday.reason!, /The fix the coach gave\./);
  assert.equal((sunday.op as any).cite, undefined);

  assert.equal(byLabel('New project: Garden project').quote, null);
  assert.equal(byLabel('Sunday slot —ADDRESSES→ Weekly review').quote, '"Put the review on Sunday evening, before dinner," she said');
});

test('items the server cannot resolve or shape are dropped', async () => {
  const p: ProposeInput = {
    newNodes: [{ ref: 'tmp:a', title: 'Alpha', kind: 'note' }, { ref: 'tmp:blank', title: '   ', kind: 'note' }],
    links: [
      { from: 'tmp:a', to: 'tmp:ghost', type: 'RELATES_TO' },
      { from: 'tmp:a', to: 'n_doesnotexist', type: 'RELATES_TO' },
      { from: 'tmp:a', to: 'tmp:a', type: 'RELATES_TO' },
      { from: 'tmp:a', to: storage.byTitle('Work')!.id, type: '' },
      { from: 'tmp:a', to: storage.byTitle('Work')!.id, type: 'part of' }, // fine: normalised to PART_OF
    ],
    entries: [
      { node: 'tmp:a', date: 'tomorrow', text: 'bad date' },
      { node: 'tmp:nope', date: '2026-11-25', text: 'bad node' },
      { node: 'tmp:a', date: '2026-11-25', text: '   ' },
      { node: 'tmp:a', date: '2026-11-25', text: 'ok' },
    ],
    edits: [{ id: 'n_missing', status: 'done' }],
  };
  useMock({ m: scripted(brain({ propose: () => p })).model });
  const { proposal } = await ingest('alpha text');
  assert.equal(proposal.status, 'ready');
  assert.deepEqual(proposal.items.map((i) => i.label), ['New note: Alpha', 'Alpha —PART_OF→ Work', 'Log on Alpha, 2026-11-25: ok']);
  assert.equal((proposal.items[2].op as any).value, null);
});

test('a "new" node whose title matches an existing node becomes a citation on it; nothing to add means dropped', async () => {
  const existing = storage.addNode({ title: 'Weekly Review', kind: 'habit', notes: 'old' });
  useMock({ m: scripted(brain({ propose: () => sampleProposal() })).model });
  const { proposal, sourceId } = await ingest(SAMPLE_TEXT);
  assert.ok(!proposal.items.some((i) => i.label === 'New habit: Weekly review'));
  const cite = proposal.items.find((i) => i.op.op === 'addCitation')!;
  assert.equal(cite.group, 'edit');
  assert.deepEqual(cite.op, { op: 'addCitation', nodeId: existing.id, cite: { sourceId, quote: 'the weekly review habit keeps slipping because it has no fixed slot' } });
  // every reference to tmp:review now points at the real id
  const sunday = proposal.items.find((i) => i.label === 'Sunday slot —ADDRESSES→ Weekly Review')!;
  assert.equal((sunday.op as any).to, existing.id);
  const entry = proposal.items.find((i) => i.group === 'entry')!;
  assert.equal((entry.op as any).nodeId, existing.id);
  assert.ok(!JSON.stringify(proposal.items).includes('"tmp:review"'));
});

test('ingesting the same text twice: the second proposal has no new nodes, links or entries', async () => {
  const handler = brain({ propose: () => sampleProposal() });
  useMock({ m: scripted(handler).model });
  const first = await ingest(SAMPLE_TEXT);
  assert.deepEqual(counts(first.proposal), { nodes: 3, links: 4, entries: 1, edits: 0 });
  const accepted = await acceptProposal(storage, first.proposalId, first.proposal.items.map((i) => i.id));
  assert.equal(accepted.proposal.status, 'accepted');
  assert.deepEqual(storage.count(), { nodes: 3, links: 4, entries: 1 });

  const second = await ingest(SAMPLE_TEXT);
  assert.equal(second.duplicate, true);
  assert.equal(second.sourceId, first.sourceId);
  assert.equal(second.proposal.status, 'ready');
  assert.deepEqual(counts(second.proposal), { nodes: 0, links: 0, entries: 0, edits: 0 });
  assert.equal(second.proposal.items.length, 0);
});

test('the same node titles from a different source: only source citations, no new nodes, links or entries', async () => {
  useMock({ m: scripted(brain({ propose: () => sampleProposal() })).model });
  const first = await ingest(SAMPLE_TEXT);
  await acceptProposal(storage, first.proposalId, first.proposal.items.map((i) => i.id));
  const second = await ingest(SAMPLE_TEXT + '\nAn extra line that makes this a different text.');
  assert.equal(second.duplicate, false);
  const c = counts(second.proposal);
  assert.equal(c.nodes + c.links + c.entries, 0);
  assert.ok(second.proposal.items.every((i) => i.op.op === 'addCitation'));
  assert.equal(second.proposal.items.length, 3);
});

test('proposing the same new node twice, or reusing a ref, keeps one', async () => {
  const p: ProposeInput = {
    newNodes: [
      { ref: 'tmp:x', title: 'Cold shower', kind: 'habit' },
      { ref: 'tmp:y', title: ' cold   SHOWER ', kind: 'habit' },
      { ref: 'tmp:x', title: 'Journal', kind: 'habit' },
    ],
    links: [{ from: 'tmp:y', to: 'Journal', type: 'RELATES_TO' }], // tmp:y is an alias of Cold shower; Journal is found by title
  };
  useMock({ m: scripted(brain({ propose: () => p })).model });
  const { proposal } = await ingest('cold shower and journal');
  assert.deepEqual(proposal.items.filter((i) => i.group === 'node').map((i) => i.label), ['New habit: Cold shower', 'New habit: Journal']);
  assert.deepEqual(proposal.items.filter((i) => i.group === 'link').map((i) => i.label), ['Cold shower —RELATES_TO→ Journal']);
});

test('edits to existing nodes: only real changes survive, appended notes keep the old notes', async () => {
  const n = storage.addNode({ title: 'Slow down', kind: 'practice', notes: 'Rejected idea.', status: 'active' });
  const p: ProposeInput = {
    edits: [
      { id: n.id, status: 'rejected', appendNotes: 'Rejected because the person runs on fail-fast.', quote: 'runs on fail-fast', reason: 'Said so.' },
      { id: n.id, kind: 'practice' }, // no change
    ],
  };
  useMock({ m: scripted(brain({ propose: () => p })).model });
  const { proposal } = await ingest('They said slow down was rejected: the person runs on fail-fast.');
  assert.equal(proposal.items.length, 1);
  const edit = proposal.items[0];
  assert.equal(edit.group, 'edit');
  assert.equal(edit.label, 'Edit Slow down: status → rejected, add notes');
  assert.deepEqual((edit.op as any).patch, { status: 'rejected', notes: 'Rejected idea.\n\nRejected because the person runs on fail-fast.' });
  assert.equal(edit.quote, 'runs on fail-fast');
});

test('long text is split on paragraph boundaries and each piece sees what earlier pieces proposed', async () => {
  setLimits({ chunkChars: 1500 });
  const paras = Array.from({ length: 12 }, (_, i) => `Paragraph ${i + 1}: ` + 'The team talked about the roadmap in detail. '.repeat(8).trim());
  const text = paras.join('\n\n');
  assert.ok(text.length > 4000);
  const m = scripted(brain({
    search: 'roadmap',
    propose: (call) => {
      // which piece is this? find the "piece k of n" line
      const k = Number(/piece (\d+) of (\d+)/.exec(call.prompt)![1]);
      const n: ProposeInput = { newNodes: [{ ref: `tmp:p${k}`, title: `Topic ${k}`, kind: 'note', quote: `Paragraph ${k}:` }] };
      if (k > 1) n.links = [{ from: `tmp:p${k}`, to: `tmp:p${k - 1}`, type: 'RELATES_TO' }];
      if (k === 3) n.newNodes!.push({ ref: 'tmp:again', title: 'topic 1', kind: 'note' }); // a duplicate of an earlier piece's node
      return n;
    },
  }));
  useMock({ m: m.model });
  const { proposal } = await ingest(text);
  assert.equal(proposal.status, 'ready');
  const pieces = m.calls.filter((c) => c.tools.includes('propose_changes') && !c.prompt.includes('"tool-result"'));
  assert.ok(pieces.length >= 3, `pieces: ${pieces.length}`);
  for (const c of pieces) assert.ok(c.prompt.length < 1500 * 2 + 20000); // each call sees one piece, not the whole text
  assert.match(pieces[1].prompt, /tmp:p1 — Topic 1/);
  assert.match(pieces[2].prompt, /tmp:p2 — Topic 2/);
  const nodes = proposal.items.filter((i) => i.group === 'node').map((i) => i.label);
  assert.equal(new Set(nodes).size, nodes.length);
  assert.ok(nodes.includes('New note: Topic 1') && nodes.includes('New note: Topic 2') && nodes.includes('New note: Topic 3'));
  assert.ok(!nodes.includes('New note: topic 1'), 'duplicate between pieces is folded');
  // links from piece k reach the node from piece k-1
  assert.ok(proposal.items.some((i) => i.label === 'Topic 2 —RELATES_TO→ Topic 1'));
  assert.ok(proposal.items.some((i) => i.label === 'Topic 3 —RELATES_TO→ Topic 2'));
  assert.equal(proposal.usage!.steps, m.calls.length);
});

test('a 33,000 character transcript is processed in two pieces of 24,000 characters', async () => {
  const lines: string[] = [];
  let i = 0;
  while (lines.join('\n\n').length < 33000) { i++; lines.push(`Speaker ${i % 3}: ` + `We discussed item ${i} and agreed on the next step. `.repeat(6).trim()); }
  const transcript = lines.join('\n\n').slice(0, 33000);
  setLimits({ chunkChars: 24000 });
  const m = scripted(brain({ propose: () => ({ newNodes: [] }) }));
  useMock({ m: m.model });
  const { proposal } = await ingest(transcript);
  assert.equal(proposal.status, 'ready');
  const first = m.calls.filter((c) => c.tools.includes('propose_changes') && !c.prompt.includes('"tool-result"'));
  assert.equal(first.length, 2);
  assert.match(first[0].prompt, /piece 1 of 2/);
  assert.match(first[1].prompt, /piece 2 of 2/);
});

test('an 8,000 character Markdown summary with tables reaches the model intact in one piece', async () => {
  const table = '| Area | Node | Status |\n|---|---|---|\n' + Array.from({ length: 120 }, (_, i) => `| Mind | Thing ${i} | active |`).join('\n');
  const md = `# Summary\n\n${table}\n\n` + 'Some closing words about the plan. '.repeat(60);
  assert.ok(md.length > 4000);
  const m = scripted(brain({ propose: () => ({}) }));
  useMock({ m: m.model });
  const { proposal } = await ingest(md.slice(0, 8000), { filename: 'summary.md' });
  assert.equal(proposal.status, 'ready');
  const call = m.calls.find((c) => c.tools.includes('propose_changes'))!;
  assert.match(call.prompt, /\| Area \| Node \| Status \|\\n\|---\|---\|---\|/);
  assert.doesNotMatch(call.prompt, /piece 1 of/);
  assert.equal((await storage.getSource(proposal.sourceId!))!.kind, 'file');
});

test('accept: ops are ordered nodes first; unticked node drops what depends on it; summary and actor are right', async () => {
  useMock({ m: scripted(brain({ propose: () => sampleProposal() })).model });
  const { proposalId, proposal, sourceId } = await ingest(SAMPLE_TEXT, { title: 'Coaching call' });
  const items = proposal.items;
  const garden = items.find((i) => i.label === 'New project: Garden project')!;
  const chosen = items.filter((i) => i.id !== garden.id).map((i) => i.id);
  // put the entry first to prove the server reorders
  chosen.unshift(chosen.pop()!);
  const { proposal: after, result } = await acceptProposal(storage, proposalId, chosen);

  assert.equal(storage.applied.length, 1);
  const req = storage.applied[0];
  assert.equal(req.actor, 'ai');
  assert.equal(req.sourceId, sourceId);
  assert.equal(req.summary, 'Ingest: Coaching call (2 nodes, 2 links, 1 entry)');
  const kinds = req.ops.map((o) => o.op);
  assert.equal(kinds.lastIndexOf('createNode') < kinds.indexOf('createLink'), true);
  assert.equal(kinds.lastIndexOf('createLink') < kinds.indexOf('addEntry'), true);
  // nothing refers to the unticked node
  assert.ok(!JSON.stringify(req.ops).includes('tmp:garden'));
  assert.ok(!req.ops.some((o) => o.op === 'createNode' && o.title === 'Garden project'));
  assert.equal(after.status, 'accepted');
  assert.equal(after.changeId, result.change.id);
  assert.equal((await getProposal(storage, proposalId))!.changeId, result.change.id);
  assert.deepEqual(storage.count(), { nodes: 2, links: 2, entries: 1 });
  // the citation made it onto the node
  const review = await storage.getNode(storage.byTitle('Weekly review')!.id);
  assert.equal(review!.citations[0].sourceId, sourceId);
});

test('accept twice is a conflict; accepting a proposal that is not ready is a conflict; unknown item ids are invalid', async () => {
  useMock({ m: scripted(brain({ propose: () => sampleProposal() })).model });
  const { proposalId, proposal } = await ingest(SAMPLE_TEXT);
  const ids = proposal.items.map((i) => i.id);
  await assert.rejects(acceptProposal(storage, proposalId, ['i999']), (e: AiError) => e.code === 'invalid' && e.status === 400);
  await acceptProposal(storage, proposalId, ids);
  await assert.rejects(acceptProposal(storage, proposalId, ids), (e: AiError) => e.code === 'conflict' && e.status === 409);
  assert.equal(storage.applied.length, 1);
  await assert.rejects(discardProposal(storage, proposalId), (e: AiError) => e.code === 'conflict');
});

test('accept with nothing selected is refused; edits replace an item\'s op; an edit of the wrong kind is refused', async () => {
  useMock({ m: scripted(brain({ propose: () => sampleProposal() })).model });
  const { proposalId, proposal } = await ingest(SAMPLE_TEXT);
  await assert.rejects(acceptProposal(storage, proposalId, []), (e: AiError) => e.code === 'invalid');
  const sunday = proposal.items.find((i) => i.label === 'New practice: Sunday slot')!;
  await assert.rejects(acceptProposal(storage, proposalId, [sunday.id], { [sunday.id]: { op: 'deleteNode', id: 'x' } }), (e: AiError) => e.code === 'invalid');
  const edited = { ...(sunday.op as any), title: 'Sunday evening slot' };
  delete edited.tempId; // the server keeps the original tempId
  await acceptProposal(storage, proposalId, [sunday.id], { [sunday.id]: edited });
  assert.equal(storage.applied[0].ops.length, 1);
  assert.equal((storage.applied[0].ops[0] as any).title, 'Sunday evening slot');
  assert.equal((storage.applied[0].ops[0] as any).tempId, 'tmp:sunday');
  assert.ok(storage.byTitle('Sunday evening slot'));
});

test('undo of an accepted ingest removes it in one step', async () => {
  useMock({ m: scripted(brain({ propose: () => sampleProposal() })).model });
  const { proposalId, proposal } = await ingest(SAMPLE_TEXT);
  const { result } = await acceptProposal(storage, proposalId, proposal.items.map((i) => i.id));
  assert.equal(storage.count().nodes, 3);
  await storage.undo(result.change.id);
  assert.deepEqual(storage.count(), { nodes: 0, links: 0, entries: 0 });
});

test('capture: one line becomes a log entry on the right node, dated today with number and unit; no questions pass', async () => {
  const running = storage.addNode({ title: 'Running', kind: 'habit' });
  const todayStr = new Date().toLocaleDateString('en-CA');
  const m = scripted((call) => {
    if (call.tools.includes('ask_user')) return { text: 'should not be asked' };
    if (!call.prompt.includes('"tool-result"')) return { calls: [{ name: 'search', input: { query: 'ran' } }] };
    return { calls: [{ name: 'propose_changes', input: { entries: [{ node: running.id, date: todayStr, text: 'Ran 5k, felt slow', value: 5, unit: 'km', quote: 'ran 5k, felt slow' }] } }] };
  });
  useMock({ m: m.model });
  const started = await startCapture(storage, 'ran 5k, felt slow');
  const p = await finished(storage, started.proposalId);
  assert.equal(p.status, 'ready');
  assert.equal(p.kind, 'capture');
  assert.equal(p.items.length, 1);
  assert.equal(p.items[0].group, 'entry');
  assert.deepEqual(p.items[0].op, {
    op: 'addEntry', nodeId: running.id, date: todayStr, text: 'Ran 5k, felt slow', value: 5, unit: 'km',
    cite: { sourceId: started.sourceId, quote: 'ran 5k, felt slow' },
  });
  assert.equal(p.items[0].label, `Log on Running, ${todayStr}: Ran 5k, felt slow (5 km)`);
  assert.equal((await storage.getSource(started.sourceId))!.kind, 'capture');
  assert.ok(m.calls.every((c) => !c.tools.includes('ask_user')));
  assert.match(m.calls[0].system, /quick capture/);
  const { result } = await acceptProposal(storage, started.proposalId, [p.items[0].id]);
  assert.equal(storage.applied[0].summary, 'Capture: ran 5k, felt slow (1 entry)');
  assert.equal(result.change.counts.entries, 1);
});

test('limits: maxOutputTokens is sent on every call and maxSteps bounds the loop', async () => {
  setLimits({ maxSteps: 3, maxOutputTokens: 777 });
  const m = scripted(() => ({ calls: [{ name: 'search', input: { query: 'again' } }] })); // never proposes
  useMock({ m: m.model });
  const { proposal } = await ingest('some text');
  assert.ok(m.calls.every((c) => c.maxOutputTokens === 777));
  // pass 1: at most 3 steps (questions pass), then 3 steps, then the reminder turn capped at 3
  assert.ok(m.calls.length <= 9, `calls: ${m.calls.length}`);
  assert.equal(proposal.status, 'failed');
});

test('a model that never calls propose_changes gets one reminder, then the proposal fails in plain words', async () => {
  const m = scripted((call) => (call.tools.includes('ask_user') ? { text: 'No questions.' } : { text: 'I have read it.' }));
  useMock({ m: m.model });
  const { proposal } = await ingest('some text');
  assert.equal(proposal.status, 'failed');
  assert.match(proposal.error!, /never returned a proposal/);
  assert.doesNotMatch(proposal.error!, /\n\s+at /);
  const reminders = m.calls.filter((c) => c.prompt.includes('You have not called propose_changes'));
  assert.equal(reminders.length, 1);
  assert.ok(proposal.usage && proposal.usage.steps === m.calls.length);
});

test('a model that proposes only after the reminder succeeds', async () => {
  const m = scripted((call) => {
    if (call.tools.includes('ask_user')) return { text: 'No questions.' };
    if (call.prompt.includes('You have not called propose_changes')) return { calls: [{ name: 'propose_changes', input: { newNodes: [{ ref: 'tmp:q', title: 'Late idea', kind: 'note' }] } }] };
    return { text: 'Let me think.' };
  });
  useMock({ m: m.model });
  const { proposal } = await ingest('some text');
  assert.equal(proposal.status, 'ready');
  assert.deepEqual(proposal.items.map((i) => i.label), ['New note: Late idea']);
});

test('invalid tool input from the model is treated as no proposal, then reminded', async () => {
  const m = scripted((call) => {
    if (call.tools.includes('ask_user')) return { text: 'No questions.' };
    if (call.prompt.includes('You have not called propose_changes')) return { calls: [{ name: 'propose_changes', input: { newNodes: [] } }] };
    return { calls: [{ name: 'propose_changes', input: { newNodes: 'not a list' } }] };
  });
  useMock({ m: m.model });
  const { proposal } = await ingest('some text');
  assert.equal(proposal.status, 'ready');
  assert.equal(proposal.items.length, 0);
});

test('a provider error mid-run fails the proposal with a message a person can act on, and no key', async () => {
  let n = 0;
  const m = scripted((call) => {
    n++;
    if (call.tools.includes('ask_user')) return { text: 'No questions.' };
    if (n >= 3) throw Object.assign(new Error('You exceeded your quota. key=sk-secret-abcdefghij'), { statusCode: 429 });
    return { calls: [{ name: 'search', input: { query: 'x' } }] };
  });
  useMock({ m: m.model });
  const { proposal } = await ingest('some text');
  assert.equal(proposal.status, 'failed');
  assert.match(proposal.error!, /limiting requests/);
  assert.doesNotMatch(JSON.stringify(proposal), /sk-secret/);
  assert.equal(proposal.items.length, 0);
  assert.equal(proposal.progress, null);
});

test('wrong key and missing model produce plain messages', async () => {
  useMock({ m: scripted(() => { throw Object.assign(new Error('401 invalid x-api-key'), { statusCode: 401 }); }).model });
  assert.match((await ingest('text one')).proposal.error!, /rejected the API key/);
  useMock({ m: scripted(() => { throw Object.assign(new Error('model: claude-nope'), { statusCode: 404 }); }).model });
  assert.match((await ingest('text two')).proposal.error!, /model "m" was not found/);
});

test('stale running proposals from a stopped server are marked failed at start-up; others are left alone', async () => {
  const base = { sourceId: null, sourceTitle: 't', progress: null, questions: [], items: [], error: null, profile: 'x', usage: null, changeId: null, createdAt: 'a', updatedAt: 'b' };
  await storage.putDoc<Proposal>('proposals', 'p_stale000', { ...base, id: 'p_stale000', kind: 'ingest', status: 'running' });
  await storage.putDoc<Proposal>('proposals', 'p_ready000', { ...base, id: 'p_ready000', kind: 'ingest', status: 'ready' });
  await storage.putDoc<Proposal>('proposals', 'p_quest000', { ...base, id: 'p_quest000', kind: 'ingest', status: 'questions' });
  assert.equal(await failStaleRunning(storage), 1);
  const stale = (await getProposal(storage, 'p_stale000'))!;
  assert.equal(stale.status, 'failed');
  assert.match(stale.error!, /server stopped/);
  assert.equal((await getProposal(storage, 'p_ready000'))!.status, 'ready');
  assert.equal((await getProposal(storage, 'p_quest000'))!.status, 'questions');
});

test('discarding a proposal while it runs stops the job from overwriting it', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const m = scripted(async (call) => {
    if (call.tools.includes('ask_user')) { await gate; return { text: 'No questions.' }; }
    return { calls: [{ name: 'propose_changes', input: { newNodes: [{ ref: 'tmp:z', title: 'Late', kind: 'note' }] } }] };
  });
  useMock({ m: m.model });
  const started = await startIngest(storage, { text: 'slow text' });
  const discarded = await discardProposal(storage, started.proposalId);
  assert.equal(discarded.status, 'discarded');
  release();
  const p = await finished(storage, started.proposalId);
  assert.equal(p.status, 'discarded');
  assert.equal(p.items.length, 0);
});

test('switching the active profile needs no code change: the same ingest runs against another model', async () => {
  const a = scripted(brain({ propose: () => ({ newNodes: [{ ref: 'tmp:a', title: 'From A', kind: 'note' }] }) }), 'a');
  const b = scripted(brain({ propose: () => ({ newNodes: [{ ref: 'tmp:b', title: 'From B', kind: 'note' }] }) }), 'b');
  useMock({ a: a.model, b: b.model }, 'a');
  assert.deepEqual((await ingest('first')).proposal.items.map((i) => i.label), ['New note: From A']);
  useMock({ a: a.model, b: b.model }, 'b');
  const second = await ingest('second');
  assert.deepEqual(second.proposal.items.map((i) => i.label), ['New note: From B']);
  assert.equal(second.proposal.profile, 'b');
});

test('provider options from the profile are passed through to the model call', async () => {
  const m = scripted(brain({ propose: () => ({}) }));
  useMock({ m: m.model }, 'm', { options: { thinking: { type: 'adaptive' } } });
  await ingest('options text');
  assert.deepEqual(m.calls[0].providerOptions, { mock: { thinking: { type: 'adaptive' } } });
});

test('second look: the model is asked once more per piece and what it adds joins the same proposal', async () => {
  setLimits({ secondLooks: 1 });
  const m = scripted((call) => {
    if (call.tools.includes('ask_user')) return { text: 'No questions.' };
    if (call.prompt.includes('check your own work')) {
      return { calls: [{ name: 'propose_changes', input: {
        newNodes: [{ ref: 'tmp:priya', title: 'Priya', kind: 'person', quote: 'coaching call with Priya' }],
        links: [{ from: 'tmp:review', to: 'tmp:priya', type: 'INVOLVES' }],
      } }] };
    }
    return { calls: [{ name: 'propose_changes', input: sampleProposal() }] };
  });
  useMock({ m: m.model });
  const { proposal } = await ingest(SAMPLE_TEXT);
  assert.equal(proposal.status, 'ready');
  assert.equal(counts(proposal).nodes, 4, 'three from the first pass and one from the second look');
  const link = proposal.items.find((i) => i.op.op === 'createLink' && (i.op as any).type === 'INVOLVES');
  assert.ok(link, 'a link from the second look can use a ref from the first pass');
  assert.equal(m.calls.filter((c) => c.prompt.includes('check your own work')).length, 1);
});

test('second look: one that adds nothing or fails leaves the first pass intact; capture never gets one', async () => {
  setLimits({ secondLooks: 2 });
  const quiet = scripted((call) => {
    if (call.tools.includes('ask_user')) return { text: 'No questions.' };
    if (call.prompt.includes('check your own work')) return { calls: [{ name: 'propose_changes', input: { newNodes: [], links: [] } }] };
    return { calls: [{ name: 'propose_changes', input: sampleProposal() }] };
  });
  useMock({ m: quiet.model });
  const a = await ingest(SAMPLE_TEXT);
  assert.equal(counts(a.proposal).nodes, 3);
  assert.equal(quiet.calls.filter((c) => c.prompt.includes('check your own work')).length, 1, 'stops after an empty second look');

  storage = new FakeStorage();
  const broken = scripted((call) => {
    if (call.tools.includes('ask_user')) return { text: 'No questions.' };
    if (call.prompt.includes('check your own work')) throw Object.assign(new Error('overloaded'), { statusCode: 529 });
    return { calls: [{ name: 'propose_changes', input: sampleProposal() }] };
  });
  useMock({ m: broken.model });
  const b = await ingest(SAMPLE_TEXT);
  assert.equal(b.proposal.status, 'ready');
  assert.equal(counts(b.proposal).nodes, 3);

  storage = new FakeStorage();
  const cap = scripted((call) => ({ calls: [{ name: 'propose_changes', input: { newNodes: [{ ref: 'tmp:x', title: 'Ran', kind: 'note' }] } }] }));
  useMock({ m: cap.model });
  const c = await startCapture(storage, 'ran 5k');
  await finished(storage, c.proposalId);
  assert.equal(cap.calls.filter((x) => x.prompt.includes('check your own work')).length, 0);
});

test('an ingest that was undone no longer counts as read: the same text is proposed in full again', async () => {
  useMock({ m: scripted(brain({ propose: () => sampleProposal() })).model });
  const first = await ingest(SAMPLE_TEXT);
  const accepted = await acceptProposal(storage, first.proposalId, first.proposal.items.map((i) => i.id));
  await storage.undo(accepted.result.change.id);
  const second = await ingest(SAMPLE_TEXT);
  assert.equal(second.duplicate, true);
  assert.deepEqual(counts(second.proposal), { nodes: 3, links: 4, entries: 1, edits: 0 });
});
