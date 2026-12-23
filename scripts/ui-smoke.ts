// Smoke test for the page. Opens it in Microsoft Edge (no download), visits every view and saves a screenshot per step.
//
//   node scripts/ui-smoke.ts [--url http://localhost:4680] [--mock] [--out <dir>]
//
// --mock    serves web/dist itself on port 4693 and answers every /api request from made-up data.
// otherwise runs against a real server at --url and only reads: it sends no ingest, accepts nothing, asks nothing.
// Exits 1 on any uncaught page error, console.error, or missing expected element.
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import type { Page, Route } from 'playwright-core';
import type {
  AiProfile, AiProfileView, AppliedChange, CheckinRun, EmbedPreset, EmbedProviderInfo, EmbedSettings, EmbedSettingsView, PushDevice, ScheduleSettings, ScheduleView, AiSettings, AiSettingsView, ApplyResult, AskEvent, Change, ChatMessage, ChatThread, Citation, Digest, ExportFormatInfo,
  GraphLink, GraphNode, LinkView, LogEntry, MemoryNote, Meta, NodeDetail, NodeRef, OnThisDay, OnThisDayGroup, Op, DueList, PathResult, Proposal, ProposalItem, ProposalSummary, StaleList, StaleSnooze, StaleThing, DuplicateList, DuplicatePair, DuplicateGroup, DuplicateDismissal,
  SearchHit, Series, Source, SourceSummary, StarterQuestions, Status, Subgraph, TimelineEntry,
} from '../shared/types.ts';

// ------------------------------------------------------------------ arguments

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const MOCK = process.argv.includes('--mock');
// --skip-3d leaves out the steps that need WebGL (slow under software rendering); the phone run still switches to 3D once.
const SKIP_3D = process.argv.includes('--skip-3d');
// --only phone runs just the phone and service-worker steps; --only desktop leaves them out. Handy because the whole run is long.
const ONLY = arg('--only');
// --port gives the mock server another port, so --only desktop and --only phone can run side by side.
const MOCK_PORT = Number(arg('--port') ?? 4693);
const URL_ARG = arg('--url') ?? 'http://localhost:4680';
const BASE = MOCK ? `http://localhost:${MOCK_PORT}` : URL_ARG.replace(/\/$/, '');
const OUT = resolve(arg('--out') ?? join(tmpdir(), `sidera-ui-smoke-${Date.now()}`));
const DIST = resolve(import.meta.dirname, '..', 'web', 'dist');

// ------------------------------------------------------------------ made-up data

const NOW = new Date();
function dayOffset(k: number): string {
  const d = new Date(NOW);
  d.setDate(d.getDate() - k);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
const iso = (k = 0) => new Date(NOW.getTime() - k * 86400000).toISOString();
const hex = (prefix: string, i: number) => `${prefix}_${(0xa0000000 + i).toString(16)}`;

const AREA_TITLES = ['Health', 'Work', 'Mind', 'Growth', 'People', 'Money'];
// title, kind, area index, status, notes
const REST: [string, string, number, Status | null, string][] = [
  ['Sleep by 11', 'habit', 0, 'active', 'In bed with the screen off by 11. Affects Work the next morning.'],
  ['Run a 10k', 'goal', 0, 'active', 'Build up to 10 km without stopping by the spring.'],
  ['Morning walk', 'habit', 0, 'paused', 'Paused while it is dark at 6.'],
  ['Cut late caffeine', 'practice', 0, 'done', 'No coffee after 2pm. Held for a month.'],
  ['Sleep debt', 'insight', 0, null, 'Two short nights in a row show up as a bad demo.'],
  ['Resting heart rate', 'note', 0, null, 'Check weekly.'],
  ['Physio exercises', 'practice', 0, 'active', 'Ten minutes after the walk.'],
  ['Demo', 'event', 1, 'active', 'The one-off: one full run tonight (20 min), fix only the #1 break point.'],
  ['Demo kit', 'playbook', 1, null, 'Script only the first sentence, the transition and the close. Sprint into the first line.'],
  ['The CEO', 'person', 1, null, 'Taste-based decider. Knows what he does not want, not what he needs. "A linter, not a riddle".'],
  ['Two versions', 'playbook', 1, null, 'One real, one deliberately off. "I will bring two versions." Close with "so the direction is X, right?"'],
  ['Ship the side project', 'project', 1, 'active', 'Public beta by the end of the quarter.'],
  ['Weekly review', 'practice', 1, 'active', 'Fridays, 30 minutes.'],
  ['Quarterly planning', 'event', 1, null, ''],
  ['Hire a sideProject', 'project', 1, 'paused', 'Waiting on budget.'],
  ['The Thinker (B dominant)', 'profile', 2, null, 'A wildcard, hidden E, from the 5-question quiz.'],
  ['Logic-first', 'trait', 2, null, 'Humor as a byproduct, not performance.'],
  ['Social battery', 'trait', 2, null, 'Interaction drains a fixed charge.'],
  ['The dam', 'trait', 2, null, 'Controlled until it bursts, then the full opposite.'],
  ['The gap', 'pattern', 2, null, 'Sharp inside, clumsy outside: basic tasks, stage fear, dodging responsibility.'],
  ['Thought-to-body handoff', 'pattern', 2, null, 'The one real bug: an execution and attention gap, not a character flaw.'],
  ['Fear of undefined situations', 'insight', 2, null, 'Stage fear is fear of no spec, not of audiences. The analyzer spins when there is no spec.'],
  ['Seeing it in yourself and others', 'strength', 2, null, 'The one superpower.'],
  ['Journaling', 'practice', 2, 'active', 'Five lines before bed.'],
  ['Fail-fast loop', 'practice', 3, 'active', 'Fail fast, own it in seconds, fix in minutes, let it go. Every failure needs a correction timestamp.'],
  ['Slow down', 'practice', 3, 'rejected', 'Rejected because you run on fail-fast.'],
  ['Read one paper a week', 'habit', 3, 'paused', ''],
  ['Spanish basics', 'goal', 3, 'done', 'Finished the first course.'],
  ['Sam (brother)', 'person', 4, null, 'Lives two time zones away.'],
  ['Call Mum on Sundays', 'habit', 4, 'active', ''],
  ['Dinner with friends', 'event', 4, null, 'First Saturday of the month.'],
  ['Emergency fund', 'goal', 5, 'active', 'Six months of costs.'],
  ['Monthly budget review', 'practice', 5, 'active', ''],
  ['Cancel unused subscriptions', 'project', 5, 'done', 'Saved about 30 a month.'],
];
// from, type, to (by title)
const EXTRA_LINKS: [string, string, string][] = [
  ['Thought-to-body handoff', 'EXPLAINS', 'The gap'],
  ['Fear of undefined situations', 'EXPLAINS', 'The gap'],
  ['Fail-fast loop', 'ADDRESSES', 'Thought-to-body handoff'],
  ['Fail-fast loop', 'REPLACES', 'Slow down'],
  ['Demo kit', 'APPLIES', 'Fail-fast loop'],
  ['Demo', 'PREPARED_WITH', 'Demo kit'],
  ['The CEO', 'TRIGGERS', 'Fear of undefined situations'],
  ['Two versions', 'ADDRESSES', 'Fear of undefined situations'],
  ['Demo kit', 'ADDRESSES', 'Fear of undefined situations'],
  ['Two versions', 'APPLIES', 'The CEO'],
  ['Logic-first', 'PART_OF', 'The Thinker (B dominant)'],
  ['Social battery', 'PART_OF', 'The Thinker (B dominant)'],
  ['The dam', 'PART_OF', 'The Thinker (B dominant)'],
  ['The gap', 'PART_OF', 'The Thinker (B dominant)'],
  ['Sleep by 11', 'SUPPORTS', 'Demo'],
  ['Sleep debt', 'BLOCKS', 'Demo'],
  ['Cut late caffeine', 'SUPPORTS', 'Sleep by 11'],
  ['Run a 10k', 'SUPPORTS', 'Sleep by 11'],
  ['Journaling', 'SUPPORTS', 'Seeing it in yourself and others'],
  ['Weekly review', 'SUPPORTS', 'Ship the side project'],
  ['Hire a sideProject', 'SUPPORTS', 'Ship the side project'],
  ['Call Mum on Sundays', 'RELATES_TO', 'Sam (brother)'],
  ['Monthly budget review', 'SUPPORTS', 'Emergency fund'],
  ['Physio exercises', 'SUPPORTS', 'Run a 10k'],
  ['Morning walk', 'SUPPORTS', 'Run a 10k'],
  ['Social battery', 'BLOCKS', 'Dinner with friends'],
];

interface MockGraph {
  nodes: GraphNode[];
  links: GraphLink[];
  entries: LogEntry[];
}

function buildGraph(): MockGraph {
  const nodes: GraphNode[] = [];
  const links: GraphLink[] = [];
  const mk = (title: string, kind: string, status: Status | null, notes: string, areaId: string | null, i: number): GraphNode => ({
    id: hex('n', i), title, kind, notes, status, due: null, createdAt: iso(40 - (i % 30)), updatedAt: iso(i % 9), areaId, degree: 0, hiddenFrom: [], hiddenEffective: [],
  });
  AREA_TITLES.forEach((t, i) => {
    const id = hex('n', i);
    nodes.push(mk(t, 'area', null, `Everything about ${t.toLowerCase()}.`, id, i));
  });
  REST.forEach(([title, kind, area, status, notes], j) => {
    nodes.push(mk(title, kind, status, notes, nodes[area].id, AREA_TITLES.length + j));
  });
  const byTitle = new Map(nodes.map((n) => [n.title, n]));
  let li = 0;
  const link = (from: GraphNode, type: string, to: GraphNode) => {
    links.push({ id: hex('l', li++), from: from.id, to: to.id, type, note: '', createdAt: iso(20) });
  };
  for (const n of nodes) if (n.kind !== 'area') link(n, 'PART_OF', nodes.find((a) => a.id === n.areaId)!);
  for (const [a, t, b] of EXTRA_LINKS) link(byTitle.get(a)!, t, byTitle.get(b)!);
  for (const l of links) {
    nodes.find((n) => n.id === l.from)!.degree++;
    nodes.find((n) => n.id === l.to)!.degree++;
  }
  const entries: LogEntry[] = [];
  const entry = (title: string, k: number, text: string, value: number | null, unit: string | null) => {
    const n = byTitle.get(title)!;
    entries.push({ id: hex('e', entries.length), nodeId: n.id, date: dayOffset(k), text, value, unit, createdAt: iso(k) });
  };
  [[38, 22], [32, 18], [26, 15], [19, 12], [12, 9], [5, 7], [1, 6]].forEach(([k, v]) => entry('Fail-fast loop', k, `Slipped on the demo script, corrected in ${v} minutes`, v, 'min'));
  [[9, 6.5], [7, 7], [5, 6], [3, 7.5], [1, 7.2]].forEach(([k, v]) => entry('Sleep by 11', k, 'Slept', v, 'h'));
  [[21, 3], [14, 4], [6, 5], [2, 5]].forEach(([k, v]) => entry('Run a 10k', k, 'Easy run', v, 'km'));
  entry('The Thinker (B dominant)', 30, 'Took the 5-question quiz. Result: B dominant, A wildcard, hidden E', null, null);
  entry('Fail-fast loop', 28, 'Four patches were too many. Shrunk to "one glass", then dropped because of the demo', null, null);
  entry('Demo', 0, 'One full run, 19 minutes', 19, 'min');
  entry('Call Mum on Sundays', 3, 'Called, she is well', null, null);
  return { nodes, links, entries };
}

/** The privacy rule, as the server applies it: a node's own marks plus its area's. */
function recomputeHidden(nodes: GraphNode[]) {
  for (const n of nodes) {
    const area = nodes.find((a) => a.id === n.areaId);
    n.hiddenEffective = [...new Set([...n.hiddenFrom, ...(area?.hiddenFrom ?? [])])].sort() as GraphNode['hiddenEffective'];
  }
}

const G = buildGraph();
/** What the Inbox's "Gone quiet" card lists in the mock: a title and days untouched. */
const STALE_TITLES: [string, number][] = [['Ship the side project', 61], ['Monthly budget review', 30], ['Physio exercises', 21], ['Weekly review', 15]];
const byId = (id: string) => G.nodes.find((n) => n.id === id);
/** What the Inbox's "Maybe the same" card lists in the mock: two titles, the first being the one to keep. */
const DUP_TITLES: [string, string, DuplicatePair['why']][] = [['Weekly review', 'Monthly budget review', 'similar'], ['Sleep by 11', 'Sleep debt', 'similar'], ['Run a 10k', 'Morning walk', 'meaning']];
/** Three nodes the "Maybe the same" card offers as one group in the mock, the first being the one to keep. */
const DUP_GROUP = ['Social battery', 'Logic-first', 'The dam'];
const ref = (n: GraphNode): NodeRef => ({ id: n.id, title: n.title, kind: n.kind, status: n.status });
const titleId = (t: string) => G.nodes.find((n) => n.title === t)!.id;
/** Due dates in the mock, as days from today: one overdue, one this week, one far enough off to be on the timeline only. */
function resetDue() {
  for (const n of G.nodes) n.due = null;
  for (const [t, k] of [['Emergency fund', -2], ['Sleep debt', 3], ['Journaling', 30]] as const) byId(titleId(t))!.due = dayOffset(-k);
}
resetDue();

const SOURCES: Source[] = [
  { id: 's_a0000001', title: 'Quiz summary', kind: 'paste', filename: null, hash: 'h1', createdAt: iso(30),
    text: 'You took a 5-question quiz. The result: The Thinker, B dominant, with A as a wildcard and a hidden E.\n\nThe one real bug is the handoff from thought to body. Tomorrow is the demo. The CEO decides on taste.' },
  { id: 's_a0000002', title: 'journal-march', kind: 'file', filename: 'journal-march.md', hash: 'h2', createdAt: iso(9),
    text: '# March\n\nSlept badly twice this week. Ran 5k on Saturday. Called Mum.' },
];
const SOURCE_SUMMARIES: SourceSummary[] = SOURCES.map(({ text, ...s }, i) => ({ ...s, chars: text.length, nodeCount: i ? 1 : 14, entryCount: i ? 3 : 2 }));

const CHANGES: Change[] = [
  { id: 'c_a0000004', actor: 'user', summary: 'Edited notes of "Fail-fast loop"', createdAt: iso(0), undone: false, undoneAt: null, sourceId: null, counts: { nodes: 1, links: 0, entries: 0 } },
  { id: 'c_a0000003', actor: 'ai', summary: 'Accepted 3 items from "journal-march"', createdAt: iso(2), undone: false, undoneAt: null, sourceId: 's_a0000002', counts: { nodes: 1, links: 1, entries: 3 } },
  { id: 'c_a0000002', actor: 'user', summary: 'Linked "Sleep debt" -BLOCKS-> "Demo"', createdAt: iso(5), undone: true, undoneAt: iso(4), sourceId: null, counts: { nodes: 0, links: 1, entries: 0 } },
  { id: 'c_a0000001', actor: 'setup', summary: 'Created the six starting areas', createdAt: iso(40), undone: false, undoneAt: null, sourceId: null, counts: { nodes: 6, links: 0, entries: 0 } },
];

const QUOTE1 = 'Tomorrow is the demo.';
function readyItems(): ProposalItem[] {
  const demo = titleId('Demo');
  const ff = titleId('Fail-fast loop');
  const cite = { sourceId: 's_a0000001', quote: QUOTE1 };
  const items: [ProposalItem['group'], Op, string, string, string][] = [
    ['node', { op: 'createNode', tempId: 'tmp:a', title: 'Pre-demo run-through', kind: 'practice', notes: 'One full run the night before; fix only the number one break point.', status: 'active', cite }, 'New practice: Pre-demo run-through', QUOTE1, 'The text describes a repeatable preparation step.'],
    ['node', { op: 'createNode', tempId: 'tmp:b', title: 'Stage fear', kind: 'insight', notes: 'Fear of having no spec, not of audiences.', cite }, 'New insight: Stage fear', 'Stage fear is fear of no spec, not of audiences.', 'Matches the existing pattern notes.'],
    ['edit', { op: 'updateNode', id: demo, patch: { notes: 'One full run tonight (20 min). Fix only the #1 break point.' } }, 'Edit notes of "Demo"', 'one full run tonight (20 min)', 'Adds the 20-minute detail.'],
    ['link', { op: 'createLink', from: 'tmp:a', to: demo, type: 'PREPARED_WITH', note: '' }, 'Pre-demo run-through -PREPARED_WITH-> Demo', QUOTE1, 'The run-through is how the demo is prepared.'],
    ['link', { op: 'createLink', from: 'tmp:b', to: titleId('The gap'), type: 'PART_OF' }, 'Stage fear -PART_OF-> The gap', 'stage fear', ''],
    ['entry', { op: 'addEntry', nodeId: ff, date: dayOffset(0), text: 'Corrected the slide order in 8 minutes', value: 8, unit: 'min', cite }, 'Log on Fail-fast loop: 8 min', 'fix in minutes', 'A number the chart can use.'],
  ];
  return items.map(([group, op, label, quote, reason], i) => ({ id: `i_a000000${i}`, group, op, quote: quote || null, reason: reason || null, label, selected: true }));
}

function proposal(id: string, status: Proposal['status'], extra: Partial<Proposal> = {}): Proposal {
  return {
    id, kind: 'ingest', sourceId: 's_a0000001', sourceTitle: 'Quiz summary', status, progress: null, questions: [], items: [], error: null,
    profile: 'claude', usage: { inputTokens: 5210, outputTokens: 880, steps: 4 }, changeId: null, createdAt: iso(0.1), updatedAt: iso(0.05), ...extra,
  };
}
const QUESTIONS = [
  { id: 'q_1', question: 'The summary is written to "you". Does "you" mean you, the owner of this graph?', answer: null },
  { id: 'q_2', question: '"Tomorrow" has no date. When is the demo?', answer: null },
  { id: 'q_3', question: 'The CEO has no name. Is he someone already in the graph?', answer: null },
];

const SETTINGS_PROFILES: AiProfileView[] = [
  { name: 'claude', provider: 'anthropic', api: 'messages', model: 'claude-sonnet-4-5', keyEnv: 'ANTHROPIC_API_KEY', options: { thinking: { type: 'adaptive' } }, hasKey: true, lastTest: { ok: true, message: 'Replied and called the test tool.', at: iso(1) } },
  { name: 'local', provider: 'openai-compatible', api: 'chat-completions', model: 'qwen3:8b', baseURL: 'http://localhost:11434/v1', hasKey: false, lastTest: null },
];
const PRESETS: AiProfile[] = [
  { name: 'claude', provider: 'anthropic', api: 'messages', model: 'claude-sonnet-4-5', keyEnv: 'ANTHROPIC_API_KEY' },
  { name: 'gpt', provider: 'openai', api: 'responses', model: 'gpt-5', keyEnv: 'OPENAI_API_KEY' },
  { name: 'local', provider: 'openai-compatible', api: 'chat-completions', model: 'qwen3:8b', baseURL: 'http://localhost:11434/v1' },
];

// ------------------------------------------------------------------ mock server logic

type Reply = { status?: number; body?: unknown; raw?: string; contentType?: string; headers?: Record<string, string> };

function neighbourhood(id: string): Subgraph {
  const centre = byId(id);
  if (!centre) return { nodes: [], links: [] };
  const ls = G.links.filter((l) => l.from === id || l.to === id);
  const ids = new Set<string>([id]);
  ls.forEach((l) => (ids.add(l.from), ids.add(l.to)));
  const among = G.links.filter((l) => ids.has(l.from) && ids.has(l.to));
  return { nodes: G.nodes.filter((n) => ids.has(n.id)), links: among };
}

function detail(id: string): NodeDetail | null {
  const node = byId(id);
  if (!node) return null;
  const links: LinkView[] = G.links
    .filter((l) => l.from === id || l.to === id)
    .map((l) => ({ ...l, direction: l.from === id ? ('out' as const) : ('in' as const), other: ref(byId(l.from === id ? l.to : l.from)!) }));
  const entries = G.entries.filter((e) => e.nodeId === id).sort((a, b) => b.date.localeCompare(a.date));
  const citations: Citation[] = node.title === 'Demo' || node.title === 'The CEO' ? [{ sourceId: SOURCES[0].id, sourceTitle: SOURCES[0].title, quote: QUOTE1 }] : [];
  return { node, links, entries, citations };
}

function seriesOf(id: string): Series[] {
  const by = new Map<string, Series>();
  for (const e of G.entries.filter((x) => x.nodeId === id && x.value !== null)) {
    const key = e.unit ?? '';
    const s = by.get(key) ?? { nodeId: id, unit: e.unit, points: [] };
    s.points.push({ date: e.date, value: e.value!, entryId: e.id, text: e.text });
    by.set(key, s);
  }
  return [...by.values()];
}

function pathBetween(a: string, b: string): PathResult | null {
  const prev = new Map<string, { id: string; link: GraphLink } | null>([[a, null]]);
  const queue = [a];
  while (queue.length) {
    const cur = queue.shift()!;
    if (cur === b) break;
    for (const l of G.links) {
      const next = l.from === cur ? l.to : l.to === cur ? l.from : null;
      if (next && !prev.has(next)) {
        prev.set(next, { id: cur, link: l });
        queue.push(next);
      }
    }
  }
  if (!prev.has(b)) return null;
  const ns: GraphNode[] = [];
  const ls: GraphLink[] = [];
  for (let cur: string | undefined = b; cur; ) {
    ns.unshift(byId(cur)!);
    const p: { id: string; link: GraphLink } | null | undefined = prev.get(cur);
    if (!p) break;
    ls.unshift(p.link);
    cur = p.id;
  }
  return { nodes: ns, links: ls };
}

function meta(): Meta {
  const kinds = new Map<string, number>();
  G.nodes.forEach((n) => kinds.set(n.kind, (kinds.get(n.kind) ?? 0) + 1));
  const types = new Map<string, number>();
  G.links.forEach((l) => types.set(l.type, (types.get(l.type) ?? 0) + 1));
  return {
    kinds: [...kinds].map(([kind, count]) => ({ kind, count })),
    linkTypes: [...types].map(([type, count]) => ({ type, count })),
    areas: G.nodes.filter((n) => n.kind === 'area'),
    groups: G.nodes.filter((n) => n.kind === 'group'),
    stats: { nodes: G.nodes.length, links: G.links.length, entries: G.entries.length, sources: SOURCES.length, changes: CHANGES.length },
  };
}

function digest(from: string, to: string): Digest {
  const es = G.entries.filter((e) => e.date >= from && e.date <= to);
  const tl: TimelineEntry[] = es.map((e) => ({ ...e, nodeTitle: byId(e.nodeId)!.title, nodeKind: byId(e.nodeId)!.kind }));
  const areas = G.nodes.filter((n) => n.kind === 'area');
  const byArea = areas
    .map((a) => ({ area: ref(a), entries: es.filter((e) => byId(e.nodeId)!.areaId === a.id).length, nodesTouched: new Set(es.filter((e) => byId(e.nodeId)!.areaId === a.id).map((e) => e.nodeId)).size }))
    .filter((x) => x.entries > 0);
  const active = new Set(byArea.map((x) => x.area.id));
  const nodesCreated = to >= dayOffset(2) ? [ref(byId(titleId('Journaling'))!)] : [];
  // What moved: the new node and one link to it, in its area.
  const links = nodesCreated.length ? G.links.filter((l) => l.from === titleId('Journaling') || l.to === titleId('Journaling')).slice(0, 1).map((l) => ({ id: l.id, type: l.type, from: ref(byId(l.from)!), to: ref(byId(l.to)!) })) : [];
  const home = areas.find((a) => a.id === byId(titleId('Journaling'))!.areaId);
  const moved = nodesCreated.length ? [{ area: home ? ref(home) : null, added: nodesCreated, closed: [], links, linkCount: links.length }] : [];
  return {
    from, to, changes: from <= dayOffset(0) && to >= dayOffset(2) ? 2 : 0,
    nodesCreated, moved, linksMade: links.length,
    entries: tl, byArea, neglected: areas.filter((a) => !active.has(a.id)).map(ref), summary: null,
  };
}

const THREAD_MESSAGES: ChatMessage[] = [
  { id: 'm_1', role: 'user', text: 'What fixes have I already rejected?', citations: [], visited: [], proposalIds: [], createdAt: iso(3) },
  { id: 'm_2', role: 'assistant', text: 'You rejected **Slow down** because you run on fail-fast. [[' + hex('n', 0) + ']]', citations: [], visited: [], proposalIds: [], createdAt: iso(3) },
];
function threadMessages(): ChatMessage[] {
  const slow = titleId('Slow down');
  const ff = titleId('Fail-fast loop');
  return [
    THREAD_MESSAGES[0],
    { ...THREAD_MESSAGES[1], text: `You rejected **Slow down** [[${slow}]] because you run on fail-fast [[${ff}]].`, citations: [ref(byId(slow)!), ref(byId(ff)!)], visited: [slow, ff, titleId('Thought-to-body handoff')] },
  ];
}

const state = { offline: false, exports: [] as Record<string, string>[], otdDates: [] as string[], dups: { notSame: [] as string[], back: [] as string[], merged: {} as Record<string, string>, groupOff: false }, stale: { snoozed: [] as string[], unsnoozed: [] as string[], closed: {} as Record<string, string> }, schedule: mockSchedule(), scheduleSaves: 0, markWrites: 0, failNextSave: false, newCheckins: 0, runs: mockRuns(), runSeq: 0, ranNow: [] as string[], skipped: [] as string[], pushDevices: [] as PushDevice[], extracted: 0, aiSeesAll: false, auth: { enabled: false, authed: true, password: '' }, tokens: [] as { id: string; name: string; scope: string; createdAt: string; lastUsedAt: string | null }[], tokenSeq: 0, talkProposal: false, talkCalls: [] as { message?: string; threadId?: string; runId?: string; opening?: string }[], ingested: false, holdReading: false, runPolls: 0, askQuestions: false, captures: 0, answered: false, emptyMode: false, accepted: new Set<string>(), settings: { ...mockSettings() }, embed: { provider: 'local', model: 'Xenova/all-MiniLM-L6-v2', dims: 384 } as EmbedSettings, keys: new Set<string>(['ANTHROPIC_API_KEY']), memory: [] as MemoryNote[], memSeq: 0, changeSeq: 0, linkSeq: 0, undoLog: new Map<string, (() => void)[]>() };
const EMBED_PROVIDERS: EmbedProviderInfo[] = [
  { name: 'local', label: 'Local model (this machine)', hint: 'Runs privately on this machine with no network or API key.', needsBaseURL: false, needsModel: true, keyRequired: false },
  { name: 'openai-compatible', label: 'OpenAI-compatible endpoint', hint: 'Any /v1/embeddings server: OpenAI, Ollama, LM Studio, or a gateway.', needsBaseURL: true, needsModel: true, keyRequired: false },
  { name: 'hash', label: 'Test hash (offline, no meaning)', hint: 'Instant word-hash stand-in for tests; does not match by meaning.', needsBaseURL: false, needsModel: false, keyRequired: false },
];
const EMBED_PRESETS: EmbedPreset[] = [
  { name: 'local', label: 'Local model (all-MiniLM-L6-v2, 384 dims)', config: { provider: 'local', model: 'Xenova/all-MiniLM-L6-v2', dims: 384 } },
  { name: 'ollama', label: 'Ollama (nomic-embed-text, 768 dims)', config: { provider: 'openai-compatible', model: 'nomic-embed-text', dims: 768, baseURL: 'http://localhost:11434/v1' } },
];
function embedSettingsView(): EmbedSettingsView {
  return {
    ...state.embed,
    hasKey: !!state.embed.keyEnv && state.keys.has(state.embed.keyEnv),
    providers: EMBED_PROVIDERS,
    presets: EMBED_PRESETS,
  };
}
function mockSettings(): AiSettings {
  return {
    profiles: SETTINGS_PROFILES.map(({ hasKey: _h, lastTest: _l, ...p }) => p),
    use: { ingest: 'claude', ask: 'claude', capture: 'claude', digest: '' },
    limits: { maxSteps: 12, maxOutputTokens: 4096, chunkChars: 6000, secondLooks: 1, queryTimeoutMs: 5000, queryMaxRows: 200 },
  };
}
function settingsView(): AiSettingsView {
  return {
    profiles: state.settings.profiles.map((p) => ({ ...p, hasKey: !!p.keyEnv && state.keys.has(p.keyEnv), lastTest: SETTINGS_PROFILES.find((s) => s.name === p.name)?.lastTest ?? null })),
    use: state.settings.use, limits: state.settings.limits,
  };
}

function proposalSummaries(): ProposalSummary[] {
  const list: Proposal[] = [
    proposal('p_ready', 'ready', { items: readyItems(), sourceTitle: 'Quiz summary', createdAt: iso(0.2) }),
    proposal('p_q', 'questions', { questions: QUESTIONS, sourceTitle: 'Dinner notes', sourceId: 's_a0000002', createdAt: iso(0.3) }),
    proposal('p_old', 'accepted', { changeId: 'c_a0000003', sourceTitle: 'journal-march', sourceId: 's_a0000002', createdAt: iso(2) }),
  ];
  if (state.emptyMode) return [];
  if (state.ingested) list.unshift(getProposal('p_run')!);
  return list.map(({ items, questions, ...rest }) => ({ ...rest, itemCount: items.length, questionCount: questions.length }));
}
function getProposal(id: string): Proposal | null {
  if (id === 'p_ready') return state.accepted.has(id) ? proposal(id, 'accepted', { changeId: 'c_new', items: readyItems() }) : proposal(id, 'ready', { items: readyItems(), createdAt: iso(0.2) });
  if (id === 'p_talk') return state.accepted.has(id) ? proposal(id, 'accepted', { kind: 'talk', changeId: 'c_new', items: readyItems(), sourceTitle: 'Talk' }) : proposal(id, 'ready', { kind: 'talk', items: readyItems().slice(0, 4), sourceTitle: 'Talk' });
  if (id === 'p_q') return proposal(id, 'questions', { questions: QUESTIONS, sourceTitle: 'Dinner notes', sourceId: 's_a0000002', createdAt: iso(0.3) });
  if (id === 'p_old') return proposal(id, 'accepted', { changeId: 'c_a0000003', sourceTitle: 'journal-march', createdAt: iso(2) });
  if (id === 'p_run') {
    if (state.accepted.has(id)) return proposal(id, 'accepted', { changeId: 'c_new', sourceTitle: 'Pasted text' });
    state.runPolls++;
    if (state.holdReading && !state.answered) {
      const done = Math.min(3, Math.max(1, state.runPolls));
      return proposal(id, 'running', { sourceTitle: 'Pasted text', progress: { step: `Reading piece ${done} of 4`, done, total: 4 }, usage: null });
    }
    if (state.runPolls <= 3) return proposal(id, 'running', { sourceTitle: 'Pasted text', progress: { step: `Reading piece ${state.runPolls} of 4`, done: state.runPolls, total: 4 }, usage: null });
    if (state.askQuestions && !state.answered) return proposal(id, 'questions', { questions: QUESTIONS, sourceTitle: 'Pasted text', usage: null });
    return proposal(id, 'ready', { items: readyItems(), sourceTitle: 'Pasted text' });
  }
  return null;
}

function mockSchedule(): ScheduleSettings {
  return {
    paused: false,
    talk: { autoApply: false, about: '' },
    checkins: [
      { id: 'k_evening', name: 'Evening review', kind: 'talk', enabled: true, time: '21:00', days: [0, 1, 2, 3, 4, 5, 6], focus: 'How the day went and what is planned for tomorrow', notify: true },
      { id: 'k_morning', name: 'Morning plan', kind: 'talk', enabled: false, time: '07:30', days: [1, 2, 3, 4, 5], focus: 'What matters today', notify: false },
      { id: 'k_week', name: 'Weekly digest', kind: 'digest', enabled: true, time: '18:00', days: [0], focus: '', notify: true },
    ],
  };
}
function scheduleView(): ScheduleView {
  return { ...state.schedule, devices: state.pushDevices, timezone: 'Europe/London', now: '18:42' };
}
function mockRuns(): CheckinRun[] {
  return [{ id: 'r_due1', checkinId: 'k_evening', kind: 'talk', name: 'Evening review', focus: 'How the day went', dueAt: iso(0.02), status: 'due', threadId: null }];
}

type TalkBody = { message?: string; threadId?: string; runId?: string; opening?: string };
/** A streamed talk turn. Words in the message pick what comes back: [apply] writes at once, [propose] raises a checklist. */
function talk(b: TalkBody): Reply {
  state.talkCalls.push(b);
  if (b.runId) {
    const r = state.runs.find((x) => x.id === b.runId);
    if (!r) return { status: 404, body: { error: 'No such run.', code: 'not_found' } };
    if (r.status === 'started') return { status: 409, body: { error: 'Already started.', code: 'conflict' } };
    if (r.kind === 'digest') return { status: 400, body: { error: 'A digest is not a talk.', code: 'invalid' } };
    r.status = 'started';
    r.threadId = 't_started';
  }
  const user: ChatMessage | null = b.message ? { id: 'm_tu', role: 'user', text: b.message, citations: [], visited: [], proposalIds: [], createdAt: iso(0) } : null;
  const msg = b.message ?? '';
  const ff = titleId('Fail-fast loop');
  const events: AskEvent[] = [{ type: 'thread', threadId: b.runId ? 't_started' : (b.threadId ?? 't_talk_new'), userMessage: user }];
  let text: string;
  let applied: AppliedChange | null = null;
  let proposalId: string | null = null;
  if (b.opening) text = b.opening;
  else if (!b.message) text = b.runId ? 'Evening. How did today go? Did the pre-demo run-through happen?' : 'Welcome back. Since we last spoke you logged a run and slept 7.2 hours. How are you feeling about the demo?';
  else if (msg.includes('[apply]')) {
    text = 'Nice. I noted the run against Fail-fast loop [[' + ff + ']].';
    applied = { changeId: 'c_talk1', proposalId: 'p_applied', summary: 'Added 2 nodes, 1 log entry' };
  } else if (msg.includes('[propose]')) {
    text = 'That sounds worth keeping. I put a suggestion together.';
    proposalId = 'p_talk';
    state.talkProposal = true;
  } else text = 'Thanks for telling me. What would make tomorrow easier?';
  if (b.message || b.runId) events.push({ type: 'tool', name: 'search', summary: 'Searched for "demo"', nodeIds: [ff] });
  for (const d of text.match(/[\s\S]{1,24}/g) ?? []) events.push({ type: 'text', delta: d });
  if (applied) events.push({ type: 'applied', applied });
  if (proposalId) events.push({ type: 'proposal', proposalId });
  events.push({ type: 'done', message: { id: 'm_ta' + state.talkCalls.length, role: 'assistant', text, citations: text.includes('[[') ? [ref(byId(ff)!)] : [], visited: [ff], proposalIds: proposalId ? [proposalId] : [], applied: applied ? [applied] : undefined, createdAt: iso(0) } });
  return { raw: events.map((e) => 'data: ' + JSON.stringify(e) + '\n\n').join(''), contentType: 'text/event-stream' };
}

function askStream(question: string): string {
  const slow = titleId('Slow down');
  const ff = titleId('Fail-fast loop');
  const handoff = titleId('Thought-to-body handoff');
  const user: ChatMessage = { id: 'm_u', role: 'user', text: question, citations: [], visited: [], proposalIds: [], createdAt: iso(0) };
  const text = `Two things stand out.\n\n- **Slow down** [[${slow}]] was rejected, because you run on fail-fast [[${ff}]].\n- The real bug is the \`handoff\` [[${handoff}]], not your character.\n\nThe graph does not say more than that.`;
  const events: AskEvent[] = [
    { type: 'thread', threadId: 't_new', userMessage: user },
    { type: 'tool', name: 'search', summary: 'Searched for "rejected"', nodeIds: [slow] },
    { type: 'tool', name: 'neighbours', summary: 'Read the neighbours of "Slow down"', nodeIds: [slow, ff] },
    ...(text.match(/[\s\S]{1,40}/g) ?? []).map((d): AskEvent => ({ type: 'text', delta: d })),
    { type: 'done', message: { id: 'm_a', role: 'assistant', text, citations: [ref(byId(slow)!), ref(byId(ff)!), ref(byId(handoff)!)], visited: [slow, ff, handoff], proposalIds: [], createdAt: iso(0) } },
  ];
  return events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');
}

function route(method: string, path: string, query: URLSearchParams, body: unknown, rawBody: string): Reply {
  const seg = path.split('/').filter(Boolean).slice(1); // drop "api"
  const key = `${method} /${seg.join('/')}`;
  // With a password set and nobody signed in, everything but the sign-in routes answers 401, like the real server.
  if (state.auth.enabled && !state.auth.authed && seg[0] !== 'auth') return { status: 401, body: { error: 'Sign in to use Sidera.', code: 'unauthorized' } };
  const nodeMatch = /^\/nodes\/([^/]+)(?:\/(neighbours|series))?$/.exec('/' + seg.join('/'));
  if (state.emptyMode && (key === 'GET /overview' || key === 'GET /meta' || key === 'GET /changes' || key === 'GET /sources')) {
    const areas = G.nodes.filter((n) => n.kind === 'area').map((a) => ({ ...a, degree: 0 }));
    if (key === 'GET /overview') return { body: { nodes: areas, links: [] } satisfies Subgraph };
    if (key === 'GET /meta') return { body: { kinds: [{ kind: 'area', count: areas.length }], linkTypes: [], areas, groups: [], stats: { nodes: areas.length, links: 0, entries: 0, sources: 0, changes: 1 } } satisfies Meta };
    return { body: [] };
  }
  if (method === 'GET' && key === 'GET /overview') {
    const keep = new Set(G.nodes.filter((n) => n.kind === 'area' || n.degree >= 4).map((n) => n.id));
    return { body: { nodes: G.nodes.filter((n) => keep.has(n.id)), links: G.links.filter((l) => keep.has(l.from) && keep.has(l.to)) } satisfies Subgraph };
  }
  if (key === 'GET /meta') return { body: meta() };
  if (key === 'GET /nodes') {
    const kind = query.get('kind')?.trim().toLowerCase();
    const status = query.get('status');
    const areaId = query.get('areaId');
    const unlinked = query.get('unlinked') === '1';
    const offset = Math.max(0, Number(query.get('offset') ?? 0) || 0);
    const limit = Math.max(1, Number(query.get('limit') ?? 200) || 200);
    const picked = G.nodes
      .filter((n) => {
        if (kind && n.kind !== kind) return false;
        if (status && (status === 'none' ? n.status !== null : n.status !== status)) return false;
        if (areaId && (areaId === 'none' ? n.areaId !== null : n.areaId !== areaId)) return false;
        if (unlinked && n.degree !== 0) return false;
        return true;
      })
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : a.title.localeCompare(b.title)));
    return { body: picked.slice(offset, offset + limit) };
  }
  if (nodeMatch && method === 'GET') {
    const id = decodeURIComponent(nodeMatch[1]);
    if (nodeMatch[2] === 'neighbours') return { body: neighbourhood(id) };
    if (nodeMatch[2] === 'series') return { body: seriesOf(id) };
    const d = detail(id);
    return d ? { body: d } : { status: 404, body: { error: 'No such node.', code: 'not_found' } };
  }
  if (key === 'GET /search') {
    const q = (query.get('q') ?? '').toLowerCase();
    const hits: SearchHit[] = G.nodes.filter((n) => n.title.toLowerCase().includes(q) || n.notes.toLowerCase().includes(q)).slice(0, 12)
      .map((n) => ({ node: n, score: n.title.toLowerCase().includes(q) ? 0.9 : 0.5, matched: n.title.toLowerCase().includes(q) ? ('title' as const) : ('notes' as const), snippet: n.notes.slice(0, 80) }));
    return { body: hits };
  }
  if (key === 'GET /path') return { body: pathBetween(query.get('from') ?? '', query.get('to') ?? '') };
  if (key === 'GET /on-this-day') {
    state.otdDates.push(query.get('date') ?? '');
    if (state.emptyMode) return { body: { date: dayOffset(0), groups: [] } satisfies OnThisDay };
    const tl = (k: number): TimelineEntry[] => G.entries.filter((e) => e.date === dayOffset(k)).map((e) => ({ ...e, nodeTitle: byId(e.nodeId)!.title, nodeKind: byId(e.nodeId)!.kind }));
    const groups: OnThisDayGroup[] = [
      { date: dayOffset(7), label: 'A week ago', entries: tl(7), nodes: [], more: false },
      { date: dayOffset(14), label: '2 weeks ago', entries: tl(14), nodes: [], more: false },
      { date: dayOffset(365), label: 'A year ago', entries: [], nodes: [byId(titleId('Journaling'))!], more: false },
    ];
    return { body: { date: dayOffset(0), groups } satisfies OnThisDay };
  }
  if (key === 'GET /due') {
    const today = query.get('date') ?? dayOffset(0);
    const days = Number(query.get('days') ?? 7);
    const items = state.emptyMode
      ? []
      : G.nodes
          .filter((n) => n.due && !state.stale.closed[n.id])
          .map((n) => ({ node: n, due: n.due!, daysLeft: Math.round((Date.parse(n.due!) - Date.parse(today)) / 86400000) }))
          .filter((d) => d.daysLeft <= days)
          .sort((a, b) => a.daysLeft - b.daysLeft);
    return { body: { today, days, total: items.length, items } satisfies DueList };
  }
  if (key === 'GET /stale') {
    const gone = new Set([...state.stale.snoozed.filter((id) => !state.stale.unsnoozed.includes(id)), ...Object.keys(state.stale.closed)]);
    const items: StaleThing[] = state.emptyMode
      ? []
      : STALE_TITLES.map(([t, days]) => ({ node: byId(titleId(t))!, lastTouched: iso(days), idleDays: days })).filter((s) => !gone.has(s.node.id));
    return { body: { days: 14, total: items.length, snoozed: gone.size, items } satisfies StaleList };
  }
  if (method === 'POST' && seg[0] === 'stale' && seg[2] === 'snooze') {
    state.stale.snoozed.push(seg[1]);
    state.stale.unsnoozed = state.stale.unsnoozed.filter((id) => id !== seg[1]);
    return { body: { nodeId: seg[1], until: iso(-14) } satisfies StaleSnooze };
  }
  if (method === 'DELETE' && seg[0] === 'stale' && seg[2] === 'snooze') {
    state.stale.unsnoozed.push(seg[1]);
    return { body: { ok: true } };
  }
  if (key === 'GET /duplicates') {
    const out = new Set(state.dups.notSame.filter((id) => !state.dups.back.includes(id)));
    const pairs: DuplicatePair[] = state.emptyMode
      ? []
      : DUP_TITLES.map(([k, o, why]) => {
          const [a, b] = [byId(titleId(k))!, byId(titleId(o))!];
          return { id: [a.id, b.id].sort().join('~'), why, ...(why === 'meaning' ? { detail: { closeness: 90, shared: ['walk', 'morning'] } } : {}), nodes: [{ node: a, entries: 2 }, { node: b, entries: 0 }] } satisfies DuplicatePair;
        }).filter((p) => !out.has(p.id) && !p.nodes.some((s) => s.node.id in state.dups.merged));
    const gid = DUP_GROUP.map(titleId).sort().join('~');
    const groups: DuplicateGroup[] =
      state.emptyMode || state.dups.groupOff || DUP_GROUP.some((t) => titleId(t) in state.dups.merged)
        ? []
        : [{ id: gid, why: 'meaning', detail: { closeness: 88, shared: [] }, nodes: DUP_GROUP.map((t, i) => ({ node: byId(titleId(t))!, entries: 3 - i })) }];
    return { body: { total: pairs.length + groups.length, dismissed: out.size, pairs, groups } satisfies DuplicateList };
  }
  if (method === 'POST' && seg[0] === 'duplicates' && seg[1] === 'not-same-group') {
    if (seg[2] === 'undo') {
      state.dups.groupOff = false;
      return { body: { ok: true } };
    }
    state.dups.groupOff = true;
    return { body: { count: 3, at: iso(0) } };
  }
  if (seg[0] === 'duplicates' && seg[3] === 'not-same') {
    const id = [seg[1], seg[2]].sort().join('~');
    if (method === 'POST') {
      state.dups.notSame.push(id);
      state.dups.back = state.dups.back.filter((x) => x !== id);
      return { body: { id, at: iso(0) } satisfies DuplicateDismissal };
    }
    state.dups.back.push(id);
    return { body: { ok: true } };
  }
  if (key === 'GET /export/formats') {
    return {
      body: [
        { id: 'markdown', label: 'Markdown', hint: 'Reads like a document. Good for notes apps and for reading.' },
        { id: 'json', label: 'JSON', hint: 'Structured data, for other programs.' },
        { id: 'csv', label: 'CSV', hint: 'Log entries and numbers as a table, for spreadsheets.' },
      ] satisfies ExportFormatInfo[],
    };
  }
  if (key === 'GET /export') {
    const asked = Object.fromEntries(query);
    state.exports.push(asked);
    const name = asked.node ? byId(asked.node)!.title.toLowerCase().replace(/[^a-z0-9]+/g, '-') : 'everything';
    const ext = asked.format === 'json' ? 'json' : asked.format === 'csv' ? 'csv' : 'md';
    const contentType = asked.format === 'json' ? 'application/json' : asked.format === 'csv' ? 'text/csv' : 'text/markdown';
    const raw = asked.format === 'csv' ? '\uFEFFdate,area,node,kind,status,value,unit,text,node_id\n' : `# Sidera: ${name}\n`;
    return { raw, contentType, headers: { 'content-disposition': `attachment; filename="sidera-${name}-${dayOffset(0)}.${ext}"` } };
  }
  if (key === 'GET /timeline') {
    const areaId = query.get('areaId');
    const kind = query.get('kind')?.trim().toLowerCase();
    const from = query.get('from');
    const to = query.get('to');
    const nodeId = query.get('nodeId');
    const offset = Math.max(0, Number(query.get('offset') ?? 0) || 0);
    const limit = Math.max(1, Number(query.get('limit') ?? 100) || 100);
    const tl: TimelineEntry[] = [...G.entries]
      .filter((e) => {
        if (from && e.date < from) return false;
        if (to && e.date > to) return false;
        if (nodeId && e.nodeId !== nodeId) return false;
        const n = byId(e.nodeId);
        if (!n) return false;
        if (kind && n.kind !== kind) return false;
        if (areaId && (areaId === 'none' ? n.areaId !== null : n.areaId !== areaId)) return false;
        return true;
      })
      .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt))
      .slice(offset, offset + limit)
      .map((e) => ({ ...e, nodeTitle: byId(e.nodeId)!.title, nodeKind: byId(e.nodeId)!.kind }));
    return { body: tl };
  }
  if (key === 'POST /changes') {
    const ops = (body as { ops: Op[] }).ops;
    const touched = ops.flatMap((o) => ('id' in o ? [o.id] : 'nodeId' in o ? [o.nodeId] : 'from' in o ? [o.from, o.to] : []));
    const rev: (() => void)[] = [];
    for (const o of ops) {
      if (o.op === 'updateNode') {
        const n = byId(o.id);
        if (!n) continue;
        if (o.patch.status !== undefined) {
          const prevStatus = n.status;
          const hadClosed = o.id in state.stale.closed;
          const prevClosed = state.stale.closed[o.id];
          n.status = o.patch.status;
          if (o.patch.status === 'done' || o.patch.status === 'rejected') state.stale.closed[o.id] = o.patch.status;
          rev.push(() => {
            n.status = prevStatus;
            if (hadClosed) state.stale.closed[o.id] = prevClosed;
            else delete state.stale.closed[o.id];
          });
        }
        if (o.patch.due !== undefined) {
          const prevDue = n.due;
          n.due = o.patch.due;
          rev.push(() => { n.due = prevDue; });
        }
        if (o.patch.hiddenFrom) {
          const prevHidden = [...n.hiddenFrom];
          n.hiddenFrom = [...o.patch.hiddenFrom].sort();
          state.markWrites++;
          rev.push(() => { n.hiddenFrom = prevHidden; });
        }
      }
      if (o.op === 'createLink') {
        const from = byId(o.from);
        const to = byId(o.to);
        if (!from || !to) continue;
        const link = { id: hex('l', 9000 + ++state.linkSeq), from: o.from, to: o.to, type: o.type, note: o.note ?? '', createdAt: iso(0) };
        G.links.push(link);
        from.degree++;
        to.degree++;
        const prevArea = from.areaId;
        if (o.type === 'PART_OF' && to.kind === 'area') from.areaId = to.id;
        rev.push(() => {
          const idx = G.links.findIndex((l) => l.id === link.id);
          if (idx >= 0) G.links.splice(idx, 1);
          from.degree = Math.max(0, from.degree - 1);
          to.degree = Math.max(0, to.degree - 1);
          from.areaId = prevArea;
        });
      }
      if (o.op === 'deleteLink') {
        const idx = G.links.findIndex((l) => l.id === o.id);
        if (idx >= 0) {
          const [removed] = G.links.splice(idx, 1);
          const from = byId(removed.from);
          const to = byId(removed.to);
          if (from) from.degree = Math.max(0, from.degree - 1);
          if (to) to.degree = Math.max(0, to.degree - 1);
          const prevArea = from?.areaId ?? null;
          if (from && removed.type === 'PART_OF' && to?.kind === 'area' && from.areaId === to.id) {
            const nextArea = G.links.find((l) => l.from === from.id && l.type === 'PART_OF' && byId(l.to)?.kind === 'area')?.to ?? null;
            from.areaId = nextArea;
          }
          rev.push(() => {
            G.links.splice(idx, 0, removed);
            if (from) {
              from.degree++;
              from.areaId = prevArea;
            }
            if (to) to.degree++;
          });
        }
      }
      if (o.op === 'mergeNodes') {
        state.dups.merged[o.removeId] = o.keepId;
        rev.push(() => { delete state.dups.merged[o.removeId]; });
      }
    }
    recomputeHidden(G.nodes);
    const id = `c_x_${++state.changeSeq}`;
    state.undoLog.set(id, rev);
    const result: ApplyResult = { change: { ...CHANGES[0], id, summary: (body as { summary: string }).summary }, idMap: {}, touched };
    return { body: result };
  }
  if (key === 'GET /changes') {
    const actor = query.get('actor');
    const q = (query.get('q') ?? '').trim().toLowerCase();
    const offset = Math.max(0, Number(query.get('offset') ?? 0) || 0);
    const limit = Math.max(1, Number(query.get('limit') ?? 50) || 50);
    const list = CHANGES.filter((c) => (!actor || c.actor === actor) && (!q || c.summary.toLowerCase().includes(q)));
    return { body: list.slice(offset, offset + limit) };
  }
  if (method === 'POST' && /^\/changes\/[^/]+\/undo$/.test('/' + seg.join('/'))) {
    const id = seg[1];
    const rev = state.undoLog.get(id);
    if (rev) {
      for (const fn of rev.reverse()) fn();
      state.undoLog.delete(id);
      recomputeHidden(G.nodes);
    }
    return { body: { ...CHANGES[0], id, undone: true } };
  }
  if (key === 'POST /undo') return { body: { ...CHANGES[0], undone: true } };
  if (key === 'GET /sources') return { body: SOURCE_SUMMARIES };
  if (seg[0] === 'sources' && seg[1] && method === 'GET') return { body: SOURCES.find((s) => s.id === seg[1]) ?? SOURCES[0] };
  if (key === 'GET /digest') return { body: digest(query.get('from') ?? dayOffset(6), query.get('to') ?? dayOffset(0)) };
  if (key === 'POST /digest/summary') return { status: 400, body: { error: 'No AI profile is chosen for the digest.', code: 'no_provider' } };
  if (key === 'GET /memory') return { body: state.memory };
  if (key === 'POST /memory') {
    const text = String((body as { text?: string }).text ?? '').trim();
    const note: MemoryNote = { id: `mem_mock${++state.memSeq}`, text, createdAt: iso(0) };
    state.memory = [note, ...state.memory];
    return { body: note };
  }
  if (method === 'DELETE' && seg[0] === 'memory' && seg[1]) {
    state.memory = state.memory.filter((m) => m.id !== seg[1]);
    return { body: { ok: true } };
  }
  if (key === 'POST /backup') return { body: { dir: 'C:/Users/example/sidera-backups/2026-11-25', files: ['graph.json', 'graph.md'] } };
  if (key === 'GET /ai/settings') return { body: settingsView() };
  if (key === 'PUT /ai/settings') {
    state.settings = body as AiSettings;
    return { body: settingsView() };
  }
  if (key === 'PUT /ai/keys') {
    const b = body as { keyEnv: string; value: string };
    if (b.value) state.keys.add(b.keyEnv);
    else state.keys.delete(b.keyEnv);
    return { body: { ok: true } };
  }
  if (seg[0] === 'ai' && seg[1] === 'profiles' && seg[3] === 'test') return { body: { ok: true, message: 'Replied and called the test tool.' } };
  if (key === 'GET /ai/presets') return { body: PRESETS };
  if (key === 'GET /embed/settings') return { body: embedSettingsView() };
  if (key === 'PUT /embed/settings') {
    state.embed = body as EmbedSettings;
    return { body: embedSettingsView() };
  }
  if (key === 'POST /embed/test') {
    const b = (body ?? {}) as Partial<EmbedSettings>;
    const dims = b.dims ?? state.embed.dims;
    const model = b.model || state.embed.model || b.provider || state.embed.provider;
    return { body: { ok: true, message: `Connected. ${model} returned a ${dims}-number vector.` } };
  }
  if (seg[0] === 'auth') {
    const st = () => ({ enabled: state.auth.enabled, authed: state.auth.authed, sessionDays: 30, minPassword: 10 });
    const b = (body ?? {}) as Record<string, string>;
    if (key === 'GET /auth/status') return { body: st() };
    if (key === 'POST /auth/login') {
      if (b.password !== state.auth.password) return { status: 401, body: { error: 'That password is not right.', code: 'unauthorized' } };
      state.auth.authed = true;
      return { body: st() };
    }
    if (key === 'POST /auth/logout') { state.auth.authed = !state.auth.enabled; return { body: st() }; }
    if (!state.auth.authed) return { status: 401, body: { error: 'Sign in to use Sidera.', code: 'unauthorized' } };
    if (key === 'PUT /auth/password') {
      if (state.auth.enabled && b.current !== state.auth.password) return { status: 401, body: { error: 'The current password is not right.', code: 'unauthorized' } };
      if (!b.next || b.next.length < 10) return { status: 400, body: { error: 'Use at least 10 characters.', code: 'invalid' } };
      state.auth.enabled = true;
      state.auth.password = b.next;
      return { body: st() };
    }
    if (key === 'DELETE /auth/password') {
      if (b.current !== state.auth.password) return { status: 401, body: { error: 'The current password is not right.', code: 'unauthorized' } };
      state.auth.enabled = false;
      state.auth.password = '';
      return { body: st() };
    }
    if (key === 'POST /auth/signout-all') return { body: st() };
    if (key === 'GET /auth/tokens') return { body: state.tokens };
    if (key === 'POST /auth/tokens') {
      const view = { id: 'k_mock' + ++state.tokenSeq, name: b.name, scope: b.scope, createdAt: iso(0), lastUsedAt: null };
      state.tokens.push(view);
      return { body: { token: 'sdt_MOCKTOKEN' + state.tokenSeq, view } };
    }
    if (seg[1] === 'tokens' && method === 'DELETE') { state.tokens = state.tokens.filter((t) => t.id !== seg[2]); return { body: { ok: true } }; }
  }
  if (key === 'GET /privacy') return { body: { aiSeesAll: state.aiSeesAll, hiddenFromAi: 2 } };
  if (key === 'PUT /privacy') { state.aiSeesAll = (body as { aiSeesAll: boolean }).aiSeesAll; return { body: { aiSeesAll: state.aiSeesAll, hiddenFromAi: 2 } }; }
  if (key === 'GET /ingest/formats') return { body: { extensions: ['.csv', '.doc', '.docx', '.eml', '.htm', '.html', '.json', '.jsonl', '.markdown', '.md', '.pdf', '.tsv', '.txt'] } };
  if (key === 'POST /extract') {
    state.extracted += 1;
    const nameMatch = /filename="([^"]+)"/.exec(rawBody);
    const filename = nameMatch?.[1] || 'review.pdf';
    if (filename.endsWith('.csv')) {
      const text = '| Day | Km |\n| --- | --- |\n| Sat | 14 |';
      return { body: { filename, text, chars: text.length, reader: 'CSV table' } };
    }
    const text = 'Quarterly review\n\nRevenue grew 12 percent.';
    return { body: { filename, text, chars: text.length, reader: 'PDF' } };
  }
  if (key === 'POST /extract/page') {
    const url = String((body as { url?: string }).url ?? '');
    if (url.includes('locked')) return { status: 502, body: { error: 'That site did not let Sidera read the page.', code: 'page_failed' } };
    const text = 'The tide tables were printed by hand until 1958.';
    return { body: { url, title: 'Tides', text, chars: text.length, reader: 'Web page' } };
  }
  if (key === 'POST /ingest') {
    state.ingested = true;
    state.runPolls = 0;
    state.answered = false;
    state.accepted.delete('p_run');
    state.askQuestions = String((body as { text?: string }).text ?? '').includes('[ask me]');
    return { body: { proposalId: 'p_run', sourceId: 's_a0000001', duplicate: false } };
  }
  if (key === 'POST /capture') {
    state.captures++;
    return { body: { proposalId: 'p_ready', sourceId: 's_a0000001' } };
  }
  if (key === 'GET /proposals') return { body: proposalSummaries() };
  if (seg[0] === 'proposals' && seg[1]) {
    const p = getProposal(seg[1]);
    if (!p) return { status: 404, body: { error: 'No such proposal.', code: 'not_found' } };
    if (method === 'GET' && !seg[2]) return { body: p };
    if (seg[2] === 'answers') {
      state.answered = true;
      state.runPolls = 2;
      return { body: { ...p, status: 'running', questions: p.questions.map((q) => ({ ...q, answer: 'x' })) } };
    }
    if (seg[2] === 'discard') return { body: { ...p, status: 'discarded' } };
    if (seg[2] === 'accept') {
      state.accepted.add(seg[1]);
      const newId = hex('n', 900);
      if (!byId(newId)) {
        const health = G.nodes.find((n) => n.title === 'Work')!;
        G.nodes.push({ id: newId, title: 'Pre-demo run-through', kind: 'practice', notes: 'One full run the night before.', status: 'active', due: null, createdAt: iso(0), updatedAt: iso(0), areaId: health.id, degree: 1, hiddenFrom: [], hiddenEffective: [] });
        G.links.push({ id: hex('l', 900), from: newId, to: titleId('Demo'), type: 'PREPARED_WITH', note: '', createdAt: iso(0) });
      }
      const change: Change = { id: 'c_new', actor: 'ai', summary: 'Accepted 6 items from "Quiz summary"', createdAt: iso(0), undone: false, undoneAt: null, sourceId: 's_a0000001', counts: { nodes: 2, links: 2, entries: 1 } };
      CHANGES.unshift(change);
      return { body: { proposal: { ...p, status: 'accepted', changeId: 'c_new' }, result: { change, idMap: { 'tmp:a': newId }, touched: [newId, titleId('Demo')] } } };
    }
  }
  if (key === 'POST /ask') return { raw: askStream((body as { question: string }).question), contentType: 'text/event-stream' };
  if (key === 'GET /threads') {
    const all: Omit<ChatThread, 'messages'>[] = [
      { id: 't_1', title: 'What fixes have I already rejected?', mode: 'ask', createdAt: iso(3), updatedAt: iso(3) },
      { id: 't_talk1', title: 'Evening review', mode: 'talk', runId: 'r_old', createdAt: iso(1), updatedAt: iso(1) },
    ];
    const m = query.get('mode');
    return { body: m ? all.filter((t) => (t.mode ?? 'ask') === m) : all };
  }
  if (seg[0] === 'threads' && seg[1] && method === 'GET') {
    if (seg[1] === 't_talk1' || seg[1] === 't_started') {
      const t: ChatThread = { id: seg[1], title: 'Evening review', mode: 'talk', messages: [
        { id: 'm_t1', role: 'assistant', text: 'How did today go? Anything you want to remember?', citations: [], visited: [], proposalIds: [], createdAt: iso(1) },
        { id: 'm_t2', role: 'user', text: 'Ran 5k and felt good', citations: [], visited: [], proposalIds: [], createdAt: iso(1) },
      ], createdAt: iso(1), updatedAt: iso(1) };
      return { body: t };
    }
    const t: ChatThread = { id: seg[1], title: 'What fixes have I already rejected?', mode: 'ask', messages: threadMessages(), createdAt: iso(3), updatedAt: iso(3) };
    return { body: t };
  }
  if (key === 'GET /schedule') return { body: scheduleView() };
  if (key === 'PUT /schedule') {
    const b = body as ScheduleSettings;
    state.schedule = {
      paused: b.paused,
      talk: b.talk,
      checkins: b.checkins.map((c) => ({ ...c, id: c.id || `k_new${++state.newCheckins}` })),
    };
    state.scheduleSaves++;
    if (state.failNextSave) {
      state.failNextSave = false;
      state.scheduleSaves--;
      return { status: 500, body: { error: 'The disk is full (mock).', code: 'internal' } };
    }
    return { body: scheduleView() };
  }
  if (key === 'GET /runs' && state.emptyMode) return { body: [] };
  if (key === 'GET /runs') {
    const st = query.get('status') ?? 'due';
    return { body: state.runs.filter((r) => r.status === st) };
  }
  if (method === 'POST' && seg[0] === 'checkins' && seg[2] === 'run') {
    const c = state.schedule.checkins.find((x) => x.id === seg[1]);
    if (!c) return { status: 404, body: { error: 'No such check-in.', code: 'not_found' } };
    state.runs.forEach((r) => r.checkinId === c.id && r.status === 'due' && (r.status = 'skipped'));
    const run: CheckinRun = { id: `r_run${++state.runSeq}`, checkinId: c.id, kind: c.kind, name: c.name, focus: c.focus, dueAt: iso(0), status: 'due', threadId: null };
    state.runs.unshift(run);
    state.ranNow.push(c.id);
    return { body: run };
  }
  if (method === 'POST' && seg[0] === 'runs' && seg[2] === 'skip') {
    const r = state.runs.find((x) => x.id === seg[1]);
    if (!r) return { status: 404, body: { error: 'No such run.', code: 'not_found' } };
    if (r.status === 'started') return { status: 409, body: { error: 'Already started.', code: 'conflict' } };
    r.status = 'skipped';
    state.skipped.push(r.id);
    return { body: r };
  }
  if (key === 'GET /push/key') return { body: { publicKey: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U' } };
  if (key === 'POST /push/subscribe') {
    const d: PushDevice = { id: `d_dev${state.pushDevices.length + 1}`, label: (body as { label?: string }).label ?? 'Device', createdAt: iso(0) };
    state.pushDevices.push(d);
    return { body: d };
  }
  if (key === 'POST /push/unsubscribe') {
    const b = body as { id?: string };
    state.pushDevices = state.pushDevices.filter((d) => d.id !== b.id);
    return { body: { ok: true } };
  }
  if (key === 'POST /push/test') return { body: { sent: state.pushDevices.length, failed: 0 } };
  if (key === 'GET /talk/starters' || key === 'POST /talk/starters/refresh') {
    const starters: StarterQuestions = {
      talk: [
        { id: 'st_least_1', question: 'Have you had a chance to look at "Demo kit"?', kind: 'least_entries', reason: 'No entries yet' },
        { id: 'st_least_2', question: 'Anything new with The CEO lately?', kind: 'least_entries', reason: 'No entries yet' },
        { id: 'st_conn_1', question: '"Demo" ties into a lot right now — how is it going?', kind: 'most_connected', reason: 'Most connected' },
      ],
      ask: [
        'What is connected to Demo?',
        'What fixes have I already rejected?',
        'What open tasks or goals need attention?',
      ],
      generatedAt: iso(0),
    };
    return { body: starters };
  }
  if (key === 'POST /talk') return talk(body as TalkBody);
  void rawBody;
  return { status: 404, body: { error: `The mock has no answer for ${key}.`, code: 'not_found' } };
}

async function installMock(page: Page) {
  await page.route('**/api/**', async (r: Route) => {
    if (state.offline) {
      await r.abort('failed');
      return;
    }
    const req = r.request();
    const url = new URL(req.url());
    let body: unknown = undefined;
    const raw = req.postData() ?? '';
    try {
      body = raw ? JSON.parse(raw) : undefined;
    } catch {
      body = undefined;
    }
    const reply = route(req.method(), url.pathname, url.searchParams, body, raw);
    if (reply.raw !== undefined) await r.fulfill({ status: 200, contentType: reply.contentType ?? 'text/plain', headers: reply.headers, body: reply.raw });
    else await r.fulfill({ status: reply.status ?? 200, contentType: 'application/json', body: JSON.stringify(reply.body) });
  });
}

function serveDist(): Promise<Server> {
  const mime: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
  const server = createServer((req, res) => {
    const p = decodeURIComponent((req.url ?? '/').split('?')[0]);
    let file = resolve(DIST, '.' + p);
    if (!file.startsWith(DIST) || !existsSync(file) || statSync(file).isDirectory()) {
      // Like the real server: a missing file with an extension is a 404, anything else is the page.
      if (extname(p)) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      file = join(DIST, 'index.html');
    }
    res.writeHead(200, { 'content-type': mime[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  return new Promise((ok, bad) => {
    server.once('error', bad);
    server.listen(MOCK_PORT, '127.0.0.1', () => ok(server));
  });
}

// ------------------------------------------------------------------ the run

const failures: string[] = [];
const notes: string[] = [];
let shotNo = 0;

async function main() {
  if (MOCK && !existsSync(join(DIST, 'index.html'))) {
    console.error(`web/dist is missing. Run: npm run build`);
    process.exit(2);
  }
  mkdirSync(OUT, { recursive: true });
  const server = MOCK ? await serveDist() : null;
  const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist'] });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
    context.setDefaultTimeout(12000);
    const page = await context.newPage();
    page.on('pageerror', (e) => failures.push(`page error: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() !== 'error') return;
      // The mock answers the digest summary with a deliberate 400 (no provider); the browser logs that fetch.
      if (MOCK && (m.text().includes('status of 400') || m.text().includes('status of 401'))) return;
      if (MOCK && state.offline && m.text().includes('net::ERR_')) return;
      failures.push(`console.error: ${m.text()}`);
    });
    if (MOCK) await installMock(page);
    else {
      // Read-only guard: the page itself must not write anything while this runs against a real server.
      await page.route('**/api/**', async (r) => {
        const method = r.request().method();
        if (method === 'GET') return r.continue();
        failures.push(`the page tried to ${method} ${new URL(r.request().url()).pathname} (blocked, this run is read-only)`);
        return r.abort();
      });
    }

    const shot = async (name: string) => {
      const file = join(OUT, `${String(++shotNo).padStart(2, '0')}-${name}.png`);
      await page.screenshot({ path: file });
    };
    const step = async (name: string, fn: () => Promise<void>) => {
      if (ONLY === 'phone' && !name.startsWith('pwa')) return;
      if (process.env.SMOKE_VERBOSE) console.log(`step ${name}`);
      try {
        await fn();
      } catch (e) {
        failures.push(`${name}: ${(e as Error).message.split('\n')[0]}`);
        if (process.env.SMOKE_VERBOSE) console.log(`  FAILED ${name}: ${(e as Error).message.split('\n').slice(0, 8).join(' | ')}`);
      }
      try {
        await shot(name);
      } catch (e) {
        failures.push(`${name}: screenshot failed: ${(e as Error).message}`);
      }
    };
    const see = async (selector: string, what: string, timeout = 8000) => {
      try {
        await page.locator(selector).first().waitFor({ state: 'visible', timeout });
      } catch {
        throw new Error(`expected element missing: ${what} (${selector})`);
      }
    };
    const openView = async (v: string) => {
      const btn = page.locator(`.rail-btn[data-view="${v}"]`);
      if ((await btn.getAttribute('aria-pressed')) !== 'true') await btn.click();
      await see(`[data-testid="panel-${v}"]`, `${v} panel`);
      await page.waitForTimeout(320); // let the panel finish its short entrance
    };

    const modeNow = async () => (await page.locator('[data-testid="ui-switch"]').getAttribute('data-mode')) ?? '';
    const switchTo = async (m: 'simple' | 'full') => {
      await page.locator(`[data-testid="ui-${m}"]`).click();
      await see(m === 'simple' ? '[data-testid="simple"]' : '[data-testid="full"]', `${m} mode after the switch`);
    };
    const mapReady = async () => {
      await see('[data-testid="map"] canvas', 'map canvas');
      await see('.map-foot', 'map status line');
      await page.waitForFunction("(document.querySelector('.map-foot')?.textContent ?? '').match(/^\\s*[1-9]/)", undefined, { timeout: 12000 }).catch(() => {
        throw new Error('the map shows no nodes after load');
      });
      await page.waitForTimeout(2800); // let the layout settle
    };

    // ---------------------------------------------------------------- Simple mode on a desktop window: four tabs and a rail
    const tabTo = async (t: string) => {
      await page.locator(`[data-testid="tab-${t}"]`).click();
      await see(`.pane:not([hidden]) .tab`, `the ${t} tab`);
      await page.waitForTimeout(250);
    };
    const noSideways = async (what: string) => {
      const over = (await page.evaluate('document.documentElement.scrollWidth - window.innerWidth')) as number;
      if (over > 0) throw new Error(`${what} scrolls sideways by ${over}px`);
    };
    if (MOCK) state.emptyMode = true;
    await step(MOCK ? 'simple-empty' : 'simple-first-visit', async () => {
      await page.goto(BASE, { waitUntil: 'load' });
      await see('[data-testid="simple"]', 'Simple mode as the default for a first visit');
      if ((await modeNow()) !== 'simple') throw new Error('the switch does not show Simple on a first visit');
      await see('[data-testid="talk"]', 'Talk as the first tab');
      await see('#talk-input', 'the message box');
      await see('[data-testid="send"]', 'the send button');
      await see('[data-testid="mode-ask"]', 'the Talk | Ask switch');
      await see('[data-testid="open-ingest"]', 'the plus button');
      await see('[data-testid="chip-whatsnew"]', 'the "What\'s new?" chip');
      for (const t of ['talk', 'inbox', 'graph', 'more']) await see(`[data-testid="tab-${t}"]`, `the ${t} tab button`);
      if (await page.locator('.rail').count()) throw new Error('Simple mode shows the rail of Full mode');
      await page.waitForTimeout(600);
    });
    if (MOCK) {
      await step('simple-inbox-empty', async () => {
        await tabTo('inbox');
        await see('[data-testid="empty-state"]', 'the empty state');
      });
    }

    await step('simple-settings', async () => {
      await tabTo('more');
      await see('[data-testid="more"]', 'the More tab');
      await page.locator('[data-testid="open-settings"]').click();
      await see('[data-testid="settings-sheet"]', 'Settings opened over Simple mode');
      await see('[data-testid="settings-sheet"] .privacy', 'the settings content');
      if ((await modeNow()) !== 'simple') throw new Error('opening Settings changed the mode');
      await page.waitForTimeout(400);
      await shot('simple-settings-open');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(250);
      if (await page.locator('[data-testid="settings-sheet"]').count()) throw new Error('Esc did not close the settings sheet');
    });

    if (MOCK) {
      state.emptyMode = false;
      await step('simple-feed', async () => {
        await page.reload({ waitUntil: 'load' });
        await see('[data-testid="simple"]', 'Simple mode after a reload');
        await tabTo('inbox');
        await see('[data-card="review"][data-pid="p_ready"] [data-testid="review-sentence"]', 'a review card with one plain sentence');
        await see('[data-card="questions"][data-pid="p_q"] textarea', 'a questions card with answer boxes');
        await see('[data-card="due"]', 'the due check-in card');
        await see('[data-card="activity"] li', 'recent activity');
        await see('[data-testid="inbox-badge"]', 'the count on the Inbox tab');
        const s = await page.locator('[data-card="review"][data-pid="p_ready"] [data-testid="review-sentence"]').innerText();
        if (!/\d+ new things?(, \d+ edits?)?, \d+ connections?/.test(s)) throw new Error(`the review sentence reads "${s}"`);
        await page.waitForTimeout(800);
      });

      await step('ingest-routing', async () => {
        await tabTo('talk');
        await page.locator('[data-testid="open-ingest"]').click();
        await see('[data-testid="ingest-sheet"]', 'the ingest sheet');
        const hint = page.locator('[data-testid="composer-hint"]');
        const box = page.locator('[data-testid="ingest-input"]');
        await box.fill('Ran 5k, felt slow');
        if ((await hint.getAttribute('data-route')) !== 'capture') throw new Error('one short line is not routed to quick capture');
        await box.fill('A line\nand another line');
        if ((await hint.getAttribute('data-route')) !== 'ingest') throw new Error('text with a line break is not routed to ingest');
        await box.fill('x'.repeat(260));
        if ((await hint.getAttribute('data-route')) !== 'ingest') throw new Error('a long line is not routed to ingest');
        await box.fill('');
        await shot('simple-ingest-sheet');
        await page.keyboard.press('Escape');
        await page.waitForTimeout(200);
        if (await page.locator('[data-testid="ingest-sheet"]').count()) throw new Error('Esc did not close the ingest sheet');
      });

      await step('capture', async () => {
        const send = async (t: string) => {
          await page.locator('[data-testid="open-ingest"]').click();
          await page.locator('[data-testid="ingest-input"]').fill(t);
          await page.locator('[data-testid="btn-add"]').click();
          await page.waitForFunction("!document.querySelector('[data-testid=\"ingest-sheet\"]')", undefined, { timeout: 5000 });
        };
        await send('Ran 5k this morning, felt slow');
        if (state.captures !== 1) throw new Error(`capture was called ${state.captures} times, expected 1`);
        await send('Slept badly, again');
        if ((state.captures as number) !== 2) throw new Error('the second capture did not arrive');
      });

      await step('ingest-to-review', async () => {
        // Hold the mock in "Reading" until the feed card and progress bar are captured, then let polling advance.
        state.holdReading = true;
        try {
          await page.locator('[data-testid="open-ingest"]').click();
          await page.locator('[data-testid="ingest-input"]').fill('Tomorrow is the demo [ask me].\nStage fear is fear of no spec, not of audiences.\nThe CEO decides on taste.');
          await page.locator('[data-testid="btn-add"]').click();
          await page.waitForFunction("!document.querySelector('[data-testid=\"ingest-sheet\"]')", undefined, { timeout: 5000 });
          await tabTo('inbox');
          await see('[data-card="reading"][data-pid="p_run"]', 'a Reading card with progress', 6000);
          await see('[data-card="reading"][data-pid="p_run"] progress', 'the reading progress bar', 6000);
          await shot('simple-reading');
        } finally {
          state.runPolls = 3;
          state.holdReading = false;
        }
        await see('[data-card="questions"][data-pid="p_run"] textarea', 'the questions arriving in the feed', 12000);
        await page.locator('[data-card="questions"][data-pid="p_run"] textarea').first().fill('Thursday');
        await shot('simple-questions');
        await page.locator('[data-card="questions"][data-pid="p_run"]').getByRole('button', { name: 'Continue' }).click();
        await see('[data-card="review"][data-pid="p_run"] [data-testid="review-sentence"]', 'the review card after the answers', 14000);
        await page.locator('[data-card="review"][data-pid="p_run"]').getByRole('button', { name: /Look through/ }).click();
        await see('[data-card="review"][data-pid="p_run"] .checklist li', 'the expandable checklist');
        await see('[data-card="review"][data-pid="p_run"] .checklist .quote', 'a source quote in the checklist');
        await page.waitForTimeout(300);
      });

      await step('accept-and-undo-in-feed', async () => {
        await page.locator('[data-card="review"][data-pid="p_run"]').getByRole('button', { name: 'Accept all' }).click();
        await see('[data-card="done"][data-pid="p_run"] [data-testid="done-text"]', 'what was written, in the feed');
        await see('[data-card="done"][data-pid="p_run"] [data-testid="undo-card"]', 'an Undo button on the card');
        const acceptToast = page.locator('.toast', { hasText: 'Added 5 things.' });
        await acceptToast.waitFor({ state: 'visible', timeout: 5000 });
        await acceptToast.getByRole('button', { name: 'Undo' }).waitFor({ state: 'visible', timeout: 5000 });
        await page.waitForTimeout(700);
        await shot('simple-accepted');
        await page.locator('[data-card="done"][data-pid="p_run"] [data-testid="undo-card"]').click();
        await page.waitForFunction("(document.querySelector('[data-card=\"done\"][data-pid=\"p_run\"]')?.textContent ?? '').includes('Undone')", undefined, { timeout: 6000 }).catch(() => {
          throw new Error('the card did not show Undone after Undo');
        });
        await acceptToast.waitFor({ state: 'hidden', timeout: 4000 }).catch(() => {
          throw new Error('the accept Undo toast stayed visible after undoing on the card');
        });
      });

      await step('on-this-day', async () => {
        await tabTo('talk');
        await see('[data-testid="on-this-day"]', 'the On this day card on the empty Talk screen');
        if (!state.otdDates.includes(dayOffset(0))) throw new Error(`the page did not send its own date (sent ${state.otdDates.join(', ')})`);
        if ((await page.locator('[data-testid="otd-day"]').count()) !== 2) throw new Error('more than the first two days show before "Show more"');
        await page.locator('[data-testid="otd-all"]').click();
        await see('[data-testid="otd-node"]', 'a node added a year ago, after Show more');
        await page.waitForTimeout(300);
        await shot('talk-on-this-day');
        await page.locator('[data-testid="otd-entry"]').first().click();
        await see('[data-testid="node-card"] h2', 'the node card from an On this day row');
        const title = await page.locator('[data-testid="node-card"] h2').innerText();
        if (title !== 'Sleep by 11') throw new Error(`the row opened "${title}", expected "Sleep by 11"`);
        await page.locator('[data-testid="sheet-close"]').click();
        await page.waitForTimeout(250);
        const before = state.talkCalls.length;
        await page.locator('[data-testid="otd-talk"]').first().click();
        await see('.bubble.assistant', 'the talk opened with a question about that day', 8000);
        const call = state.talkCalls[before];
        if (!call?.opening || !/^A week ago, on .+, you logged "Slept" \(Sleep by 11\)\. How has it gone since\?$/.test(call.opening)) {
          throw new Error(`the talk opened with "${call?.opening ?? '(nothing)'}"`);
        }
        await page.locator('[data-testid="new-talk"]').click();
        await see('[data-testid="chip-whatsnew"]', 'the empty Talk screen again after New talk');
      });

      await step('stale-things', async () => {
        await tabTo('inbox');
        await see('[data-testid="stale-card"]', 'the Gone quiet card in the Inbox');
        const rows = page.locator('[data-testid="stale-row"]');
        if ((await rows.count()) !== 3) throw new Error(`${await rows.count()} rows show before "Show more", expected 3`);
        const first = await rows.first().innerText();
        if (!first.includes('Ship the side project') || !/nothing new for 2 months/.test(first)) throw new Error(`the first row reads "${first.replace(/\s+/g, ' ')}"`);
        await page.locator('[data-testid="stale-all"]').click();
        if ((await rows.count()) !== 4) throw new Error('Show more did not show the fourth row');
        await page.locator('[data-testid="stale-card"]').scrollIntoViewIfNeeded();
        await page.waitForTimeout(300);
        await shot('inbox-stale');

        // Snooze, then Undo from the toast.
        const sideProject = titleId('Ship the side project');
        await page.locator(`[data-testid="stale-row"][data-id="${sideProject}"] [data-testid="stale-snooze"]`).click();
        await page.waitForFunction(`!document.querySelector('[data-testid="stale-row"][data-id="${sideProject}"]')`, undefined, { timeout: 5000 });
        if (!state.stale.snoozed.includes(sideProject)) throw new Error('Snooze did not reach the server');
        await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
        await see(`[data-testid="stale-row"][data-id="${sideProject}"]`, 'the row back after Undo on the snooze');
        if (!state.stale.unsnoozed.includes(sideProject)) throw new Error('Undo did not end the snooze');

        // Done and Drop are status changes.
        const budget = titleId('Monthly budget review');
        await page.locator(`[data-testid="stale-row"][data-id="${budget}"] [data-testid="stale-done"]`).click();
        await page.waitForFunction(`!document.querySelector('[data-testid="stale-row"][data-id="${budget}"]')`, undefined, { timeout: 5000 });
        const physio = titleId('Physio exercises');
        await page.locator(`[data-testid="stale-row"][data-id="${physio}"] [data-testid="stale-drop"]`).click();
        await page.waitForFunction(`!document.querySelector('[data-testid="stale-row"][data-id="${physio}"]')`, undefined, { timeout: 5000 });
        if (state.stale.closed[budget] !== 'done' || state.stale.closed[physio] !== 'rejected') throw new Error(`the status changes sent were ${JSON.stringify(state.stale.closed)}`);

        // The title opens the node card.
        await page.locator(`[data-testid="stale-row"][data-id="${sideProject}"] .stale-open`).click();
        await see('[data-testid="node-card"] h2', 'the node card from a Gone quiet row');
        const title = await page.locator('[data-testid="node-card"] h2').innerText();
        if (title !== 'Ship the side project') throw new Error(`the row opened "${title}"`);
        await page.locator('[data-testid="sheet-close"]').click();
        await page.waitForTimeout(250);
        // Put the mock back for later steps.
        state.stale = { snoozed: [], unsnoozed: [], closed: {} };
        byId(budget)!.status = 'active';
        byId(physio)!.status = 'active';
      });

      await step('due-soon', async () => {
        await tabTo('inbox');
        await see('[data-testid="due-soon-card"]', 'the Due soon card in the Inbox');
        const rows = page.locator('[data-testid="due-row"]');
        if ((await rows.count()) !== 2) throw new Error(`${await rows.count()} rows are due soon, expected 2`);
        const first = (await rows.first().innerText()).replace(/\s+/g, ' ');
        if (!first.includes('Emergency fund') || !first.includes('2 days overdue')) throw new Error(`the first row reads "${first}"`);
        await page.locator('[data-testid="due-soon-card"]').scrollIntoViewIfNeeded();
        await page.waitForTimeout(300);
        await shot('inbox-due');

        // A week later counts from today for something overdue.
        const fund = titleId('Emergency fund');
        const row = `[data-testid="due-row"][data-id="${fund}"]`;
        await page.locator(`${row} [data-testid="due-later"]`).click();
        await page.waitForFunction(`document.querySelector('[data-testid="due-row"]')?.getAttribute('data-id') !== "${fund}"`, undefined, { timeout: 5000 });
        if (byId(fund)!.due !== dayOffset(-7)) throw new Error(`+1 week sent ${byId(fund)!.due}`);

        const debt = titleId('Sleep debt');
        await page.locator(`[data-testid="due-row"][data-id="${debt}"] [data-testid="due-done"]`).click();
        await page.waitForFunction(`!document.querySelector('[data-testid="due-row"][data-id="${debt}"]')`, undefined, { timeout: 5000 });
        if (state.stale.closed[debt] !== 'done') throw new Error('Done did not reach the server');

        // The node card shows the date, and it can be changed or removed there.
        await page.locator(`${row} .stale-open`).click();
        const input = page.locator('[data-testid="node-card"] [data-testid="due-input"]');
        await see('[data-testid="node-card"] [data-testid="due-input"]', 'the due date on the node card');
        if ((await input.inputValue()) !== dayOffset(-7)) throw new Error(`the card shows ${await input.inputValue()}`);
        await input.fill(dayOffset(-12));
        await page.locator('[data-testid="node-card"] [data-testid="due-save"]').click();
        await see('[data-testid="node-card"] [data-testid="due-remove"]', 'the saved date');
        if (byId(fund)!.due !== dayOffset(-12)) throw new Error(`Save date sent ${byId(fund)!.due}`);
        await shot('node-card-due');
        await page.locator('[data-testid="node-card"] [data-testid="due-remove"]').click();
        await page.waitForFunction(`!document.querySelector('[data-testid="node-card"] [data-testid="due-remove"]')`, undefined, { timeout: 5000 });
        if (byId(fund)!.due !== null) throw new Error('Remove did not clear the date');
        await page.locator('[data-testid="sheet-close"]').click();
        await page.waitForTimeout(250);
        state.stale = { snoozed: [], unsnoozed: [], closed: {} };
        byId(debt)!.status = null;
        resetDue();
      });

      await step('duplicates', async () => {
        await tabTo('inbox');
        await see('[data-testid="dup-card"]', 'the Maybe the same card in the Inbox');
        const pairs = page.locator('[data-testid="dup-pair"]');
        // The group comes first, then the first pair: two cards before "Show more".
        const group = page.locator('[data-testid="dup-group"]');
        if ((await group.count()) !== 1 || (await pairs.count()) !== 1) throw new Error(`${await group.count()} groups and ${await pairs.count()} pairs show before "Show more", expected 1 and 1`);
        const groupText = (await group.innerText()).replace(/\s+/g, ' ');
        if (!/Similar notes · 3 together.*Social battery.*Logic-first.*The dam/.test(groupText)) throw new Error(`the group reads "${groupText}"`);
        const first = (await pairs.first().innerText()).replace(/\s+/g, ' ');
        if (!/Similar names.*Weekly review.*2 log entries.*Monthly budget review/.test(first)) throw new Error(`the first pair reads "${first}"`);
        await page.locator('[data-testid="dup-all"]').click();
        if ((await pairs.count()) !== 3) throw new Error('Show more did not show the third pair');
        // Why notes matched: how close, and which words both use (or that the words differ).
        if (!/88% alike\. Few words in common/.test(groupText)) throw new Error(`the group does not say why it matched: "${groupText}"`);
        const third = (await pairs.nth(2).innerText()).replace(/\s+/g, ' ');
        if (!/Similar notes.*90% alike\. Both mention walk, morning\./.test(third)) throw new Error(`the meaning pair does not say why it matched: "${third}"`);
        if ((await page.locator('[data-testid="dup-detail"]').count()) !== 2) throw new Error('only notes matches should say why they matched');
        await page.locator('[data-testid="dup-card"]').scrollIntoViewIfNeeded();
        await page.waitForTimeout(300);
        await shot('inbox-duplicates');

        // A group: Not the same hides all of it, Undo brings it back, Keep this merges every other one in a single change.
        const groupId = DUP_GROUP.map(titleId).sort().join('~');
        await page.locator(`[data-testid="dup-group"][data-id="${groupId}"] [data-testid="dup-not-same"]`).click();
        await page.waitForFunction(`!document.querySelector('[data-testid="dup-group"]')`, undefined, { timeout: 5000 });
        if (!state.dups.groupOff) throw new Error('Not the same on a group did not reach the server');
        await page.locator('.toast').last().getByRole('button', { name: 'Undo' }).click();
        await see('[data-testid="dup-group"]', 'the group back after Undo on Not the same');
        if (state.dups.groupOff) throw new Error('Undo did not take the group mark back');
        const keepNode = titleId(DUP_GROUP[0]);
        await page.locator(`[data-testid="dup-group"] [data-testid="dup-side"][data-id="${keepNode}"] [data-testid="dup-keep"]`).click();
        await page.waitForFunction(`!document.querySelector('[data-testid="dup-group"]')`, undefined, { timeout: 5000 });
        for (const other of DUP_GROUP.slice(1)) if (state.dups.merged[titleId(other)] !== keepNode) throw new Error(`the merge sent was ${JSON.stringify(state.dups.merged)}`);
        const groupToast = await page.locator('.toast').last().innerText();
        if (!groupToast.includes('Merged 2 others into "Social battery"')) throw new Error(`the toast reads "${groupToast}"`);
        state.dups.merged = {};

        // Not the same, then Undo from the toast.
        const sleepId = [titleId('Sleep by 11'), titleId('Sleep debt')].sort().join('~');
        await page.locator(`[data-testid="dup-pair"][data-id="${sleepId}"] [data-testid="dup-not-same"]`).click();
        await page.waitForFunction(`!document.querySelector('[data-testid="dup-pair"][data-id="${sleepId}"]')`, undefined, { timeout: 5000 });
        if (!state.dups.notSame.includes(sleepId)) throw new Error('Not the same did not reach the server');
        await page.locator('.toast').last().getByRole('button', { name: 'Undo' }).click();
        await see(`[data-testid="dup-pair"][data-id="${sleepId}"]`, 'the pair back after Undo on Not the same');
        if (!state.dups.back.includes(sleepId)) throw new Error('Undo did not take the mark back');

        // Keep this merges the other node into the kept one.
        const run = titleId('Run a 10k');
        const walk = titleId('Morning walk');
        const walkPair = [run, walk].sort().join('~');
        await page.locator(`[data-testid="dup-pair"][data-id="${walkPair}"] [data-testid="dup-side"][data-id="${run}"] [data-testid="dup-keep"]`).click();
        await page.waitForFunction(`!document.querySelector('[data-testid="dup-pair"][data-id="${walkPair}"]')`, undefined, { timeout: 5000 });
        if (state.dups.merged[walk] !== run) throw new Error(`the merge sent was ${JSON.stringify(state.dups.merged)}`);
        const toast = await page.locator('.toast').last().innerText();
        if (!toast.includes('Merged "Morning walk" into "Run a 10k"')) throw new Error(`the toast reads "${toast}"`);

        // A title opens the node card.
        await page.locator(`[data-testid="dup-side"][data-id="${titleId('Weekly review')}"] .stale-open`).first().click();
        await see('[data-testid="node-card"] h2', 'the node card from a Maybe the same row');
        const title = await page.locator('[data-testid="node-card"] h2').innerText();
        if (title !== 'Weekly review') throw new Error(`the row opened "${title}"`);
        await page.locator('[data-testid="sheet-close"]').click();
        await page.waitForTimeout(250);
        state.dups = { notSame: [], back: [], merged: {}, groupOff: false };
      });

      await step('talk-desktop', async () => {
        await tabTo('talk');
        await page.locator('[data-testid="chip-whatsnew"]').click();
        await see('.bubble.assistant', 'the AI opening the talk', 8000);
        await shot('talk-opened');
        await page.locator('#talk-input').fill('Ran 5k and felt good [apply]');
        await page.keyboard.press('Enter');
        await see('[data-testid="applied"]', 'an applied line', 8000);
        await page.waitForTimeout(400);
        await shot('talk-applied');
      });
      await step('talk-past-sheet', async () => {
        await page.locator('[data-testid="past-talks"]').click();
        await see('[data-testid="past-row"]', 'a past talk');
        await shot('talk-past');
        await page.keyboard.press('Escape');
      });

      await step('simple-ask', async () => {
        await page.locator('[data-testid="mode-ask"]').click();
        await page.locator('#talk-input').fill('What fixes have I already rejected?');
        await page.locator('[data-testid="send"]').click();
        await see('.bubble.assistant .chip', 'an answer with node chips', 10000);
        await page.waitForTimeout(500);
      });

      await step('chip-opens-node-card', async () => {
        await page.locator('.bubble.assistant .chip', { hasText: 'Fail-fast loop' }).last().click();
        await see('[data-testid="node-card"] h2', 'the node card');
        const title = await page.locator('[data-testid="node-card"] h2').innerText();
        if (title !== 'Fail-fast loop') throw new Error(`the node card is for "${title}"`);
        await see('[data-testid="node-card"] .chart svg', 'the small chart for the numbers in the log');
        await see('[data-testid="node-card"] .link-row', 'its links as a list of other nodes');
        await see('[data-testid="open-on-map"]', 'the Open on the map button');
        if ((await modeNow()) !== 'simple') throw new Error('opening the card changed the mode');
        await page.waitForTimeout(500);
      });

      await step('node-card-edit', async () => {
        const card = page.locator('[data-testid="node-card"]');
        await card.locator('input[aria-label="What happened"]').fill('Fixed the slide order');
        await card.getByRole('button', { name: 'Add', exact: true }).click();
        await page.waitForTimeout(500);
        await card.getByRole('button', { name: 'Edit' }).click();
        await card.locator('textarea[aria-label="Notes"]').fill('Edited in the card.');
        await card.getByRole('button', { name: 'Save notes' }).click();
        await page.waitForTimeout(500);
        // a link inside the card opens the next node
        await card.locator('.link-row .node-link').first().click();
        await page.waitForTimeout(600);
        const t2 = await page.locator('[data-testid="node-card"] h2').innerText();
        if (t2 === 'Fail-fast loop') throw new Error('clicking a link in the card did not open that node');
        await page.locator('[data-testid="sheet-close"]').click();
      });

      await step('graph-tab-desktop', async () => {
        await tabTo('graph');
        await see('[data-testid="map"] canvas', 'the map in the Graph tab');
        await page.waitForTimeout(2200);
        await page.locator('#map-search').fill('Fail');
        await see('.picker-list button', 'a search result');
        await page.locator('.picker-list button').first().click();
        await see('[data-testid="node-card"] h2', 'the node card after picking a result');
        await page.waitForTimeout(900);
        await shot('graph-node-sheet');
        await page.locator('[data-testid="sheet-close"]').click();
      });

      await step('node-card-merge', async () => {
        if (!MOCK) return;
        await tabTo('graph');
        await page.locator('#map-search').fill('Fail');
        await see('.picker-list button', 'a search result');
        await page.locator('.picker-list button').first().click();
        await see('[data-testid="node-card-merge"]', 'the Merge into another node button on the card');
        await page.locator('[data-testid="node-card-merge"]').click();
        const modal = page.locator('.modal[role="dialog"]');
        await modal.waitFor({ state: 'visible', timeout: 5000 });
        if (!(await modal.locator('[data-testid="merge-confirm"]').isDisabled())) {
          throw new Error('Merge button should be disabled before picking a target node');
        }
        await modal.locator('input[type="search"]').fill('Emergency');
        await see('.modal .picker-list button', 'a merge target result');
        await modal.locator('.picker-list button').first().click();
        await see('[data-testid="merge-preview"]', 'the merge preview text');
        await shot('node-card-merge-modal');
        await modal.locator('[data-testid="merge-confirm"]').click();
        await page.waitForFunction("!document.querySelector('.modal[role=\"dialog\"]')", undefined, { timeout: 5000 });
        await page.waitForFunction("document.querySelector('[data-testid=\"node-card\"] h2')?.textContent?.startsWith('Emergency fund')", undefined, { timeout: 5000 });
        const failId = titleId('Fail-fast loop');
        const keepId = titleId('Emergency fund');
        if (state.dups.merged[failId] !== keepId) throw new Error(`expected merge of Fail-fast loop into Emergency fund, got ${JSON.stringify(state.dups.merged)}`);
        const toast = page.locator('.toast', { hasText: 'Merged "Fail-fast loop" into "Emergency fund".' });
        await toast.waitFor({ state: 'visible', timeout: 5000 });
        await toast.getByRole('button', { name: 'Undo' }).click();
        await page.waitForTimeout(400);
        if (failId in state.dups.merged) throw new Error('Undo did not revert the merge');
        await page.locator('[data-testid="sheet-close"]').click();
        await page.waitForFunction("!document.querySelector('[data-testid=\"node-card\"]')", undefined, { timeout: 4000 });
        await page.locator('#map-search').fill('');
      });

      await step('export-area', async () => {
        if (!MOCK) return;
        await tabTo('graph');
        await page.locator('#map-search').fill('Work');
        await page.locator('.picker-list button').filter({ hasText: 'Work' }).first().click();
        const card = page.locator('[data-testid="node-card"]');
        await see('[data-testid="node-card"] [data-testid="export-open"]', 'Export on an area card');
        await card.locator('[data-testid="export-open"]').click();
        await see('[data-testid="export-box"]', 'the export choices');
        await card.locator('[data-testid="export-json"]').click();
        await card.getByRole('switch', { name: 'Leave out private things' }).click();
        await card.locator('[data-testid="export-box"]').scrollIntoViewIfNeeded();
        await shot('export-choices');
        const [file] = await Promise.all([page.waitForEvent('download'), card.locator('[data-testid="export-download"]').click()]);
        if (!/^sidera-work-[0-9-]+\.json$/.test(file.suggestedFilename())) throw new Error(`the file is called ${file.suggestedFilename()}`);
        const asked = state.exports.at(-1);
        if (asked?.node !== titleId('Work') || asked.format !== 'json' || asked.private !== 'leave-out') throw new Error(`the server was asked for ${JSON.stringify(asked)}`);
        await see('.toast', 'the "Saved" message');
        await see('[data-testid="node-card"] [data-testid="export-open"]', 'the closed Export button after a download');
        await page.locator('[data-testid="sheet-close"]').click();
        await page.locator('#map-search').fill('Fail');
        await page.locator('.picker-list button').first().click();
        await see('[data-testid="node-card"] h2', 'a card for a node that is not an area');
        await page.waitForTimeout(400);
        if (await card.locator('[data-testid="export-open"]').count()) throw new Error('Export is offered on a node that is not an area or group');
        await page.locator('[data-testid="sheet-close"]').click();
      });

      await step('graph-browse-simple', async () => {
        if (!MOCK) return;
        await tabTo('graph');
        await page.locator('[data-testid="graph-list-btn"]').click();
        await see('[data-testid="graph-list"]', 'the node list in the Graph tab');
        await see('[data-testid="node-row"]', 'nodes in the list');
        const work = titleId('Work');
        await page.locator('[data-testid="nodes-area"]').selectOption(work);
        await page.waitForFunction(`Array.from(document.querySelectorAll('[data-testid="node-row"]')).every(el => el.getAttribute('data-area') === ${JSON.stringify(work)})`, undefined, { timeout: 5000 });
        await page.locator('[data-testid="nodes-status"]').selectOption('active');
        await page.waitForFunction("Array.from(document.querySelectorAll('[data-testid=\"node-row\"]')).every(el => el.getAttribute('data-status') === 'active')", undefined, { timeout: 5000 });
        await shot('graph-browse-list');
        await page.locator('[data-testid="nodes-clear"]').click();
        await page.locator('[data-testid="node-row"]').first().click();
        await see('[data-testid="node-card"] h2', 'the node card opened from the list');
        await page.locator('[data-testid="sheet-close"]').click();
        await page.locator('[data-testid="mode-2d"]').click();
        await see('[data-testid="map"] canvas', 'the map after returning from List');
      });

      // "Sort into groups" waits until 15 things sit straight under an area.
      await step('sort-into-groups', async () => {
        if (!MOCK) return;
        const work = titleId('Work');
        const card = page.locator('[data-testid="node-card"]');
        const nodes = G.nodes.length;
        const links = G.links.length;
        const direct = () => G.links.filter((l) => l.to === work && l.type === 'PART_OF').length;
        const fillTo = (count: number) => {
          while (direct() < count) {
            const i = 700 + G.nodes.length - nodes;
            const id = hex('n', i);
            G.nodes.push({ ...byId(titleId('Demo'))!, id, title: `Errand ${i}`, kind: 'task', areaId: work });
            G.links.push({ id: hex('l', i), from: id, to: work, type: 'PART_OF', note: '', createdAt: iso(1) });
          }
        };
        const open = async () => {
          await page.locator('#map-search').fill('Work');
          await page.locator('.picker-list button').filter({ hasText: 'Work' }).first().click();
          await see('[data-testid="node-card"] [data-testid="export-open"]', 'the Work card');
        };
        try {
          await tabTo('graph');
          fillTo(14);
          await open();
          if (await card.locator('[data-testid="organise-card"]').count()) throw new Error('Sort into groups is offered with 14 things under Work');
          await page.locator('[data-testid="sheet-close"]').click();
          fillTo(15);
          await open();
          await see('[data-testid="node-card"] [data-testid="organise"]', 'Sort into groups with 15 things under Work');
          const text = await card.locator('[data-testid="organise-card"]').innerText();
          if (!text.includes('15 things sit straight under Work')) throw new Error(`the card says: ${text}`);
          await card.locator('[data-testid="organise-card"]').scrollIntoViewIfNeeded();
          await shot('sort-into-groups-card');
          await page.locator('[data-testid="sheet-close"]').click();
        } finally {
          G.nodes.length = nodes;
          G.links.length = links;
        }
      });

      await step('palette-simple', async () => {
        const palette = '[data-testid="palette"]';
        const gone = async (what: string) => {
          await page.waitForTimeout(200);
          if (await page.locator(palette).count()) throw new Error(`the palette stayed open after ${what}`);
        };
        // Ctrl+K: an action by typing part of its name, then Enter
        await page.keyboard.press('Control+k');
        await see(palette, 'the command palette after Ctrl+K');
        await see('[data-testid="palette-action-add"]', 'the actions before anything is typed');
        await shot('palette-empty');
        await page.keyboard.type('hist');
        await see('[data-testid="palette-action-more-history"]', 'Open History for "hist"');
        await page.keyboard.press('Enter');
        await gone('Enter');
        await see('[data-testid="more-history"]', 'History after picking it in the palette');
        // a node by name opens its card
        await page.keyboard.press('Control+k');
        await page.keyboard.type('Fail');
        await see('[data-testid="palette-node"]', 'a node result');
        await shot('palette-nodes');
        await page.locator('[data-testid="palette-node"]', { hasText: 'Fail-fast loop' }).first().click();
        await gone('picking a node');
        await see('[data-testid="node-card"] h2', 'the node card after picking a node in the palette');
        const title = await page.locator('[data-testid="node-card"] h2').innerText();
        if (title !== 'Fail-fast loop') throw new Error(`the palette opened "${title}"`);
        await page.locator('[data-testid="sheet-close"]').click();
        // "/" opens it when not typing; Esc clears the text, then closes
        await page.locator('body').click({ position: { x: 500, y: 300 } }).catch(() => undefined);
        await page.evaluate('document.activeElement && document.activeElement.blur && document.activeElement.blur()');
        await page.keyboard.press('/');
        await see(palette, 'the palette after /');
        await page.keyboard.type('zzqx');
        await see('.palette-note', 'a note when nothing matches');
        await page.keyboard.press('Escape');
        if (!(await page.locator(palette).count())) throw new Error('the first Esc closed the palette instead of clearing the text');
        await page.keyboard.press('Escape');
        await gone('Esc');
        // the Search button on the rail, then Add something opens the add sheet
        await page.locator('[data-testid="open-palette"]').click();
        await see(palette, 'the palette from the Search button');
        await page.keyboard.type('capture');
        await see('[data-testid="palette-action-add"]', 'Add something found by a keyword');
        await page.keyboard.press('Enter');
        await see('[data-testid="ingest-input"]', 'the add sheet');
        await page.keyboard.press('Escape');
        await page.waitForTimeout(300);
        // Browse nodes in the palette opens the Graph tab in List view
        await page.keyboard.press('Control+k');
        await see(palette, 'the command palette for Browse nodes');
        await page.keyboard.type('browse');
        await see('[data-testid="palette-action-browse-nodes"]', 'Browse nodes in Simple palette');
        await page.keyboard.press('Enter');
        await gone('Browse nodes');
        await see('[data-testid="graph-list"]', 'the Graph list view after picking Browse nodes');
        await page.locator('[data-testid="mode-2d"]').click();
        await see('[data-testid="map"] canvas', 'the map after returning from Browse nodes');
      });

      await step('more-schedule-desktop', async () => {
        await tabTo('more');
        await page.locator('[data-testid="more-schedule"]').click();
        await see('[data-testid="schedule"] [data-testid="checkin"]', 'the check-ins');
        await page.waitForTimeout(300);
        await shot('more-schedule');
      });

      await step('open-on-map', async () => {
        await tabTo('graph');
        await page.locator('#map-search').fill('Demo');
        await see('.picker-list button', 'a search result');
        await page.locator('.picker-list button').first().click();
        await see('[data-testid="open-on-map"]', 'the Open on the map button');
        await page.locator('[data-testid="open-on-map"]').click();
        await see('[data-testid="full"]', 'Full mode after Open on the map');
        await see('[data-testid="node-panel"] .title-input', 'the node panel for that node');
        await see('[data-testid="map"] canvas', 'the map');
        await page.waitForTimeout(1500);
        await switchTo('simple');
        await tabTo('talk');
        await see('#talk-input', 'the message box after switching back');
        const stillThere = await page.locator('.bubble').count();
        if (!stillThere) throw new Error('the conversation disappeared after switching modes');
      });
    }

    await step('mode-survives-reload', async () => {
      await switchTo('full');
      await page.reload({ waitUntil: 'load' });
      await see('[data-testid="full"]', 'Full mode remembered after a reload');
      if ((await modeNow()) !== 'full') throw new Error('Full was not remembered');
      await switchTo('simple');
      await page.reload({ waitUntil: 'load' });
      await see('[data-testid="simple"]', 'Simple mode remembered after a reload');
      if (MOCK) {
        await tabTo('inbox');
        await see('[data-card="review"][data-pid="p_ready"]', 'the same review card in the feed after a reload');
      }
      await page.waitForTimeout(1200);
      await switchTo('full');
    });

    // ---------------------------------------------------------------- Full mode
    await step('full-first-load', async () => {
      await see('[data-testid="full"]', 'Full mode');
      await see('.rail', 'the rail of views');
      await mapReady();
    });

    // The node the 3D steps click: an area is always there.
    let clickNode = { id: 'n_a0000000', title: 'Health' };
    let clickCandidates = AREA_TITLES.map((title, i) => ({ id: hex('n', i), title }));
    let searchWord = 'Fail';
    if (!MOCK) {
      const res = await fetch(`${BASE}/api/overview?limit=20`);
      const sub = (await res.json()) as Subgraph;
      // the best-connected area, so the selection steps show a real neighbourhood (a hub on big graphs)
      const areas = [...sub.nodes].filter((n) => n.kind === 'area').sort((x, y) => y.degree - x.degree);
      const picks = areas.length ? areas : [...sub.nodes].sort((x, y) => y.degree - x.degree).slice(0, 6);
      const pick = picks[0];
      if (pick) {
        searchWord = pick.title.split(/\s+/)[0];
        clickNode = { id: pick.id, title: pick.title };
        clickCandidates = picks.map((n) => ({ id: n.id, title: n.title }));
      } else notes.push('the server has an empty graph; node steps skipped');
    }

    const stage3d = async (ms: number) => {
      await see('[data-testid="map"] canvas', '3D canvas', 15000);
      await page.waitForTimeout(ms);
    };
    await step('3d-overview', async () => {
      if (SKIP_3D) return;
      await page.locator('[data-testid="mode-3d"]').click();
      const pressed = await page.locator('[data-testid="mode-3d"]').getAttribute('aria-pressed');
      if (pressed !== 'true') throw new Error('the 3D toggle did not switch on');
      await see('[data-testid="scene3d-tools"]', 'the 3D toolbar');
      await stage3d(5200);
    });
    await step('3d-layers', async () => {
      if (SKIP_3D) return;
      await page.locator('[data-testid="3d-layers"]').click();
      await page.waitForTimeout(3200);
      if ((await page.locator('[data-testid="3d-layers"]').getAttribute('aria-pressed')) !== 'true') throw new Error('the layers switch did not turn on');
    });
    await step('3d-click-node', async () => {
      if (SKIP_3D) return;
      await page.locator('[data-testid="3d-layers"]').click();
      // Let the reheated 3D layout (4.5s cooldown) and its onEngineStop camera framing (1.1s) finish.
      await page.waitForTimeout(5700);
      await page.keyboard.press('Shift');
      const project = (id: string) => page.evaluate(`window.__sidera && window.__sidera.project(${JSON.stringify(id)})`) as Promise<{ x: number; y: number } | null>;
      const waitSettled = async (id: string) => {
        let prev = await project(id);
        for (let i = 0; i < 12; i++) {
          await page.waitForTimeout(200);
          const cur = await project(id);
          if (prev && cur && Math.hypot(cur.x - prev.x, cur.y - prev.y) < 1.5) return cur;
          prev = cur;
        }
        return prev;
      };
      const mapBox = await page.locator('[data-testid="map"]').boundingBox();
      const toolsBox = await page.locator('[data-testid="scene3d-tools"]').boundingBox();
      const clearPoint = (p: { x: number; y: number } | null) => {
        if (!p || !mapBox) return false;
        if (p.x < mapBox.x + 12 || p.x > mapBox.x + mapBox.width - 12 || p.y < mapBox.y + 12 || p.y > mapBox.y + mapBox.height - 12) return false;
        if (toolsBox && p.x >= toolsBox.x - 6 && p.x <= toolsBox.x + toolsBox.width + 6 && p.y >= toolsBox.y - 6 && p.y <= toolsBox.y + toolsBox.height + 6) return false;
        return true;
      };

      let chosen: { id: string; title: string; pos: { x: number; y: number }; exact: boolean } | null = null;
      for (const cand of clickCandidates) {
        const pos = await waitSettled(cand.id);
        if (!clearPoint(pos)) continue;
        await page.mouse.move(pos!.x, pos!.y);
        const hovered = await page.waitForFunction(
          `document.querySelector('[data-testid="hover-card"] strong')?.textContent === ${JSON.stringify(cand.title)}`,
          undefined,
          { timeout: 1400 },
        ).then(() => true, () => false);
        if (hovered) {
          chosen = { ...cand, pos: pos!, exact: true };
          break;
        }
      }
      if (!chosen) {
        const pos = await waitSettled(clickNode.id);
        if (!pos) throw new Error('the 3D scene cannot place the node on screen');
        await page.mouse.move(pos.x, pos.y);
        await see('[data-testid="hover-card"] strong', 'the 3D hover card', 2000);
        const title = (await page.locator('[data-testid="hover-card"] strong').innerText()).trim();
        chosen = { id: clickNode.id, title, pos, exact: false };
      }
      await shot('3d-hover-card');
      let clickAt = chosen.pos;
      if (!(await page.locator('[data-testid="hover-card"]').isVisible()) && chosen.exact) {
        const fresh = await project(chosen.id);
        if (fresh) {
          clickAt = fresh;
          await page.mouse.move(clickAt.x, clickAt.y);
          await page.waitForTimeout(200);
        }
      }
      await page.mouse.click(clickAt.x, clickAt.y);
      await see('[data-testid="node-panel"] .title-input', 'the node panel after clicking a node in 3D', 6000);
      const v = await page.locator('[data-testid="node-panel"] .title-input').inputValue();
      if (v !== chosen.title) throw new Error(`clicking in 3D opened "${v}", expected "${chosen.title}"`);
      await page.waitForTimeout(3000); // let the camera fly in
    });
    await step('back-to-2d', async () => {
      await page.locator('[data-testid="mode-2d"]').click();
      await see('[data-testid="map"] canvas', '2D canvas');
      await page.waitForTimeout(1200);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
    });

    await step('inbox', async () => {
      await openView('inbox');
      await see('#quick-capture', 'quick capture box');
      await see('#paste-text', 'paste box');
      await see('.source', 'a past source row', 5000).catch(() => notes.push('no sources listed (empty graph?)'));
      const first = page.locator('.source-head').first();
      if (await first.count()) {
        await first.click();
        await see('.source-text', 'source text');
      }
    });

    for (const v of ['review', 'ask', 'timeline', 'history', 'digest', 'settings'] as const) {
      await step(`view-${v}`, async () => {
        await openView(v);
        const want: Record<string, string> = {
          review: '.proposal-list, .state.empty',
          ask: '[data-testid="chat"]',
          timeline: '.tl-day, .state.empty',
          history: '.change, .state.empty',
          digest: '.stats',
          settings: '[data-testid="profile"], .privacy',
        };
        await see(want[v], `${v} content`);
        if (v === 'history') await page.waitForTimeout(200);
      });
    }

    await step('timeline-due', async () => {
      if (!MOCK) return;
      await openView('timeline');
      await see('[data-testid="timeline-due"]', 'the due dates on the timeline');
      const rows = page.locator('[data-testid="timeline-due-row"]');
      if ((await rows.count()) !== 3) throw new Error(`${await rows.count()} due dates on the timeline, expected 3`);
      const first = (await rows.first().innerText()).replace(/\s+/g, ' ');
      if (!first.includes('Emergency fund') || !first.includes('2 days overdue')) throw new Error(`the first due row reads "${first}"`);
      const dayStyle = (await page.evaluate(
        '(() => { const el = document.querySelector(".tl-day"); const s = el ? getComputedStyle(el) : null; return s ? { border: s.borderTopWidth, bg: s.backgroundColor, cursor: s.cursor } : null; })()',
      )) as { border: string; bg: string; cursor: string } | null;
      if (!dayStyle || dayStyle.border !== '0px' || dayStyle.bg !== 'rgba(0, 0, 0, 0)' || dayStyle.cursor === 'pointer') {
        throw new Error(`timeline day group looks like a button: ${JSON.stringify(dayStyle)}`);
      }
      await shot('timeline-due');
    });

    await step('timeline-and-history-filters', async () => {
      if (!MOCK) return;
      // Timeline: filter by area, kind, and paging with Load more
      const extraEntries: LogEntry[] = [];
      const ffId = titleId('Fail-fast loop');
      for (let i = 0; i < 105; i++) {
        extraEntries.push({ id: `e_page_${i}`, nodeId: ffId, date: dayOffset(30 + Math.floor(i / 2)), text: `Paged entry ${i}`, value: null, unit: null, createdAt: iso(30 + i * 0.01) });
      }
      G.entries.push(...extraEntries);
      try {
        await openView('timeline');
        await page.locator('[data-testid="panel-timeline"] .panel-head button').click();
        await see('[data-testid="timeline-filters"]', 'timeline filters');
        await see('[data-testid="timeline-more"]', 'Timeline Load more button when over a page');
        await page.locator('[data-testid="timeline-more"]').click();
        await page.waitForFunction("document.querySelectorAll('[data-testid=\"timeline-entry\"]').length > 100", undefined, { timeout: 5000 });
        await page.locator('[data-testid="timeline-area"]').selectOption(titleId('Work'));
        await page.waitForFunction("Array.from(document.querySelectorAll('[data-testid=\"timeline-entry\"] .t')).every(el => el.textContent !== 'Fail-fast loop')", undefined, { timeout: 5000 });
        await page.locator('[data-testid="timeline-dates-btn"]').click();
        await see('[data-testid="timeline-from"]', 'Timeline From date input');
        await page.locator('[data-testid="timeline-clear"]').click();
        await see('[data-testid="timeline-more"]', 'Timeline Load more after clearing filters');
      } finally {
        G.entries.splice(G.entries.length - extraEntries.length, extraEntries.length);
      }

      // History: filter by actor, search text, and Load more
      const extraChanges: Change[] = [];
      for (let i = 0; i < 55; i++) {
        extraChanges.push({ id: `c_page_${i}`, actor: 'user', summary: `Paged edit ${i}`, createdAt: iso(50 + i), undone: false, undoneAt: null, sourceId: null, counts: { nodes: 1, links: 0, entries: 0 } });
      }
      CHANGES.push(...extraChanges);
      try {
        await openView('history');
        await see('[data-testid="history-filters"]', 'history filters');
        await see('[data-testid="history-more"]', 'History Load more button when over a page');
        await page.locator('[data-testid="history-more"]').click();
        await page.waitForFunction("document.querySelectorAll('[data-testid=\"history-row\"]').length > 50", undefined, { timeout: 5000 });
        await page.locator('[data-testid="history-actor-ai"]').click();
        await page.waitForFunction("Array.from(document.querySelectorAll('[data-testid=\"history-row\"]')).every(el => el.getAttribute('data-actor') === 'ai')", undefined, { timeout: 5000 });
        await page.locator('[data-testid="history-actor-all"]').click();
        await page.locator('[data-testid="history-search"]').fill('Fail-fast');
        await page.waitForFunction("document.querySelectorAll('[data-testid=\"history-row\"]').length === 1", undefined, { timeout: 5000 });
        await page.locator('[data-testid="history-search"]').fill('');
        await see('[data-testid="history-more"]', 'History Load more after clearing search');
      } finally {
        CHANGES.splice(CHANGES.length - extraChanges.length, extraChanges.length);
      }

      // Nodes: filter by area, kind, status, and Load more
      const extraNodes: GraphNode[] = [];
      const healthId = titleId('Health');
      for (let i = 0; i < 55; i++) {
        extraNodes.push({
          id: `n_page_${i}`,
          title: `Paged note ${i}`,
          kind: 'note',
          notes: '',
          status: null,
          due: null,
          createdAt: iso(60 + i),
          updatedAt: iso(60 + i),
          areaId: healthId,
          degree: 0,
          hiddenFrom: [],
          hiddenEffective: [],
        });
      }
      G.nodes.push(...extraNodes);
      try {
        await openView('nodes');
        await see('[data-testid="nodes-filters"]', 'nodes filters');
        await see('[data-testid="nodes-more"]', 'Nodes Load more button when over a page');
        await page.locator('[data-testid="nodes-more"]').click();
        await page.waitForFunction("document.querySelectorAll('[data-testid=\"node-row\"]').length > 50", undefined, { timeout: 5000 });
        await page.locator('[data-testid="nodes-kind"]').selectOption('goal');
        await page.waitForFunction("Array.from(document.querySelectorAll('[data-testid=\"node-row\"]')).every(el => el.getAttribute('data-kind') === 'goal')", undefined, { timeout: 5000 });
        await page.locator('[data-testid="nodes-status"]').selectOption('none');
        await page.waitForFunction("document.querySelector('[data-testid=\"panel-nodes\"] .state.empty') !== null", undefined, { timeout: 5000 });
        await page.locator('[data-testid="nodes-clear"]').click();
        await see('[data-testid="nodes-more"]', 'Nodes Load more after clearing filters');
        await page.locator('[data-testid="nodes-unlinked"]').click();
        await page.waitForFunction("document.querySelector('[data-testid=\"nodes-unlinked\"]')?.getAttribute('aria-pressed') === 'true'", undefined, { timeout: 5000 });
        await page.waitForFunction("document.querySelectorAll('[data-testid=\"node-row\"]').length === 50 && Array.from(document.querySelectorAll('[data-testid=\"node-row\"]')).every(el => el.getAttribute('data-degree') === '0')", undefined, { timeout: 5000 });
        await page.locator('[data-testid="nodes-kind"]').selectOption('goal');
        await page.waitForFunction("document.querySelector('[data-testid=\"panel-nodes\"] .state.empty') !== null", undefined, { timeout: 5000 });
        await page.locator('[data-testid="nodes-clear"]').click();
        await page.waitForFunction("document.querySelector('[data-testid=\"nodes-unlinked\"]')?.getAttribute('aria-pressed') === 'false'", undefined, { timeout: 5000 });
        await see('[data-testid="nodes-more"]', 'Nodes Load more after clearing unlinked filter');
        await page.locator('[data-testid="node-row"]').first().click();
        await see('[data-testid="node-panel"] .title-input', 'the node panel after clicking a node row');
      } finally {
        G.nodes.splice(G.nodes.length - extraNodes.length, extraNodes.length);
      }
    });

    await step('nodes-batch-actions', async () => {
      await openView('nodes');
      await see('[data-testid="nodes-select-toggle"]', 'the Select button in Nodes');
      const work = titleId('Work');
      const health = titleId('Health');
      const demo = titleId('Demo');
      const weekly = titleId('Weekly review');
      await page.locator('[data-testid="nodes-area"]').selectOption(work);
      await page.locator('[data-testid="nodes-status"]').selectOption('active');
      await page.locator('[data-testid="nodes-select-toggle"]').click();
      await see('[data-testid="nodes-batch-bar"]', 'the batch action bar');
      await page.locator(`[data-testid="node-row"][data-id="${demo}"]`).click();
      await page.locator(`[data-testid="node-row"][data-id="${weekly}"]`).click();
      const countText = await page.locator('[data-testid="batch-count"]').innerText();
      if (countText !== '2 selected') throw new Error(`batch count reads "${countText}"`);

      // Mark Done, verify status updates and Undo toast restores them.
      await page.locator('[data-testid="batch-done"]').click();
      await page.waitForFunction(`!document.querySelector('[data-testid="nodes-batch-bar"]')`, undefined, { timeout: 5000 });
      if (byId(demo)!.status !== 'done' || byId(weekly)!.status !== 'done') throw new Error('batch Done did not update node statuses');
      await page.locator('.toast').last().getByRole('button', { name: 'Undo' }).click();
      await page.waitForFunction(`document.querySelector('[data-testid="node-row"][data-id="${demo}"]')?.getAttribute('data-status') === 'active'`, undefined, { timeout: 5000 });
      if (byId(demo)!.status !== 'active' || byId(weekly)!.status !== 'active') throw new Error('Undo did not restore statuses');

      // Hide from AI, verify lock badge appears, then Undo.
      await page.locator('[data-testid="nodes-select-toggle"]').click();
      await page.locator(`[data-testid="node-row"][data-id="${demo}"]`).click();
      await page.locator(`[data-testid="node-row"][data-id="${weekly}"]`).click();
      await page.locator('[data-testid="batch-privacy"]').click();
      await page.waitForFunction(`document.querySelector('[data-testid="node-row"][data-id="${demo}"] .lock') !== null`, undefined, { timeout: 5000 });
      await page.locator('.toast').last().getByRole('button', { name: 'Undo' }).click();
      await page.waitForFunction(`document.querySelector('[data-testid="node-row"][data-id="${demo}"] .lock') === null`, undefined, { timeout: 5000 });

      // Move to Health, verify area changes, then Undo.
      await page.locator('[data-testid="nodes-select-toggle"]').click();
      await page.locator(`[data-testid="node-row"][data-id="${demo}"]`).click();
      await page.locator(`[data-testid="node-row"][data-id="${weekly}"]`).click();
      await page.locator('[data-testid="batch-area"]').selectOption(health);
      await page.waitForFunction(`!document.querySelector('[data-testid="node-row"][data-id="${demo}"]')`, undefined, { timeout: 5000 });
      if (byId(demo)!.areaId !== health || byId(weekly)!.areaId !== health) throw new Error('batch move to area did not update nodes');
      await page.locator('.toast').last().getByRole('button', { name: 'Undo' }).click();
      await see(`[data-testid="node-row"][data-id="${demo}"]`, 'Demo back under Work after Undo');
      await page.locator('[data-testid="nodes-clear"]').click();
    });

    // Select a node by searching for it with the keyboard shortcut.
    await step('select-node', async () => {
      const open = page.locator('.rail-btn[aria-pressed="true"]');
      if (await open.count()) await open.click();
      await page.waitForTimeout(300);
      await page.locator('[data-testid="map"]').click({ position: { x: 5, y: 5 } }).catch(() => undefined);
      await page.keyboard.press('/');
      const focused = await page.evaluate("document.activeElement && document.activeElement.id");
      if (focused !== 'map-search') throw new Error('the "/" shortcut did not focus the search box');
      await page.keyboard.type(searchWord);
      await see('.picker-list button', 'a search result');
      await page.locator('.picker-list button').first().click();
      await see('[data-testid="node-panel"] .title-input', 'node panel with title');
      await page.waitForTimeout(3200);
    });

    await step('node-panel-detail', async () => {
      await see('[data-testid="node-panel"] .np-section', 'node panel sections');
      const text = (await page.locator('[data-testid="node-panel"]').innerText()).toLowerCase();
      for (const w of ['notes', 'links', 'log', 'sources']) if (!text.includes(w)) throw new Error(`node panel has no "${w}" section`);
      if (MOCK) await see('[data-testid="node-panel"] .chart svg', 'a chart for the numbers in the log');
      const note = page.locator('[data-testid="links-note"]');
      if (await note.count()) notes.push(`links note: ${(await note.first().innerText()).replace(/\s+/g, ' ')}`);
      await page.locator('[data-testid="node-panel"]').evaluate('(el) => { el.scrollTo(0, 400); }');
      await page.waitForTimeout(150);
    });


    // The privacy mark: "AI can see this" on a node, the lock beside its name, and an area that hides what is in it.
    await step('privacy-marks', async () => {
      if (!MOCK) return;
      const panel = page.locator('[data-testid="node-panel"]');
      const aud = panel.locator('[data-testid="audience-ai"]');
      const sw = aud.locator('button[role="switch"]');
      await see('[data-testid="node-panel"] [data-testid="audience-ai"]', 'the "AI can see this" switch');
      const title = await panel.locator('.title-input').inputValue();
      const node = G.nodes.find((n) => n.title === title)!;
      if ((await sw.getAttribute('aria-checked')) !== 'true') throw new Error('the switch is not on for a node nobody hid');
      if (await panel.locator('.lock').count()) throw new Error('a lock shows on a node that is not hidden');
      await sw.click();
      await see('[data-testid="node-panel"] .np-head .lock', 'the lock beside the title');
      if ((await sw.getAttribute('aria-checked')) !== 'false') throw new Error('the switch did not turn off');
      if (node.hiddenFrom.join() !== 'ai') throw new Error(`the change sent hiddenFrom = ${JSON.stringify(node.hiddenFrom)}`);
      const line = await aud.innerText();
      if (!line.includes('What you type in a talk still goes to Claude')) throw new Error(`the line under the switch reads "${line}"`);
      await shot('privacy-panel-hidden');
      await sw.click();
      await page.waitForFunction("!document.querySelector('[data-testid=\"node-panel\"] .np-head .lock')", undefined, { timeout: 4000 });
      if (node.hiddenFrom.length) throw new Error('turning the switch back on left the mark');

      // an area: its switch says so, and everything in it follows
      await page.locator('#map-search').fill('Money');
      await see('.picker-list button', 'a search result for Money');
      await page.locator('.picker-list button').first().click();
      await page.waitForFunction("document.querySelector('[data-testid=\"node-panel\"] .title-input')?.value === 'Money'", undefined, { timeout: 5000 });
      const areaText = await panel.locator('[data-testid="audience-ai"]').innerText();
      if (!areaText.includes('AI can see this area') || !areaText.includes('Everything in Money follows this.')) throw new Error(`the area switch reads "${areaText}"`);
      await panel.locator('[data-testid="audience-ai"] button[role="switch"]').click();
      await see('[data-testid="node-panel"] .np-head .lock', 'the lock on the hidden area');
      await page.locator('#map-search').fill('Emergency');
      await see('.picker-list .lock', 'a lock in the search results for a node in the hidden area');
      await page.locator('.picker-list button').first().click();
      await page.waitForFunction("document.querySelector('[data-testid=\"node-panel\"] .title-input')?.value === 'Emergency fund'", undefined, { timeout: 5000 });
      const inherited = panel.locator('[data-testid="audience-ai"]');
      await see('[data-testid="node-panel"] .np-head .lock', 'the lock on a node in the hidden area');
      if (!(await inherited.locator('button[role="switch"]').isDisabled())) throw new Error('the switch of a node in a hidden area can be turned on');
      if ((await inherited.locator('button[role="switch"]').getAttribute('aria-checked')) !== 'false') throw new Error('the inherited switch is not shown as off');
      const hint = await inherited.locator('[data-testid="audience-ai-hint"]').innerText();
      if (hint !== 'Hidden because Money is hidden from the AI') throw new Error(`the reason reads "${hint}"`);
      if (byId(titleId('Emergency fund'))!.hiddenFrom.length) throw new Error('the node itself was marked; only the area should be');
      await shot('privacy-panel-inherited');
      await page.locator('#map-search').fill('Money');
      await see('.picker-list button', 'a search result for Money');
      await page.locator('.picker-list button').first().click();
      await page.waitForFunction("document.querySelector('[data-testid=\"node-panel\"] .title-input')?.value === 'Money'", undefined, { timeout: 5000 });
      await panel.locator('[data-testid="audience-ai"] button[role="switch"]').click();
      await page.waitForFunction("!document.querySelector('[data-testid=\"node-panel\"] .np-head .lock')", undefined, { timeout: 4000 });
      if (byId(titleId('Money'))!.hiddenFrom.length) throw new Error('the area is still marked');
      await page.locator('#map-search').fill('');
      await page.locator('#map-search').blur();
      await page.locator('#map-search').fill(searchWord);
      await see('.picker-list button', 'a search result');
      await page.locator('.picker-list button').first().click();
      await see('[data-testid="node-panel"] .title-input', 'the node panel again');
    });

    await step('3d-selected', async () => {
      if (SKIP_3D) return;
      await page.locator('[data-testid="mode-3d"]').click();
      await stage3d(5000);
    });
    await step('3d-back', async () => {
      if (SKIP_3D) return;
      await page.locator('[data-testid="mode-2d"]').click();
      await see('[data-testid="map"] canvas', '2D canvas');
      await page.waitForTimeout(900);
    });

    await step('review-ready', async () => {
      await openView('review');
      await see('.proposal-list, .state.empty', 'the proposal list');
      const ready = page.locator('.prow', { has: page.locator('.badge.ready') }).first();
      if (!(await ready.count())) {
        if (MOCK) throw new Error('expected element missing: a ready proposal in the list');
        notes.push('the server has no ready proposal; that step was skipped');
        return;
      }
      await ready.click();
      await see('.proposal[data-status="ready"] .item', 'proposal items');
      await see('.proposal .quote', 'a source quote beside an item');
      await page.locator('.proposal .item-main button.linklike').first().click(); // open the editor of the first item
      await see('.proposal .editor input', 'the item editor');
    });

    if (MOCK) {
      await step('review-questions', async () => {
        await page.locator('.prow', { has: page.locator('.badge.questions') }).first().click();
        await see('.proposal[data-status="questions"] textarea', 'question answer box');
      });
      await step('ingest-running-to-ready', async () => {
        await openView('inbox');
        await page.locator('#paste-text').fill('Tomorrow is the demo. Stage fear is fear of no spec.');
        await page.getByRole('button', { name: 'Read this' }).click();
        await see('.proposal[data-status="running"]', 'a running proposal with progress', 6000);
        await shot('ingest-running');
        await see('.proposal[data-status="ready"] .item', 'the proposal turning ready', 14000);
      });
      await step('accept', async () => {
        await page.getByRole('button', { name: /Accept selected/ }).click();
        await see('.state.ok', 'the written result');
        await see('.state.ok button', 'an Undo button');
        const acceptToast = page.locator('.toast', { hasText: 'Added 5 things.' });
        await acceptToast.waitFor({ state: 'visible', timeout: 5000 });
        await acceptToast.getByRole('button', { name: 'Undo' }).waitFor({ state: 'visible', timeout: 5000 });
        await acceptToast.getByRole('button', { name: 'Dismiss' }).click();
        await page.waitForTimeout(800);
      });
      await step('ask', async () => {
        await openView('ask');
        await page.locator('textarea[aria-label="Your question"]').fill('What fixes have I already rejected?');
        await page.keyboard.press('Enter');
        await see('.msg.assistant .chip', 'a citation chip in the answer', 10000);
        await see('.steps-box, .steps', 'the tool steps');
        await page.getByRole('button', { name: /Show path/ }).click();
        await page.waitForTimeout(1800);
        await see('.toolbar .btn.on', 'the clear-path button');
        await shot('ask-path-2d');
        if (!SKIP_3D) {
          await page.locator('[data-testid="mode-3d"]').click();
          await stage3d(4500);
          await shot('ask-path-3d');
          await page.locator('[data-testid="mode-2d"]').click();
        }
        await see('[data-testid="map"] canvas', '2D canvas');
        await page.waitForTimeout(600);
      });
      await step('chip-selects-node', async () => {
        await page.locator('.msg.assistant .chip').first().click();
        await see('[data-testid="node-panel"] .title-input', 'node panel after clicking a chip');
        await page.waitForTimeout(800);
      });
      await step('edit-status', async () => {
        await page.locator('[data-testid="node-panel"] select').first().selectOption('done');
        await page.waitForTimeout(600);
        const v = await page.locator('[data-testid="node-panel"] select').first().inputValue();
        if (v !== 'done' && v !== 'rejected') throw new Error(`the status select shows "${v}" after the edit`);
      });
      await step('undo-shortcut', async () => {
        await page.locator('[data-testid="map"]').hover();
        await page.locator('body').click({ position: { x: 700, y: 880 } }).catch(() => undefined);
        await page.keyboard.press('Control+z');
        await see('.toast', 'the undo toast');
      });
      await step('threads', async () => {
        await page.getByRole('button', { name: /^Chats/ }).click();
        await see('.thread-row', 'a saved chat thread');
      });
      await step('digest-neglected', async () => {
        await openView('digest');
        await see('[data-testid="neglected"]', 'the neglected areas callout');
        if (MOCK) {
          await see('[data-testid="moved-area"]', 'what moved, area by area');
          await page.locator('[data-testid="moved-area"] summary').first().click();
          await see('[data-testid="moved-area"] details li', 'the links made');
        }
        await page.getByRole('button', { name: 'Write a summary' }).click();
        await see('[data-testid="no-provider"]', 'the plain "no provider" message', 5000);
      });
      await step('settings-key-and-test', async () => {
        await openView('settings');
        await see('input[type="password"]', 'a write-only key field');
        const value = await page.locator('input[type="password"]').first().inputValue();
        if (value !== '') throw new Error('a key field was pre-filled');
        await page.getByRole('button', { name: 'Test' }).first().click();
        await see('.profile .state.ok', 'the test result');
        await see('[data-testid="embed-settings"]', 'Meaning search settings');
        await page.locator('[data-testid="embed-preset"]').selectOption('ollama');
        await see('[data-testid="embed-baseurl"]', 'Base URL field for OpenAI-compatible embeddings');
        await page.locator('[data-testid="embed-test"]').click();
        await see('[data-testid="embed-test-result"].ok', 'the embedding test result');
        await page.locator('[data-testid="embed-save"]').click();
        await see('[data-testid="embed-save"][disabled]:has-text("Save search")', 'Save search finished saving Ollama');
        await page.locator('[data-testid="embed-preset"]').selectOption('local');
        await page.locator('[data-testid="embed-save"]').click();
        await see('[data-testid="embed-save"][disabled]:has-text("Save search")', 'Save search finished saving local');
        await see('[data-testid="export-open"]', 'Export everything in Settings');
        await page.waitForTimeout(300);
      });
    } else {
      await step('ask-view-readonly', async () => {
        await openView('ask');
        await see('textarea[aria-label="Your question"]', 'the question box');
      });
    }

    await step('close-panel-keeps-rail', async () => {
      await page.locator('.rail-btn[aria-pressed="true"]').click();
      await page.waitForTimeout(300);
      if (await page.locator('.side').count()) throw new Error('the view panel did not close');
      await see('.rail', 'the rail after closing the panel');
    });

    await step('palette-full', async () => {
      await page.keyboard.press('Control+k');
      await see('[data-testid="palette"]', 'the command palette in Full mode');
      await see('[data-testid="palette-action-new-node"]', 'New node among the actions');
      await page.keyboard.type('timel');
      await see('[data-testid="palette-action-view-timeline"]', 'Open Timeline for "timel"');
      await page.keyboard.press('Enter');
      await see('[data-testid="panel-timeline"]', 'the Timeline panel after picking it in the palette');
      if (await page.locator('[data-testid="palette"]').count()) throw new Error('the palette stayed open');
      await page.keyboard.press('Control+k');
      await page.keyboard.type('browse');
      await see('[data-testid="palette-action-view-nodes"]', 'Browse nodes in Full palette');
      await page.keyboard.press('Enter');
      await see('[data-testid="panel-nodes"]', 'the Nodes panel after picking it in the palette');
      await page.keyboard.press('Control+k');
      await page.keyboard.type('close side');
      await see('[data-testid="palette-action-close-view"]', 'Close the side panel');
      await page.keyboard.press('Enter');
      await page.waitForTimeout(300);
      if (await page.locator('.side').count()) throw new Error('Close the side panel did not close it');
    });

    await step('new-node-dialog', async () => {
      await page.locator('[data-testid="map"]').hover();
      await page.locator('body').click({ position: { x: 700, y: 880 } }).catch(() => undefined);
      await page.keyboard.press('n');
      await see('.modal[role="dialog"]', 'the new node dialog');
      await shot('new-node-open');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(200);
      if (await page.locator('.modal').count()) throw new Error('Esc did not close the dialog');
    });

    await step('escape-clears', async () => {
      await page.locator('[data-testid="map"]').click({ position: { x: 8, y: 300 } }).catch(() => undefined);
      await page.waitForTimeout(400);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(400);
      if (await page.locator('[data-testid="node-panel"]').count()) throw new Error('Esc did not clear the selection');
    });

    await step('narrow-full', async () => {
      await page.setViewportSize({ width: 820, height: 760 });
      await page.waitForTimeout(600);
      await see('.rail', 'the rail on a narrow window');
      await see('[data-testid="map"] canvas', 'map canvas on a narrow window');
      await page.waitForTimeout(600);
    });
    await step('narrow-full-phone', async () => {
      await page.setViewportSize({ width: 520, height: 820 });
      await page.waitForTimeout(600);
      await see('.rail', 'the rail on a phone-width window');
      await see('[data-testid="ui-switch"]', 'the switch on a phone-width window');
      await page.locator('.rail-btn[data-view="review"]').click();
      await see('[data-testid="panel-review"]', 'a panel on a phone-width window');
      await page.waitForTimeout(500);
    });
    await step('narrow-simple', async () => {
      // on a phone an open panel is a full-screen sheet that covers the top bar: close it first
      if (await page.locator('.panel-close').count()) await page.locator('.panel-close').first().click();
      await page.locator('[data-testid="ui-simple"]').click();
      await tabTo('talk');
      await see('#talk-input', 'the message box on a narrow window');
      await see('.tabbar', 'the tab bar on a narrow window');
      await page.waitForTimeout(800);
      const overflow = (await page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')) as number;
      if (overflow > 2) throw new Error(`Simple mode scrolls sideways by ${overflow}px on a narrow window`);
    });
    await step('palette-narrow', async () => {
      await page.keyboard.press('Control+k');
      await see('[data-testid="palette"]', 'the palette on a narrow window');
      const box = await page.locator('[data-testid="palette"]').boundingBox();
      const vw = (await page.evaluate('window.innerWidth')) as number;
      if (!box || box.x < 0 || box.x + box.width > vw + 1) throw new Error('the palette does not fit a narrow window');
      await noSideways('the palette on a narrow window');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(200);
      if (await page.locator('[data-testid="palette"]').count()) throw new Error('Esc did not close the palette');
    });
    await step('narrow-simple-tablet', async () => {
      await page.setViewportSize({ width: 820, height: 900 });
      await page.waitForTimeout(800);
      await tabTo('talk');
      await see('#talk-input', 'the message box on a tablet-width window');
    });

    // ---------------------------------------------------------------- a phone: 390 x 844, touch, device scale 3
    if (MOCK && ONLY !== 'desktop') {
      const pctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
      const pg = await pctx.newPage();
      pg.on('pageerror', (e) => failures.push(`phone page error: ${e.message}`));
      pg.on('console', (m) => {
        if (m.type() !== 'error') return;
        // 401 is expected in the sign-in steps: a wrong password and an ended session answer it on purpose; 502 is a web page that cannot be read
        if (m.text().includes('status of 400') || m.text().includes('status of 401') || m.text().includes('status of 409') || m.text().includes('status of 500') || m.text().includes('status of 502')) return;
        if (state.offline && m.text().includes('net::ERR_')) return;
        failures.push(`phone console.error: ${m.text()}`);
      });
      await installMock(pg);
      // a fresh mock world for the phone
      state.emptyMode = false;
      state.runs = mockRuns();
      state.schedule = mockSchedule();
      state.pushDevices = [];
      state.talkCalls = [];
      state.skipped = [];
      state.ranNow = [];
      state.accepted.clear();
      state.ingested = false;
      state.captures = 0;

      const pshot = async (name: string) => {
        await pg.screenshot({ path: join(OUT, `${String(++shotNo).padStart(2, '0')}-m-${name}.png`) });
      };
      const pstep = async (name: string, fn: () => Promise<void>) => {
        if (process.env.SMOKE_VERBOSE) console.log(`phone step ${name}`);
        try {
          await fn();
        } catch (e) {
          failures.push(`phone ${name}: ${(e as Error).message.split('\n')[0]}`);
        }
        try {
          await pshot(name);
        } catch (e) {
          failures.push(`phone ${name}: screenshot failed: ${(e as Error).message}`);
        }
      };
      const psee = async (selector: string, what: string, timeout = 8000) => {
        try {
          await pg.locator(selector).first().waitFor({ state: 'visible', timeout });
        } catch {
          throw new Error(`expected element missing: ${what} (${selector})`);
        }
      };
      const noSideways = async (what: string) => {
        const r = (await pg.evaluate('({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })')) as { sw: number; iw: number };
        if (r.sw > r.iw) throw new Error(`${what} scrolls sideways (${r.sw} > ${r.iw})`);
      };
      const ptab = async (t: string) => {
        await pg.locator(`[data-testid="tab-${t}"]`).click();
        await psee(`.pane:not([hidden]) .tab`, `the ${t} tab`);
        await pg.waitForTimeout(250);
      };
      const bigEnough = async (selector: string, what: string) => {
        const boxes = await pg.locator(selector).evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { w: r.width, h: r.height }; }));
        for (const b of boxes) if (b.h < 43.5 || b.w < 40) throw new Error(`${what} is only ${Math.round(b.w)} x ${Math.round(b.h)} px`);
      };
      const talkReplyText = async () => (await pg.locator('.bubble.assistant').last().innerText()).replace(/\s+/g, ' ');

      await pstep('talk-opens', async () => {
        await pg.goto(BASE, { waitUntil: 'load' });
        await psee('[data-testid="talk"]', 'Talk');
        await psee('#talk-input', 'the message box');
        await psee('[data-testid="due-banner"]', 'the due check-in banner');
        const t = await pg.locator('[data-testid="due-banner"]').innerText();
        if (!t.includes('Evening review is ready')) throw new Error(`the banner reads "${t.replace(/\s+/g, ' ')}"`);
        await psee('[data-testid="chip-whatsnew"]', 'the "What\'s new?" chip');
        await psee('[data-testid="talk-starters"]', 'the cached starter questions');
        await psee('[data-testid="starter-question"]', 'at least one starter question');
        await psee('[data-testid="chip-checkin"]', 'a chip for the Evening review check-in');
        await pshot('talk-starters');
        const chips = await pg.locator('[data-testid="chip-checkin"]').allInnerTexts();
        if (chips.some((c) => c.includes('Weekly digest'))) throw new Error('a digest check-in is offered as a talk chip');
        await noSideways('Talk');
        await bigEnough('[data-testid^="tab-"]', 'a tab button');
        await bigEnough('[data-testid="send"], [data-testid="open-ingest"], [data-testid="mode-talk"], [data-testid="mode-ask"], [data-testid="past-talks"]', 'a Talk control');
        const bar = await pg.locator('.tabbar').boundingBox();
        if (!bar || bar.height < 55.5 || Math.round(bar.y + bar.height) !== 844) throw new Error(`the tab bar is at y=${bar?.y} h=${bar?.height}`);
        const fs = (await pg.evaluate("parseFloat(getComputedStyle(document.querySelector('#talk-input')).fontSize)")) as number;
        if (fs < 16) throw new Error(`the message box font is ${fs}px, which makes phones zoom on focus`);
      });

      await pstep('on-this-day', async () => {
        await psee('[data-testid="on-this-day"]', 'the On this day card');
        await pg.locator('[data-testid="on-this-day"]').scrollIntoViewIfNeeded();
        await pg.waitForTimeout(200);
        await noSideways('Talk with On this day');
        await bigEnough('[data-testid="otd-talk"], [data-testid="otd-entry"], [data-testid="otd-all"]', 'an On this day control');
      });

      await pstep('due-banner-start', async () => {
        await pg.locator('[data-testid="due-start"]').click();
        await psee('.bubble.assistant', 'the AI-opened message', 8000);
        await pg.waitForFunction("document.body.innerText.includes('Evening. How did today go?')", undefined, { timeout: 6000 });
        if (state.talkCalls[state.talkCalls.length - 1]?.runId !== 'r_due1') throw new Error('Start did not post the run id to /api/talk');
        if (await pg.locator('.bubble.user').count()) throw new Error('an AI-opened talk shows a message from the person');
        if (await pg.locator('[data-testid="due-banner"]').count()) throw new Error('the banner stays after the talk started');
      });

      await pstep('send-streams-reply', async () => {
        await pg.locator('#talk-input').fill('Tired today, the demo is on my mind');
        await pg.locator('[data-testid="send"]').click();
        await pg.waitForFunction("document.body.innerText.includes('Thanks for telling me')", undefined, { timeout: 8000 });
        if (!(await pg.locator('.bubble.user').last().innerText()).includes('Tired today')) throw new Error('the person\'s message is not shown as a bubble');
        const last = state.talkCalls[state.talkCalls.length - 1];
        if (last?.message !== 'Tired today, the demo is on my mind' || last.threadId !== 't_started') throw new Error(`talk was called with ${JSON.stringify(last)}`);
        // the newest message is in view
        const gap = await pg.locator('[data-testid="chat"]').evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight);
        if (gap > 4) throw new Error(`the newest message is ${gap}px below the visible area`);
      });

      await pstep('applied-and-undo', async () => {
        await pg.locator('#talk-input').fill('Ran 5k and felt good [apply]');
        await pg.locator('[data-testid="send"]').click();
        await psee('[data-testid="applied"]', 'an applied line', 8000);
        const t = await pg.locator('[data-testid="applied"]').first().innerText();
        if (!t.includes('Added 2 nodes, 1 log entry')) throw new Error(`the applied line reads "${t}"`);
        await psee('.bubble.assistant .chip', 'a node chip in the reply');
        await pshot('applied-line');
        await pg.locator('[data-testid="applied-undo"]').click();
        await pg.waitForFunction("(document.querySelector('[data-testid=\"applied\"]')?.textContent ?? '').includes('Undone')", undefined, { timeout: 6000 }).catch(() => {
          throw new Error('the applied line did not show Undone after Undo');
        });
      });

      await pstep('proposal-accept-all', async () => {
        await pg.locator('#talk-input').fill('I want to keep a pre-demo run-through [propose]');
        await pg.locator('[data-testid="send"]').click();
        await psee('[data-testid="proposal-inline"]', 'the inline checklist', 8000);
        await pshot('proposal-card');
        const before = await pg.locator('[data-testid="applied"]').count();
        await pg.locator('[data-testid="proposal-accept-all"]').click();
        await pg.waitForFunction(`document.querySelectorAll('[data-testid="applied"]').length > ${before}`, undefined, { timeout: 6000 }).catch(() => {
          throw new Error('Accept all did not turn the checklist into a written line');
        });
        if (!state.accepted.has('p_talk')) throw new Error('the proposal was not accepted on the server');
        const acceptToast = pg.locator('.toast', { hasText: 'Added 5 things.' });
        await acceptToast.waitFor({ state: 'visible', timeout: 5000 });
        await acceptToast.getByRole('button', { name: 'Undo' }).click();
        await pg.waitForFunction(`(document.querySelectorAll('[data-testid="applied"]')[${before}]?.textContent ?? '').includes('Undone')`, undefined, { timeout: 6000 }).catch(() => {
          throw new Error('the written line did not show Undone after Undo from the toast');
        });
      });

      await pstep('talk-ask-switch', async () => {
        await pg.locator('[data-testid="mode-ask"]').click();
        if ((await pg.locator('#talk-input').getAttribute('placeholder')) !== 'Ask about your graph…') throw new Error('the box did not change to a question box');
        const calls = state.talkCalls.length;
        await pg.locator('#talk-input').fill('What fixes have I already rejected?');
        await pg.locator('[data-testid="send"]').click();
        await pg.waitForFunction("document.body.innerText.includes('The graph does not say more than that')", undefined, { timeout: 8000 });
        if (state.talkCalls.length !== calls) throw new Error('an Ask went to /api/talk');
        await pg.locator('[data-testid="mode-talk"]').click();
      });

      await pstep('plus-ingest-sheet', async () => {
        await pg.locator('[data-testid="open-ingest"]').click();
        await psee('[data-testid="ingest-sheet"]', 'the ingest sheet');
        await pg.waitForTimeout(400);
        const sh = await pg.locator('[data-testid="ingest-sheet"]').boundingBox();
        if (!sh || Math.round(sh.y + sh.height) < 843 || sh.x > 1 || sh.width < 389) throw new Error(`the sheet is not at the bottom edge: ${JSON.stringify(sh)}`);
        await psee('.bs-handle', 'the drag handle');
        await bigEnough('[data-testid="sheet-close"]', 'the sheet close button');
        await pg.locator('[data-testid="file-input"]').setInputFiles({ name: 'week.md', mimeType: 'text/markdown', buffer: Buffer.from('# Week\n\nSlept badly twice.\nRan 5k.') });
        await psee('[data-testid="attached"]', 'the attached file chip');
        await pshot('ingest-sheet-file');
        const extractedCount = () => state.extracted;
        // a CSV goes to the server to be turned into a Markdown table in the box
        await pg.locator('[data-testid="file-input"]').setInputFiles({ name: 'runs.csv', mimeType: 'text/csv', buffer: Buffer.from('Day,Km\nSat,14\n') });
        await pg.waitForFunction("(document.querySelector('[data-testid=\"ingest-input\"]')?.value ?? '').includes('| Sat | 14 |')", undefined, { timeout: 5000 });
        if (extractedCount() !== 1) throw new Error('the CSV was not sent to /api/extract');
        const csvChip = await pg.locator('[data-testid="attached"]').innerText();
        if (!csvChip.includes('runs.csv')) throw new Error(`the chip does not name the CSV: ${csvChip}`);
        // a PDF goes to the server to be turned into text, and that text lands in the box
        await pg.locator('[data-testid="file-input"]').setInputFiles({ name: 'review.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 stand-in') });
        await pg.waitForFunction("(document.querySelector('[data-testid=\"ingest-input\"]')?.value ?? '').includes('Revenue grew 12 percent')", undefined, { timeout: 5000 });
        if (extractedCount() !== 2) throw new Error('the PDF was not sent to /api/extract');
        const chip = await pg.locator('[data-testid="attached"]').innerText();
        if (!chip.includes('review.pdf')) throw new Error(`the chip does not name the PDF: ${chip}`);
        await pshot('ingest-sheet-pdf');
        await pg.locator('[data-testid="btn-add"]').click();
        await pg.waitForFunction("!document.querySelector('[data-testid=\"ingest-sheet\"]')", undefined, { timeout: 5000 });
        await psee('.toast', 'the "sent" toast');
        if (!state.ingested) throw new Error('the file was not sent to /api/ingest');
        await pg.waitForTimeout(300);
      });

      await pstep('add-web-page', async () => {
        if (!MOCK) return;
        await pg.locator('[data-testid="open-ingest"]').click();
        const box = pg.locator('[data-testid="ingest-input"]');
        await box.fill('No link in this one');
        if (await pg.locator('[data-testid="page-link"]').count()) throw new Error('the page button shows without a link');
        await box.fill('https://example.com/locked');
        await psee('[data-testid="read-page"]', 'the button that gets the page');
        await bigEnough('[data-testid="read-page"]', 'the get page button');
        await pg.locator('[data-testid="read-page"]').click();
        await psee('[data-testid="ingest-sheet"] [role="alert"]', 'the reason the page could not be read');
        if ((await box.inputValue()) !== 'https://example.com/locked') throw new Error('the link was lost after a failed read');
        await box.fill('For the trip https://example.com/tides');
        await pshot('add-web-page-link');
        await pg.locator('[data-testid="read-page"]').click();
        await psee('[data-testid="attached-page"]', 'the web page chip');
        const got = await box.inputValue();
        if (got !== 'For the trip\n\nTides\nhttps://example.com/tides\n\nThe tide tables were printed by hand until 1958.') throw new Error(`the box holds: ${got}`);
        if (await pg.locator('[data-testid="page-link"]').count()) throw new Error('the page is offered again after it was read');
        if (await pg.locator('[data-testid="ingest-sheet"] [role="alert"]').count()) throw new Error('the old error is still shown');
        await noSideways('the add sheet with a web page');
        await pshot('add-web-page');
        await pg.keyboard.press('Escape');
        await pg.waitForFunction("!document.querySelector('[data-testid=\"ingest-sheet\"]')", undefined, { timeout: 5000 });
      });

      await pstep('past-talks', async () => {
        await pg.locator('[data-testid="past-talks"]').click();
        await psee('[data-testid="past-row"]', 'a past talk');
        await pshot('past-sheet');
        await pg.locator('[data-testid="past-row"]').first().click();
        await pg.waitForFunction("document.body.innerText.includes('Ran 5k and felt good')", undefined, { timeout: 6000 });
        await pg.locator('[data-testid="new-talk"]').click();
        await psee('[data-testid="talk-empty"]', 'the empty Talk after New talk');
      });

      await pstep('starter-question', async () => {
        await psee('[data-testid="starter-question"]', 'a cached starter question');
        await pg.locator('[data-testid="starter-question"]').first().click();
        await pg.waitForFunction("document.body.innerText.includes('Demo kit')", undefined, { timeout: 5000 });
        const last = state.talkCalls[state.talkCalls.length - 1];
        if (!last?.opening?.includes('Demo kit')) throw new Error(`starter did not post opening: ${JSON.stringify(last)}`);
        await pg.locator('[data-testid="new-talk"]').click();
        await psee('[data-testid="talk-empty"]', 'the empty Talk after starter');
      });

      await pstep('chips-open-talks', async () => {
        await pg.locator('[data-testid="chip-whatsnew"]').click();
        await pg.waitForFunction("document.body.innerText.includes('Welcome back')", undefined, { timeout: 6000 });
        if (state.talkCalls[state.talkCalls.length - 1]?.message !== undefined) throw new Error('"What\'s new?" sent a message');
        await pg.locator('[data-testid="new-talk"]').click();
        await pg.locator('[data-testid="chip-checkin"]', { hasText: 'Evening review' }).click();
        await pg.waitForFunction("document.body.innerText.includes('Evening. How did today go?')", undefined, { timeout: 6000 });
        if (!state.ranNow.includes('k_evening')) throw new Error('the Evening review chip did not run the check-in');
      });

      await pstep('due-banner-skip', async () => {
        state.runs.unshift({ id: 'r_due2', checkinId: 'k_evening', kind: 'talk', name: 'Evening review', focus: '', dueAt: iso(0.01), status: 'due', threadId: null });
        await pg.locator('[data-testid="new-talk"]').click();
        await pg.reload({ waitUntil: 'load' });
        await psee('[data-testid="due-banner"]', 'the due banner');
        await pg.locator('[data-testid="due-skip"]').click();
        await pg.waitForFunction("!document.querySelector('[data-testid=\"due-banner\"]')", undefined, { timeout: 5000 });
        if (!state.skipped.includes('r_due2')) throw new Error('Skip did not reach the server');
      });

      await pstep('inbox', async () => {
        state.runs.unshift({ id: 'r_due3', checkinId: 'k_evening', kind: 'talk', name: 'Evening review', focus: 'How the day went', dueAt: iso(0.01), status: 'due', threadId: null });
        await pg.reload({ waitUntil: 'load' });
        await ptab('inbox');
        await psee('[data-testid="due-card"]', 'the due check-in card');
        await psee('[data-testid="inbox-badge"]', 'the count on the tab');
        const badge = Number(await pg.locator('[data-testid="inbox-badge"]').innerText());
        if (!(badge >= 3)) throw new Error(`the badge says ${badge}, expected a due check-in plus a question and a review`);
        await psee('[data-card="review"][data-pid="p_ready"]', 'the review card');
        await psee('[data-card="questions"][data-pid="p_q"]', 'the questions card');
        await psee('[data-card="activity"] li', 'recent activity');
        await noSideways('Inbox');
        await bigEnough('[data-testid="due-card-start"], [data-testid="due-card-skip"]', 'a due card button');
        await pg.waitForTimeout(500);
        await pshot('inbox-cards');
        await pg.locator('[data-testid="due-card-skip"]').click();
        await pg.waitForFunction("!document.querySelector('[data-testid=\"due-card\"]')", undefined, { timeout: 5000 });
        await pg.locator('[data-card="review"][data-pid="p_ready"]').getByRole('button', { name: /Look through/ }).click();
        await psee('[data-card="review"] .checklist li', 'the checklist');
        await bigEnough('[data-card="review"] .checklist label', 'a checklist row');
        await pg.waitForTimeout(300);
        await pshot('inbox-checklist');
      });

      await pstep('stale-things', async () => {
        await ptab('inbox');
        await psee('[data-testid="stale-card"]', 'the Gone quiet card');
        await pg.locator('[data-testid="stale-card"]').scrollIntoViewIfNeeded();
        await noSideways('the Gone quiet card');
        await bigEnough('[data-testid="stale-done"], [data-testid="stale-snooze"], [data-testid="stale-drop"], [data-testid="stale-all"], .stale-open', 'a Gone quiet control');
        await pg.waitForTimeout(300);
        await pshot('inbox-stale');
      });

      await pstep('due-soon', async () => {
        await ptab('inbox');
        await psee('[data-testid="due-soon-card"]', 'the Due soon card');
        await pg.locator('[data-testid="due-soon-card"]').scrollIntoViewIfNeeded();
        await noSideways('the Due soon card');
        await bigEnough('[data-testid="due-done"], [data-testid="due-later"], [data-testid="due-drop"], [data-testid="due-soon-card"] .stale-open', 'a Due soon control');
        await pg.waitForTimeout(300);
        await pshot('inbox-due');
        await pg.locator(`[data-testid="due-row"][data-id="${titleId('Emergency fund')}"] .stale-open`).click();
        await psee('[data-testid="node-card"] [data-testid="due-input"]', 'the due date on the node card');
        await noSideways('the node card with a due date');
        await bigEnough('[data-testid="node-card"] [data-testid="due-input"], [data-testid="node-card"] [data-testid="due-remove"]', 'a due date control');
        await pshot('node-card-due');
        await pg.locator('[data-testid="sheet-close"]').click();
        await pg.waitForTimeout(250);
      });

      await pstep('duplicates', async () => {
        await ptab('inbox');
        await psee('[data-testid="dup-card"]', 'the Maybe the same card');
        await pg.locator('[data-testid="dup-card"]').scrollIntoViewIfNeeded();
        await noSideways('the Maybe the same card');
        await bigEnough('[data-testid="dup-keep"], [data-testid="dup-not-same"], [data-testid="dup-all"], [data-testid="dup-card"] .stale-open', 'a Maybe the same control');
        await pg.waitForTimeout(300);
        await pshot('inbox-duplicates');
      });

      await pstep('graph', async () => {
        await ptab('graph');
        await psee('[data-testid="map"] canvas', 'the map');
        await pg.waitForFunction("(document.querySelector('.map-foot')?.textContent ?? '').match(/^\\s*[1-9]/)", undefined, { timeout: 12000 });
        await pg.waitForTimeout(2800);
        await noSideways('Graph');
        const m = await pg.locator('[data-testid="map"]').boundingBox();
        if (!m || m.width < 389 || m.height < 450) throw new Error(`the map is only ${m?.width} x ${m?.height}`);
        await pshot('graph-map');
        await pg.locator('#map-search').fill('Fail');
        await psee('.picker-list button', 'a search result');
        await pshot('graph-search');
        await pg.locator('.picker-list button').first().click();
        await psee('[data-testid="node-card"] h2', 'the node sheet');
        await pg.waitForTimeout(1200);
        const sh = await pg.locator('[data-testid="node-card"]').boundingBox();
        if (!sh || Math.round(sh.y + sh.height) < 843 || sh.width < 389) throw new Error(`the node sheet is not a bottom sheet: ${JSON.stringify(sh)}`);
        await pshot('graph-node-sheet');
        await bigEnough('[data-testid="node-card-merge"]', 'the Merge button on the phone node card');
        await noSideways('Phone node sheet with Merge');
        if (MOCK) {
          await pg.locator('[data-testid="node-card-merge"]').click();
          const modal = pg.locator('.modal[role="dialog"]');
          await modal.waitFor({ state: 'visible', timeout: 5000 });
          await noSideways('Phone merge dialog');
          await modal.locator('input[type="search"]').fill('Emergency');
          await psee('.modal .picker-list button', 'a merge target on phone');
          await modal.locator('.picker-list button').first().click();
          await noSideways('Phone merge dialog with target');
          await bigEnough('[data-testid="merge-confirm"], [data-testid="merge-cancel"]', 'a merge dialog button');
          await pshot('phone-node-card-merge');
          await modal.locator('[data-testid="merge-cancel"]').click();
          await pg.waitForFunction("!document.querySelector('.modal[role=\"dialog\"]')", undefined, { timeout: 4000 });
        }
        await pg.locator('[data-testid="sheet-close"]').click();
        await pg.waitForFunction("!document.querySelector('[data-testid=\"node-card\"]')", undefined, { timeout: 4000 });
      });

      await pstep('graph-memory', async () => {
        if (!MOCK) return;
        await pg.locator('[data-testid="memory-toggle"]').click();
        await psee('[data-testid="memory-input"]', 'the memory field');
        await noSideways('Memory');
        await pg.locator('[data-testid="memory-input"]').fill('Do not ask about work on weekends');
        await pg.locator('[data-testid="memory-add"]').click();
        await psee('[data-testid="memory-note"]', 'the saved note');
        if (!state.memory.some((m) => m.text === 'Do not ask about work on weekends')) throw new Error('the note was not saved');
        await pg.waitForTimeout(300);
        await pshot('graph-memory');
        await pg.locator('[data-testid="memory-delete"]').first().click();
        await pg.waitForFunction("!document.querySelector('[data-testid=\"memory-note\"]')", undefined, { timeout: 4000 });
        if (state.memory.length) throw new Error('the note was not deleted');
        await pg.locator('[data-testid="memory-toggle"]').click();
      });

      await pstep('graph-privacy', async () => {
        if (!MOCK) return;
        const card = pg.locator('[data-testid="node-card"]');
        const open = async (word: string, title: string) => {
          await pg.locator('#map-search').fill(word);
          await psee('.picker-list button', `a search result for ${word}`);
          await pg.locator('.picker-list button').first().click();
          await pg.waitForFunction(`document.querySelector('[data-testid="node-card"] h2')?.textContent?.startsWith(${JSON.stringify(title)})`, undefined, { timeout: 5000 });
          await pg.waitForTimeout(700);
        };
        await open('Fail', 'Fail-fast loop');
        const aud = card.locator('[data-testid="audience-ai"]');
        const sw = aud.locator('button[role="switch"]');
        await psee('[data-testid="node-card"] [data-testid="audience-ai"]', 'the "AI can see this" switch');
        await bigEnough('[data-testid="node-card"] [data-testid="audience-ai"] button[role="switch"]', 'the AI switch');
        await noSideways('The node sheet with the AI switch');
        const box = await aud.boundingBox();
        if (!box || box.x < 0 || box.x + box.width > 390.5) throw new Error(`the switch card is outside the screen: ${JSON.stringify(box)}`);
        if (await card.locator('.lock').count()) throw new Error('a lock shows on a node that is not hidden');
        await pshot('node-sheet-switch-on');
        await sw.click();
        await psee('[data-testid="node-card"] h2 .lock', 'the lock beside the title');
        if ((await sw.getAttribute('aria-checked')) !== 'false') throw new Error('the switch did not turn off');
        if (byId(titleId('Fail-fast loop'))!.hiddenFrom.join() !== 'ai') throw new Error('the node was not marked on the server');
        await pg.waitForTimeout(350);
        await pshot('node-sheet-switch-off');
        await sw.click();
        await pg.waitForFunction("!document.querySelector('[data-testid=\"node-card\"] h2 .lock')", undefined, { timeout: 4000 });
        if (byId(titleId('Fail-fast loop'))!.hiddenFrom.length) throw new Error('turning it back on left the mark');
        await pg.locator('[data-testid="sheet-close"]').click();
        await pg.waitForFunction("!document.querySelector('[data-testid=\"node-card\"]')", undefined, { timeout: 4000 });

        // an area, then a node in it
        await open('Money', 'Money');
        const areaText = await card.locator('[data-testid="audience-ai"]').innerText();
        if (!areaText.includes('AI can see this area') || !areaText.includes('Everything in Money follows this.')) throw new Error(`the area switch reads "${areaText}"`);
        await card.locator('[data-testid="audience-ai"] button[role="switch"]').click();
        await psee('[data-testid="node-card"] h2 .lock', 'the lock on the hidden area');
        await pshot('node-sheet-area-hidden');
        await pg.locator('[data-testid="sheet-close"]').click();
        await pg.waitForFunction("!document.querySelector('[data-testid=\"node-card\"]')", undefined, { timeout: 4000 });
        await pg.locator('#map-search').fill('Emergency');
        await psee('.picker-list .lock', 'a lock in the search results');
        await pg.locator('.picker-list button').first().click();
        await pg.waitForFunction("document.querySelector('[data-testid=\"node-card\"] h2')?.textContent?.startsWith('Emergency fund')", undefined, { timeout: 5000 });
        await pg.waitForTimeout(700);
        const inh = card.locator('[data-testid="audience-ai"]');
        await psee('[data-testid="node-card"] h2 .lock', 'the lock on a node in the hidden area');
        if (!(await inh.locator('button[role="switch"]').isDisabled())) throw new Error('the switch of a node in a hidden area can be turned on');
        if ((await inh.locator('button[role="switch"]').getAttribute('aria-checked')) !== 'false') throw new Error('the inherited switch is not shown as off');
        const hint = await inh.locator('[data-testid="audience-ai-hint"]').innerText();
        if (hint !== 'Hidden because Money is hidden from the AI') throw new Error(`the reason reads "${hint}"`);
        await noSideways('The node sheet with an inherited switch');
        await pshot('node-sheet-switch-inherited');
        await pg.locator('[data-testid="sheet-close"]').click();
        await pg.waitForFunction("!document.querySelector('[data-testid=\"node-card\"]')", undefined, { timeout: 4000 });
        await open('Money', 'Money');
        await card.locator('[data-testid="audience-ai"] button[role="switch"]').click();
        await pg.waitForFunction("!document.querySelector('[data-testid=\"node-card\"] h2 .lock')", undefined, { timeout: 4000 });
        if (byId(titleId('Money'))!.hiddenFrom.length) throw new Error('the area is still marked');
        await pg.locator('[data-testid="sheet-close"]').click();
        await pg.waitForFunction("!document.querySelector('[data-testid=\"node-card\"]')", undefined, { timeout: 4000 });
        await pg.locator('#map-search').fill('');
      });
      await pstep('graph-3d', async () => {
        await pg.locator('[data-testid="mode-3d"]').click();
        await psee('[data-testid="scene3d-tools"]', 'the 3D controls', 15000);
        await pg.waitForTimeout(4500);
        await noSideways('Graph in 3D');
        await bigEnough('[data-testid="mode-2d"], [data-testid="mode-3d"], [data-testid="graph-list-btn"]', 'the 2D, 3D and List toggle');
        await pshot('graph-3d-view');
        await pg.locator('[data-testid="mode-2d"]').click();
        await psee('[data-testid="map"] canvas', 'the 2D map again');
      });

      await pstep('graph-browse-phone', async () => {
        if (!MOCK) return;
        await pg.locator('[data-testid="graph-list-btn"]').click();
        await psee('[data-testid="graph-list"] [data-testid="node-row"]', 'nodes in the phone Graph list');
        await noSideways('Graph list');
        await pg.locator('[data-testid="nodes-area"]').selectOption(titleId('Health'));
        await pshot('graph-list');
        await pg.locator('[data-testid="nodes-select-toggle"]').click();
        await psee('[data-testid="nodes-batch-bar"]', 'the batch action bar on phone');
        await noSideways('Graph list batch bar');
        await pg.locator('[data-testid="batch-select-all"]').click();
        const selectedTxt = await pg.locator('[data-testid="batch-count"]').innerText();
        if (!/^\d+ selected$/.test(selectedTxt)) throw new Error(`phone batch count reads "${selectedTxt}"`);
        await pg.locator('[data-testid="nodes-select-toggle"]').click();
        await pg.waitForFunction(`!document.querySelector('[data-testid="nodes-batch-bar"]')`, undefined, { timeout: 4000 });
        await pg.locator('[data-testid="node-row"]').first().click();
        await psee('[data-testid="node-card"] h2', 'the node card from the phone list');
        await pg.locator('[data-testid="sheet-close"]').click();
        await pg.waitForFunction("!document.querySelector('[data-testid=\"node-card\"]')", undefined, { timeout: 4000 });
        await pg.locator('[data-testid="nodes-clear"]').click();
        await pg.locator('[data-testid="nodes-unlinked"]').click();
        await pg.waitForFunction("document.querySelector('[data-testid=\"graph-list\"] .state.empty') !== null", undefined, { timeout: 4000 });
        await noSideways('Graph list unlinked');
        await pg.locator('[data-testid="nodes-clear"]').click();
        await psee('[data-testid="graph-list"] [data-testid="node-row"]', 'nodes back after clearing Unlinked on phone');
        await pg.locator('[data-testid="mode-2d"]').click();
        await psee('[data-testid="map"] canvas', 'the 2D map after List');
      });

      await pstep('more', async () => {
        await ptab('more');
        await psee('[data-testid="more"]', 'More');
        for (const t of ['more-schedule', 'open-settings', 'more-digest', 'more-timeline', 'more-history', 'more-full']) await psee(`[data-testid="${t}"]`, t);
        await psee('[data-testid="install-card"]', 'the install card');
        await noSideways('More');
        await bigEnough('.menu-row', 'a More row');
        await pshot('more-top');
        // "Claude sees everything": off at first, on after a tap, and the card says so
        await psee('[data-testid="privacy-card"]', 'the privacy card');
        await pg.locator('[data-testid="privacy-card"] [role="switch"]').click();
        await pg.waitForSelector('[data-testid="privacy-card"].open', { timeout: 5000 });
        if (!state.aiSeesAll) throw new Error('the switch did not save');
        await pshot('privacy-on');
        await pg.locator('[data-testid="privacy-card"] [role="switch"]').click();
        await pg.waitForSelector('[data-testid="privacy-card"]:not(.open)', { timeout: 5000 });
        if (state.aiSeesAll) throw new Error('the switch did not turn off');
      });

      await pstep('export', async () => {
        if (!MOCK) return;
        await bigEnough('[data-testid="export-open"]', 'the Export button');
        await pg.locator('[data-testid="export-open"]').click();
        await psee('[data-testid="export-box"]', 'the export choices');
        await bigEnough('.export-box .btn, .export-box .seg button, .export-box .switch', 'an export control');
        await noSideways('Export');
        await pg.locator('[data-testid="export-box"]').scrollIntoViewIfNeeded();
        await pshot('export');
        const [file] = await Promise.all([pg.waitForEvent('download'), pg.locator('[data-testid="export-download"]').click()]);
        if (!/^sidera-everything-[0-9-]+\.md$/.test(file.suggestedFilename())) throw new Error(`the file is called ${file.suggestedFilename()}`);
        const asked = state.exports.at(-1);
        if (asked?.node || asked?.format !== 'markdown' || asked.private !== 'include') throw new Error(`the server was asked for ${JSON.stringify(asked)}`);

        await pg.locator('[data-testid="export-open"]').click();
        await psee('[data-testid="export-csv"]', 'the CSV format button');
        await pg.locator('[data-testid="export-csv"]').click();
        const [csvFile] = await Promise.all([pg.waitForEvent('download'), pg.locator('[data-testid="export-download"]').click()]);
        if (!/^sidera-everything-[0-9-]+\.csv$/.test(csvFile.suggestedFilename())) throw new Error(`the CSV file is called ${csvFile.suggestedFilename()}`);
        const askedCsv = state.exports.at(-1);
        if (askedCsv?.node || askedCsv?.format !== 'csv' || askedCsv.private !== 'include') throw new Error(`the server was asked for ${JSON.stringify(askedCsv)}`);
      });

      // Security: no password at first (with a warning), set one, make and remove a key for another program.
      await pstep('security', async () => {
        if (!MOCK) return;
        await psee('[data-testid="security-card"].warn', 'the "no password yet" warning');
        await pg.locator('[data-testid="sec-set"]').click();
        await pg.locator('[data-testid="sec-new"]').fill('short');
        await pg.locator('[data-testid="sec-again"]').fill('short');
        await pg.locator('[data-testid="sec-save"]').click();
        await psee('[data-testid="sec-form"] .error-text', 'the "at least 10" message');
        await pg.locator('[data-testid="sec-new"]').fill('a long enough pass');
        await pg.locator('[data-testid="sec-again"]').fill('a different pass');
        await pg.locator('[data-testid="sec-save"]').click();
        await pg.waitForFunction("(document.querySelector('[data-testid=\"sec-form\"] .error-text')?.textContent ?? '').includes('do not match')", undefined, { timeout: 4000 });
        await pg.locator('[data-testid="sec-again"]').fill('a long enough pass');
        await pg.locator('[data-testid="sec-save"]').click();
        await pg.waitForSelector('[data-testid="security-card"]:not(.warn)', { timeout: 5000 });
        if (!state.auth.enabled) throw new Error('the password was not set');
        await psee('[data-testid="sec-signout"]', 'the sign out button');
        await noSideways('Security');
        await pshot('security-on');
        await pg.locator('[data-testid="token-add"]').scrollIntoViewIfNeeded();
        await pg.locator('[data-testid="token-add"]').click();
        await pg.locator('[data-testid="token-name"]').fill('Claude Code');
        await pg.locator('[data-testid="token-scope"]').selectOption('write');
        await pg.locator('[data-testid="token-create"]').click();
        await psee('[data-testid="token-made"] [data-testid="token-value"]', 'the key, shown once');
        const shown = await pg.locator('[data-testid="token-value"]').innerText();
        if (!shown.startsWith('sdt_')) throw new Error('the key is "' + shown + '"');
        await psee('[data-testid="token-row"]', 'the key in the list');
        const listed = await pg.locator('[data-testid="token-row"]').innerText();
        if (listed.includes('sdt_')) throw new Error('the list shows the key itself');
        await noSideways('Keys');
        await pshot('security-key');
        await pg.getByRole('button', { name: 'Remove Claude Code' }).click();
        await pg.waitForFunction("!document.querySelector('[data-testid=\"token-row\"]')", undefined, { timeout: 4000 });
        if (state.tokens.length) throw new Error('the key was not removed');
      });

      await pstep('schedule', async () => {
        await pg.locator('[data-testid="more-schedule"]').click();
        await psee('[data-testid="schedule"] [data-testid="checkin"]', 'the check-ins');
        const clock = await pg.locator('[data-testid="clock-note"]').innerText();
        if (!clock.includes('Europe/London') || !clock.includes('18:42')) throw new Error(`the clock note reads "${clock}"`);
        await psee('input[type="time"]', 'a time field');
        await pg.waitForTimeout(300);
        await pshot('schedule-top');
        await noSideways('Schedule');
        // toggle a check-in on, change a time and the days, save
        await pg.locator('button[aria-label="Morning plan on or off"]').click();
        await pg.locator('input[aria-label="Evening review time"]').fill('20:30');
        const evening = pg.locator('[data-testid="checkin"]').first();
        await evening.locator('button[aria-label="Sunday"]').click();
        await bigEnough('[data-testid="checkin"] .day, [data-testid="checkin"] .switch', 'a schedule control');
        await pg.locator('[data-testid="schedule-save"]').click();
        await pg.waitForFunction("(document.querySelector('[data-testid=\"schedule-status\"]')?.textContent ?? '').includes('Saved')", undefined, { timeout: 5000 });
        const ev = state.schedule.checkins.find((c) => c.id === 'k_evening')!;
        const mo = state.schedule.checkins.find((c) => c.id === 'k_morning')!;
        if (ev.time !== '20:30' || ev.days.includes(0) || !mo.enabled) throw new Error(`the saved schedule is ${JSON.stringify({ t: ev.time, d: ev.days, on: mo.enabled })}`);
        // auto-apply on
        await pg.locator('button[aria-label="Write changes straight away"]').click();
        await pg.locator('[data-testid="schedule-save"]').click();
        await pg.waitForFunction("(document.querySelector('[data-testid=\"schedule-status\"]')?.textContent ?? '').includes('Saved')", undefined, { timeout: 5000 });
        if (!state.schedule.talk.autoApply) throw new Error('auto-apply was not saved');
        await pg.locator('textarea[placeholder^="For example: I am training"]').fill('I am training for a 10k.');
        // a failed save keeps the edits
        state.failNextSave = true;
        await pg.locator('[data-testid="schedule-save"]').click();
        await pg.waitForFunction("(document.querySelector('[data-testid=\"schedule-status\"]')?.textContent ?? '').includes('Not saved')", undefined, { timeout: 5000 });
        if ((await pg.locator('textarea[placeholder^="For example: I am training"]').inputValue()) !== 'I am training for a 10k.') throw new Error('a failed save lost the edit');
        await pshot('schedule-save-failed');
        await pg.locator('[data-testid="schedule-save"]').click();
        await pg.waitForFunction("(document.querySelector('[data-testid=\"schedule-status\"]')?.textContent ?? '').includes('Saved')", undefined, { timeout: 5000 });
        if (state.schedule.talk.about !== 'I am training for a 10k.') throw new Error('the talk notes were not saved');
        await pg.locator('[data-testid="add-checkin"]').click();
        await pg.locator('[data-testid="schedule-save"]').click();
        await pg.waitForFunction("(document.querySelector('[data-testid=\"schedule-status\"]')?.textContent ?? '').includes('Saved')", undefined, { timeout: 5000 });
        if (!state.schedule.checkins.some((c) => c.id.startsWith('k_new'))) throw new Error('the new check-in got no id');
        await pg.locator('[data-testid="schedule"]').evaluate((e) => e.scrollIntoView(false));
        await pg.locator('[data-testid="notifications"]').scrollIntoViewIfNeeded();
        await pg.waitForTimeout(300);
        await pshot('schedule-notifications');
      });

      await pstep('notifications-controls', async () => {
        // localhost is a secure context, so the controls show and there is no "needs https" sentence
        await psee('[data-testid="push-enable"]', 'the turn-on button');
        if (await pg.locator('[data-testid="push-unsupported"]').count()) throw new Error('the https sentence shows on a secure page');
      });

      await pstep('run-now', async () => {
        await pg.locator('[data-testid="checkin"]').first().getByRole('button', { name: 'Run now' }).click();
        await psee('[data-testid="talk"]', 'Talk after Run now');
        await psee('[data-testid="due-banner"]', 'the check-in as a banner');
        if (!state.ranNow.includes('k_evening')) throw new Error('Run now did not reach the server');
      });

      await pstep('non-secure-sentence', async () => {
        const ictx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
        const ip = await ictx.newPage();
        await ip.addInitScript("Object.defineProperty(window, 'isSecureContext', { value: false })");
        await installMock(ip);
        await ip.goto(`${BASE}/?tab=more&view=schedule`, { waitUntil: 'load' });
        await ip.locator('[data-testid="push-unsupported"]').waitFor({ state: 'visible', timeout: 8000 });
        const text = await ip.locator('[data-testid="push-unsupported"]').innerText();
        if (!/https/.test(text)) throw new Error(`the sentence reads "${text}"`);
        if (await ip.locator('[data-testid="push-enable"]').count()) throw new Error('a dead turn-on button shows on a non-secure page');
        await ip.locator('[data-testid="back"]').click();
        await ip.locator('[data-testid="install-insecure"]').waitFor({ state: 'visible', timeout: 5000 });
        await ip.screenshot({ path: join(OUT, `${String(++shotNo).padStart(2, '0')}-m-more-insecure.png`) });
        await ictx.close();
      });

      await pstep('more-subpages', async () => {
        await pg.goto(`${BASE}/?tab=more&view=digest`, { waitUntil: 'load' });
        await psee('[data-testid="more-digest"] .stats', 'the digest opened from the address');
        if (MOCK) await psee('[data-testid="more-digest"] [data-testid="moved-area"]', 'what moved, on a phone');
        await noSideways('Digest');
        await pshot('digest');
        for (const v of ['timeline', 'history']) {
          await pg.goto(`${BASE}/?tab=more&view=${v}`, { waitUntil: 'load' });
          await psee(`[data-testid="more-${v}"] .tl-day, [data-testid="more-${v}"] .change, [data-testid="more-${v}"] .state.empty`, `${v} content`);
          await noSideways(v);
        }
        await pshot('history');
        await pg.locator('[data-testid="back"]').click();
        await psee('[data-testid="more"]', 'the More menu after Back');
        await pg.locator('[data-testid="open-settings"]').click();
        await psee('[data-testid="settings-sheet"]', 'the settings sheet');
        await pg.waitForTimeout(500);
        await noSideways('Settings');
        await pshot('settings-sheet');
        await pg.locator('[data-testid="sheet-close"]').click();
        await pg.waitForFunction("!document.querySelector('[data-testid=\"settings-sheet\"]')", undefined, { timeout: 4000 });
      });

      await pstep('run-link', async () => {
        state.runs.unshift({ id: 'r_url', checkinId: 'k_evening', kind: 'talk', name: 'Evening review', focus: '', dueAt: iso(0.01), status: 'due', threadId: null });
        state.talkCalls = [];
        await pg.goto(`${BASE}/?run=r_url`, { waitUntil: 'load' });
        await pg.waitForFunction("document.body.innerText.includes('Evening. How did today go?')", undefined, { timeout: 8000 });
        if (state.talkCalls[0]?.runId !== 'r_url') throw new Error('?run= did not start that run');
        if ((await pg.evaluate('location.search')) !== '?tab=talk') throw new Error(`the address is now ${await pg.evaluate('location.search')}`);
        // opened a second time: the server says 409, the existing thread opens
        await pg.goto(`${BASE}/?run=r_url`, { waitUntil: 'load' });
        await pg.waitForFunction("document.body.innerText.includes('Anything you want to remember?')", undefined, { timeout: 8000 });
        if (await pg.locator('.state.error').count()) throw new Error('a 409 shows an error');
        await pg.goto(`${BASE}/?tab=inbox`, { waitUntil: 'load' });
        await psee('[data-testid="inbox"]', 'the tab chosen in the address');
      });

      await pstep('full-and-back', async () => {
        await pg.goto(`${BASE}/?tab=more`, { waitUntil: 'load' });
        await pg.locator('[data-testid="more-full"]').click();
        await psee('[data-testid="full"]', 'Full mode');
        await psee('[data-testid="map"] canvas', 'the map in Full');
        await pg.waitForTimeout(1800);
        await noSideways('Full mode');
        const over = await pg.evaluate(`(() => { const t = document.querySelector('.topbar'); const kids = [...t.querySelectorAll('.brand, .toolbar, .topbar-end')]; return kids.some((k) => k.getBoundingClientRect().right > window.innerWidth + 0.5); })()`);
        if (over) throw new Error('the Full toolbar runs off the right edge');
        await pshot('full-map');
        await pg.locator('.rail-btn[data-view="review"]').click();
        await psee('[data-testid="panel-review"]', 'a panel in Full on a phone');
        await pg.waitForTimeout(500);
        const side = await pg.locator('[data-testid="panel-review"]').boundingBox();
        if (!side || side.width < 389 || side.height < 800) throw new Error(`the panel is not a full-screen sheet: ${JSON.stringify(side)}`);
        await pshot('full-panel');
        await pg.locator('.panel-close').first().click();
        await pg.locator('[data-testid="ui-simple"]').click();
        await psee('[data-testid="simple"]', 'Simple after switching back');
      });

      // Signed out: the sign-in screen replaces the app; a wrong password says so; the right one opens it.
      await pstep('sign-in-screen', async () => {
        if (!MOCK) return;
        state.auth.authed = false;
        await pg.goto(`${BASE}/?tab=more`, { waitUntil: 'load' });
        await psee('[data-testid="login"]', 'the sign-in screen');
        if (await pg.locator('[data-testid="tab-more"]').count()) throw new Error('the app is showing behind the sign-in screen');
        await noSideways('Sign-in');
        await pshot('sign-in');
        await pg.locator('[data-testid="login-password"]').fill('wrong wrong wrong');
        await pg.locator('[data-testid="login-submit"]').click();
        await psee('[data-testid="login-error"]', 'the wrong-password message');
        await pg.locator('[data-testid="login-password"]').fill('a long enough pass');
        await pg.locator('[data-testid="login-submit"]').click();
        await psee('[data-testid="tab-more"]', 'the app after signing in');
        // a session that ends while the app is open brings the sign-in screen back
        state.auth.authed = false;
        // the app polls the server, so the 401 is noticed within seconds without any tap
        await pg.waitForSelector('[data-testid="login"]', { timeout: 25000 }).catch(() => { throw new Error('the sign-in screen did not come back after the session ended'); });
        state.auth.authed = true;
        state.auth.enabled = false;
      });

      // Text shared to Sidera from another app (the phone's Share menu) opens the add sheet, filled in.
      await pstep('share-target', async () => {
        if (!MOCK) return;
        await pg.goto(`${BASE}/?share=1&title=Great%20article&text=Read%20this%20later&url=https%3A%2F%2Fexample.com%2Fa`, { waitUntil: 'load' });
        await psee('[data-testid="ingest-sheet"]', 'the add sheet');
        const got = await pg.locator('[data-testid="ingest-sheet"] textarea').inputValue();
        if (!got.includes('Great article') || !got.includes('Read this later') || !got.includes('https://example.com/a')) throw new Error('the shared text is "' + got + '"');
        if (new URL(pg.url()).searchParams.has('share') && false) throw new Error('unreachable');
        await pg.keyboard.press('Escape');
        await pg.waitForFunction("!document.querySelector('[data-testid=\"ingest-sheet\"]')", undefined, { timeout: 4000 });
        if (new URL(pg.url()).searchParams.has('share')) throw new Error('the share parameters are still in the address');
      });

      // The Add shortcut on the home screen (manifest shortcuts, "/?add=1") opens the add sheet empty, with the cursor in the box.
      await pstep('add-shortcut', async () => {
        if (!MOCK) return;
        await pg.goto(`${BASE}/?add=1`, { waitUntil: 'load' });
        await psee('[data-testid="ingest-sheet"]', 'the add sheet from the shortcut');
        const box = pg.locator('[data-testid="ingest-input"]');
        if ((await box.inputValue()) !== '') throw new Error('the add sheet is not empty');
        await pg.waitForFunction("document.activeElement && document.activeElement.id === 'ingest-input'", undefined, { timeout: 4000 }).catch(() => {
          throw new Error('the cursor is not in the text box');
        });
        await pg.keyboard.type('Bought milk');
        if ((await box.inputValue()) !== 'Bought milk') throw new Error('typing straight away did not reach the box');
        const route = await pg.locator('[data-testid="composer-hint"]').getAttribute('data-route');
        if (route !== 'capture') throw new Error(`a short line is routed to ${route}, not quick capture`);
        await pg.keyboard.press('Escape');
        await pg.waitForFunction("!document.querySelector('[data-testid=\"ingest-sheet\"]')", undefined, { timeout: 4000 });
        if (new URL(pg.url()).searchParams.has('add')) throw new Error('?add=1 is still in the address, so a reload would open the sheet again');
        // Someone who uses Full mode on the phone still gets the sheet from the shortcut, and keeps Full as their choice.
        await pg.evaluate("localStorage.setItem('sidera.ui', 'full')");
        await pg.goto(`${BASE}/?add=1`, { waitUntil: 'load' });
        await psee('[data-testid="ingest-sheet"]', 'the add sheet from the shortcut while Full mode is saved');
        const saved = await pg.evaluate("localStorage.getItem('sidera.ui')");
        if (saved !== 'full') throw new Error(`the saved mode changed to ${String(saved)}`);
        await pg.keyboard.press('Escape');
        await pg.evaluate("localStorage.setItem('sidera.ui', 'simple')");
      });

      // Adding while the server is unreachable saves the text on the phone and sends it automatically when it is back.
      await pstep('offline-add', async () => {
        if (!MOCK) return;
        const beforeCaptures = state.captures;
        state.offline = true;
        try {
          await pg.goto(`${BASE}/?add=1`, { waitUntil: 'load' });
          await psee('[data-testid="offline"]', 'the offline banner');
          await psee('[data-testid="ingest-sheet"]', 'the add sheet while offline');
          await psee('[data-testid="ingest-offline"]', 'the offline notice inside Add');
          await pg.locator('[data-testid="ingest-input"]').fill('Bought oat milk on the way home');
          const btnText = await pg.locator('[data-testid="btn-add"]').innerText();
          if (!btnText.includes('Save to send later')) throw new Error(`button reads "${btnText}"`);
          await pg.locator('[data-testid="btn-add"]').click();
          await pg.waitForFunction("!document.querySelector('[data-testid=\"ingest-sheet\"]')", undefined, { timeout: 4000 });
          await pg.locator('.toast', { hasText: 'Saved on this device' }).waitFor({ state: 'visible', timeout: 4000 });
          if (state.captures !== beforeCaptures) throw new Error('the request somehow reached the server while offline');
          const stored = (await pg.evaluate("localStorage.getItem('sidera.outbox.v1')")) as string | null;
          if (!stored || !stored.includes('Bought oat milk on the way home')) throw new Error(`outbox storage is ${String(stored)}`);
          await ptab('inbox');
          await psee('[data-testid="outbox-card"]', 'the Waiting to send card in Inbox');
          const cardText = await pg.locator('[data-testid="outbox-card"]').innerText();
          if (!cardText.includes('Bought oat milk on the way home')) throw new Error(`outbox card reads "${cardText}"`);
          await noSideways('the offline outbox card');
          await bigEnough('[data-testid="outbox-send"], [data-testid="outbox-remove"]', 'an outbox button');
          await pshot('inbox-outbox');

          state.offline = false;
          await pg.locator('[data-testid="offline"] button').click();
          await pg.waitForFunction("!document.querySelector('[data-testid=\"outbox-card\"]')", undefined, { timeout: 6000 });
          await pg.waitForFunction("!document.querySelector('[data-testid=\"offline\"]')", undefined, { timeout: 6000 });
          await pg.locator('.toast', { hasText: 'Sent your saved note' }).waitFor({ state: 'visible', timeout: 5000 });
          if (state.captures !== beforeCaptures + 1) throw new Error(`expected captures=${beforeCaptures + 1}, got ${state.captures}`);
          const after = await pg.evaluate("localStorage.getItem('sidera.outbox.v1')");
          if (after !== null) throw new Error(`outbox was not cleared: ${after}`);
        } finally {
          state.offline = false;
        }
      });

      await pstep('no-overflow-360', async () => {
        await pg.setViewportSize({ width: 360, height: 740 });
        for (const q of ['talk', 'inbox', 'graph', 'more', 'more&view=schedule', 'more&view=digest', 'more&view=timeline', 'more&view=history']) {
          await pg.goto(`${BASE}/?tab=${q}`, { waitUntil: 'load' });
          await pg.waitForTimeout(700);
          await noSideways(`the ${q} tab at 360 px`);
        }
        await pg.goto(`${BASE}/?tab=graph`, { waitUntil: 'load' });
        await pg.locator('[data-testid="graph-list-btn"]').click();
        await psee('[data-testid="graph-list"] [data-testid="node-row"]', 'nodes at 360 px');
        await noSideways('the graph list at 360 px');
        await pg.goto(`${BASE}/?tab=talk`, { waitUntil: 'load' });
        await pg.locator('[data-testid="open-ingest"]').click();
        await psee('[data-testid="ingest-sheet"]', 'the sheet at 360');
        await noSideways('the ingest sheet at 360 px');
        await pshot('talk-360-sheet');
        await pg.keyboard.press('Escape');
        await pg.setViewportSize({ width: 390, height: 844 });
      });
      await pctx.close();
    }

    // ---------------------------------------------------------------- the service worker and the manifest (localhost is a secure context)
    if (MOCK && ONLY !== 'desktop') {
      await step('pwa-service-worker-and-manifest', async () => {
        const sctx = await browser.newContext({ viewport: { width: 900, height: 700 } });
        const sp = await sctx.newPage();
        await installMock(sp);
        await sp.goto(BASE, { waitUntil: 'load' });
        const sw = (await sp.evaluate(`(async () => {
          const reg = await navigator.serviceWorker.ready;
          const w = reg.active;
          // ready resolves while the worker may still be finishing its activate step
          for (let i = 0; w && w.state !== 'activated' && i < 50; i++) await new Promise((r) => setTimeout(r, 100));
          return { state: w ? w.state : null, scope: reg.scope, script: w ? w.scriptURL : null };
        })()`)) as { state: string | null; scope: string; script: string | null };
        if (sw.state !== 'activated' || !sw.script?.endsWith('/sw.js')) throw new Error(`the service worker is ${JSON.stringify(sw)}`);
        const manifest = (await sp.evaluate(`(async () => {
          const link = document.querySelector('link[rel="manifest"]');
          const res = await fetch(link.href);
          return { ok: res.ok, type: res.headers.get('content-type'), json: await res.json(), href: link.getAttribute('href') };
        })()`)) as { ok: boolean; type: string | null; json: Record<string, unknown> & { icons: { src: string; sizes: string; purpose?: string }[]; shortcuts: { url: string }[] }; href: string };
        const m = manifest.json;
        if (!manifest.ok) throw new Error('the manifest does not load');
        for (const [k, v] of [['name', 'Sidera'], ['short_name', 'Sidera'], ['start_url', '/'], ['scope', '/'], ['display', 'standalone']] as const) if (m[k] !== v) throw new Error(`manifest ${k} is ${String(m[k])}`);
        if (!m.theme_color || !m.background_color) throw new Error('the manifest has no theme or background colour');
        const sizes = m.icons.map((i) => `${i.sizes}${i.purpose ? ' ' + i.purpose : ''}`);
        for (const want of ['192x192 any', '512x512 any', '512x512 maskable']) if (!sizes.includes(want)) throw new Error(`the manifest has no ${want} icon (has ${sizes.join(', ')})`);
        const urls = ['/?add=1', '/?tab=talk', '/?tab=inbox'];
        for (const u of urls) if (!m.shortcuts.some((s) => s.url === u)) throw new Error(`no shortcut for ${u}`);
        const files = [...m.icons.map((i) => i.src), '/icons/apple-touch-icon-180.png', '/icons/badge-96.png'];
        for (const f of files) {
          const r = (await sp.evaluate(`(async () => { const r = await fetch(${JSON.stringify(f)}); const b = await r.blob(); return { ok: r.ok, type: r.headers.get('content-type'), size: b.size }; })()`)) as { ok: boolean; type: string | null; size: number };
          if (!r.ok || r.type !== 'image/png' || r.size < 500) throw new Error(`icon ${f} did not load as a PNG (${JSON.stringify(r)})`);
        }
        const tags = (await sp.evaluate(`({ theme: document.querySelector('meta[name="theme-color"]')?.content, apple: document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('href'), vp: document.querySelector('meta[name="viewport"]')?.content, cap: document.querySelector('meta[name="apple-mobile-web-app-capable"]')?.content })`)) as { theme: string; apple: string; vp: string; cap: string };
        if (!tags.theme || !tags.apple || !tags.vp?.includes('viewport-fit=cover') || tags.cap !== 'yes') throw new Error(`index.html tags: ${JSON.stringify(tags)}`);
        // /api is never intercepted: a request to it must reach the network (the mock) and not be answered from a cache
        const api = (await sp.evaluate(`fetch('/api/meta').then((r) => r.json()).then((j) => !!j.stats)`)) as boolean;
        if (!api) throw new Error('an API request failed with the service worker active');
        // Offline Add shortcut via service worker: even with the network cut off, /?add=1 opens from cache, saves locally, and sends when back online.
        const beforeSwCaptures = state.captures;
        await sctx.setOffline(true);
        await sp.goto(`${BASE}/?add=1`, { waitUntil: 'load' });
        await sp.locator('[data-testid="ingest-sheet"]').waitFor({ state: 'visible', timeout: 8000 });
        await sp.locator('[data-testid="ingest-input"]').fill('Offline shortcut note');
        await sp.locator('[data-testid="btn-add"]').click();
        await sp.waitForFunction("!document.querySelector('[data-testid=\"ingest-sheet\"]')", undefined, { timeout: 5000 });
        const queued = (await sp.evaluate("localStorage.getItem('sidera.outbox.v1')")) as string | null;
        if (!queued || !queued.includes('Offline shortcut note')) throw new Error(`offline SW shortcut did not save to outbox: ${String(queued)}`);
        await sctx.setOffline(false);
        await sp.evaluate("window.dispatchEvent(new Event('online'))");
        await sp.waitForFunction("!localStorage.getItem('sidera.outbox.v1')", undefined, { timeout: 8000 });
        if (state.captures !== beforeSwCaptures + 1) throw new Error(`expected capture after coming back online (${beforeSwCaptures + 1}), got ${state.captures}`);
        await sctx.close();
        notes.push(`service worker ${sw.state} at ${sw.scope}; manifest and ${files.length} icons load; offline Add shortcut syncs`);
      });
    }

  } finally {
    await browser.close();
    server?.close();
  }

  console.log(`Screenshots: ${OUT}`);
  for (const n of notes) console.log(`note: ${n}`);
  if (failures.length) {
    console.log(`\nFAILED (${failures.length}):`);
    for (const f of [...new Set(failures)]) console.log(` - ${f}`);
    process.exit(1);
  }
  console.log(`OK: ${shotNo} steps, no page errors, no console errors, nothing missing (${MOCK ? 'mock data' : BASE}).`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
