// A search box with a result list. Used by the map toolbar, the link box, merge and path finding.
import { useEffect, useId, useRef, useState, type Ref } from 'react';
import type { GraphNode, SearchHit } from '../../shared/types.ts';
import { api, errorMessage } from './api.ts';
import { isHiddenFromAi, Lock } from './Lock.tsx';
import { KindIcon } from './KindIcon.tsx';
import { areaColour } from './store.ts';

export function NodePicker(props: {
  onPick: (node: GraphNode) => void;
  placeholder?: string;
  label: string;
  inputId?: string;
  exclude?: string[];
  /** Clear the box after a pick (map search) instead of showing the chosen title. */
  clearOnPick?: boolean;
  autoFocus?: boolean;
  inputRef?: Ref<HTMLInputElement>;
  className?: string;
}) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const ticket = useRef(0);
  const box = useRef<HTMLDivElement>(null);
  const skip = useRef(false);

  useEffect(() => {
    if (skip.current) {
      skip.current = false;
      return;
    }
    const term = q.trim();
    if (!term) {
      setHits(null);
      setError(null);
      setBusy(false);
      return;
    }
    const mine = ++ticket.current;
    setBusy(true);
    const ctl = new AbortController();
    const t = setTimeout(() => {
      api.search(term, 12, ctl.signal).then(
        (r) => {
          if (ticket.current !== mine) return;
          setHits(r);
          setError(null);
          setBusy(false);
          setActive(0);
        },
        (e) => {
          if (ticket.current !== mine || (e instanceof DOMException && e.name === 'AbortError')) return;
          setError(errorMessage(e));
          setBusy(false);
        },
      );
    }, 250);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [q]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  const shown = (hits ?? []).filter((h) => !props.exclude?.includes(h.node.id));
  const pick = (h: SearchHit) => {
    props.onPick(h.node);
    setOpen(false);
    if (props.clearOnPick) {
      skip.current = true;
      setQ('');
      setHits(null);
    } else {
      skip.current = true;
      setQ(h.node.title);
    }
  };
  const showList = open && q.trim() !== '';

  return (
    <div className={`picker ${props.className ?? ''}`} ref={box}>
      <input
        id={props.inputId}
        ref={props.inputRef}
        type="search"
        autoComplete="off"
        autoFocus={props.autoFocus}
        aria-label={props.label}
        placeholder={props.placeholder ?? 'Search nodes'}
        role="combobox"
        aria-expanded={showList}
        aria-controls={listId}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive((a) => Math.min(a + 1, shown.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === 'Enter' && shown[active]) {
            e.preventDefault();
            pick(shown[active]);
          } else if (e.key === 'Escape') {
            if (q || open) {
              e.stopPropagation();
              setQ('');
              setOpen(false);
              (e.target as HTMLInputElement).blur();
            }
          }
        }}
      />
      {showList && (
        <ul className="picker-list" id={listId} role="listbox">
          {busy && <li className="picker-note">Searching…</li>}
          {error && <li className="picker-note error">{error}</li>}
          {!busy && !error && shown.length === 0 && <li className="picker-note">No matches.</li>}
          {shown.map((h, i) => (
            <li key={h.node.id + (h.entry?.id ?? '')} role="option" aria-selected={i === active}>
              <button type="button" className={i === active ? 'active' : ''} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(h)}>
                <span className="t">
                  <span className="kind-glyph" style={{ color: areaColour(h.node.areaId) }} aria-hidden="true">
                    <KindIcon kind={h.node.kind} size={15} />
                  </span>
                  {h.node.title}
                  {isHiddenFromAi(h.node) && <Lock />}
                </span>
                <span className="k">{h.node.kind}</span>
                {h.snippet && <span className="s">{h.snippet}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
