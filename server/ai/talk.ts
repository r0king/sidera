// Talk: a conversation in which the AI also asks questions, and proposes graph changes from what the
// person says. It shares the stream and turn machinery with ask (./chat.ts).
//
// What the person says is stored as a Source of kind 'talk' when something is proposed, so each item
// traces back to their own words. With schedule.talk.autoApply on, a proposal is accepted at once
// through the normal accept path (one undoable change, actor 'ai'); otherwise it waits as a checklist.
import type { ModelMessage } from 'ai';
import type { AppliedChange, ChatMessage, ChatThread, CheckinRun, Proposal } from '../../shared/types.ts';
import { getSettings } from '../config.ts';
import type { Storage } from '../storage/types.ts';
import { talkBriefing } from './briefing.ts';
import { eventStream, finishTurn, streamTurn, THREADS, userMessage } from './chat.ts';
import type { Emit } from './chat.ts';
import { conflict, invalid, notFound } from './errors.ts';
import { addMemory, memoryForPrompt } from './memory.ts';
import { talkSystem, TALK_CONTINUE_NOTE, TALK_OPENING_INSTRUCTION } from './prompts.ts';
import { acceptProposal, buildItems, newProposal, saveProposal } from './proposals.ts';
import { resolveModel } from './providers.ts';
import { newProposalId, newThreadId, oneLine, today } from './text.ts';
import { buildTools } from './tools/index.ts';
import type { ToolContext } from './tools/index.ts';

const HISTORY_MESSAGES = 20;
const MAX_MESSAGE = 8000;
const RUNS = 'runs';

/** The person's own words since the last proposal in this thread. */
export function wordsSinceLastProposal(messages: ChatMessage[]): string {
  let start = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'assistant' && messages[i].proposalIds.length) { start = i + 1; break; }
  }
  return messages.slice(start).filter((m) => m.role === 'user').map((m) => m.text).join('\n\n');
}

function plural(n: number, one: string, many = one + 's') {
  return `${n} ${n === 1 ? one : many}`;
}

function appliedSummary(p: Proposal): string {
  const count = (op: string) => p.items.filter((i) => i.op.op === op).length;
  const added = [
    count('createNode') ? plural(count('createNode'), 'node') : '',
    count('createLink') ? plural(count('createLink'), 'link') : '',
    count('addEntry') ? plural(count('addEntry'), 'log entry', 'log entries') : '',
  ].filter(Boolean);
  const edited = count('updateNode');
  const parts = [added.length ? `Added ${added.join(', ')}` : '', edited ? `${added.length ? 'changed' : 'Changed'} ${plural(edited, 'node')}` : ''].filter(Boolean);
  return parts.join(' and ') || 'Saved';
}

function modelMessages(history: ChatMessage[], next: string | null, truncated: boolean): ModelMessage[] {
  const out: ModelMessage[] = history.map((m) => ({ role: m.role, content: m.text }) as ModelMessage);
  if (next !== null) out.push({ role: 'user', content: next });
  // Every provider wants the first message to come from the person, and an opening has no such message.
  if (!out.length || out[0].role === 'assistant') out.unshift({ role: 'user', content: truncated ? TALK_CONTINUE_NOTE : TALK_OPENING_INSTRUCTION });
  return out;
}

export interface TalkBody { message?: unknown; threadId?: unknown; runId?: unknown; opening?: unknown }

/**
 * Starts one turn of a talk. Throws (so the route returns a normal error body) when no provider is set up,
 * the input is bad, or the thread or run does not exist. After that the stream always ends.
 */
export async function startTalk(storage: Storage, body: TalkBody): Promise<ReadableStream<Uint8Array>> {
  let message: string | null = null;
  if (body.message !== undefined && body.message !== null) {
    if (typeof body.message !== 'string') throw invalid('The message must be text.');
    message = body.message.trim() || null;
    if (message && message.length > MAX_MESSAGE) throw invalid('That message is too long. Keep it under 8,000 characters.');
  }
  let opening: string | null = null;
  if (body.opening !== undefined && body.opening !== null) {
    if (typeof body.opening !== 'string') throw invalid('The opening question must be text.');
    opening = body.opening.trim() || null;
    if (opening && opening.length > MAX_MESSAGE) throw invalid('That opening question is too long.');
  }
  const threadId = typeof body.threadId === 'string' && body.threadId ? body.threadId : null;
  const runId = typeof body.runId === 'string' && body.runId ? body.runId : null;
  if (opening && (message || threadId || runId)) throw invalid('Cannot combine an opening question with a message, threadId or runId.');
  const resolved = resolveModel('ask');

  let thread: ChatThread | null = null;
  let run: CheckinRun | null = null;
  if (threadId) {
    thread = await storage.getDoc<ChatThread>(THREADS, threadId);
    if (!thread) throw notFound('No such conversation.');
    if (message === null && thread.messages.length) throw invalid('Type a message first.');
    if (thread.runId) run = await storage.getDoc<CheckinRun>(RUNS, thread.runId);
  } else if (runId) {
    run = await storage.getDoc<CheckinRun>(RUNS, runId);
    if (!run) throw notFound('No such check-in. It may have been dismissed or removed.');
    if (run.kind !== 'talk') throw invalid('That check-in is a digest, not a conversation.');
    if (run.status === 'started') throw conflict('That check-in is already open. Open its conversation instead of starting it again.');
  }

  const now = new Date().toISOString();
  const history = thread ? thread.messages.slice(-HISTORY_MESSAGES) : [];
  const truncated = thread ? thread.messages.length > HISTORY_MESSAGES : false;
  if (!thread) {
    const title = run ? `${run.name}, ${today()}` : opening ? oneLine(opening, 60) : message ? oneLine(message, 60) : `Talk, ${today()}`;
    thread = { id: newThreadId(), title, mode: 'talk', runId: run?.id ?? null, messages: [], createdAt: now, updatedAt: now };
    if (run) await storage.putDoc(RUNS, run.id, { ...run, status: 'started', threadId: thread.id } satisfies CheckinRun);
  }
  const user = message ? userMessage(message, now) : null;
  if (user) thread.messages.push(user);
  thread.updatedAt = now;
  await storage.putDoc(THREADS, thread.id, thread);
  const t = thread;
  const focus = run?.focus ?? '';

  if (opening) {
    return eventStream(resolved, async (emit) => {
      emit({ type: 'thread', threadId: t.id, userMessage: null });
      await finishTurn(storage, t, emit, opening, { visited: [], proposalIds: [] });
    });
  }

  return eventStream(resolved, async (emit, signal) => {
    emit({ type: 'thread', threadId: t.id, userMessage: user });
    const { talk } = getSettings().schedule;
    const date = today();
    const [meta, briefing] = await Promise.all([storage.meta(), talkBriefing(storage, date).catch(() => '(The briefing could not be built; use your tools.)')]);
    const proposalIds: string[] = [];
    const applied: AppliedChange[] = [];
    const turn = { taken: false };
    const ctx: ToolContext = { storage, today: date, limits: resolved.limits, visited: [] };
    ctx.onTool = (e) => emit({ type: 'tool', name: e.name, summary: e.summary, nodeIds: e.nodeIds });
    ctx.propose = (input) => proposeFromTalk({ storage, thread: t, input, profile: resolved.profile.name, autoApply: talk.autoApply, emit, proposalIds, applied, turn });
    ctx.remember = async (text) => {
      try {
        const note = addMemory(text);
        return { saved: true, text: note.text, note: 'Saved to memory. It will be in mind in every future talk.' };
      } catch (e) {
        return { saved: false, note: (e as Error).message };
      }
    };
    const tools = await buildTools('talk', ctx, (n) => n !== 'ask_user');
    const text = await streamTurn({
      resolved, system: talkSystem({ today: date, meta, focus, about: talk.about, memory: memoryForPrompt(), briefing, autoApply: talk.autoApply }),
      messages: modelMessages(history, message, truncated), tools, signal, emit,
      emptyText: 'I ran out of steps before I could reply. Tell me again, a little more simply?',
    });
    await finishTurn(storage, t, emit, text, { visited: [...ctx.visited], proposalIds, applied });
  });
}

interface ProposeArgs {
  storage: Storage;
  thread: ChatThread;
  input: Parameters<NonNullable<ToolContext['propose']>>[0];
  profile: string;
  autoApply: boolean;
  emit: Emit;
  proposalIds: string[];
  applied: AppliedChange[];
  /** Set the moment a call is accepted, so two calls made at once cannot both go through. */
  turn: { taken: boolean };
}

async function proposeFromTalk(a: ProposeArgs): Promise<unknown> {
  const { storage, thread, emit } = a;
  if (a.turn.taken) {
    return { recorded: false, note: 'You already saved changes in this reply. Do not call propose_changes again; carry on talking.' };
  }
  const words = wordsSinceLastProposal(thread.messages);
  if (!words.trim()) {
    return { recorded: false, note: 'The person has not said anything yet that could be saved. Ask your question first.' };
  }
  a.turn.taken = true;
  const { source } = await storage.addSource({ title: `Talk: ${thread.title}`, text: words, kind: 'talk' });
  const built = await buildItems(storage, [a.input], { sourceId: source.id, sourceText: source.text });
  if (!built.items.length) {
    return { recorded: false, note: 'Nothing to save: everything in it is already in the graph, or could not be resolved. Do not call propose_changes again this reply.' };
  }
  const p: Proposal = newProposal({
    id: newProposalId(), kind: 'talk', sourceId: source.id, sourceTitle: `Talk: ${thread.title}`,
    profile: a.profile, status: 'ready', items: built.items,
  });
  await saveProposal(storage, p);
  a.proposalIds.push(p.id);

  if (a.autoApply) {
    try {
      const { result } = await acceptProposal(storage, p.id, p.items.map((i) => i.id));
      const change: AppliedChange = { changeId: result.change.id, proposalId: p.id, summary: appliedSummary(p) };
      a.applied.push(change);
      emit({ type: 'applied', applied: change });
      return { recorded: true, written: true, items: built.items.length, note: 'It is written to the graph now, and the person can undo it. Say in a few words what you saved, then carry on.' };
    } catch (e) {
      console.error('Talk auto-apply failed:', (e as Error).message);
      // Fall through: the proposal stays 'ready' as a checklist.
    }
  }
  emit({ type: 'proposal', proposalId: p.id });
  return { recorded: true, items: built.items.length, note: 'The person will see this as a checklist to accept or ignore. Nothing is written yet. Say in a few words that you suggested it, then carry on.' };
}
