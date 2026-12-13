// The shape of what the model hands to propose_changes. Kept apart so the registry, the tool and the
// proposal builder can all import it without a cycle.
import { z } from 'zod';

const status = z.enum(['active', 'paused', 'done', 'rejected']);
const due = z.string().nullish();

export const proposeSchema = z.object({
  newNodes: z.array(z.object({
    ref: z.string().describe('A temporary reference you invent for this new node, starting with "tmp:", for example "tmp:fail-fast-loop". Use it in links and entries.'),
    title: z.string().describe('Short name, as the person would say it.'),
    kind: z.string().describe('Lower case. Prefer a kind already in use.'),
    notes: z.string().nullish().describe('What the node holds, in a few sentences.'),
    status: status.nullish().describe('Only when the text says so, for example a fix that was turned down is "rejected".'),
    due: due.describe('For a task or issue only: the day it is due, YYYY-MM-DD. Only when the text gives a deadline or a day for it.'),
    area: z.string().nullish().describe('The exact name of the area this belongs to, or null.'),
    quote: z.string().nullish().describe('Verbatim passage from the source this node is based on.'),
    reason: z.string().nullish().describe('One line on why this node is worth having.'),
  })).max(60).nullish().describe('Nodes that do not exist in the graph yet. Search before adding any.'),
  edits: z.array(z.object({
    id: z.string().describe('The id of an existing node, such as n_ab12cd34.'),
    title: z.string().nullish(),
    kind: z.string().nullish(),
    status: status.nullish(),
    due: due.describe('For a task or issue only: a new or changed due date, YYYY-MM-DD.'),
    appendNotes: z.string().nullish().describe('Text to add after the existing notes. Existing notes are kept.'),
    quote: z.string().nullish(),
    reason: z.string().nullish(),
  })).max(60).nullish().describe('Changes to nodes that already exist.'),
  links: z.array(z.object({
    from: z.string().describe('An existing node id or a tmp: ref.'),
    to: z.string().describe('An existing node id or a tmp: ref.'),
    type: z.string().describe('UPPER_SNAKE. Reuse a link type already in use whenever one fits.'),
    note: z.string().nullish(),
    quote: z.string().nullish(),
    reason: z.string().nullish(),
  })).max(120).nullish(),
  entries: z.array(z.object({
    node: z.string().describe('An existing node id or a tmp: ref.'),
    date: z.string().describe('YYYY-MM-DD.'),
    text: z.string(),
    value: z.number().nullish().describe('A number in the text, for example 5 for "5 km".'),
    unit: z.string().nullish().describe('The unit of value, for example km.'),
    quote: z.string().nullish(),
    reason: z.string().nullish(),
  })).max(120).nullish().describe('Dated log records on a node.'),
});

export type ProposeInput = z.infer<typeof proposeSchema>;
