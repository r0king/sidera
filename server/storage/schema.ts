// The description of the graph given to the AI before it writes a Cypher query.
import type { Meta } from '../../shared/types.ts';

/** Run against a live database by the tests, so they cannot drift from what the engine accepts. */
export const EXAMPLE_QUERIES: { question: string; cypher: string }[] = [
  {
    question: 'Which fixes address which problems?',
    cypher: 'MATCH (a:Thing)-[r:ADDRESSES]->(b:Thing) RETURN a.title AS fix, b.title AS problem, r.note AS note LIMIT 20',
  },
  {
    question: 'What has been rejected, and why?',
    cypher: "MATCH (n:Thing) WHERE n.status = 'rejected' RETURN n.id AS id, n.title AS title, n.notes AS notes",
  },
  {
    question: 'What is still to do, soonest due first?',
    cypher: "MATCH (n:Thing) WHERE n.due <> '' AND (n.status = '' OR n.status = 'active') RETURN n.id AS id, n.title AS title, n.due AS due ORDER BY n.due LIMIT 20",
  },
  {
    question: 'Numbers logged on a node over time',
    cypher: 'MATCH (e:Entry)-[:ENTRY_OF]->(n:Thing) WHERE e.value IS NOT NULL AND toLower(n.title) CONTAINS \'run\' RETURN n.title AS node, e.date AS date, e.value AS value, e.unit AS unit ORDER BY e.date LIMIT 50',
  },
  {
    question: 'Where did a node come from?',
    cypher: 'MATCH (n:Thing)-[c:FROM_SOURCE]->(s:Source) RETURN n.title AS node, c.quote AS quote, s.title AS source LIMIT 20',
  },
];

export function schemaText(m: Meta): string {
  const kinds = m.kinds.map((k) => `${k.kind} (${k.count})`).join(', ') || 'none yet';
  const types = m.linkTypes.map((t) => `${t.type} (${t.count})`).join(', ') || 'none yet';
  return [
    'The graph is read with Cypher in a read-only session. Any write is refused.',
    '',
    'Nodes',
    '  (:Thing {id, title, kind, notes, status, due, createdAt, updatedAt})   a person, goal, habit, idea, area ... kind is lower case. status is active, paused, done, rejected, or an empty string for none. due is text like 2025-03-31, empty or missing when there is no due date.',
    '  (:Entry {id, nodeId, date, text, value, unit, createdAt})          a dated log entry. date is text like 2025-03-31 and sorts correctly. value (a number) and unit may be null.',
    '  (:Source {id, title, kind, filename, text, hash, createdAt})       text that was read in. kind is paste, file, capture or talk.',
    '',
    'Relationships',
    '  (:Thing)-[:TYPE {id, note, createdAt}]->(:Thing)   a link between two things. TYPE is UPPER_SNAKE and is open-ended, so check the list below.',
    '  (:Entry)-[:ENTRY_OF]->(:Thing)                     the thing a log entry belongs to.',
    '  (:Thing|:Entry)-[:FROM_SOURCE {quote}]->(:Source)  the passage a thing or entry was based on.',
    'ENTRY_OF and FROM_SOURCE are not links between things. Do not follow them when asked how two things connect.',
    '',
    `Kinds in use: ${kinds}`,
    `Link types in use: ${types}`,
    `Totals: ${m.stats.nodes} things, ${m.stats.links} links, ${m.stats.entries} log entries, ${m.stats.sources} sources.`,
    'Every thing hangs off an area (kind = \'area\'), so a path that passes through an area explains nothing.',
    '',
    'Tips',
    '  Use LIMIT. Results are cut at a fixed number of rows. Embeddings are never returned.',
    '  Match text with toLower(n.title) CONTAINS \'word\'. Give ids (n.id) in results so answers can cite the node.',
    "  Variable-length paths work, but name the link types, because an unnamed path can also run through log entries and sources: MATCH (a:Thing {id: 'n_x'})-[:SUPPORTS|ADDRESSES*1..3]-(b:Thing) RETURN DISTINCT b.title",
    '',
    'Examples that run as written',
    ...EXAMPLE_QUERIES.map((e) => `  ${e.question}\n    ${e.cypher}`),
  ].join('\n');
}
