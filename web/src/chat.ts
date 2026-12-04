// The conversation with the graph. Two independent conversations live here: `askChat` (the Ask view in Full mode)
// and `talkChat` (the Talk tab in Simple mode, where the person can also switch to Ask). Both read the same events.
import { useSyncExternalStore } from 'react';
import type { AppliedChange, AskEvent, ChatMessage, ChatMode } from '../../shared/types.ts';
import { api, errorMessage, isCode, ApiFailure } from './api.ts';
import { clearPath } from './actions.ts';

export interface Step {
  name: string;
  summary: string;
}
export interface Live {
  text: string;
  steps: Step[];
  proposalIds: string[];
  applied: AppliedChange[];
}
export interface ChatState {
  threadId: string | undefined;
  /** The mode of the thread on screen: what a new message in it is sent as. */
  mode: ChatMode;
  messages: ChatMessage[];
  stepsByMsg: Record<string, Step[]>;
  live: Live | null;
  err: string | null;
  noProvider: boolean;
  /** Changes the person undid from this conversation. */
  undone: Record<string, true>;
}

type Call = (onEvent: (e: AskEvent) => void, signal: AbortSignal) => Promise<void>;

function union<T>(a: T[], b: T[], key: (x: T) => string): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const x of [...a, ...b]) {
    const k = key(x);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(x);
  }
  return out;
}

function createChat(defaultMode: ChatMode) {
  let state: ChatState = { threadId: undefined, mode: defaultMode, messages: [], stepsByMsg: {}, live: null, err: null, noProvider: false, undone: {} };
  const listeners = new Set<() => void>();
  let abort: AbortController | null = null;
  /** Called when a thread was saved, so a thread list can refresh. */
  const hooks = { onThreadsChanged: () => {} };

  const set = (patch: Partial<ChatState>) => {
    state = { ...state, ...patch };
    listeners.forEach((l) => l());
  };

  /** Runs one turn. `userText` is shown at once as the person's bubble; null when the AI opens the conversation. */
  async function run(userText: string | null, call: Call): Promise<void> {
    if (state.live) return;
    const tmp: ChatMessage | null = userText
      ? { id: 'tmp-' + Date.now(), role: 'user', text: userText, citations: [], visited: [], proposalIds: [], createdAt: new Date().toISOString() }
      : null;
    const live: Live = { text: '', steps: [], proposalIds: [], applied: [] };
    set({ err: null, noProvider: false, messages: tmp ? [...state.messages, tmp] : state.messages, live: { ...live } });
    const ctl = new AbortController();
    abort = ctl;
    let finished = false;
    const onEvent = (e: AskEvent) => {
      if (ctl.signal.aborted) return;
      if (e.type === 'thread') {
        set({ threadId: e.threadId, messages: tmp ? state.messages.map((x) => (x.id === tmp.id ? (e.userMessage ?? x) : x)) : state.messages });
      } else if (e.type === 'text') {
        live.text += e.delta;
        set({ live: { ...live } });
      } else if (e.type === 'tool') {
        live.steps = [...live.steps, { name: e.name, summary: e.summary }];
        set({ live: { ...live } });
      } else if (e.type === 'proposal') {
        live.proposalIds = [...live.proposalIds, e.proposalId];
        set({ live: { ...live } });
      } else if (e.type === 'applied') {
        live.applied = [...live.applied, e.applied];
        set({ live: { ...live } });
      } else if (e.type === 'done') {
        finished = true;
        const m: ChatMessage = {
          ...e.message,
          proposalIds: union(e.message.proposalIds ?? [], live.proposalIds, (x) => x),
          applied: union(e.message.applied ?? [], live.applied, (x) => x.changeId),
        };
        set({ messages: [...state.messages, m], stepsByMsg: { ...state.stepsByMsg, [m.id]: live.steps }, live: null });
        hooks.onThreadsChanged();
      } else if (e.type === 'error') {
        finished = true;
        set({ err: e.message, live: null });
      }
    };
    try {
      await call(onEvent, ctl.signal);
      if (ctl.signal.aborted) return;
      if (!finished) {
        if (live.text) {
          const partial: ChatMessage = {
            id: 'partial-' + Date.now(), role: 'assistant', text: live.text, citations: [], visited: [],
            proposalIds: live.proposalIds, applied: live.applied, createdAt: new Date().toISOString(),
          };
          set({ messages: [...state.messages, partial], err: 'The answer stopped early. What arrived is shown above.', live: null });
        } else set({ err: 'The server ended the answer without saying anything.', live: null });
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return;
      if (isCode(e, 'no_provider')) set({ noProvider: true, live: null });
      else set({ err: errorMessage(e), live: null });
      throw e;
    }
  }

  const swallow = (p: Promise<void>) => p.catch(() => undefined);

  return {
    hooks,
    use(): ChatState {
      return useSyncExternalStore(
        (l) => {
          listeners.add(l);
          return () => listeners.delete(l);
        },
        () => state,
      );
    },
    get: () => state,
    setMode(mode: ChatMode) {
      if (!state.live) set({ mode });
    },
    /** Sends a question to /api/ask. */
    sendAsk(text: string): Promise<void> {
      const q = text.trim();
      if (!q || state.live) return Promise.resolve();
      return swallow(run(q, (onEvent, signal) => api.ask(q, state.threadId, onEvent, signal)));
    },
    /** Sends the person's next message to /api/talk. */
    sendTalk(text: string): Promise<void> {
      const q = text.trim();
      if (!q || state.live) return Promise.resolve();
      return swallow(run(q, (onEvent, signal) => api.talk({ message: q, threadId: state.threadId }, onEvent, signal)));
    },
    /** Opens a new talk immediately with a cached opening question, ready for the person's reply. */
    async openWithQuestion(opening: string): Promise<void> {
      const q = opening.trim();
      if (!q || state.live) return;
      abort?.abort();
      set({ threadId: undefined, messages: [], stepsByMsg: {}, live: null, err: null, noProvider: false, mode: 'talk' });
      await swallow(run(null, (onEvent, signal) => api.talk({ opening: q }, onEvent, signal)));
    },
    /** The AI opens a new talk: for a due check-in with `runId`, otherwise a general "what's new". */
    async openingTalk(runId?: string): Promise<'ok' | 'digest'> {
      if (state.live) return 'ok';
      abort?.abort();
      set({ threadId: undefined, messages: [], stepsByMsg: {}, live: null, err: null, mode: 'talk' });
      try {
        await run(null, (onEvent, signal) => api.talk({ runId }, onEvent, signal));
      } catch (e) {
        // Someone started this run already (another device, or this link opened twice): show that talk.
        if (runId && e instanceof ApiFailure && e.status === 409) {
          set({ err: null, noProvider: false });
          const runs = await api.runs('started').catch(() => []);
          const mine = runs.find((r) => r.id === runId);
          if (mine?.threadId) await this.open(mine.threadId);
          else set({ err: 'That check-in was already started, but its conversation could not be found.' });
        }
        // A digest run is never a talk: it opens the Digest view.
        if (runId && e instanceof ApiFailure && e.status === 400) {
          set({ err: null });
          return 'digest';
        }
      }
      return 'ok';
    },
    reset(mode: ChatMode = defaultMode) {
      abort?.abort();
      set({ threadId: undefined, messages: [], stepsByMsg: {}, live: null, err: null, noProvider: false, mode });
      clearPath();
    },
    async open(id: string): Promise<void> {
      set({ err: null });
      try {
        const [t, changes] = await Promise.all([api.thread(id), api.changes(100, 0).catch(() => [])]);
        abort?.abort();
        const undone: Record<string, true> = { ...state.undone };
        for (const c of changes) if (c.undone) undone[c.id] = true;
        set({ threadId: t.id, mode: t.mode ?? 'ask', messages: t.messages, stepsByMsg: {}, live: null, undone });
      } catch (e) {
        set({ err: `Could not open that conversation. ${errorMessage(e)}` });
        throw e;
      }
    },
    markUndone(changeId: string) {
      set({ undone: { ...state.undone, [changeId]: true } });
    },
    forgetThread(id: string) {
      if (id === state.threadId) this.reset();
    },
  };
}

export const askChat = createChat('ask');
export const talkChat = createChat('talk');

// The names the Ask view used before talk existed.
export const chatHooks = askChat.hooks;
export const useChat = askChat.use;
export const getChat = askChat.get;
export const sendQuestion = askChat.sendAsk;
export function newChat() {
  askChat.reset();
}
export async function openThread(id: string): Promise<void> {
  await askChat.open(id);
}
export function deleteThreadLocal(id: string) {
  askChat.forgetThread(id);
}
