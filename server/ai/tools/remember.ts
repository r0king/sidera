// The memory tool: a standing note the person wants the AI to keep in mind in every future talk.
import { z } from 'zod';
import { oneLine } from '../text.ts';
import { registerTool } from './registry.ts';

registerTool({
  name: 'remember',
  description:
    'Save one standing note to the person\'s chat memory, so you keep it in mind in every future talk. ' +
    'Use it when they ask you to remember something, give a lasting preference, or tell you not to ask about something. ' +
    'Write one short line in their words. Do not use it for facts that belong in the graph.',
  input: z.object({ text: z.string().describe('One short note, in the person\'s words.') }),
  jobs: ['talk'],
  async execute(ctx, input) {
    if (!ctx.remember) return { output: { saved: false, note: 'Memory is not available here.' }, summary: 'Could not save a memory note' };
    const res = await ctx.remember(input.text);
    return { output: res, summary: res.saved ? `Remembered "${oneLine(input.text, 50)}"` : res.note };
  },
});
