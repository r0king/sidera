// Errors the API turns into ApiError bodies (main.ts reads `code` and `status`), and the code that
// turns provider failures into sentences a person can act on, with keys scrubbed out.
import { getKey, getSettings } from '../config.ts';

export class AiError extends Error {
  code: string;
  status: number;
  constructor(code: string, status: number, message: string) {
    super(message);
    this.name = 'AiError';
    this.code = code;
    this.status = status;
  }
}

export const noProvider = (message: string) => new AiError('no_provider', 409, message);
export const invalid = (message: string) => new AiError('invalid', 400, message);
export const conflict = (message: string) => new AiError('conflict', 409, message);
export const notFound = (message: string) => new AiError('not_found', 404, message);

/** Every key value this process knows about, so error text can be scrubbed of them. */
function knownSecrets(): string[] {
  const out: string[] = [];
  try {
    const s = getSettings();
    for (const p of s.ai.profiles) {
      const k = getKey(p.keyEnv);
      if (k && k.length >= 6) out.push(k);
    }
    const ek = getKey(s.embed.keyEnv);
    if (ek && ek.length >= 6) out.push(ek);
  } catch { /* settings unreadable: the pattern scrub below still applies */ }
  return out;
}

/** Removes anything that looks like a key from text that might be shown or logged. */
export function scrub(text: string): string {
  let out = String(text ?? '');
  for (const k of knownSecrets()) out = out.split(k).join('[key hidden]');
  out = out
    .replace(/\bsk-[A-Za-z0-9_-]{6,}/g, '[key hidden]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, 'Bearer [key hidden]')
    .replace(/((?:x-api-key|api[-_ ]?key|authorization)["']?\s*[:=]\s*["']?)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[key hidden]');
  return out;
}

interface Errorish { name?: string; message?: string; statusCode?: number; status?: number; cause?: unknown; lastError?: unknown }

function dig(e: unknown): Errorish {
  let cur = (e ?? {}) as Errorish;
  // RetryError wraps the real failure in lastError.
  for (let i = 0; i < 4 && cur.lastError; i++) cur = cur.lastError as Errorish;
  return cur;
}

/** A plain-words message for any failure from a provider call. Never contains a key or a stack. */
export function explainError(e: unknown, ctx?: { model?: string; baseURL?: string; provider?: string }): string {
  if (e instanceof AiError) return scrub(e.message);
  const err = dig(e);
  const raw = scrub(String(err.message ?? e ?? 'Unknown error')).replace(/\s+/g, ' ').trim();
  const status = err.statusCode ?? err.status;
  const where = ctx?.baseURL ? ` at ${ctx.baseURL}` : ctx?.provider ? ` (${ctx.provider})` : '';
  const lower = raw.toLowerCase();
  if (status === 401 || status === 403 || /invalid x-api-key|incorrect api key|invalid api key|unauthorized|authentication/.test(lower)) {
    return 'The provider rejected the API key. Check the key in Settings.';
  }
  if (status === 404 || /model.*(not found|does not exist)|not_found_error/.test(lower)) {
    return `The provider says the model ${ctx?.model ? `"${ctx.model}" ` : ''}was not found. Check the model name in Settings.`;
  }
  if (status === 429 || /rate.?limit|quota|too many requests|overloaded/.test(lower)) {
    return 'The provider is limiting requests (rate limit or quota). Wait a minute and try again, or check your plan.';
  }
  if (/econnrefused|enotfound|fetch failed|network|socket|timed? ?out|etimedout/.test(lower)) {
    return `Could not reach the provider${where}. Check the address and that the server is running.`;
  }
  if (/did not contain a tool call|tool choice was required/.test(lower)) {
    return 'The model answered without calling the tool it was asked to call. It may be too weak at tool use for Sidera.';
  }
  if (/no api key|api key is missing|loadapikey/.test(lower)) {
    return 'No API key was found for this provider. Add one in Settings.';
  }
  return `The provider returned an error: ${raw.slice(0, 300)}`;
}
