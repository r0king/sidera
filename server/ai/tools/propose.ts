// propose_changes and ask_user. Neither writes to the graph: propose_changes hands items to the job that
// owns the run (which turns them into a Proposal for review), and ask_user records questions.
import { z } from 'zod';
import { registerTool } from './registry.ts';
import { proposeSchema } from './propose-schema.ts';

registerTool({
  name: 'propose_changes',
  description:
    'Hands the person a checklist of changes to review. NOTHING is written until they accept. ' +
    'Call it once per piece of text, with everything that piece supports (empty lists are fine when nothing is worth adding). ' +
    'Every item should carry the verbatim quote it is based on. Search for existing nodes first: never propose a node that already exists, ' +
    'link to it by id instead. Reuse existing link types and kinds. Prefer fewer, better nodes over many thin ones.',
  input: proposeSchema,
  jobs: ['ingest', 'capture', 'ask', 'talk'],
  async execute(ctx, input) {
    if (!ctx.propose) return { output: { error: 'Proposals are not available in this run.' }, summary: 'propose_changes unavailable' };
    const result = await ctx.propose(input);
    const n = (input.newNodes?.length ?? 0), l = (input.links?.length ?? 0), e = (input.entries?.length ?? 0), x = (input.edits?.length ?? 0);
    return { output: result, summary: `Proposed ${n} node${n === 1 ? '' : 's'}, ${l} link${l === 1 ? '' : 's'}, ${e} entr${e === 1 ? 'y' : 'ies'}${x ? `, ${x} edit${x === 1 ? '' : 's'}` : ''}` };
  },
});

registerTool({
  name: 'ask_user',
  description:
    'Ask the person up to five short questions before proposing anything. Use it only for things that would change what gets written: ' +
    'who "you" or "I" refers to when someone else wrote the text, what date a relative word like "tomorrow" or "Friday" means, ' +
    'whether an unnamed person is someone already in the graph. After you call it, stop: the run pauses until they answer.',
  input: z.object({ questions: z.array(z.string()).min(1).max(5) }),
  jobs: ['ingest'],
  async execute(ctx, input) {
    if (!ctx.askUser) return { output: { error: 'Questions are not available in this run.' }, summary: 'ask_user unavailable' };
    const out = ctx.askUser(input.questions);
    return { output: out, summary: `Asked ${input.questions.length} question${input.questions.length === 1 ? '' : 's'}` };
  },
});
