// Privacy marks: who may read a node. Everything that decides what an audience may see goes through
// this file, so a future share feature calls the same functions with 'share' instead of 'ai'.
//
// The rule: a node is hidden from an audience when its own `hiddenFrom` names it, or when its area
// node's `hiddenFrom` does. An area node's effective set is its own. A missing `hiddenFrom` (a database
// from before the mark existed) reads as [].
//
// It reads one setting: privacy.aiSeesAll ("Claude sees everything"). While it is on, the 'ai' audience
// is treated as seeing every node, so every check below lets the AI through. Apart from that the file
// is pure: no storage, no I/O. Callers fetch what they need and pass it in.
import type {
  Audience, Citation, GraphLink, GraphNode, LogEntry, NodeDetail, NodeRef, PathResult, SearchHit, Subgraph, TimelineEntry,
} from '../shared/types.ts';
import { normaliseForQuote } from './ai/text.ts';
import { getSettings } from './config.ts';

export const AUDIENCES: readonly Audience[] = ['ai', 'share'];

/** Is this audience currently allowed to read everything, whatever the marks say? */
export function audienceOpen(audience: Audience): boolean {
  return audience === 'ai' && getSettings().privacy?.aiSeesAll === true;
}

/** Text that replaces a title the audience may not read, e.g. "Private person". */
export const privateTitle = (kind: string): string => `Private ${kind || 'node'}`;

/** What a hidden value becomes in raw query results. */
export const PRIVATE_MARK = '[private]';

type Marked = { hiddenFrom?: readonly Audience[] | null };

/** Own marks, sorted and without repeats; anything unknown is ignored. */
export function cleanAudiences(raw: unknown): Audience[] {
  if (!Array.isArray(raw)) return [];
  const out = new Set<Audience>();
  for (const a of raw) if (AUDIENCES.includes(a as Audience)) out.add(a as Audience);
  return [...out].sort();
}

/** The marks that apply in effect: the node's own plus those of its area. `area` is the node's area node, or null. */
export function effectiveHidden(node: Marked, area?: Marked | null): Audience[] {
  return cleanAudiences([...(node.hiddenFrom ?? []), ...(area?.hiddenFrom ?? [])]);
}

/** Can this audience read the node's title, notes, log and sources? Reads `hiddenEffective`, falling back to `hiddenFrom`. */
export function canSee(audience: Audience, node: { hiddenEffective?: readonly Audience[] | null } & Marked): boolean {
  if (audienceOpen(audience)) return true;
  return !(node.hiddenEffective ?? node.hiddenFrom ?? []).includes(audience);
}

/** Is this node marked private for anyone? Used where the mark itself matters, whatever any setting says. */
export function isMarkedPrivate(node: { hiddenEffective?: readonly Audience[] | null } & Marked): boolean {
  return (node.hiddenEffective ?? node.hiddenFrom ?? []).length > 0;
}

/** The ids among `nodes` the audience may not read. */
export function hiddenIds(audience: Audience, nodes: Iterable<GraphNode>): Set<string> {
  const out = new Set<string>();
  for (const n of nodes) if (!canSee(audience, n)) out.add(n.id);
  return out;
}

// ---------------------------------------------------------------- redaction

/** A node as the audience may see it: a hidden one keeps id, kind, area and links, loses title, notes, status and due date. */
export function redactNode(audience: Audience, n: GraphNode): GraphNode {
  if (canSee(audience, n)) return n;
  return { ...n, title: privateTitle(n.kind), notes: '', status: null, due: null };
}

export function redactRef(r: NodeRef, hidden: ReadonlySet<string>): NodeRef {
  return hidden.has(r.id) ? { ...r, title: privateTitle(r.kind), status: null } : r;
}

/** A link whose note is free text: it is dropped when either end is hidden. */
export function redactLink<L extends GraphLink>(l: L, hidden: ReadonlySet<string>): L {
  return hidden.has(l.from) || hidden.has(l.to) ? { ...l, note: '' } : l;
}

export function redactSubgraph(audience: Audience, s: Subgraph): Subgraph {
  const hidden = hiddenIds(audience, s.nodes);
  return { nodes: s.nodes.map((n) => redactNode(audience, n)), links: s.links.map((l) => redactLink(l, hidden)) };
}

export function redactPath(audience: Audience, p: PathResult): PathResult {
  const hidden = hiddenIds(audience, p.nodes);
  return { nodes: p.nodes.map((n) => redactNode(audience, n)), links: p.links.map((l) => redactLink(l, hidden)) };
}

/**
 * `hidden` holds the ids of every node, including the ones at the far end of links, that the audience may not
 * read. The node itself is judged by its own `hiddenEffective`.
 */
export function redactDetail(audience: Audience, d: NodeDetail, hidden: ReadonlySet<string>): NodeDetail {
  const own = !canSee(audience, d.node);
  const all = own ? new Set([...hidden, d.node.id]) : hidden;
  return {
    node: redactNode(audience, d.node),
    links: d.links.map((l) => ({ ...redactLink(l, all), other: redactRef(l.other, all) })),
    entries: own ? [] : d.entries,
    citations: own ? [] : d.citations,
  };
}

/** Hits on hidden nodes are dropped, not masked: that the text matched at all would say something about it. */
export function redactHits(audience: Audience, hits: SearchHit[]): SearchHit[] {
  return hits.filter((h) => canSee(audience, h.node));
}

/** Log entries of hidden nodes are dropped. `hidden` holds the ids of hidden nodes. */
export function redactTimeline(entries: TimelineEntry[], hidden: ReadonlySet<string>): TimelineEntry[] {
  return entries.filter((e) => !hidden.has(e.nodeId));
}

export function redactEntries(entries: LogEntry[], hidden: ReadonlySet<string>): LogEntry[] {
  return entries.filter((e) => !hidden.has(e.nodeId));
}

// ---------------------------------------------------------------- raw query results

/** Everything a hidden node holds in text, gathered so raw query results can be checked against it. */
export interface PrivateText {
  ids: Set<string>;
  /** Titles, notes, entry texts and source quotes of hidden nodes. */
  strings: string[];
}

export function emptyPrivateText(): PrivateText {
  return { ids: new Set(), strings: [] };
}

export function addPrivateText(into: PrivateText, node: GraphNode, entries: LogEntry[], citations: Citation[]): void {
  into.ids.add(node.id);
  for (const s of [node.title, node.notes, ...entries.map((e) => e.text), ...citations.map((c) => c.quote)]) {
    const t = (s ?? '').trim();
    if (t) into.strings.push(t.toLowerCase());
  }
  for (const e of entries) into.ids.add(e.id);
}

const MIN_CONTAINED = 3;

function leaks(value: string, p: PrivateText): boolean {
  const v = value.trim().toLowerCase();
  if (!v) return false;
  for (const s of p.strings) {
    if (v === s) return true;
    if (s.length >= MIN_CONTAINED && v.includes(s)) return true;
  }
  return false;
}

const flat = (s: string) => normaliseForQuote(s).toLowerCase();

/**
 * Does a piece of free text (a change summary, a source) mention anything a hidden node holds? Line breaks
 * and quote-mark style are ignored.
 */
export function mentionsPrivate(text: string, p: PrivateText): boolean {
  if (!p.strings.length) return false;
  return leaks(flat(text), { ids: p.ids, strings: p.strings.map(flat) });
}

/** Replaces, anywhere in a value, what belongs to a hidden node: its objects, and text equal to or containing its text. */
export function redactValue(v: unknown, p: PrivateText): unknown {
  if (typeof v === 'string') return leaks(v, p) ? PRIVATE_MARK : v;
  if (Array.isArray(v)) return v.map((x) => redactValue(x, p));
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    for (const key of ['id', 'nodeId']) if (typeof o[key] === 'string' && p.ids.has(o[key] as string)) return PRIVATE_MARK;
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(o)) out[k] = redactValue(x, p);
    return out;
  }
  return v;
}

export function redactRows(rows: Record<string, unknown>[], p: PrivateText): Record<string, unknown>[] {
  if (!p.ids.size) return rows;
  // Each cell is checked, not the row: a row is not a node, even when one of its columns is an id.
  return rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, redactValue(v, p)])));
}
