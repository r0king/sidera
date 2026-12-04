// Shared test fixtures: made-up source text, a scripted "ingest brain", and small helpers.
// None of this text is real data.
import { getSettings, saveSettings } from '../../config.ts';
import type { Proposal } from '../../../shared/types.ts';
import type { Storage } from '../../storage/types.ts';
import { waitForJob } from '../ingest.ts';
import type { Handler, ModelCall } from './mock-model.ts';
import type { ProposeInput } from '../tools/propose-schema.ts';

export const SAMPLE_TEXT = [
  'Notes from the coaching call with Priya, 24 Nov.',
  '',
  'The coach said the weekly review habit keeps slipping because it has no fixed slot.',
  '"Put the review on Sunday evening, before dinner," she said.',
  '',
  'Sam ran 5 km on Monday and felt slow.',
  'The weekly review supports the goal to ship the garden project.',
].join('\n');

/** What a good model would propose for SAMPLE_TEXT. */
export function sampleProposal(): ProposeInput {
  return {
    newNodes: [
      { ref: 'tmp:review', title: 'Weekly review', kind: 'habit', notes: 'Slips because it has no fixed slot.', area: 'Growth',
        quote: 'the weekly review habit keeps slipping because it has no fixed slot', reason: 'The habit the call was about.' },
      { ref: 'tmp:sunday', title: 'Sunday slot', kind: 'practice', notes: 'Review on Sunday evening, before dinner.', status: 'active',
        quote: 'Put the review on Sunday evening, before dinner', reason: 'The fix the coach gave.' },
      { ref: 'tmp:garden', title: 'Garden project', kind: 'project', notes: '', area: 'Work', quote: 'ship the garden project', reason: 'A goal the review supports.' },
    ],
    links: [
      { from: 'tmp:sunday', to: 'tmp:review', type: 'ADDRESSES', quote: 'Put the review on Sunday evening, before dinner' },
      { from: 'tmp:review', to: 'tmp:garden', type: 'supports', quote: 'The weekly review supports the goal to ship the garden project' },
    ],
    entries: [
      { node: 'tmp:review', date: '2026-11-24', text: 'Coaching call: the review keeps slipping.', quote: 'keeps slipping because it has no fixed slot' },
    ],
  };
}

export interface BrainConfig {
  questions?: string[];
  propose: (call: ModelCall) => ProposeInput;
  /** What to search for before proposing. */
  search?: string;
}

/**
 * A model that behaves like a well-mannered one: in the questions pass it asks (or says there is
 * nothing to ask); in the proposal pass it searches first, then calls propose_changes once.
 */
export function brain(cfg: BrainConfig): Handler {
  return (call) => {
    if (call.tools.includes('ask_user')) {
      return cfg.questions ? { calls: [{ name: 'ask_user', input: { questions: cfg.questions } }] } : { text: 'No questions.' };
    }
    if (!call.tools.includes('propose_changes')) return { text: 'Nothing to do.' };
    if (call.prompt.includes('You have not called propose_changes')) return { calls: [{ name: 'propose_changes', input: cfg.propose(call) }] };
    if (!call.prompt.includes('"tool-result"')) return { calls: [{ name: 'search', input: { query: cfg.search ?? 'review' } }] };
    return { calls: [{ name: 'propose_changes', input: cfg.propose(call) }] };
  };
}

export function setLimits(patch: Partial<ReturnType<typeof getSettings>['ai']['limits']>) {
  const ai = getSettings().ai;
  saveSettings({ ai: { ...ai, limits: { ...ai.limits, ...patch } } });
}

export async function finished(storage: Storage, id: string): Promise<Proposal> {
  await waitForJob(id);
  const p = await storage.getDoc<Proposal>('proposals', id);
  if (!p) throw new Error('proposal missing');
  return p;
}

export const counts = (p: Proposal) => ({
  nodes: p.items.filter((i) => i.op.op === 'createNode').length,
  links: p.items.filter((i) => i.op.op === 'createLink').length,
  entries: p.items.filter((i) => i.op.op === 'addEntry').length,
  edits: p.items.filter((i) => i.group === 'edit').length,
});
