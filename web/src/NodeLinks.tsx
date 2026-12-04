// A node's links, built for hundreds of them: grouped by type, each group collapsed past the first few, with a filter box.
import { useMemo, useState } from 'react';
import type { LinkView } from '../../shared/types.ts';
import { isHiddenFromAi, Lock } from './Lock.tsx';
import { KindIcon } from './KindIcon.tsx';
import { areaColour, graph } from './store.ts';
import { linkTypeText } from './mapStyle.ts';
import { plural } from './ui.tsx';

const PREVIEW = 4;
const PAGE = 60;

function Row({ l, onOpen, onDelete }: { l: LinkView; onOpen: (id: string) => void; onDelete?: (l: LinkView) => void }) {
  const n = graph.nodes.get(l.other.id);
  const t = linkTypeText(l.type);
  return (
    <li className="link-row">
      <span className="dir" aria-label={l.direction === 'out' ? 'outgoing' : 'incoming'}>
        {l.direction === 'out' ? '→' : '←'}
      </span>
      <button type="button" className="linklike node-link" title={l.note || undefined} onClick={() => onOpen(l.other.id)}>
        <span className="kind-glyph" style={{ color: areaColour(n?.areaId ?? null) }} aria-hidden="true">
          <KindIcon kind={l.other.kind} size={15} />
        </span>
        {l.other.title}
        {isHiddenFromAi(n) && <Lock />}
      </button>
      <span className="muted kind">{l.other.kind}</span>
      {onDelete && (
        <button type="button" className="icon-btn small" aria-label={`Delete link ${t} with ${l.other.title}`} onClick={() => onDelete(l)}>
          ×
        </button>
      )}
    </li>
  );
}

function Group({ type, links, forceOpen, onOpen, onDelete }: { type: string; links: LinkView[]; forceOpen: boolean; onOpen: (id: string) => void; onDelete?: (l: LinkView) => void }) {
  const [open, setOpen] = useState(false);
  const [pages, setPages] = useState(1);
  const expanded = open || forceOpen;
  const shown = expanded ? links.slice(0, PAGE * pages) : links.slice(0, PREVIEW);
  const hidden = links.length - shown.length;
  return (
    <section className="link-group">
      <h4>
        <span className="type">{linkTypeText(type)}</span>
        <span className="muted">{links.length}</span>
      </h4>
      <ul className="rows">
        {shown.map((l) => (
          <Row key={l.id} l={l} onOpen={onOpen} onDelete={onDelete} />
        ))}
      </ul>
      {hidden > 0 && (
        <button
          type="button"
          className="linklike more"
          onClick={() => {
            if (!expanded) setOpen(true);
            else setPages((p) => p + 1);
          }}
        >
          Show {Math.min(hidden, expanded ? PAGE : hidden)} more
        </button>
      )}
      {expanded && !forceOpen && links.length > PREVIEW && hidden === 0 && (
        <button type="button" className="linklike more" onClick={() => { setOpen(false); setPages(1); }}>
          Show fewer
        </button>
      )}
    </section>
  );
}

export function LinkGroups(props: {
  links: LinkView[];
  onOpen: (id: string) => void;
  onDelete?: (l: LinkView) => void;
}) {
  const [filter, setFilter] = useState('');
  const q = filter.trim().toLowerCase();
  const groups = useMemo(() => {
    const by = new Map<string, LinkView[]>();
    for (const l of props.links) {
      if (q && !(l.other.title.toLowerCase().includes(q) || l.other.kind.toLowerCase().includes(q) || linkTypeText(l.type).includes(q))) continue;
      const a = by.get(l.type);
      if (a) a.push(l);
      else by.set(l.type, [l]);
    }
    for (const a of by.values()) a.sort((x, y) => x.other.title.localeCompare(y.other.title));
    return [...by.entries()].sort((a, b) => b[1].length - a[1].length);
  }, [props.links, q]);
  const matched = groups.reduce((n, g) => n + g[1].length, 0);

  return (
    <div className="link-groups">
      {props.links.length > 8 && (
        <input type="search" className="link-filter" aria-label="Filter links" placeholder={`Filter ${props.links.length} links…`} value={filter} onChange={(e) => setFilter(e.target.value)} />
      )}
      {q && <div className="muted small-text">{matched === 0 ? 'No links match.' : `${plural(matched, 'link')} match.`}</div>}
      {groups.map(([type, links]) => (
        <Group key={type} type={type} links={links} forceOpen={q !== ''} onOpen={props.onOpen} onDelete={props.onDelete} />
      ))}
    </div>
  );
}
