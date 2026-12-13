// Digest: the numbers come from storage.digest(); the AI only writes a few sentences about them.
import { generateText } from 'ai';
import type { Digest } from '../../shared/types.ts';
import { canSee, privateTitle } from '../privacy.ts';
import type { Storage } from '../storage/types.ts';
import { AiError, explainError, invalid } from './errors.ts';
import { DIGEST_SYSTEM } from './prompts.ts';
import { resolveModel } from './providers.ts';
import { addDays, isDate, oneLine, today } from './text.ts';

export function digestRange(from?: unknown, to?: unknown): { from: string; to: string } {
  if (to !== undefined && to !== null && to !== '' && !isDate(to)) throw invalid('"to" must be a date like 2026-11-25.');
  if (from !== undefined && from !== null && from !== '' && !isDate(from)) throw invalid('"from" must be a date like 2026-11-18.');
  const end = typeof to === 'string' && to ? to : today();
  const start = typeof from === 'string' && from ? from : addDays(end, -6);
  if (start > end) throw invalid('"from" must not be after "to".');
  return { from: start, to: end };
}

/** The facts go to the AI provider, so what is hidden from it is left out (entries, new nodes) or named "Private area". */
async function facts(storage: Storage, d: Digest): Promise<string> {
  const movedIds = d.moved.flatMap((m) => [...m.added, ...m.closed, ...m.links.flatMap((l) => [l.from, l.to]), ...(m.area ? [m.area] : [])].map((n) => n.id));
  const ids = [...new Set([...d.entries.map((e) => e.nodeId), ...movedIds, ...d.byArea.map((a) => a.area.id), ...d.neglected.map((a) => a.id)])];
  const hidden = new Set((ids.length ? await storage.getNodes(ids) : []).filter((n) => !canSee('ai', n)).map((n) => n.id));
  const area = (r: { id: string; title: string }) => (hidden.has(r.id) ? privateTitle('area') : r.title);
  // Shared caps across areas, so a big import cannot flood the prompt. Hidden nodes are not even counted.
  const left = { added: 30, finished: 30, links: 30 };
  const take = <T>(key: keyof typeof left, items: T[]): T[] => {
    const out = items.slice(0, left[key]);
    left[key] -= out.length;
    return out;
  };
  const moved = d.moved.map((m) => ({
    area: m.area ? area(m.area) : 'No area',
    added: take('added', m.added.filter((n) => !hidden.has(n.id))).map((n) => `${n.title} (${n.kind})`),
    finished: take('finished', m.closed.filter((n) => !hidden.has(n.id))).map((n) => n.title),
    linksMade: take('links', m.links.filter((l) => !hidden.has(l.from.id) && !hidden.has(l.to.id)))
      .map((l) => `${l.from.title} ${l.type.toLowerCase().replace(/_/g, ' ')} ${l.to.title}`),
  })).filter((m) => m.added.length || m.finished.length || m.linksMade.length);
  return JSON.stringify({
    from: d.from, to: d.to, changesMade: d.changes,
    whatMoved: moved,
    logEntries: d.entries.filter((e) => !hidden.has(e.nodeId)).slice(0, 40).map((e) => ({ date: e.date, on: e.nodeTitle, text: oneLine(e.text, 120), value: e.value, unit: e.unit })),
    activityByArea: d.byArea.map((a) => ({ area: area(a.area), entries: a.entries, nodesTouched: a.nodesTouched })),
    areasWithNoActivity: d.neglected.map(area),
  });
}

/** Returns the digest with `summary` filled in, or null when no digest provider is set up. */
export async function digestWithSummary(storage: Storage, from?: unknown, to?: unknown): Promise<Digest> {
  const range = digestRange(from, to);
  const digest = await storage.digest(range.from, range.to);
  let resolved;
  try {
    resolved = resolveModel('digest');
  } catch (e) {
    if (e instanceof AiError && e.code === 'no_provider') return { ...digest, summary: null };
    throw e;
  }
  try {
    const res = await generateText({
      model: resolved.model,
      providerOptions: resolved.providerOptions as never,
      system: DIGEST_SYSTEM,
      messages: [{ role: 'user', content: `Write the digest for these facts:\n${await facts(storage, digest)}` }],
      maxOutputTokens: Math.min(resolved.limits.maxOutputTokens, 600),
    });
    const summary = res.text.trim();
    return { ...digest, summary: summary || null };
  } catch (e) {
    throw new AiError('provider_error', 502, explainError(e, { model: resolved.profile.model, baseURL: resolved.profile.baseURL, provider: resolved.profile.provider }));
  }
}
