// More: the schedule, AI settings, the other views, installing the app, and the way back to the Full workspace.
import { useState, type ReactNode } from 'react';
import { goView } from '../actions.ts';
import { promptInstall, useInstall } from '../pwa.ts';
import { setUiMode } from '../store.ts';
import { Digest } from '../views/Digest.tsx';
import { History } from '../views/History.tsx';
import { Timeline } from '../views/Timeline.tsx';
import { goMore, goTab, useNav, type MoreView } from './nav.ts';
import { Icon, PATHS, TabHeader } from './parts.tsx';
import { ScheduleEditor } from './Schedule.tsx';
import { PrivacyCard } from '../PrivacyCard.tsx';
import { SecurityCard } from '../SecurityCard.tsx';
import { ExportBox } from '../ExportBox.tsx';

const TITLES: Record<MoreView, string> = { schedule: 'Schedule', digest: 'Digest', timeline: 'Timeline', history: 'History' };

export function MoreTab() {
  const { more } = useNav();
  if (more) {
    return (
      <section className="tab more sub" data-testid={`more-${more}`}>
        <TabHeader title={TITLES[more]} back={() => goMore(null)} />
        <div className="tab-scroll subpage">
          {more === 'schedule' && <ScheduleEditor sticky onRan={(c) => goTab(c.kind === 'talk' ? 'talk' : 'inbox')} />}
          {more === 'digest' && <Digest />}
          {more === 'timeline' && <Timeline />}
          {more === 'history' && <History />}
        </div>
      </section>
    );
  }
  return (
    <section className="tab more" data-testid="more">
      <TabHeader title="More" />
      <div className="tab-scroll">
        <ul className="menu">
          <Row icon={PATHS.schedule} label="Schedule" sub="Check-ins, talking and notifications" testid="more-schedule" onClick={() => goMore('schedule')} />
          <Row icon={PATHS.settings} label="AI settings" sub="Profiles, keys and limits" testid="open-settings" onClick={() => goView('settings')} />
          <Row icon={PATHS.digest} label="Digest" sub="The week at a glance" testid="more-digest" onClick={() => goMore('digest')} />
          <Row icon={PATHS.timeline} label="Timeline" sub="Every log entry, by day" testid="more-timeline" onClick={() => goMore('timeline')} />
          <Row icon={PATHS.history} label="History" sub="Every change, with Undo" testid="more-history" onClick={() => goMore('history')} />
        </ul>
        <SecurityCard />
        <PrivacyCard />
        <ExportBox node={null} />
        <InstallCard />
        <ul className="menu">
          <Row icon={PATHS.full} label="Open the Full workspace" sub="The big map, side panels and every view" testid="more-full" onClick={() => setUiMode('full')} />
        </ul>
        <p className="about muted small-text">Sidera is a private life graph. It runs on your own computer, and what you write stays there except the text sent to the AI provider you chose.</p>
      </div>
    </section>
  );
}

function Row({ icon, label, sub, onClick, testid }: { icon: string; label: string; sub: string; onClick: () => void; testid: string }) {
  return (
    <li>
      <button type="button" className="menu-row" data-testid={testid} onClick={onClick}>
        <span className="menu-ico">
          <Icon d={icon} />
        </span>
        <span className="menu-text">
          <strong>{label}</strong>
          <span className="muted small-text">{sub}</span>
        </span>
        <span className="menu-go" aria-hidden="true">
          <Icon d={PATHS.chevron} size={18} />
        </span>
      </button>
    </li>
  );
}

function InstallCard() {
  const s = useInstall();
  const [note, setNote] = useState<string | null>(null);
  let body: ReactNode;
  if (s.standalone) body = <p data-testid="install-standalone">Sidera is installed. You are using the app now.</p>;
  else if (!s.secure) body = <p data-testid="install-insecure">Installing the app and notifications need the https address of Sidera, not the plain http one.</p>;
  else if (s.canPrompt)
    body = (
      <>
        <p className="muted">Put Sidera on your home screen so it opens like an app.</p>
        <button
          type="button"
          className="btn primary wide"
          data-testid="install-app"
          onClick={async () => {
            const r = await promptInstall();
            setNote(r === 'accepted' ? 'Installing…' : null);
          }}
        >
          Install app
        </button>
      </>
    );
  else if (s.iosHint)
    body = (
      <ol className="install-steps" data-testid="install-ios">
        <li>Tap the Share button in Safari.</li>
        <li>Choose Add to Home Screen.</li>
      </ol>
    );
  else body = <p className="muted">Your browser can install Sidera from its menu: look for Install app or Add to Home screen.</p>;
  return (
    <section className="s-card install" data-testid="install-card">
      <div className="s-text">
        <strong>Install app</strong>
      </div>
      {body}
      {note && <span className="muted small-text">{note}</span>}
    </section>
  );
}
