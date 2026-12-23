// The command palette: Ctrl+K (or / in Simple mode) opens one box that finds a node or runs an action, from any screen.
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { SearchHit } from '../../shared/types.ts';
import { goView, openNode, undoLast } from './actions.ts';
import { api, errorMessage } from './api.ts';
import { KindIcon } from './KindIcon.tsx';
import { isHiddenFromAi, Lock } from './Lock.tsx';
import { matchActions } from './paletteMatch.ts';
import { goMore, goTab, requestAdd } from './simple/nav.ts';
import { areaColour, getState, setState, setUiMode, useApp, type AppState, type ViewId } from './store.ts';

export const PALETTE_KEY = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘K' : 'Ctrl+K';

export interface PaletteAction {
  id: string;
  label: string;
  keywords?: string;
  run: () => void;
}

const FULL_VIEWS: { v: ViewId; label: string; keywords: string }[] = [
  { v: 'inbox', label: 'Open Inbox', keywords: 'waiting feed' },
  { v: 'review', label: 'Open Review', keywords: 'proposals checklist accept' },
  { v: 'ask', label: 'Open Ask', keywords: 'question answer chat' },
  { v: 'nodes', label: 'Browse nodes', keywords: 'list filter area kind status unlinked' },
  { v: 'timeline', label: 'Open Timeline', keywords: 'log entries days due dates overdue' },
  { v: 'history', label: 'Open History', keywords: 'changes undo' },
  { v: 'digest', label: 'Open Digest', keywords: 'week summary' },
  { v: 'settings', label: 'Open Settings', keywords: 'ai profiles keys model provider security password' },
];

/** What the palette offers in the current mode, in the order it lists them before anything is typed. */
export function paletteActions(s: AppState): PaletteAction[] {
  const undo: PaletteAction = { id: 'undo', label: 'Undo last change', keywords: 'revert back', run: () => void undoLast() };
  if (s.uiMode === 'simple') {
    return [
      { id: 'add', label: 'Add something', keywords: 'capture paste write note new file upload', run: () => requestAdd() },
      { id: 'tab-talk', label: 'Go to Talk', keywords: 'chat conversation ask question', run: () => goTab('talk') },
      { id: 'tab-inbox', label: 'Go to Inbox', keywords: 'review proposals waiting feed gone quiet stale due soon overdue', run: () => goTab('inbox') },
      { id: 'tab-graph', label: 'Go to Graph', keywords: 'map nodes', run: () => { setState({ graphView: 'map' }); goTab('graph'); } },
      { id: 'browse-nodes', label: 'Browse nodes', keywords: 'list filter area kind status unlinked', run: () => { setState({ graphView: 'list' }); goTab('graph'); } },
      { id: 'tab-more', label: 'Go to More', keywords: 'menu', run: () => goTab('more') },
      { id: 'more-schedule', label: 'Open Schedule', keywords: 'check-ins checkins notifications morning evening weekly', run: () => goMore('schedule') },
      { id: 'more-digest', label: 'Open Digest', keywords: 'week summary', run: () => goMore('digest') },
      { id: 'more-timeline', label: 'Open Timeline', keywords: 'log entries days due dates overdue', run: () => goMore('timeline') },
      { id: 'more-history', label: 'Open History', keywords: 'changes undo', run: () => goMore('history') },
      { id: 'settings', label: 'Open AI settings', keywords: 'profiles keys model provider limits', run: () => goView('settings') },
      undo,
      { id: 'ui-full', label: 'Switch to Full', keywords: 'workspace map panels mode', run: () => setUiMode('full') },
    ];
  }
  const list: PaletteAction[] = [
    { id: 'new-node', label: 'New node', keywords: 'create add', run: () => setState({ dialog: { kind: 'newNode', linkTo: getState().selectedId } }) },
    ...FULL_VIEWS.map((x) => ({ id: `view-${x.v}`, label: x.label, keywords: x.keywords, run: () => goView(x.v) })),
  ];
  if (s.view) list.push({ id: 'close-view', label: 'Close the side panel', keywords: 'hide', run: () => goView(null) });
  list.push(
    s.mode === '3d'
      ? { id: 'map-2d', label: 'Show the map in 2D', keywords: 'flat dimensions', run: () => setState({ mode: '2d' }) }
      : { id: 'map-3d', label: 'Show the map in 3D', keywords: 'space dimensions', run: () => setState({ mode: '3d' }) },
    s.focusMode
      ? { id: 'focus-off', label: 'Turn focus off', keywords: 'dim neighbours', run: () => setState({ focusMode: false }) }
      : { id: 'focus-on', label: 'Turn focus on', keywords: 'dim neighbours', run: () => setState({ focusMode: true }) },
  );
  const f = s.filters;
  if (f.areas.length + f.kinds.length + f.statuses.length) {
    list.push({ id: 'clear-filters', label: 'Clear filters', keywords: 'show everything', run: () => setState({ filters: { areas: [], kinds: [], statuses: [] } }) });
  }
  list.push(undo, { id: 'ui-simple', label: 'Switch to Simple', keywords: 'mode tabs', run: () => setUiMode('simple') });
  return list;
}

export function CommandPalette() {
  const open = useApp((s) => s.paletteOpen);
  return open ? <Palette /> : null;
}

type Row = { key: string; action: PaletteAction; hit?: undefined } | { key: string; hit: SearchHit; action?: undefined };

function Palette() {
  const uiMode = useApp((s) => s.uiMode);
  const view = useApp((s) => s.view);
  const mode = useApp((s) => s.mode);
  const focusMode = useApp((s) => s.focusMode);
  const filters = useApp((s) => s.filters);
  const actions = useMemo(() => paletteActions(getState()), [uiMode, view, mode, focusMode, filters]);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const prevFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    prevFocus.current = document.activeElement as HTMLElement | null;
    input.current?.focus();
  }, []);

  const term = q.trim();
  useEffect(() => {
    setActive(0);
    if (!term) {
      setHits(null);
      setBusy(false);
      setError(null);
      return;
    }
    setBusy(true);
    const ctl = new AbortController();
    const t = setTimeout(() => {
      api.search(term, 8, ctl.signal).then(
        (r) => {
          setHits(r);
          setError(null);
          setBusy(false);
        },
        (e) => {
          if (e instanceof DOMException && e.name === 'AbortError') return;
          setError(errorMessage(e));
          setBusy(false);
        },
      );
    }, 200);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [term]);

  const rows: Row[] = useMemo(() => {
    const acts = matchActions(term, actions, term ? 4 : Infinity).map((a) => ({ key: `a:${a.id}`, action: a }));
    const seen = new Set<string>();
    const nodes: Row[] = [];
    for (const h of hits ?? []) {
      if (seen.has(h.node.id)) continue;
      seen.add(h.node.id);
      nodes.push({ key: `n:${h.node.id}`, hit: h });
    }
    return [...acts, ...nodes];
  }, [term, actions, hits]);
  const firstNode = rows.findIndex((r) => r.hit);
  const cur = Math.min(active, Math.max(rows.length - 1, 0));

  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-row="${cur}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [cur]);

  const close = (restore: boolean) => {
    setState({ paletteOpen: false });
    if (restore) prevFocus.current?.focus?.();
  };
  const run = (r: Row | undefined) => {
    if (!r) return;
    close(false);
    if (r.action) r.action.run();
    else openNode(r.hit.node.id);
  };

  const optId = (i: number) => `${listId}-${i}`;
  const nothing = term && !busy && !error && rows.length === 0;

  return (
    <div className="modal-back palette-back" onMouseDown={(e) => e.target === e.currentTarget && close(true)}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Search and commands" data-testid="palette">
        <div className="palette-input">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
            <path d="M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM15.5 15.5 20 20" />
          </svg>
          <input
            ref={input}
            type="search"
            autoComplete="off"
            spellCheck={false}
            placeholder="Find a node or an action…"
            aria-label="Find a node or an action"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={rows.length ? optId(cur) : undefined}
            data-testid="palette-input"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActive(rows.length ? (cur + 1) % rows.length : 0);
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive(rows.length ? (cur - 1 + rows.length) % rows.length : 0);
              } else if (e.key === 'Enter') {
                e.preventDefault();
                run(rows[cur]);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                if (q) setQ('');
                else close(true);
              } else if (e.key === 'Tab') {
                e.preventDefault();
              }
            }}
          />
          <kbd className="palette-kbd">Esc</kbd>
        </div>
        <ul className="palette-list" id={listId} role="listbox" ref={list} aria-label="Results">
          {rows.map((r, i) => (
            <PaletteRow key={r.key} row={r} i={i} id={optId(i)} active={i === cur} heading={i === 0 && r.action ? 'Actions' : i === firstNode ? 'Nodes' : null} onHover={() => setActive(i)} onPick={() => run(r)} />
          ))}
          {term && busy && <li className="palette-note">Searching…</li>}
          {error && (
            <li className="palette-note error" role="alert">
              {error}
            </li>
          )}
          {nothing && <li className="palette-note">Nothing matches "{term}".</li>}
        </ul>
        <div className="palette-foot muted small-text">
          <span>↑ ↓ to move</span>
          <span>Enter to open</span>
          <span>{PALETTE_KEY} to open this from anywhere</span>
        </div>
      </div>
    </div>
  );
}

function PaletteRow(p: { row: Row; i: number; id: string; active: boolean; heading: string | null; onHover: () => void; onPick: () => void }) {
  const { row } = p;
  const body = row.action ? (
    <>
      <span className="t">{row.action.label}</span>
      <span className="k">action</span>
    </>
  ) : (
    <>
      <span className="t">
        <span className="kind-glyph" style={{ color: areaColour(row.hit.node.areaId) }} aria-hidden="true">
          <KindIcon kind={row.hit.node.kind} size={15} />
        </span>
        <span className="tt">{row.hit.node.title}</span>
        {isHiddenFromAi(row.hit.node) && <Lock />}
      </span>
      <span className="k">{row.hit.node.kind}</span>
      {row.hit.snippet && <span className="s">{row.hit.snippet}</span>}
    </>
  );
  return (
    <>
      {p.heading && (
        <li className="palette-head" role="presentation">
          {p.heading}
        </li>
      )}
      <li role="option" id={p.id} aria-selected={p.active} data-row={p.i}>
        <button
          type="button"
          tabIndex={-1}
          className={p.active ? 'active' : ''}
          data-testid={row.action ? `palette-action-${row.action.id}` : 'palette-node'}
          onMouseDown={(e) => e.preventDefault()}
          onMouseMove={p.active ? undefined : p.onHover}
          onClick={p.onPick}
        >
          {body}
        </button>
      </li>
    </>
  );
}
