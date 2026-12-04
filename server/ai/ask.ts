// Ask: a question in, an answer built by walking the graph, streamed as AskEvents.
// The model only sees tool results. If it wants a change it calls propose_changes, which creates a
// Proposal of kind 'ask' for review. It never writes.
import type { ModelMessage } from 'ai';
import type { ChatMode, ChatThread, Proposal } from '../../shared/types.ts';
import type { Storage } from '../storage/types.ts';
import { eventStream, finishTurn, resolveCitations, streamTurn, THREADS, userMessage } from './chat.ts';
import { invalid, notFound } from './errors.ts';
import { askSystem } from './prompts.ts';
import { buildItems, newProposal, saveProposal } from './proposals.ts';
import { resolveModel } from './providers.ts';
import { newProposalId, newThreadId, oneLine, today } from './text.ts';
import { buildTools } from './tools/index.ts';
import type { ToolContext } from './tools/index.ts';

const HISTORY_MESSAGES = 10;

export { resolveCitations };
export type { CitationResult } from './chat.ts';

/** Newest first. A thread saved before talk existed has no mode and counts as 'ask'. */
export async function listThreads(storage: Storage, mode?: ChatMode): Promise<Omit<ChatThread, 'messages'>[]> {
  const all = await storage.listDocs<ChatThread>(THREADS, { limit: 500 });
  return all.filter((t) => !mode || (t.mode ?? 'ask') === mode).map(({ messages: _m, ...rest }) => rest);
}

export async function getThread(storage: Storage, id: string): Promise<ChatThread> {
  const t = await storage.getDoc<ChatThread>(THREADS, id);
  if (!t) throw notFound('No such conversation.');
  return t;
}

export async function deleteThread(storage: Storage, id: string): Promise<void> {
  await storage.deleteDoc(THREADS, id);
}

/**
 * Starts an answer. Throws (so the route can return a normal error body) when no provider is set up
 * or the thread does not exist. After that, the stream always ends, and failures arrive as an error event.
 */
export async function startAsk(storage: Storage, body: { question?: unknown; threadId?: unknown }): Promise<ReadableStream<Uint8Array>> {
  const question = typeof body.question === 'string' ? body.question.trim() : '';
  if (!question) throw invalid('Type a question first.');
  if (question.length > 8000) throw invalid('That question is too long. Keep it under 8,000 characters.');
  const resolved = resolveModel('ask');

  let thread: ChatThread | null = null;
  if (typeof body.threadId === 'string' && body.threadId) {
    thread = await storage.getDoc<ChatThread>(THREADS, body.threadId);
    if (!thread) throw notFound('No such conversation.');
  }
  const now = new Date().toISOString();
  const history = thread ? thread.messages.slice(-HISTORY_MESSAGES) : [];
  if (!thread) thread = { id: newThreadId(), title: oneLine(question, 60), mode: 'ask', messages: [], createdAt: now, updatedAt: now };
  const user = userMessage(question, now);
  thread.messages.push(user);
  thread.updatedAt = now;
  await storage.putDoc(THREADS, thread.id, thread);
  const t = thread;

  return eventStream(resolved, async (emit, signal) => {
    emit({ type: 'thread', threadId: t.id, userMessage: user });
    const proposalIds: string[] = [];
    const meta = await storage.meta();
    const ctx: ToolContext = { storage, today: today(), limits: resolved.limits, visited: [] };
    ctx.onTool = (e) => emit({ type: 'tool', name: e.name, summary: e.summary, nodeIds: e.nodeIds });
    ctx.propose = async (input) => {
      if (proposalIds.length) {
        return { recorded: false, note: 'You already suggested changes in this answer. Do not call propose_changes again; finish your answer.' };
      }
      const built = await buildItems(storage, [input], { sourceId: null, sourceText: null });
      if (!built.items.length) {
        return { recorded: false, note: 'Nothing to propose: everything in it is already in the graph, or could not be resolved. Do not call propose_changes again.' };
      }
      const p: Proposal = newProposal({
        id: newProposalId(), kind: 'ask', sourceId: null, sourceTitle: `Suggested in chat: ${t.title}`,
        profile: resolved.profile.name, status: 'ready', items: built.items,
      });
      await saveProposal(storage, p);
      proposalIds.push(p.id);
      emit({ type: 'proposal', proposalId: p.id });
      return { recorded: true, items: built.items.length, note: 'The person will see this as a checklist to accept or ignore. Nothing is written yet. Mention that you suggested it.' };
    };
    const tools = await buildTools('ask', ctx, (n) => n !== 'ask_user');
    const messages: ModelMessage[] = [
      ...history.map((m) => ({ role: m.role, content: m.text }) as ModelMessage),
      { role: 'user', content: question },
    ];
    const text = await streamTurn({
      resolved, system: askSystem(ctx.today, meta), messages, tools, signal, emit,
      emptyText: 'I ran out of steps before I could write an answer. Try a narrower question.',
    });
    await finishTurn(storage, t, emit, text, { visited: [...ctx.visited], proposalIds });
  });
}
