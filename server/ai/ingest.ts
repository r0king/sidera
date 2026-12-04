// Ingest: raw text in, a reviewable Proposal out. Runs as a background job; the page polls the saved
// proposal. Nothing here writes to the graph. That only happens in acceptProposal().
import { generateText } from 'ai';
import type { ModelMessage, StopCondition } from 'ai';
import { isStepCount } from 'ai';
import type { Proposal, Source } from '../../shared/types.ts';
import type { Storage } from '../storage/types.ts';
import { AiError, conflict, explainError, invalid, notFound } from './errors.ts';
import { pieceMessage, proposeSystem, questionsSystem, REMINDER, SECOND_LOOK } from './prompts.ts';
import type { PieceInput } from './prompts.ts';
import { buildItems, discardedIds, getProposal, mustGetProposal, newProposal, saveProposal } from './proposals.ts';
import { resolveModel } from './providers.ts';
import type { ResolvedModel } from './providers.ts';
import { chunkText, newProposalId, oneLine, today, trim } from './text.ts';
import { buildTools } from './tools/index.ts';
import type { ProposeInput, ToolContext } from './tools/index.ts';

// ---------------------------------------------------------------- job bookkeeping

const jobs = new Map<string, Promise<void>>();

/** Starts a background job. Failures are recorded on the proposal, never thrown. */
export function launch(storage: Storage, proposalId: string, work: () => Promise<void>): void {
  const done = work()
    .catch(async (e) => {
      if (e === CANCELLED) return;
      // work() records its own failures; this is the last line of defence.
      try {
        const p = await getProposal(storage, proposalId);
        if (p && p.status === 'running') {
          p.status = 'failed';
          p.error = explainError(e);
          await saveProposal(storage, p);
        }
      } catch { /* nothing more can be done */ }
    })
    .finally(() => { jobs.delete(proposalId); });
  jobs.set(proposalId, done);
}

/** Resolves when the background job for a proposal has finished. For tests and scripts. */
export async function waitForJob(proposalId: string): Promise<void> {
  await jobs.get(proposalId);
}

export const CANCELLED = Symbol('cancelled');

/** Saves progress, unless the person discarded the proposal while it ran. */
export async function persist(storage: Storage, p: Proposal): Promise<void> {
  if (discardedIds.has(p.id)) throw CANCELLED;
  const stored = await getProposal(storage, p.id);
  if (stored?.status === 'discarded') throw CANCELLED;
  await saveProposal(storage, p);
  if (discardedIds.has(p.id)) {
    // discarded between the check and the write: put the discard back
    const now = await getProposal(storage, p.id);
    if (now && now.status !== 'discarded') await saveProposal(storage, { ...now, status: 'discarded', progress: null });
    throw CANCELLED;
  }
}

// ---------------------------------------------------------------- shared model loop

export interface Tally { inputTokens: number; outputTokens: number; steps: number }

export function tallyOf(p: Proposal): Tally {
  return p.usage ? { ...p.usage } : { inputTokens: 0, outputTokens: 0, steps: 0 };
}

async function callModel(
  resolved: ResolvedModel,
  tally: Tally,
  args: { system: string; messages: ModelMessage[]; tools: Awaited<ReturnType<typeof buildTools>>; stop: StopCondition<any, any>; maxSteps?: number },
) {
  const res = await generateText({
    model: resolved.model,
    providerOptions: resolved.providerOptions as never,
    system: args.system,
    messages: args.messages,
    tools: args.tools,
    stopWhen: [args.stop, isStepCount(args.maxSteps ?? resolved.limits.maxSteps)],
    maxOutputTokens: resolved.limits.maxOutputTokens,
  });
  tally.inputTokens += res.usage.inputTokens ?? 0;
  tally.outputTokens += res.usage.outputTokens ?? 0;
  tally.steps += res.steps.length;
  return res;
}

export function failMessage(e: unknown, resolved: ResolvedModel): string {
  return explainError(e, { model: resolved.profile.model, baseURL: resolved.profile.baseURL, provider: resolved.profile.provider });
}

// ---------------------------------------------------------------- starting

export function titleFor(text: string, filename?: string | null, title?: string | null): string {
  const t = title?.trim();
  if (t) return oneLine(t, 80);
  if (filename?.trim()) return oneLine(filename.trim(), 80);
  const first = text.split('\n').map((l) => l.replace(/^#+\s*/, '').trim()).find(Boolean) ?? 'Pasted text';
  return oneLine(first, 60);
}

export async function startIngest(
  storage: Storage,
  input: { text: string; title?: string | null; filename?: string | null },
): Promise<{ proposalId: string; sourceId: string; duplicate: boolean }> {
  const resolved = resolveModel('ingest'); // fails fast, before anything is stored, when no provider is set up
  const { source, duplicate } = await storage.addSource({
    title: titleFor(input.text, input.filename, input.title),
    text: input.text,
    kind: input.filename ? 'file' : 'paste',
    filename: input.filename ?? null,
  });
  const pieces = chunkText(source.text, resolved.limits.chunkChars).length;
  const p = newProposal({
    id: newProposalId(), kind: 'ingest', sourceId: source.id, sourceTitle: source.title, profile: resolved.profile.name,
    progress: { step: 'Reading', done: 0, total: pieces + 1 },
  });
  await saveProposal(storage, p);
  launch(storage, p.id, () => runIngest(storage, resolved, p, source, 'questions'));
  return { proposalId: p.id, sourceId: source.id, duplicate };
}

/** POST .../answers: stores the answers and continues with the proposal pass. */
export async function answerQuestions(storage: Storage, id: string, answers: Record<string, string>): Promise<Proposal> {
  const p = await mustGetProposal(storage, id);
  if (p.status !== 'questions') throw conflict(`This proposal is ${p.status}, so it is not waiting for answers.`);
  if (!answers || typeof answers !== 'object') throw invalid('Send the answers as an object of question id to answer.');
  const resolved = resolveModel('ingest');
  for (const q of p.questions) {
    const a = answers[q.id];
    if (typeof a === 'string') q.answer = trim(a.trim(), 2000);
  }
  const source = p.sourceId ? await storage.getSource(p.sourceId) : null;
  if (!source) throw notFound('The source of this proposal is gone.');
  p.status = 'running';
  p.error = null;
  p.progress = { step: 'Reading', done: 0, total: chunkText(source.text, resolved.limits.chunkChars).length + 1 };
  await saveProposal(storage, p);
  launch(storage, p.id, () => runIngest(storage, resolved, p, source, 'propose'));
  return p;
}

// ---------------------------------------------------------------- the run

async function runIngest(storage: Storage, resolved: ResolvedModel, p: Proposal, source: Source, from: 'questions' | 'propose'): Promise<void> {
  const tally = tallyOf(p);
  try {
    const prior = await priorAccepted(storage, p);
    if (from === 'questions' && prior) {
      // The same text was accepted before: reuse the answers given then instead of asking again.
      p.questions = prior.questions.map((q) => ({ ...q }));
      from = 'propose';
    }
    if (from === 'questions') {
      const asked = await questionsPass(storage, resolved, p, source, tally);
      if (asked.length) {
        p.questions = asked.map((question, i) => ({ id: `q${i + 1}`, question, answer: null }));
        p.status = 'questions';
        p.progress = null;
        p.usage = tally;
        await persist(storage, p);
        return;
      }
    }
    await proposePass(storage, resolved, p, source.text, source.title, tally, 'ingest', { seenBefore: !!prior });
  } catch (e) {
    if (e === CANCELLED) throw e;
    p.status = 'failed';
    p.error = failMessage(e, resolved);
    p.progress = null;
    p.usage = tally;
    await persist(storage, p).catch(() => {});
  }
}

/** The most recent accepted ingest of the same source that is still in the graph, if there is one. */
async function priorAccepted(storage: Storage, p: Proposal): Promise<Proposal | null> {
  if (!p.sourceId) return null;
  const all = await storage.listDocs<Proposal>('proposals', { limit: 500 });
  const earlier = all.filter((o) => o.id !== p.id && o.sourceId === p.sourceId && o.kind === 'ingest' && o.status === 'accepted');
  if (!earlier.length) return null;
  // An ingest the person undid no longer counts: the text is read afresh.
  const undone = new Set((await storage.listChanges({ limit: 1000 })).filter((c) => c.undone).map((c) => c.id));
  return earlier.find((o) => !o.changeId || !undone.has(o.changeId)) ?? null;
}

/** The questions pass reads the start of the text in one go, however small the pieces are. */
const QUESTIONS_CHARS = 60_000;

function baseContext(storage: Storage, resolved: ResolvedModel): ToolContext {
  return { storage, today: today(), limits: resolved.limits, visited: [] };
}

async function questionsPass(storage: Storage, resolved: ResolvedModel, p: Proposal, source: Source, tally: Tally): Promise<string[]> {
  const meta = await storage.meta();
  const ctx = baseContext(storage, resolved);
  let asked: string[] = [];
  ctx.askUser = (qs) => {
    asked = qs.map((q) => trim(q.trim(), 300)).filter(Boolean).slice(0, 5);
    return { recorded: true, note: 'Stop now. The person will answer, then you will be asked to propose changes.' };
  };
  const tools = await buildTools('ingest', ctx, (n) => n !== 'propose_changes');
  const shown = source.text.slice(0, Math.max(resolved.limits.chunkChars, QUESTIONS_CHARS));
  const input: PieceInput = {
    today: ctx.today, title: source.title, text: shown, index: 0, total: 1, answers: [], earlier: [],
    omitted: source.text.length - shown.length,
  };
  p.progress = { step: 'Reading', done: 0, total: p.progress?.total ?? 2 };
  await persist(storage, p);
  await callModel(resolved, tally, {
    system: questionsSystem(meta), messages: [{ role: 'user', content: pieceMessage(input) }], tools,
    stop: () => asked.length > 0,
  });
  return asked;
}

/** The proposal pass, shared by ingest and capture. Leaves the proposal ready (or throws). */
export async function proposePass(
  storage: Storage, resolved: ResolvedModel, p: Proposal, text: string, title: string, tally: Tally, job: 'ingest' | 'capture',
  opts: { seenBefore?: boolean } = {},
): Promise<void> {
  const meta = await storage.meta();
  const system = proposeSystem(meta, job);
  const pieces = chunkText(text, resolved.limits.chunkChars);
  const answers = p.questions.filter((q) => q.answer).map((q) => ({ question: q.question, answer: q.answer ?? '' }));
  const collected: ProposeInput[] = [];
  const earlier: PieceInput['earlier'] = [];
  // A second look only pays for real reading; a capture is one line, and a re-read expects nothing new.
  const looks = job === 'ingest' && !opts.seenBefore ? Math.max(0, resolved.limits.secondLooks ?? 0) : 0;

  for (let i = 0; i < pieces.length; i++) {
    p.progress = { step: pieces.length > 1 ? `Reading part ${i + 1} of ${pieces.length}` : 'Reading', done: i, total: pieces.length + 1 };
    p.usage = tally;
    await persist(storage, p);

    const ctx = baseContext(storage, resolved);
    const before = collected.length;
    ctx.propose = async (input) => {
      collected.push(input);
      return {
        recorded: true,
        newNodes: input.newNodes?.length ?? 0, edits: input.edits?.length ?? 0,
        links: input.links?.length ?? 0, entries: input.entries?.length ?? 0,
        note: 'The server checks every item before the person sees it. Stop now.',
      };
    };
    const tools = await buildTools(job, ctx, (n) => n !== 'ask_user');
    const message: ModelMessage = {
      role: 'user',
      content: pieceMessage({ today: ctx.today, title, text: pieces[i], index: i, total: pieces.length, answers, earlier, seenBefore: opts.seenBefore }),
    };
    const stop: StopCondition<any, any> = () => collected.length > before;
    const first = await callModel(resolved, tally, { system, messages: [message], tools, stop });
    let history: ModelMessage[] = [message, ...first.response.messages];
    if (collected.length === before) {
      // One reminder turn, then give up with a plain message.
      const again = await callModel(resolved, tally, {
        system, tools, stop, maxSteps: Math.min(4, resolved.limits.maxSteps),
        messages: [...history, { role: 'user', content: REMINDER }],
      });
      if (collected.length === before) {
        throw new AiError('provider_error', 502,
          'The AI read the text but never returned a proposal, even after a reminder. Try again, or choose a model that is better at calling tools.');
      }
      history = [...history, { role: 'user', content: REMINDER }, ...again.response.messages];
    }
    // The model checks its own proposal against the text and adds what it left out. A second look
    // that fails or adds nothing costs only its tokens: what the first pass found is kept.
    for (let look = 0; look < looks; look++) {
      const had = collected.length;
      p.progress = { step: `Checking part ${i + 1} of ${pieces.length} for anything missed`, done: i, total: pieces.length + 1 };
      p.usage = tally;
      await persist(storage, p);
      const ask: ModelMessage = { role: 'user', content: SECOND_LOOK };
      try {
        const more = await callModel(resolved, tally, {
          system, tools, stop: () => collected.length > had, maxSteps: Math.min(6, resolved.limits.maxSteps),
          messages: [...history, ask],
        });
        history = [...history, ask, ...more.response.messages];
      } catch (e) {
        if (e === CANCELLED) throw e;
        break;
      }
      const added = collected.slice(had);
      const size = added.reduce((n, c) => n + (c.newNodes?.length ?? 0) + (c.edits?.length ?? 0) + (c.links?.length ?? 0) + (c.entries?.length ?? 0), 0);
      if (!size) break;
    }
    for (const n of collected.slice(before).flatMap((c) => c.newNodes ?? [])) {
      if (n.title) earlier.push({ ref: n.ref.startsWith('tmp:') ? n.ref : 'tmp:' + n.ref, title: n.title, kind: n.kind });
    }
  }

  p.progress = { step: 'Checking the proposal', done: pieces.length, total: pieces.length + 1 };
  await persist(storage, p);
  const built = await buildItems(storage, collected, { sourceId: p.sourceId, sourceText: text });
  p.items = built.items;
  p.status = 'ready';
  p.progress = null;
  p.error = null;
  p.usage = tally;
  await persist(storage, p);
}

// ---------------------------------------------------------------- capture

export async function startCapture(storage: Storage, text: string): Promise<{ proposalId: string; sourceId: string }> {
  const resolved = resolveModel('capture');
  const { source } = await storage.addSource({ title: oneLine(text, 60), text, kind: 'capture', filename: null });
  const p = newProposal({
    id: newProposalId(), kind: 'capture', sourceId: source.id, sourceTitle: source.title, profile: resolved.profile.name,
    progress: { step: 'Reading', done: 0, total: 2 },
  });
  await saveProposal(storage, p);
  launch(storage, p.id, async () => {
    try {
      await proposePass(storage, resolved, p, source.text, source.title, tallyOf(p), 'capture');
    } catch (e) {
      if (e === CANCELLED) throw e;
      p.status = 'failed';
      p.error = failMessage(e, resolved);
      p.progress = null;
      await persist(storage, p).catch(() => {});
    }
  });
  return { proposalId: p.id, sourceId: source.id };
}

// ---------------------------------------------------------------- housekeeping

/** A proposal still marked running belongs to a server that stopped. Marks each one failed. */
export async function failStaleRunning(storage: Storage): Promise<number> {
  const all = await storage.listDocs<Proposal>('proposals', { limit: 1000 });
  let n = 0;
  for (const p of all) {
    if (p.status !== 'running') continue;
    p.status = 'failed';
    p.progress = null;
    p.error = 'The server stopped while this was being read. Start it again from the Inbox.';
    await saveProposal(storage, p);
    n++;
  }
  return n;
}
