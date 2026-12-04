// A small Markdown renderer for assistant answers. It builds React elements from plain text,
// so nothing the model writes is ever parsed as HTML. Citations [[n_xxxxxxxx]] become chips.
import { Fragment, type ReactNode } from 'react';
import type { NodeRef } from '../../shared/types.ts';
import { openNode } from './actions.ts';
import { graph } from './store.ts';


function Chip({ id, refs }: { id: string; refs: Map<string, NodeRef> }) {
  const title = refs.get(id)?.title ?? graph.nodes.get(id)?.title ?? id;
  return (
    <button type="button" className="chip" title={`Show "${title}" on the map`} onClick={() => openNode(id)}>
      {title}
    </button>
  );
}

/** Bold, italic, inline code and citation chips inside one line of text. */
function inline(text: string, refs: Map<string, NodeRef>, keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\s][^*\n]*\*)|(\[\[n_[A-Za-z0-9]+\]\])/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    const key = `${keyBase}-${i++}`;
    if (m[1]) out.push(<code key={key}>{tok.slice(1, -1)}</code>);
    else if (m[2]) out.push(<strong key={key}>{inline(tok.slice(2, -2), refs, key)}</strong>);
    else if (m[3]) out.push(<em key={key}>{inline(tok.slice(1, -1), refs, key)}</em>);
    else {
      const id = tok.slice(2, -2);
      out.push(<Chip key={key} id={id} refs={refs} />);
    }
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function Markdown({ text, citations }: { text: string; citations: NodeRef[] }) {
  const refs = new Map(citations.map((c) => [c.id, c]));
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let k = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (line.startsWith('```')) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith('```')) body.push(lines[i++]);
      i++;
      blocks.push(
        <pre key={k++}>
          <code>{body.join('\n')}</code>
        </pre>,
      );
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) {
      blocks.push(
        <p key={k++} className="md-h">
          <strong>{inline(h[2], refs, `h${k}`)}</strong>
        </p>,
      );
      i++;
      continue;
    }
    const ul = /^\s*[-*+]\s+/;
    const ol = /^\s*\d+[.)]\s+/;
    if (ul.test(line) || ol.test(line)) {
      const ordered = ol.test(line);
      const re = ordered ? ol : ul;
      const items: string[] = [];
      while (i < lines.length && re.test(lines[i])) items.push(lines[i++].replace(re, ''));
      const lis = items.map((t, j) => <li key={j}>{inline(t, refs, `l${k}-${j}`)}</li>);
      blocks.push(ordered ? <ol key={k++}>{lis}</ol> : <ul key={k++}>{lis}</ul>);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !lines[i].startsWith('```') && !/^(#{1,4})\s+/.test(lines[i]) && !ul.test(lines[i]) && !ol.test(lines[i])) para.push(lines[i++]);
    blocks.push(
      <p key={k++}>
        {para.map((t, j) => (
          <Fragment key={j}>
            {j > 0 && <br />}
            {inline(t, refs, `p${k}-${j}`)}
          </Fragment>
        ))}
      </p>,
    );
  }
  return <div className="md">{blocks}</div>;
}
