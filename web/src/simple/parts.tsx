// Small pieces shared by the Simple tabs.
import type { ReactNode } from 'react';

export function Icon({ d, size = 22 }: { d: string; size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

export const PATHS = {
  talk: 'M4 5.5h16v11H9.5L5 20.5v-4H4zM8 10h8M8 13h5',
  inbox: 'M3 13h5l1.5 3h5L16 13h5M3 13l2.5-8h13L21 13v6H3z',
  graph: 'M6 18a2.2 2.2 0 1 0 0-.01M18 7a2.2 2.2 0 1 0 0-.01M17 18a2.2 2.2 0 1 0 0-.01M7.7 16.6l8.6-8M8.3 18h6.6',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  plus: 'M12 5v14M5 12h14',
  send: 'M5 12l14-7-5 14-2.5-5.5z',
  clock: 'M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z',
  newTalk: 'M4 20l4-1 11-11-3-3L5 16zM14 6l3 3',
  back: 'M15 5l-7 7 7 7',
  chevron: 'M9 5l7 7-7 7',
  schedule: 'M7 3v3M17 3v3M4 9h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM8 14h3',
  settings: 'M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2',
  digest: 'M5 20V10M12 20V4M19 20v-7',
  timeline: 'M6 3v18M6 7h12M6 12h8M6 17h11',
  history: 'M4 12a8 8 0 1 0 3-6.2M4 4v4h4M12 8v4l3 2',
  install: 'M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19h14',
  full: 'M4 4h7v7H4zM13 4h7v4h-7zM13 11h7v9h-7zM4 14h7v6H4z',
  bell: 'M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20a2 2 0 0 0 4 0',
  check: 'M5 12l4.5 4.5L19 7',
  memory: 'M7 4h10v16l-5-3.5L7 20z',
  search: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM15.5 15.5 20 20',
  close: 'M6 6l12 12M18 6L6 18',
} as const;

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} className={`switch ${checked ? 'on' : ''}`} onClick={() => onChange(!checked)}>
      <span className="switch-knob" />
    </button>
  );
}

export function TabHeader({ title, sub, back, actions }: { title: string; sub?: string; back?: () => void; actions?: ReactNode }) {
  return (
    <header className="tab-head">
      {back && (
        <button type="button" className="icon-btn tab-back" aria-label="Back" data-testid="back" onClick={back}>
          <Icon d={PATHS.back} />
        </button>
      )}
      <div className="tab-titles">
        <h1>{title}</h1>
        {sub && <span className="muted small-text">{sub}</span>}
      </div>
      <div className="tab-actions">{actions}</div>
    </header>
  );
}
