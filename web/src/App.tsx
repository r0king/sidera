import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { clearPath, clearSelection, closeSettings, goView, loadInitial, refreshProposals, undoLast } from './actions.ts';
import { CommandPalette } from './CommandPalette.tsx';
import { Dialogs } from './Dialogs.tsx';
import { MapView } from './MapView.tsx';
import { NodePanel } from './NodePanel.tsx';
import { SimpleApp } from './simple/SimpleApp.tsx';
import { SettingsSheet } from './simple/SettingsSheet.tsx';
import { StarField } from './StarField.tsx';
import { api, isReachable, onReachability } from './api.ts';
import { flushOutbox, useOutbox, watchOutbox } from './outbox.ts';
import { refreshRuns } from './runs.ts';
import { dismissToast, getState, setState, setUiMode, useApp, type UiMode, type ViewId } from './store.ts';
import { Toolbar } from './Toolbar.tsx';
import { plural } from './ui.tsx';
import { Ask } from './views/Ask.tsx';
import { Digest } from './views/Digest.tsx';
import { History } from './views/History.tsx';
import { Inbox } from './views/Inbox.tsx';
import { Nodes } from './views/Nodes.tsx';
import { Review } from './views/Review.tsx';
import { Settings } from './views/Settings.tsx';
import { Timeline } from './views/Timeline.tsx';

const ICONS: Record<ViewId, ReactNode> = {
  inbox: <path d="M3 13h5l1.5 3h5L16 13h5M3 13l2.5-8h13L21 13v6H3z" />,
  review: <path d="M5 12l4.5 4.5L19 7M4 4h16v16H4z" />,
  ask: <path d="M4 5h16v11H9l-5 4zM8 9h8M8 12h5" />,
  nodes: <path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01" />,
  timeline: <path d="M6 3v18M6 7h12M6 12h8M6 17h11" />,
  history: <path d="M4 12a8 8 0 1 0 3-6.2M4 4v4h4M12 8v4l3 2" />,
  digest: <path d="M5 20V10M12 20V4M19 20v-7" />,
  settings: <path d="M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2" />,
};
const LABELS: Record<ViewId, string> = { inbox: 'Inbox', review: 'Review', ask: 'Ask', nodes: 'Nodes', timeline: 'Timeline', history: 'History', digest: 'Digest', settings: 'Settings' };
const ORDER: ViewId[] = ['inbox', 'review', 'ask', 'nodes', 'timeline', 'history', 'digest', 'settings'];

function isTyping(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable;
}

function useKeyboard() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = getState();
      // Ctrl+K (Cmd+K on a Mac) opens the command palette from anywhere, even while typing.
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        if (s.dialog) return;
        e.preventDefault();
        setState({ paletteOpen: !s.paletteOpen });
        return;
      }
      if (e.key === 'Escape') {
        if (s.paletteOpen) setState({ paletteOpen: false });
        else if (s.dialog) setState({ dialog: null });
        else if (isTyping(e.target)) (e.target as HTMLElement).blur();
        else if (s.settingsOpen) closeSettings();
        else if (s.nodeCardId) setState({ nodeCardId: null });
        else if (s.selectedId) clearSelection();
        else if (s.pathIds.length) clearPath();
        return;
      }
      if (isTyping(e.target) || s.dialog || s.paletteOpen) return;
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        void undoLast();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      // Simple mode has no map search box, so / opens the palette there.
      if (s.uiMode === 'simple' && e.key === '/') {
        e.preventDefault();
        setState({ paletteOpen: true });
        return;
      }
      if (s.uiMode !== 'full') return;
      if (e.key === '/') {
        e.preventDefault();
        document.getElementById('map-search')?.focus();
      } else if (e.key === 'n') {
        e.preventDefault();
        setState({ dialog: { kind: 'newNode', linkTo: s.selectedId } });
      } else if (e.key === 'l' && s.selectedId) {
        e.preventDefault();
        setState({ linkRequest: s.linkRequest + 1 });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

function SidePanel({ view }: { view: ViewId }) {
  switch (view) {
    case 'inbox':
      return <Inbox />;
    case 'review':
      return <Review />;
    case 'ask':
      return <Ask />;
    case 'nodes':
      return <Nodes />;
    case 'timeline':
      return <Timeline />;
    case 'history':
      return <History />;
    case 'digest':
      return <Digest />;
    case 'settings':
      return <Settings />;
  }
}

function Toasts() {
  const toasts = useApp((s) => s.toasts);
  return (
    <div className="toasts" aria-live="polite" aria-atomic="false">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.tone}`} role={t.tone === 'error' ? 'alert' : 'status'}>
          <span>{t.text}</span>
          {t.action && (
            <button type="button" className="linklike" onClick={() => { t.action!.run(); dismissToast(t.id); }}>
              {t.action.label}
            </button>
          )}
          <button type="button" className="icon-btn small" aria-label="Dismiss" onClick={() => dismissToast(t.id)}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}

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

function ModeSwitch() {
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

function TopBar() {
  return (
    <header className="topbar">
      <div className="brand">
        <Logo />
        <span>Sidera</span>
      </div>
      <Toolbar />
      <div className="topbar-end">
        <ModeSwitch />
      </div>
    </header>
  );
}

function OfflineBanner() {
  const offline = useApp((s) => s.offline);
  const outbox = useOutbox();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setState({ offline: !isReachable() });
    return onReachability((ok) => setState({ offline: !ok }));
  }, []);
  if (!offline) return null;
  const queued = outbox.items.length;
  return (
    <div className="offline" role="alert" data-testid="offline">
      <span>
        <strong>Can't reach Sidera.</strong>{' '}
        {queued > 0
          ? `${plural(queued, 'note')} saved on this device to send when it's back.`
          : "You can still Add text — it will stay on this device until it's back."}
      </span>
      <button
        type="button"
        className="btn small"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await api.meta();
            void loadInitial();
            void refreshRuns();
            void flushOutbox({ manual: true });
          } catch {
            /* the banner stays */
          }
          setBusy(false);
        }}
      >
        {busy ? 'Trying…' : 'Try again'}
      </button>
    </div>
  );
}

function FullApp() {
  const view = useApp((s) => s.view);
  const selected = useApp((s) => s.selectedId);
  const pending = useApp((s) => s.pendingCount);
  const root = useRef<HTMLDivElement>(null);

  // Tell the map how much of it the floating panels cover, so it can centre on what is still visible.
  useLayoutEffect(() => {
    const measure = () => {
      const el = root.current;
      if (!el) return;
      const rail = el.querySelector<HTMLElement>('.rail');
      const side = el.querySelector<HTMLElement>('.side');
      const np = el.querySelector<HTMLElement>('.node-panel');
      const narrow = window.innerWidth <= 700;
      let l = rail && !narrow ? rail.offsetLeft + rail.offsetWidth + 12 : 0;
      if (side) l = Math.max(l, side.offsetLeft + side.offsetWidth + 12);
      const r = np ? np.offsetWidth + 24 : 0;
      const next = { l, r, t: 60, b: narrow ? 76 : 8 };
      const cur = getState().insets;
      if (cur.l !== next.l || cur.r !== next.r || cur.t !== next.t || cur.b !== next.b) setState({ insets: next });
    };
    measure();
    const t = setTimeout(measure, 60);
    window.addEventListener('resize', measure);
    return () => {
      clearTimeout(t);
      window.removeEventListener('resize', measure);
    };
  }, [view, selected]);

  const wide = view === 'settings';
  return (
    <div className={`full ${view ? 'has-side' : ''} ${selected ? 'has-node' : ''}`} ref={root} data-testid="full">
      <main className="stage">
        <MapView />
      </main>
      <nav className="rail float" aria-label="Views">
        {ORDER.map((v) => (
          <button
            key={v}
            type="button"
            className={`rail-btn ${view === v ? 'active' : ''}`}
            data-view={v}
            aria-pressed={view === v}
            title={LABELS[v]}
            onClick={() => goView(view === v ? null : v)}
          >
            <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              {ICONS[v]}
            </svg>
            <span>{LABELS[v]}</span>
            {v === 'review' && pending > 0 && (
              <span className="count" aria-label={`${pending} proposals waiting`} data-testid="review-badge">
                {pending}
              </span>
            )}
          </button>
        ))}
      </nav>
      {view && (
        <section key={view} className={`side float ${wide ? 'wide' : ''}`} aria-label={LABELS[view]} data-testid={`panel-${view}`}>
          <button type="button" className="icon-btn panel-close" aria-label={`Close ${LABELS[view]}`} title="Close this panel" onClick={() => goView(null)}>
            ×
          </button>
          <SidePanel view={view} />
        </section>
      )}
      {selected && <NodePanel />}
    </div>
  );
}

export function App() {
  const mode = useApp((s) => s.uiMode);
  const settingsOpen = useApp((s) => s.settingsOpen);
  useKeyboard();

  useEffect(() => {
    void loadInitial();
    const stopOutbox = watchOutbox();
    const t = setInterval(() => void refreshProposals(), 15000);
    return () => {
      stopOutbox();
      clearInterval(t);
    };
  }, []);
  useEffect(() => {
    document.documentElement.dataset.ui = mode;
  }, [mode]);

  return (
    <div className="app" data-ui={mode}>
      <StarField />
      {mode === 'full' && <TopBar />}
      <OfflineBanner />
      {mode === 'simple' ? <SimpleApp /> : <FullApp />}
      {mode === 'simple' && settingsOpen && <SettingsSheet />}
      <Dialogs />
      <CommandPalette />
      <Toasts />
    </div>
  );
}
