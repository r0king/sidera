// "Sort into groups": offered on an area or group with many nodes filed straight under it. The AI
// suggests groups; the person reviews them in the Inbox like any other proposal.
import { useState } from 'react';
import type { NodeDetail } from '../../shared/types.ts';
import { api, errorMessage, isCode } from './api.ts';
import { goView, proposalChanged } from './actions.ts';
import { KindIcon } from './KindIcon.tsx';
import { getState, notify } from './store.ts';
import { goTab } from './simple/nav.ts';

/** Matches MIN_TO_ORGANISE on the server. */
const MIN = 6;
/** Below this the card stays quiet: a plain link instead of a call to action. */
const CROWDED = 15;

export function directMembers(d: NodeDetail): number {
  return d.links.filter((l) => l.direction === 'in' && l.type === 'PART_OF' && l.other.kind !== 'area' && l.other.kind !== 'group').length;
}

export function OrganiseCard({ detail }: { detail: NodeDetail }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const n = detail.node;
  if (n.kind !== 'area' && n.kind !== 'group') return null;
  const count = directMembers(detail);
  if (count < MIN) return null;
  const groups = detail.links.filter((l) => l.direction === 'in' && l.type === 'PART_OF' && l.other.kind === 'group').length;

  const start = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api.organise(n.id);
      await proposalChanged();
      const open = () => (getState().uiMode === 'simple' ? goTab('inbox') : goView('inbox'));
      notify('ok', `Sorting ${n.title}. The groups will wait in your Inbox for you to check.`, { label: 'Open Inbox', run: open });
    } catch (e) {
      setErr(isCode(e, 'no_provider') ? 'Set up an AI provider for reading text first (More → Settings).' : errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={`organise-card${count >= CROWDED ? ' crowded' : ''}`} data-testid="organise-card">
      <span className="oc-icon" aria-hidden="true">
        <KindIcon kind="group" size={20} />
      </span>
      <div className="oc-text">
        <strong>
          {count} things sit straight under {n.title}
        </strong>
        <span className="muted small-text">
          {groups ? `It has ${groups} ${groups === 1 ? 'group' : 'groups'} already. ` : ''}
          Claude can sort them into groups. You check the groups before anything moves, and it can be undone.
        </span>
        {err && <span className="error-text small-text">{err}</span>}
      </div>
      <button type="button" className="btn small" data-testid="organise" disabled={busy} onClick={() => void start()}>
        {busy ? 'Starting…' : 'Sort into groups'}
      </button>
    </section>
  );
}
