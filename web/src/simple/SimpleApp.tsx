// Simple mode: four tabs (Talk, Inbox, Graph, More). A bottom bar on a phone, a left rail on a wide screen.
import { useEffect, useRef, useState } from 'react';
import { clearSelection } from '../actions.ts';
import { watchRuns } from '../runs.ts';
import { setState, setUiMode, useApp, type UiMode } from '../store.ts';
import { GraphTab } from './GraphTab.tsx';
import { InboxTab, useInboxCount } from './InboxTab.tsx';
import { MoreTab } from './MoreTab.tsx';
import { IngestSheet } from './IngestSheet.tsx';
import { PALETTE_KEY } from '../CommandPalette.tsx';
import { addAtLoad, applyInitialUrl, clearShared, goTab, onAddRequest, sharedAtLoad, TABS, useNav, type Tab } from './nav.ts';
import { NodeCard } from './NodeCard.tsx';
import { Icon, PATHS } from './parts.tsx';
import { TalkTab } from './TalkTab.tsx';

const LABEL: Record<Tab, string> = { talk: 'Talk', inbox: 'Inbox', graph: 'Graph', more: 'More' };

export function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const m = matchMedia(query);
    const f = () => setOn(m.matches);
    f();
    m.addEventListener('change', f);
    return () => m.removeEventListener('change', f);
  }, [query]);
  return on;
}

let started = false;

function Logo() {
  return (
    <svg viewBox="0 0 32 32" width="26" height="26" aria-hidden="true">
      <path d="M6 23 14 9l11 11" fill="none" stroke="#8d97b0" strokeWidth="1.3" />
      <circle cx="6" cy="23" r="3" fill="#78b7ff" />
      <circle cx="14" cy="9" r="2.8" fill="#f2cf72" />
      <circle cx="25" cy="20" r="2.3" fill="#63d2c6" />
    </svg>
  );
}

function RailSwitch() {
  const mode = useApp((s) => s.uiMode);
  const set = (m: UiMode) => () => setUiMode(m);
  return (
    <div className="seg ui-switch" role="group" aria-label="Interface" data-testid="ui-switch" data-mode={mode}>
      <button type="button" data-testid="ui-simple" aria-pressed={mode === 'simple'} onClick={set('simple')}>
        Simple
      </button>
      <button type="button" data-testid="ui-full" aria-pressed={mode === 'full'} onClick={set('full')}>
        Full
      </button>
    </div>
  );
}

export function SimpleApp() {
  const { tab } = useNav();
  const wide = useMedia('(min-width: 900px)');
  const count = useInboxCount();
  const selectedId = useApp((s) => s.selectedId);
  const nodeCardId = useApp((s) => s.nodeCardId);
  // Something shared to Sidera from another app opens the add sheet, ready to send.
  // The Add shortcut on the home screen (?add=1) opens it empty, with the cursor in the box.
  const [shared, setShared] = useState<string | null>(() => sharedAtLoad() ?? (addAtLoad() ? '' : null));

  useEffect(() => {
    const stop = watchRuns();
    if (!started) {
      started = true;
      applyInitialUrl();
    }
    return stop;
  }, []);
  // "Add something" in the command palette opens the add sheet empty, unless it is already open.
  useEffect(() => onAddRequest(() => setShared((cur) => cur ?? '')), []);

  // Tapping a node anywhere (the map, a search result, a timeline row) opens its card.
  // (A selection left over from Full mode does not open a card when Simple mounts.)
  const seen = useRef(selectedId);
  useEffect(() => {
    if (selectedId && selectedId !== seen.current) setState({ nodeCardId: selectedId });
    seen.current = selectedId;
  }, [selectedId]);

  return (
    <div className={`shell ${wide ? 'wide' : ''}`} data-tab={tab} data-testid="simple">
      <nav className="tabbar" aria-label="Sections">
        {wide && (
          <div className="rail-brand">
            <Logo />
            <span>Sidera</span>
          </div>
        )}
        {TABS.map((t) => (
          <button key={t} type="button" className={`tab-btn ${tab === t ? 'active' : ''}`} data-tab={t} data-testid={`tab-${t}`} aria-current={tab === t ? 'page' : undefined} onClick={() => goTab(t)}>
            <span className="tab-ico">
              <Icon d={PATHS[t]} size={24} />
              {t === 'inbox' && count > 0 && (
                <span className="count" data-testid="inbox-badge" aria-label={`${count} waiting`}>
                  {count}
                </span>
              )}
            </span>
            <span className="tab-label">{LABEL[t]}</span>
          </button>
        ))}
        {wide && (
          <button
            type="button"
            className="tab-btn rail-search"
            data-testid="open-palette"
            title={`Find a node or an action (${PALETTE_KEY} or /)`}
            onClick={() => setState({ paletteOpen: true })}
          >
            <span className="tab-ico">
              <Icon d={PATHS.search} size={22} />
            </span>
            <span className="tab-label">Search</span>
          </button>
        )}
        {wide && <div className="rail-end"><RailSwitch /></div>}
      </nav>
      <main className="shell-main">
        <div className="pane" hidden={tab !== 'talk'}>
          <TalkTab />
        </div>
        <div className="pane" hidden={tab !== 'inbox'}>
          <InboxTab />
        </div>
        {tab === 'graph' && (
          <div className="pane graph-pane">
            <GraphTab />
          </div>
        )}
        <div className="pane" hidden={tab !== 'more'}>
          <MoreTab />
        </div>
      </main>
      {shared !== null && (
        <IngestSheet
          initialText={shared}
          focusText={shared === ''}
          onClose={() => {
            clearShared();
            setShared(null);
          }}
        />
      )}
      {nodeCardId && (
        <NodeCard
          key={nodeCardId}
          id={nodeCardId}
          onClose={() => {
            setState({ nodeCardId: null });
            clearSelection();
          }}
        />
      )}
    </div>
  );
}
