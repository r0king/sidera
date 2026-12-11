// The cards in Simple mode's feed. They read and write the same state as the Full views (store, actions, chat).
import { useState, type ReactNode } from 'react';
import type { Change, Proposal, ProposalItem, ProposalSummary } from '../../../shared/types.ts';
import { api, errorMessage, isCode } from '../api.ts';
import { acceptProposal, answerProposal, conflictText, discardProposal, goView, openReview, undoChange } from '../actions.ts';
import { Lock, opTouchesHidden } from '../Lock.tsx';
import { notify, useApp } from '../store.ts';
import { goTab } from './nav.ts';
import { fmtNumber, plural, timeAgo, useAsync } from '../ui.tsx';
import { KindIcon } from '../KindIcon.tsx';

export function Card({ kind, label, tone, children, aside, pid }: { kind: string; label: string; tone?: string; children: ReactNode; aside?: ReactNode; pid?: string }) {
  return (
    <article className={`card feed-card ${tone ?? ''}`} data-card={kind} data-pid={pid}>
      <header className="card-head">
        <span className={`pill ${tone ?? ''}`}>{label}</span>
        <span className="grow" />
        {aside}
      </header>
      {children}
    </article>
  );
}

export function ReadingCard({ s }: { s: ProposalSummary }) {
  const pr = s.progress;
  return (
    <Card pid={s.id} kind="reading" label="Reading" tone="busy" aside={<span className="muted small-text">{timeAgo(s.createdAt)}</span>}>
      <h3 className="card-title">{s.sourceTitle || (s.kind === 'capture' ? 'Quick capture' : 'Your text')}</h3>
      <div className="reading" role="status" aria-live="polite">
        <span className="spinner" aria-hidden="true" /> {pr?.step ? pr.step : 'Reading…'}
      </div>
      {pr && pr.total > 0 && (
        <div className="progress-row">
          <progress value={pr.done} max={pr.total} aria-label="Progress" />
          <span className="muted small-text">
            {pr.done} of {pr.total}
          </span>
        </div>
      )}
    </Card>
  );
}

export function FailedCard({ s }: { s: ProposalSummary }) {
  const [busy, setBusy] = useState(false);
  return (
    <Card pid={s.id} kind="failed" label="Did not work" tone="bad">
      <p>
        Reading <strong>{s.sourceTitle || 'your text'}</strong> did not work. {s.error || 'The AI stopped without saying why.'} Nothing was written.
      </p>
      <div className="card-actions">
        <button type="button" className="btn quiet" onClick={() => goView('settings')}>
          Check Settings
        </button>
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await discardProposal(s.id);
            } catch (e) {
              notify('error', `Could not dismiss. ${errorMessage(e)}`);
              setBusy(false);
            }
          }}
        >
          Dismiss
        </button>
      </div>
    </Card>
  );
}

export function QuestionsCard({ s }: { s: ProposalSummary }) {
  const version = useApp((st) => st.proposalsVersion);
  const q = useAsync(() => api.proposal(s.id), [s.id, s.status, s.updatedAt, version]);
  const p = q.data;
  return (
    <Card pid={s.id} kind="questions" label="Needs your answers" tone="ask" aside={<span className="muted small-text">{timeAgo(s.createdAt)}</span>}>
      <h3 className="card-title">{s.sourceTitle || 'Your text'}</h3>
      {!p && !q.error && <p className="muted">Loading the questions…</p>}
      {q.error && !p && <p className="error-text">{q.error}</p>}
      {p && p.status === 'questions' && <QuestionForm p={p} />}
    </Card>
  );
}

function QuestionForm({ p }: { p: Proposal }) {
  const [answers, setAnswers] = useState<Record<string, string>>(() => Object.fromEntries(p.questions.map((x) => [x.id, x.answer ?? ''])));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <form
      className="stack"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setErr(null);
        try {
          await answerProposal(p.id, Object.fromEntries(Object.entries(answers).filter(([, v]) => v.trim())));
        } catch (x) {
          setErr(errorMessage(x));
          setBusy(false);
        }
      }}
    >
      <p className="muted">Before proposing anything, the AI would like to know:</p>
      {p.questions.map((x) => (
        <label key={x.id} className="q-block">
          <span className="q">{x.question}</span>
          <textarea rows={2} value={answers[x.id] ?? ''} onChange={(e) => setAnswers({ ...answers, [x.id]: e.target.value })} placeholder="Your answer (leave empty to skip)" />
        </label>
      ))}
      {err && <div className="error-text">{err}</div>}
      <div className="card-actions">
        <button type="submit" className="btn primary" disabled={busy}>
          {busy ? 'Sending…' : 'Continue'}
        </button>
      </div>
    </form>
  );
}

export const GROUP_ORDER: ProposalItem['group'][] = ['node', 'edit', 'link', 'entry'];
export const GROUP_TAG: Record<ProposalItem['group'], string> = { node: 'New', edit: 'Edit', link: 'Link', entry: 'Log' };

export function itemTag(it: ProposalItem): string {
  if (it.replacesLinkIds?.length) return 'Move';
  if (it.op.op === 'createNode' && it.op.kind === 'group') return 'Group';
  return GROUP_TAG[it.group];
}

/** "13 new things, 15 connections, 3 log entries" */
export function describeItems(items: ProposalItem[]): string {
  const moves = items.filter((i) => i.replacesLinkIds?.length).length;
  if (moves) {
    const groups = items.filter((i) => i.op.op === 'createNode').length;
    return [groups ? plural(groups, 'new group') : '', `${plural(moves, 'node')} moved into groups`].filter(Boolean).join(', ');
  }
  const n = (g: ProposalItem['group']) => items.filter((i) => i.group === g).length;
  const parts: string[] = [];
  if (n('node')) parts.push(`${n('node')} new ${n('node') === 1 ? 'thing' : 'things'}`);
  if (n('edit')) parts.push(plural(n('edit'), 'edit'));
  if (n('link')) parts.push(plural(n('link'), 'connection'));
  if (n('entry')) parts.push(`${n('entry')} log ${n('entry') === 1 ? 'entry' : 'entries'}`);
  return parts.join(', ');
}

export function ReviewCard({ s }: { s: ProposalSummary }) {
  const version = useApp((st) => st.proposalsVersion);
  const q = useAsync(() => api.proposal(s.id), [s.id, s.status, s.updatedAt, version]);
  const p = q.data;
  return (
    <Card pid={s.id} kind="review" label="Ready to review" tone="go" aside={<span className="muted small-text">{timeAgo(s.createdAt)}</span>}>
      {!p && !q.error && <p className="muted">Loading what was found…</p>}
      {q.error && !p && <p className="error-text">{q.error}</p>}
      {p && p.status === 'ready' && <ReviewBody key={p.id} p={p} />}
      {p && p.status !== 'ready' && <p className="muted">This changed in the meantime. Refreshing…</p>}
    </Card>
  );
}

function ReviewBody({ p }: { p: Proposal }) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set(p.items.filter((i) => i.selected).map((i) => i.id)));
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<'all' | 'some' | 'discard' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // An organise checklist is already in reading order: each group, then what moves into it.
  const items = p.kind === 'organise' ? p.items : [...p.items].sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group));

  if (p.items.length === 0) {
    return (
      <>
        <p>
          The AI read <em>{p.sourceTitle || 'your text'}</em> and found nothing new to add. What it mentions is already in the graph.
        </p>
        <div className="card-actions">
          <button type="button" className="btn" onClick={() => void discardProposal(p.id)}>
            Dismiss
          </button>
        </div>
      </>
    );
  }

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
  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  return (
    <>
      <p className="lead" data-testid="review-sentence">
        {p.kind === 'organise' ? (
          <>
            <em>{p.sourceTitle}</em>: {describeItems(p.items)}. Untick anything that belongs where it is.
          </>
        ) : (
          <>
            {describeItems(p.items)} from <em>{p.sourceTitle || 'your text'}</em>
          </>
        )}
      </p>
      <button type="button" className="linklike disclose" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {open ? 'Hide the items' : `Look through the ${p.items.length} items`}
        <span className="muted"> · {selected.size} ticked</span>
      </button>
      {open && (
        <ul className="checklist" data-testid="checklist">
          {items.map((it) => (
            <li key={it.id} className={selected.has(it.id) ? '' : 'off'}>
              <label>
                <input type="checkbox" checked={selected.has(it.id)} onChange={() => toggle(it.id)} />
                <span className="tag">{itemTag(it)}</span>
                <span className="lbl-text">
                  {it.op.op === 'createNode' && <KindIcon kind={it.op.kind} size={14} className="inline" />}
                  {it.label}
                  {opTouchesHidden(it.op) && <Lock />}
                </span>
              </label>
              {it.quote && <blockquote className="quote">{it.quote}</blockquote>}
            </li>
          ))}
        </ul>
      )}
      {err && (
        <div className="state error" role="alert">
          {err}
        </div>
      )}
      <div className="card-actions">
        <button type="button" className="btn quiet" onClick={() => openReview(p.id)}>
          Review in detail
        </button>
        <span className="grow" />
        <button
          type="button"
          className="btn danger-quiet"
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
          {busy === 'discard' ? 'Discarding…' : 'Discard'}
        </button>
        <button type="button" className="btn" disabled={busy !== null || selected.size === 0} onClick={() => void run('some')}>
          {busy === 'some' ? 'Writing…' : `Accept selected (${selected.size})`}
        </button>
        <button type="button" className="btn primary" disabled={busy !== null} onClick={() => void run('all')}>
          {busy === 'all' ? 'Writing…' : 'Accept all'}
        </button>
      </div>
    </>
  );
}

export function DoneCard({ s, change, undone }: { s: ProposalSummary; change: Change; undone: boolean }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const c = change.counts;
  const parts = [
    c.nodes ? `${c.nodes} ${c.nodes === 1 ? 'node' : 'nodes'}` : '',
    c.links ? plural(c.links, 'link') : '',
    c.entries ? plural(c.entries, 'log entry', 'log entries') : '',
  ].filter(Boolean);
  return (
    <Card pid={s.id} kind="done" label={undone ? 'Undone' : 'Added'} tone={undone ? '' : 'ok'}>
      {undone ? (
        <p>
          Undone. Nothing from <em>{s.sourceTitle || 'that text'}</em> is in your graph now.
        </p>
      ) : (
        <p data-testid="done-text">
          Written to your graph: {parts.join(', ') || 'the accepted changes'} from <em>{s.sourceTitle || 'your text'}</em>.
        </p>
      )}
      {err && <div className="error-text">{err}</div>}
      {!undone && (
        <div className="card-actions">
          <button
            type="button"
            className="btn"
            data-testid="undo-card"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setErr(null);
              try {
                await undoChange(change.id);
              } catch (e) {
                setErr(isCode(e, 'conflict') ? conflictText() : errorMessage(e));
                setBusy(false);
              }
            }}
          >
            {busy ? 'Undoing…' : 'Undo'}
          </button>
        </div>
      )}
    </Card>
  );
}

export function ActivityCard() {
  const dataVersion = useApp((s) => s.dataVersion);
  const proposalsVersion = useApp((s) => s.proposalsVersion);
  const q = useAsync(() => api.changes(6, 0), [dataVersion, proposalsVersion]);
  const [busy, setBusy] = useState<string | null>(null);
  const list = (q.data ?? []).filter((c) => c.actor !== 'setup').slice(0, 5);
  if (!q.data && !q.error) return null;
  if (list.length === 0) return null;
  return (
    <Card kind="activity" label="Recent activity">
      <ul className="activity" data-testid="activity">
        {list.map((c) => (
          <li key={c.id} className={c.undone ? 'undone' : ''}>
            <span className={`who-dot ${c.actor}`} title={c.actor === 'ai' ? 'The AI wrote this' : 'You wrote this'} aria-hidden="true" />
            <span className="sum">{c.summary}</span>
            <span className="muted small-text when">{timeAgo(c.createdAt)}</span>
            {c.undone ? (
              <span className="muted small-text">undone</span>
            ) : (
              <button
                type="button"
                className="btn quiet small"
                disabled={busy !== null}
                onClick={async () => {
                  setBusy(c.id);
                  try {
                    await undoChange(c.id);
                    notify('ok', `Undid: ${c.summary}`);
                  } catch (e) {
                    notify('error', isCode(e, 'conflict') ? conflictText() : `Could not undo. ${errorMessage(e)}`);
                  } finally {
                    setBusy(null);
                  }
                }}
              >
                Undo
              </button>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function EmptyCard() {
  return (
    <article className="card feed-card empty-card" data-card="empty" data-testid="empty-state">
      <h3 className="card-title">Start with one thing</h3>
      <p>
        Sidera keeps your life as a map of connected things. Tell it about your week in Talk, or paste something with the plus button. The AI proposes what to add, and nothing is saved until you accept it.
      </p>
      <div className="card-actions">
        <button type="button" className="btn primary" onClick={() => goTab('talk')}>
          Open Talk
        </button>
      </div>
    </article>
  );
}

export { fmtNumber };
