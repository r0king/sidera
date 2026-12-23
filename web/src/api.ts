// The only place the page talks to the server. Typed from the contract in shared/api.ts.
import type { AiApi, AuthApi, GraphApi, PrivacyApi, ScheduleApi } from '../../shared/api.ts';
import type { AiProfile, AiSettings, ApiError, AskEvent, ChatMode, ChatThread, CheckinRun, EmbedSettings, MemoryNote, Op, ScheduleSettings, StarterQuestions } from '../../shared/types.ts';

type Routes = GraphApi & AiApi & ScheduleApi & PrivacyApi & AuthApi;
type Res<K extends keyof Routes> = Routes[K] extends { response: infer R } ? R : never;
type Body<K extends keyof Routes> = Routes[K] extends { body: infer B } ? B : never;
type Query<K extends keyof Routes> = Routes[K] extends { query: infer Q } ? Q : never;

/** What every failed call throws. `code` is the server's ApiError code, or 'network' / 'internal'. */
export class ApiFailure extends Error {
  code: string;
  status: number;
  constructor(message: string, code: string, status: number) {
    super(message);
    this.name = 'ApiFailure';
    this.code = code;
    this.status = status;
  }
}

export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}

export function isCode(e: unknown, code: string): boolean {
  return e instanceof ApiFailure && e.code === code;
}

function qs(query?: unknown): string {
  if (!query) return '';
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(query as object)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}

/** Told when the server says sign-in is needed (a session ended, or the password was changed on another device). */
const lockListeners = new Set<() => void>();
export function onLocked(l: () => void): () => void {
  lockListeners.add(l);
  return () => lockListeners.delete(l);
}

async function toFailure(res: Response): Promise<ApiFailure> {
  if (res.status === 401 && !new RegExp("/api/auth/(login|password)").test(res.url)) lockListeners.forEach((l) => l());
  let body: Partial<ApiError> | null = null;
  try {
    body = (await res.json()) as Partial<ApiError>;
  } catch {
    /* not JSON */
  }
  const fallback = res.status === 404 ? 'Not found.' : `The server answered ${res.status}.`;
  return new ApiFailure(body?.error || fallback, body?.code || 'internal', res.status);
}

const NETWORK = 'Cannot reach the Sidera server. Is it running?';

/** Tells the page whether the last request reached the server, so it can show a "Can't reach Sidera" banner. */
let reachable = true;
const reachListeners = new Set<(ok: boolean) => void>();
function setReachable(ok: boolean) {
  if (ok === reachable) return;
  reachable = ok;
  reachListeners.forEach((l) => l(ok));
}
export function onReachability(l: (ok: boolean) => void): () => void {
  reachListeners.add(l);
  return () => reachListeners.delete(l);
}
export function isReachable(): boolean {
  return reachable;
}
export function markOffline() {
  setReachable(false);
}

async function request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    setReachable(false);
    throw new ApiFailure(NETWORK, 'network', 0);
  }
  setReachable(true);
  if (!res.ok) throw await toFailure(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/** Uploads one file as a form. Used for documents the browser cannot read as text itself. */
async function upload<T>(path: string, file: File): Promise<T> {
  const form = new FormData();
  form.append('file', file, file.name);
  let res: Response;
  try {
    res = await fetch(path, { method: 'POST', body: form });
  } catch {
    setReachable(false);
    throw new ApiFailure(NETWORK, 'network', 0);
  }
  setReachable(true);
  if (!res.ok) throw await toFailure(res);
  return (await res.json()) as T;
}

/** Fetches a file the server offers as a download, with the name it gave it. */
async function fetchFile(path: string): Promise<{ blob: Blob; filename: string }> {
  let res: Response;
  try {
    res = await fetch(path);
  } catch {
    setReachable(false);
    throw new ApiFailure(NETWORK, 'network', 0);
  }
  setReachable(true);
  if (!res.ok) throw await toFailure(res);
  const filename = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'sidera-export';
  return { blob: await res.blob(), filename };
}

const enc = encodeURIComponent;
const get = <K extends keyof Routes>(path: string, query?: Query<K>, signal?: AbortSignal) =>
  request<Res<K>>('GET', path + qs(query), undefined, signal);

export const api = {
  overview: (limit?: number) => get<'GET /api/overview'>('/api/overview', { limit }),
  meta: () => get<'GET /api/meta'>('/api/meta'),
  nodes: (query: Query<'GET /api/nodes'> = {}) => get<'GET /api/nodes'>('/api/nodes', query),
  node: (id: string) => get<'GET /api/nodes/:id'>(`/api/nodes/${enc(id)}`),
  neighbours: (id: string, depth = 1, limit?: number) =>
    get<'GET /api/nodes/:id/neighbours'>(`/api/nodes/${enc(id)}/neighbours`, { depth, limit }),
  series: (id: string) => get<'GET /api/nodes/:id/series'>(`/api/nodes/${enc(id)}/series`),
  path: (from: string, to: string) => get<'GET /api/path'>('/api/path', { from, to }),
  search: (q: string, limit = 12, signal?: AbortSignal) => get<'GET /api/search'>('/api/search', { q, limit }, signal),
  timeline: (query: Query<'GET /api/timeline'> = {}) => get<'GET /api/timeline'>('/api/timeline', query),
  onThisDay: (date?: string) => get<'GET /api/on-this-day'>('/api/on-this-day', { date }),
  due: (query: Query<'GET /api/due'> = {}) => get<'GET /api/due'>('/api/due', query),
  stale: () => get<'GET /api/stale'>('/api/stale'),
  snooze: (id: string, days?: number) =>
    request<Res<'POST /api/stale/:id/snooze'>>('POST', `/api/stale/${enc(id)}/snooze`, { days } satisfies Body<'POST /api/stale/:id/snooze'>),
  duplicates: (meaning = false) => get<'GET /api/duplicates'>('/api/duplicates', meaning ? { meaning: '1' } : {}),
  notSameGroup: (ids: string[]) =>
    request<Res<'POST /api/duplicates/not-same-group'>>('POST', '/api/duplicates/not-same-group', { ids } satisfies Body<'POST /api/duplicates/not-same-group'>),
  undoNotSameGroup: (ids: string[]) =>
    request<Res<'POST /api/duplicates/not-same-group/undo'>>('POST', '/api/duplicates/not-same-group/undo', { ids } satisfies Body<'POST /api/duplicates/not-same-group/undo'>),
  notSame: (a: string, b: string) => request<Res<'POST /api/duplicates/:a/:b/not-same'>>('POST', `/api/duplicates/${enc(a)}/${enc(b)}/not-same`),
  undoNotSame: (a: string, b: string) => request<Res<'DELETE /api/duplicates/:a/:b/not-same'>>('DELETE', `/api/duplicates/${enc(a)}/${enc(b)}/not-same`),
  unsnooze: (id: string) => request<Res<'DELETE /api/stale/:id/snooze'>>('DELETE', `/api/stale/${enc(id)}/snooze`),
  applyChange: (summary: string, ops: Op[]) =>
    request<Res<'POST /api/changes'>>('POST', '/api/changes', { summary, ops } satisfies Body<'POST /api/changes'>),
  changes: (limitOrQuery: number | Query<'GET /api/changes'> = 100, offset = 0) =>
    get<'GET /api/changes'>('/api/changes', typeof limitOrQuery === 'number' ? { limit: limitOrQuery, offset } : limitOrQuery),
  undoChange: (id: string) => request<Res<'POST /api/changes/:id/undo'>>('POST', `/api/changes/${enc(id)}/undo`),
  undoLast: () => request<Res<'POST /api/undo'>>('POST', '/api/undo'),
  sources: () => get<'GET /api/sources'>('/api/sources'),
  source: (id: string) => get<'GET /api/sources/:id'>(`/api/sources/${enc(id)}`),
  digest: (from?: string, to?: string) => get<'GET /api/digest'>('/api/digest', { from, to }),
  backup: () => request<Res<'POST /api/backup'>>('POST', '/api/backup'),
  exportFormats: () => get<'GET /api/export/formats'>('/api/export/formats'),
  exportFile: (query: Query<'GET /api/export'>) => fetchFile('/api/export' + qs(query)),

  authStatus: () => get<'GET /api/auth/status'>('/api/auth/status'),
  login: (password: string) => request<Res<'POST /api/auth/login'>>('POST', '/api/auth/login', { password }),
  logout: () => request<Res<'POST /api/auth/logout'>>('POST', '/api/auth/logout'),
  setPassword: (next: string, current?: string) => request<Res<'PUT /api/auth/password'>>('PUT', '/api/auth/password', { next, current }),
  removePassword: (current: string) => request<Res<'DELETE /api/auth/password'>>('DELETE', '/api/auth/password', { current }),
  signOutEverywhere: () => request<Res<'POST /api/auth/signout-all'>>('POST', '/api/auth/signout-all'),
  tokens: () => get<'GET /api/auth/tokens'>('/api/auth/tokens'),
  createToken: (name: string, scope: 'read' | 'write') => request<Res<'POST /api/auth/tokens'>>('POST', '/api/auth/tokens', { name, scope }),
  revokeToken: (id: string) => request<Res<'DELETE /api/auth/tokens/:id'>>('DELETE', `/api/auth/tokens/${enc(id)}`),

  aiSettings: () => get<'GET /api/ai/settings'>('/api/ai/settings'),
  privacy: () => get<'GET /api/privacy'>('/api/privacy'),
  setPrivacy: (aiSeesAll: boolean) => request<Res<'PUT /api/privacy'>>('PUT', '/api/privacy', { aiSeesAll } satisfies Body<'PUT /api/privacy'>),
  saveAiSettings: (s: AiSettings) => request<Res<'PUT /api/ai/settings'>>('PUT', '/api/ai/settings', s),
  saveKey: (keyEnv: string, value: string) => request<Res<'PUT /api/ai/keys'>>('PUT', '/api/ai/keys', { keyEnv, value }),
  testProfile: (name: string) => request<Res<'POST /api/ai/profiles/:name/test'>>('POST', `/api/ai/profiles/${enc(name)}/test`),
  presets: (): Promise<AiProfile[]> => get<'GET /api/ai/presets'>('/api/ai/presets'),
  embedSettings: () => get<'GET /api/embed/settings'>('/api/embed/settings'),
  saveEmbedSettings: (s: EmbedSettings) => request<Res<'PUT /api/embed/settings'>>('PUT', '/api/embed/settings', s),
  testEmbedder: (s?: Partial<EmbedSettings>) => request<Res<'POST /api/embed/test'>>('POST', '/api/embed/test', s ?? {}),
  /** Turns a document, table, JSON or email file into text. Nothing is stored. */
  extract: (file: File) => upload<Res<'POST /api/extract'>>('/api/extract', file),
  /** Fetches a public web page and gives back its text. Nothing is stored. */
  extractPage: (url: string) => request<Res<'POST /api/extract/page'>>('POST', '/api/extract/page', { url } satisfies Body<'POST /api/extract/page'>),
  ingest: (body: Body<'POST /api/ingest'>) => request<Res<'POST /api/ingest'>>('POST', '/api/ingest', body),
  capture: (text: string) => request<Res<'POST /api/capture'>>('POST', '/api/capture', { text }),
  organise: (nodeId: string) => request<Res<'POST /api/nodes/:id/organise'>>('POST', `/api/nodes/${encodeURIComponent(nodeId)}/organise`),
  proposals: (limit = 50) => get<'GET /api/proposals'>('/api/proposals', { limit }),
  proposal: (id: string) => get<'GET /api/proposals/:id'>(`/api/proposals/${enc(id)}`),
  answer: (id: string, answers: Record<string, string>) =>
    request<Res<'POST /api/proposals/:id/answers'>>('POST', `/api/proposals/${enc(id)}/answers`, { answers }),
  accept: (id: string, itemIds: string[], edits?: Record<string, Op>) =>
    request<Res<'POST /api/proposals/:id/accept'>>('POST', `/api/proposals/${enc(id)}/accept`, { itemIds, edits }),
  discard: (id: string) => request<Res<'POST /api/proposals/:id/discard'>>('POST', `/api/proposals/${enc(id)}/discard`),
  threads: (mode?: ChatMode) => get<'GET /api/threads'>('/api/threads', { mode }),
  thread: (id: string): Promise<ChatThread> => get<'GET /api/threads/:id'>(`/api/threads/${enc(id)}`),
  deleteThread: (id: string) => request<Res<'DELETE /api/threads/:id'>>('DELETE', `/api/threads/${enc(id)}`),
  digestSummary: (from?: string, to?: string) =>
    request<Res<'POST /api/digest/summary'>>('POST', '/api/digest/summary', { from, to }),
  memory: (): Promise<MemoryNote[]> => get<'GET /api/memory'>('/api/memory'),
  addMemory: (text: string) => request<Res<'POST /api/memory'>>('POST', '/api/memory', { text } satisfies Body<'POST /api/memory'>),
  deleteMemory: (id: string) => request<Res<'DELETE /api/memory/:id'>>('DELETE', `/api/memory/${enc(id)}`),
  talkStarters: (): Promise<StarterQuestions> => get<'GET /api/talk/starters'>('/api/talk/starters'),
  refreshTalkStarters: (): Promise<StarterQuestions> => request<Res<'POST /api/talk/starters/refresh'>>('POST', '/api/talk/starters/refresh'),

  schedule: () => get<'GET /api/schedule'>('/api/schedule'),
  saveSchedule: (s: ScheduleSettings) => request<Res<'PUT /api/schedule'>>('PUT', '/api/schedule', s),
  runs: (status?: CheckinRun['status'], limit?: number) => get<'GET /api/runs'>('/api/runs', { status, limit }),
  runCheckin: (id: string) => request<Res<'POST /api/checkins/:id/run'>>('POST', `/api/checkins/${enc(id)}/run`),
  skipRun: (id: string) => request<Res<'POST /api/runs/:id/skip'>>('POST', `/api/runs/${enc(id)}/skip`),
  pushKey: () => get<'GET /api/push/key'>('/api/push/key'),
  pushSubscribe: (subscription: Body<'POST /api/push/subscribe'>['subscription'], label?: string) =>
    request<Res<'POST /api/push/subscribe'>>('POST', '/api/push/subscribe', { subscription, label }),
  pushUnsubscribe: (target: Body<'POST /api/push/unsubscribe'>) => request<Res<'POST /api/push/unsubscribe'>>('POST', '/api/push/unsubscribe', target),
  pushTest: () => request<Res<'POST /api/push/test'>>('POST', '/api/push/test'),

  ask: (question: string, threadId: string | undefined, onEvent: (e: AskEvent) => void, signal?: AbortSignal) =>
    stream('/api/ask', { question, threadId }, onEvent, signal),
  talk: (body: Body<'POST /api/talk'>, onEvent: (e: AskEvent) => void, signal?: AbortSignal) =>
    stream('/api/talk', body, onEvent, signal),
};

/** Reads an event stream from /api/ask or /api/talk with fetch (EventSource cannot POST). Resolves when the stream ends. */
async function stream(path: '/api/ask' | '/api/talk', payload: object, onEvent: (e: AskEvent) => void, signal?: AbortSignal): Promise<void> {
  {
    let res: Response;
    try {
      res = await fetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
        body: JSON.stringify(payload),
        signal,
      });
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') throw e;
      setReachable(false);
      throw new ApiFailure(NETWORK, 'network', 0);
    }
    setReachable(true);
    if (!res.ok) throw await toFailure(res);
    if (!res.body) throw new ApiFailure('The server sent no answer stream.', 'internal', res.status);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    const flush = (block: string) => {
      const data = block
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).replace(/^ /, ''))
        .join('\n');
      if (!data) return;
      try {
        onEvent(JSON.parse(data) as AskEvent);
      } catch {
        /* skip a malformed event rather than lose the rest of the answer */
      }
    };
    const sep = /\r?\n\r?\n/;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      for (;;) {
        const m = sep.exec(buf);
        if (!m) break;
        flush(buf.slice(0, m.index));
        buf = buf.slice(m.index + m[0].length);
      }
    }
    buf += decoder.decode();
    if (buf.trim()) flush(buf);
  }
}
