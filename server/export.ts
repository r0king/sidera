// Export: one area, one group or the whole graph, as a Markdown document, JSON, CSV, or another registered format.
// Built only on Storage.listNodes and getNode, so any storage engine gets it for free. It reads and never writes.
// Add a format by calling registerExporter.
//
// It is the owner's own copy, so private nodes are included unless asked to leave them out. Leaving them out
// drops their notes, log, quotes and links, and any quote elsewhere that mentions something they hold. Notes and
// log entries of other nodes are the person's own words and stay as written.
import type { ExportedNode, ExportFormat, ExportFormatInfo, GraphExport, GraphNode, NodeDetail, NodeRef } from '../shared/types.ts';
import { addPrivateText, emptyPrivateText, isMarkedPrivate, mentionsPrivate } from './privacy.ts';
import type { Storage } from './storage/types.ts';
import { StorageError } from './storage/types.ts';
import { localDate } from './storage/util.ts';

const PAGE = 5000;

/** The kinds that can be exported on their own. */
export const EXPORT_KINDS = ['area', 'group'];

type ExportStorage = Pick<Storage, 'listNodes' | 'getNode'>;

export interface ExportOptions {
  /** An area or group node. Left out, the whole graph is exported. */
  nodeId?: string;
  leaveOutPrivate?: boolean;
  now?: Date;
}

const byText = (a: string, b: string) => a.localeCompare(b, 'en', { sensitivity: 'base' });
const byName = (a: { title: string; id: string }, b: { title: string; id: string }) => byText(a.title, b.title) || byText(a.id, b.id);

async function allNodes(storage: ExportStorage): Promise<GraphNode[]> {
  const out: GraphNode[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = await storage.listNodes({ limit: PAGE, offset });
    out.push(...page);
    if (page.length < PAGE) return out;
  }
}

/** A group and everything filed under it, however deep. */
async function groupMembers(storage: ExportStorage, groupId: string, details: Map<string, NodeDetail>): Promise<string[]> {
  const ids = [groupId];
  const seen = new Set(ids);
  for (let i = 0; i < ids.length; i++) {
    const d = await storage.getNode(ids[i]);
    if (!d) continue;
    details.set(ids[i], d);
    for (const l of d.links) {
      if (l.type !== 'PART_OF' || l.direction !== 'in' || l.other.kind === 'area' || seen.has(l.from)) continue;
      seen.add(l.from);
      ids.push(l.from);
    }
  }
  return ids;
}

export async function buildExport(storage: ExportStorage, opts: ExportOptions = {}): Promise<GraphExport> {
  const leaveOut = !!opts.leaveOutPrivate;
  const details = new Map<string, NodeDetail>();
  const everything = await allNodes(storage);
  const byId = new Map(everything.map((n) => [n.id, n]));

  let scope: GraphNode | null = null;
  let wanted: string[];
  if (opts.nodeId) {
    scope = byId.get(opts.nodeId) ?? null;
    if (!scope) throw new StorageError('not_found', `There is no node with id ${opts.nodeId}.`);
    if (!EXPORT_KINDS.includes(scope.kind)) throw new StorageError('invalid', 'Only an area or a group can be exported on its own.');
    if (leaveOut && isMarkedPrivate(scope)) {
      throw new StorageError('invalid', `${scope.title} is private, so there is nothing to export with private things left out.`);
    }
    const areaId = scope.id;
    wanted = scope.kind === 'area' ? everything.filter((n) => n.areaId === areaId).map((n) => n.id) : await groupMembers(storage, scope.id, details);
  } else {
    wanted = everything.map((n) => n.id);
  }

  const detail = async (id: string): Promise<NodeDetail | null> => details.get(id) ?? (await storage.getNode(id));

  // What the left-out nodes hold in text, so a quote elsewhere cannot carry it into the file.
  const secret = emptyPrivateText();
  if (leaveOut) {
    for (const n of everything) {
      if (!isMarkedPrivate(n)) continue;
      const d = await detail(n.id);
      if (d) addPrivateText(secret, d.node, d.entries, d.citations);
    }
  }

  const nodes: ExportedNode[] = [];
  const links = new Map<string, GraphExport['links'][number]>();
  const outside = new Map<string, NodeRef>();
  const inside = new Set(wanted.filter((id) => byId.has(id) && !(leaveOut && secret.ids.has(id))));

  for (const id of inside) {
    const d = await detail(id);
    if (!d) continue;
    const n = d.node;
    const quotes = new Map<string, { source: string; quote: string }>();
    for (const c of d.citations) {
      if (leaveOut && mentionsPrivate(`${c.sourceTitle}\n${c.quote}`, secret)) continue;
      quotes.set(`${c.sourceId}\n${c.quote}`, { source: c.sourceTitle, quote: c.quote });
    }
    nodes.push({
      id: n.id,
      title: n.title,
      kind: n.kind,
      status: n.status,
      due: n.due,
      notes: n.notes,
      areaId: n.areaId,
      private: isMarkedPrivate(n),
      hiddenFrom: n.hiddenFrom,
      createdAt: n.createdAt,
      updatedAt: n.updatedAt,
      // Oldest first, so the log reads in order.
      log: [...d.entries]
        .sort((a, b) => byText(a.date, b.date) || byText(a.createdAt, b.createdAt))
        .map((e) => ({ date: e.date, text: e.text, value: e.value, unit: e.unit })),
      quotes: [...quotes.values()],
    });
    for (const l of d.links) {
      const otherId = l.direction === 'out' ? l.to : l.from;
      if (!inside.has(otherId)) {
        const other = byId.get(otherId);
        if (!other || (leaveOut && isMarkedPrivate(other))) continue;
        outside.set(otherId, { id: other.id, title: other.title, kind: other.kind, status: other.status });
      }
      links.set(l.id, { from: l.from, to: l.to, type: l.type, note: l.note });
    }
  }

  // The thing asked for first, then areas, then groups, then the rest by kind and name.
  const rank = (n: ExportedNode) => (n.id === scope?.id ? 0 : n.kind === 'area' ? 1 : n.kind === 'group' ? 2 : 3);
  nodes.sort((a, b) => rank(a) - rank(b) || byText(a.kind, b.kind) || byName(a, b));

  const areas: NodeRef[] = [];
  for (const areaId of new Set(nodes.map((n) => n.areaId))) {
    const a = areaId ? byId.get(areaId) : undefined;
    if (a) areas.push({ id: a.id, title: a.title, kind: a.kind, status: a.status });
  }
  areas.sort(byName);

  return {
    app: 'Sidera',
    version: 1,
    exportedAt: (opts.now ?? new Date()).toISOString(),
    scope: scope ? { id: scope.id, title: scope.title, kind: scope.kind, status: scope.status } : null,
    privateLeftOut: leaveOut,
    areas,
    nodes,
    links: [...links.values()].sort((a, b) => byText(a.from, b.from) || byText(a.type, b.type) || byText(a.to, b.to)),
    outside: [...outside.values()].sort(byName),
  };
}

// ---------------------------------------------------------------- Markdown

const oneLine = (s: string) => s.replace(/\s*[\r\n]+\s*/g, ' ').trim();
/** The person's own notes, with any "#" at the start of a line escaped so it cannot pose as a section of the export. */
const block = (s: string) => s.trim().replace(/\r\n?/g, '\n').replace(/^(\s{0,3})#/gm, '$1\\#');
const words = (type: string) => type.toLowerCase().replace(/_/g, ' ');
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function toMarkdown(data: GraphExport): string {
  const titles = new Map<string, string>([...data.outside, ...data.nodes].map((n) => [n.id, oneLine(n.title)]));
  const linksOf = new Map<string, GraphExport['links']>();
  for (const l of data.links) {
    for (const id of new Set([l.from, l.to])) {
      const list = linksOf.get(id);
      if (list) list.push(l);
      else linksOf.set(id, [l]);
    }
  }
  const entries = data.nodes.reduce((sum, n) => sum + n.log.length, 0);

  const out: string[] = [
    `# Sidera: ${data.scope ? oneLine(data.scope.title) : 'everything'}`,
    '',
    `Exported on ${localDate(new Date(data.exportedAt))}. ${count(data.nodes.length, 'thing')}, ${count(data.links.length, 'link')}, ${count(entries, 'log entry', 'log entries')}.`,
  ];
  if (data.privateLeftOut) out.push('Private things are left out.');

  /** Everything under a node's heading. */
  const body = (n: ExportedNode) => {
    out.push('', `*${[n.kind, n.status, n.due ? `due ${n.due}` : null, n.private ? 'private' : null].filter(Boolean).join(', ')}*`);
    if (n.notes.trim()) out.push('', block(n.notes));
    const links = linksOf.get(n.id) ?? [];
    if (links.length) {
      out.push('', '**Links**', '');
      for (const l of links) {
        const note = l.note.trim() ? ` (${oneLine(l.note)})` : '';
        out.push(
          l.from === n.id
            ? `- ${words(l.type)}: ${titles.get(l.to) ?? l.to}${note}`
            : `- ${titles.get(l.from) ?? l.from} → ${words(l.type)}: this${note}`,
        );
      }
    }
    if (n.log.length) {
      out.push('', '**Log**', '');
      for (const e of n.log) {
        const value = e.value === null ? '' : ` (${e.value}${e.unit ? ` ${e.unit}` : ''})`;
        out.push(`- ${e.date}: ${oneLine(e.text)}${value}`);
      }
    }
    if (n.quotes.length) {
      out.push('', '**Where it came from**');
      for (const q of n.quotes) {
        out.push('', ...q.quote.trim().split(/\r?\n/).map((line) => `> ${line}`), '>', `> from ${oneLine(q.source) || 'a source'}`);
      }
    }
  };

  const sections: { title: string; id: string | null }[] = data.areas.map((a) => ({ title: oneLine(a.title), id: a.id }));
  sections.push({ title: 'Not in an area', id: null });
  for (const s of sections) {
    const members = data.nodes.filter((n) => n.areaId === s.id);
    if (!members.length) continue;
    out.push('', `## ${s.title}`);
    const area = members.find((n) => n.id === s.id);
    if (area) body(area);
    for (const n of members) {
      if (n === area) continue;
      out.push('', `### ${oneLine(n.title)}`);
      body(n);
    }
  }
  return out.join('\n') + '\n';
}

// ---------------------------------------------------------------- CSV

const CSV_HEADER = ['date', 'area', 'node', 'kind', 'status', 'value', 'unit', 'text', 'node_id'] as const;

function csvCell(value: string): string {
  const clean = value.replace(/\r\n?/g, '\n');
  return /[",\n]/.test(clean) ? `"${clean.replace(/"/g, '""')}"` : clean;
}

/** Log entries and their numeric values as a UTF-8 CSV table for spreadsheets, oldest first. */
export function toCsv(data: GraphExport): string {
  const areaTitle = new Map<string, string>();
  for (const n of data.nodes) {
    if (n.kind === 'area') areaTitle.set(n.id, n.title);
  }
  for (const a of data.areas) areaTitle.set(a.id, a.title);

  const rows: {
    date: string;
    area: string;
    node: string;
    kind: string;
    status: string;
    value: string;
    unit: string;
    text: string;
    nodeId: string;
    order: number;
  }[] = [];

  let order = 0;
  for (const n of data.nodes) {
    if (!n.log.length) continue;
    const area = n.areaId ? areaTitle.get(n.areaId) ?? '' : '';
    for (const e of n.log) {
      rows.push({
        date: e.date,
        area,
        node: n.title,
        kind: n.kind,
        status: n.status ?? '',
        value: e.value === null ? '' : String(e.value),
        unit: e.unit ?? '',
        text: e.text,
        nodeId: n.id,
        order: order++,
      });
    }
  }

  rows.sort(
    (a, b) =>
      byText(a.date, b.date) ||
      byText(a.area, b.area) ||
      byText(a.node, b.node) ||
      byText(a.nodeId, b.nodeId) ||
      a.order - b.order,
  );

  const lines = [CSV_HEADER.join(',')];
  for (const r of rows) {
    lines.push([r.date, r.area, r.node, r.kind, r.status, r.value, r.unit, r.text, r.nodeId].map(csvCell).join(','));
  }
  // A UTF-8 BOM lets Excel on Windows open non-ASCII characters cleanly without an import wizard.
  return '\uFEFF' + lines.join('\n') + '\n';
}

// ---------------------------------------------------------------- registry & file

/** A name safe to put in a download header and on any disk. */
function slug(title: string): string {
  return title.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-+|-+$/g, '');
}

export interface ExportFile {
  filename: string;
  contentType: string;
  body: string;
}

export interface Exporter {
  /** Short format id used in ?format=..., e.g. "markdown", "json", "csv". */
  id: string;
  /** Short button label, e.g. "Markdown", "JSON", "CSV". */
  label: string;
  /** Plain-English one-line hint shown under the format selector. */
  hint: string;
  /** File extension without the leading dot, e.g. "md", "json", "csv". */
  extension: string;
  contentType: string;
  render(data: GraphExport): string;
}

const exporters: Exporter[] = [];

export function registerExporter(exporter: Exporter): void {
  const id = exporter.id.trim().toLowerCase();
  if (!id) throw new StorageError('invalid', 'An exporter needs a non-empty id.');
  const ext = exporter.extension.replace(/^\.+/, '').trim();
  if (!ext) throw new StorageError('invalid', `Exporter "${id}" needs a file extension.`);
  const next: Exporter = { ...exporter, id, extension: ext };
  const idx = exporters.findIndex((e) => e.id === id);
  if (idx >= 0) exporters[idx] = next;
  else exporters.push(next);
}

export function listExporters(): ExportFormatInfo[] {
  return exporters.map(({ id, label, hint }) => ({ id, label, hint }));
}

export function getExporter(format: string): Exporter | null {
  return exporters.find((e) => e.id === format) ?? null;
}

registerExporter({
  id: 'markdown',
  label: 'Markdown',
  hint: 'Reads like a document. Good for notes apps and for reading.',
  extension: 'md',
  contentType: 'text/markdown; charset=utf-8',
  render: toMarkdown,
});

registerExporter({
  id: 'json',
  label: 'JSON',
  hint: 'Structured data, for other programs.',
  extension: 'json',
  contentType: 'application/json; charset=utf-8',
  render: (data) => JSON.stringify(data, null, 2) + '\n',
});

registerExporter({
  id: 'csv',
  label: 'CSV',
  hint: 'Log entries and numbers as a table, for spreadsheets.',
  extension: 'csv',
  contentType: 'text/csv; charset=utf-8',
  render: toCsv,
});

export function exportFile(data: GraphExport, format: ExportFormat): ExportFile {
  const exporter = getExporter(format);
  if (!exporter) {
    const allowed = exporters.map((e) => e.id).join(', ');
    throw new StorageError('invalid', `"format" must be one of ${allowed}.`);
  }
  const name = data.scope ? slug(data.scope.title) || data.scope.kind : 'everything';
  const stem = `sidera-${name}-${localDate(new Date(data.exportedAt))}`;
  return {
    filename: `${stem}.${exporter.extension}`,
    contentType: exporter.contentType,
    body: exporter.render(data),
  };
}
