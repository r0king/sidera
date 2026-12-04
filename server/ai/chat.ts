// The machinery ask and talk share: an event stream the page reads, one streamed model turn, and the
// save of a finished assistant message. What each conversation says to the model, and which tools it
// has, stays with the caller.
import { isStepCount, streamText } from 'ai';
import type { ModelMessage, ToolSet } from 'ai';
import type { AppliedChange, AskEvent, ChatMessage, ChatThread, NodeRef } from '../../shared/types.ts';
import type { Storage } from '../storage/types.ts';
import { explainError } from './errors.ts';
import type { ResolvedModel } from './providers.ts';
import { newMessageId } from './text.ts';

export const THREADS = 'threads';
const CITE = /\[\[\s*(n_[A-Za-z0-9]+)\s*\]\]/g;

export type Emit = (ev: AskEvent) => void;

export const SSE_HEADERS = {
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-cache, no-transform',
  connection: 'keep-alive',
  'x-accel-buffering': 'no',
};

/**
 * A stream of `data: <AskEvent>\n\n` frames. `body` does the turn; whatever it throws becomes one error
 * event, and the stream always ends. Cancelling the stream (the page went away) aborts `signal`.
 */
export function eventStream(
  resolved: ResolvedModel,
  body: (emit: Emit, signal: AbortSignal) => Promise<void>,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const abort = new AbortController();
  let closed = false;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const emit: Emit = (ev) => {
        if (closed) return;
        try { controller.enqueue(encoder.encode(`data: ${JSON.stringify(ev)}\n\n`)); } catch { closed = true; }
      };
      const finish = () => {
        if (closed) return;
        closed = true;
        try { controller.close(); } catch { /* already closed */ }
      };
      body(emit, abort.signal)
        .catch((e) => emit({ type: 'error', message: explainError(e, { model: resolved.profile.model, baseURL: resolved.profile.baseURL, provider: resolved.profile.provider }) }))
        .finally(finish);
    },
    cancel() {
      closed = true;
      abort.abort();
    },
  });
}

export interface CitationResult { text: string; citations: NodeRef[] }

/** Resolves every [[n_...]] in the text. Citations of nodes that do not exist are removed from the text. */
export async function resolveCitations(storage: Storage, text: string): Promise<CitationResult> {
  const ids = [...new Set([...text.matchAll(CITE)].map((m) => m[1]))];
  if (!ids.length) return { text, citations: [] };
  const found = await storage.getNodes(ids);
  const byId = new Map(found.map((n) => [n.id, n]));
  const clean = text
    .replace(CITE, (whole, id: string) => (byId.has(id) ? `[[${id}]]` : ''))
    .replace(/[ \t]+([.,;:!?])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ');
  const citations = ids.filter((id) => byId.has(id)).map((id) => {
    const n = byId.get(id)!;
    return { id: n.id, title: n.title, kind: n.kind, status: n.status } satisfies NodeRef;
  });
  return { text: clean, citations };
}

export interface TurnInput {
  resolved: ResolvedModel;
  system: string;
  messages: ModelMessage[];
  tools: ToolSet;
  signal: AbortSignal;
  emit: Emit;
  /** Said when the model used all its steps without writing anything. */
  emptyText: string;
}

/** Streams one model turn (with its tool loop), emitting text deltas. Returns the whole text; throws on a stream error. */
export async function streamTurn(i: TurnInput): Promise<string> {
  const result = streamText({
    model: i.resolved.model,
    providerOptions: i.resolved.providerOptions as never,
    system: i.system,
    messages: i.messages,
    tools: i.tools,
    stopWhen: isStepCount(i.resolved.limits.maxSteps),
    maxOutputTokens: i.resolved.limits.maxOutputTokens,
    abortSignal: i.signal,
    onError: () => { /* surfaced through fullStream below */ },
  });
  let text = '';
  let needSeparator = false;
  let streamError: unknown = null;
  for await (const part of result.fullStream) {
    if (part.type === 'start-step') {
      needSeparator = text.length > 0;
    } else if (part.type === 'text-delta') {
      let delta = part.text;
      if (!delta) continue;
      if (needSeparator) { delta = '\n\n' + delta; needSeparator = false; }
      text += delta;
      i.emit({ type: 'text', delta });
    } else if (part.type === 'error') {
      streamError = part.error;
    }
  }
  if (streamError) throw streamError;
  if (!text.trim()) {
    text = i.emptyText;
    i.emit({ type: 'text', delta: text });
  }
  return text;
}

/** Builds the assistant message from the model's text, saves it on the thread, and emits `done`. */
export async function finishTurn(
  storage: Storage,
  thread: ChatThread,
  emit: Emit,
  text: string,
  extra: { visited: string[]; proposalIds: string[]; applied?: AppliedChange[] },
): Promise<void> {
  const cites = await resolveCitations(storage, text);
  const message: ChatMessage = {
    id: newMessageId(), role: 'assistant', text: cites.text, citations: cites.citations,
    visited: extra.visited, proposalIds: extra.proposalIds, ...(extra.applied?.length ? { applied: extra.applied } : {}),
    createdAt: new Date().toISOString(),
  };
  thread.messages.push(message);
  thread.updatedAt = message.createdAt;
  await storage.putDoc(THREADS, thread.id, thread);
  emit({ type: 'done', message });
}

export function userMessage(text: string, now: string): ChatMessage {
  return { id: newMessageId(), role: 'user', text, citations: [], visited: [], proposalIds: [], createdAt: now };
}
