// Pieces of a conversation: what the AI wrote into the graph (with Undo) and what it proposes (a small checklist).
import { useState } from 'react';
import type { AppliedChange, Proposal } from '../../../shared/types.ts';
import { api, errorMessage, isCode } from '../api.ts';
import { acceptProposal, conflictText, discardProposal, undoChange } from '../actions.ts';
import { talkChat } from '../chat.ts';
import { useApp } from '../store.ts';
import { useAsync } from '../ui.tsx';
import { describeItems, GROUP_ORDER, itemTag } from './cards.tsx';
import { goTab } from './nav.ts';
import { Icon, PATHS } from './parts.tsx';

export function AppliedLine({ a, undone }: { a: AppliedChange; undone: boolean }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className={`applied ${undone ? 'undone' : ''}`} data-testid="applied">
      <span className="applied-ico" aria-hidden="true">
        <Icon d={undone ? PATHS.history : PATHS.check} size={16} />
      </span>
      <span className="applied-text">{undone ? `Undone: ${a.summary}` : a.summary}</span>
      {!undone && (
        <button
          type="button"
          className="btn small"
          data-testid="applied-undo"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setErr(null);
            try {
              await undoChange(a.changeId);
              talkChat.markUndone(a.changeId);
            } catch (e) {
              setErr(isCode(e, 'conflict') ? conflictText() : errorMessage(e));
              setBusy(false);
            }
          }}
        >
          {busy ? 'Undoing…' : 'Undo'}
        </button>
      )}
      {err && <div className="error-text applied-err">{err}</div>}
    </div>
  );
}

export function InlineProposal({ id }: { id: string }) {
  const version = useApp((s) => s.proposalsVersion);
  const write = useApp((s) => s.writes[id]);
  const q = useAsync(() => api.proposal(id), [id, version]);
  const p = q.data;
  if (write) return <WrittenLine id={id} />;
  if (!p) return q.error ? <div className="proposal-inline muted small-text">{q.error}</div> : null;
  if (p.status === 'running') return <div className="proposal-inline muted small-text"><span className="spinner" aria-hidden="true" /> Working out what to add…</div>;
  if (p.status === 'questions')
    return (
      <div className="proposal-inline">
        <span>The AI has a few questions first.</span>
        <button type="button" className="btn small" onClick={() => goTab('inbox')}>Answer in Inbox</button>
      </div>
    );
  if (p.status === 'accepted') return <div className="proposal-inline muted small-text">Accepted and written to your graph.</div>;
  if (p.status === 'discarded') return <div className="proposal-inline muted small-text">Dismissed. Nothing was written.</div>;
  if (p.status === 'failed') return <div className="proposal-inline muted small-text">That suggestion did not work. {p.error ?? ''}</div>;
  return <ProposalChecklist key={p.id} p={p} />;
}

function WrittenLine({ id }: { id: string }) {
  const w = useApp((s) => s.writes[id]);
  if (!w) return null;
  return <AppliedLine a={{ changeId: w.change.id, proposalId: id, summary: addedSummary(w.change.counts) }} undone={w.undone} />;
}

function ProposalChecklist({ p }: { p: Proposal }) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set(p.items.filter((i) => i.selected).map((i) => i.id)));
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<'all' | 'some' | 'discard' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const items = [...p.items].sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group));
  const shown = open ? items : items.slice(0, 3);
  if (p.items.length === 0) return <div className="proposal-inline muted small-text">Nothing new to add from that.</div>;
  const run = async (kind: 'all' | 'some') => {
    setBusy(kind);
    setErr(null);
    try {
      const ids = kind === 'all' ? p.items.map((i) => i.id) : p.items.filter((i) => selected.has(i.id)).map((i) => i.id);
      await acceptProposal(p, ids);
    } catch (e) {
      setErr(`Nothing was written. ${errorMessage(e)}`);
      setBusy(null);
    }
  };
  return (
    <div className="proposal-card" data-testid="proposal-inline">
      <p className="proposal-sum">Suggested: {describeItems(p.items)}</p>
      <ul className="checklist compact">
        {shown.map((it) => (
          <li key={it.id} className={selected.has(it.id) ? '' : 'off'}>
            <label>
              <input
                type="checkbox"
                checked={selected.has(it.id)}
                onChange={() =>
                  setSelected((s) => {
                    const n = new Set(s);
                    if (n.has(it.id)) n.delete(it.id);
                    else n.add(it.id);
                    return n;
                  })
                }
              />
              <span className="tag">{itemTag(it)}</span>
              <span className="lbl-text">{it.label}</span>
            </label>
          </li>
        ))}
      </ul>
      {err && <div className="error-text">{err}</div>}
      <div className="card-actions">
        <button type="button" className="btn quiet" onClick={() => setOpen((o) => !o)}>
          {open ? 'Fewer' : p.items.length > 3 ? `Review all ${p.items.length}` : 'Review'}
        </button>
        <span className="grow" />
        <button
          type="button"
          className="btn quiet"
          disabled={busy !== null}
          onClick={async () => {
            setBusy('discard');
            try {
              await discardProposal(p.id);
            } catch (e) {
              setErr(errorMessage(e));
              setBusy(null);
            }
          }}
        >
          Discard
        </button>
        {open && selected.size !== p.items.length && (
          <button type="button" className="btn" disabled={busy !== null || selected.size === 0} onClick={() => void run('some')}>
            Accept {selected.size}
          </button>
        )}
        <button type="button" className="btn primary" data-testid="proposal-accept-all" disabled={busy !== null} onClick={() => void run('all')}>
          {busy === 'all' ? 'Writing…' : 'Accept all'}
        </button>
      </div>
    </div>
  );
}

/** "Added 1 node, 2 links, 1 log entry", leaving out what is zero. */
function addedSummary(c: { nodes: number; links: number; entries: number }): string {
  const n = (count: number, one: string, many: string) => (count ? `${count} ${count === 1 ? one : many}` : '');
  const parts = [n(c.nodes, 'node', 'nodes'), n(c.links, 'link', 'links'), n(c.entries, 'log entry', 'log entries')].filter(Boolean);
  return parts.length ? 'Added ' + parts.join(', ') : 'Changes written';
}
