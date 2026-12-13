// Review: what the AI proposes, to be accepted, edited or discarded.
import { useEffect, useMemo, useState } from 'react';
import type { Change, Op, Proposal, ProposalItem, ProposalSummary, Status } from '../../../shared/types.ts';
import { api, errorMessage, isCode } from '../api.ts';
import { acceptProposal, answerProposal, conflictText, discardProposal, goView, proposalChanged, undoChange } from '../actions.ts';
import { Lock, opTouchesHidden } from '../Lock.tsx';
import { DUE_KINDS } from '../dueText.ts';
import { notify, setState, useApp } from '../store.ts';
import { Empty, ErrorBox, Loading, PanelHeader, plural, timeAgo, useAsync } from '../ui.tsx';

const GROUPS: { id: ProposalItem['group']; title: string }[] = [
  { id: 'node', title: 'New nodes' },
  { id: 'edit', title: 'Edits' },
  { id: 'link', title: 'Links' },
  { id: 'entry', title: 'Log entries' },
];

const STATUS_TEXT: Record<string, string> = {
  running: 'Reading',
  questions: 'Has questions',
  ready: 'Ready to review',
  accepted: 'Accepted',
  discarded: 'Discarded',
  failed: 'Failed',
};

export function Review() {
  const openId = useApp((s) => s.proposalId);
  const version = useApp((s) => s.proposalsVersion);
  const list = useAsync(() => api.proposals(50), [version]);

  useEffect(() => {
    const t = setInterval(() => list.reload(), 5000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (list.data) setState({ pendingCount: list.data.filter((p) => p.status === 'ready' || p.status === 'questions').length });
  }, [list.data]);
  // Open the newest proposal waiting for a decision when nothing is open yet.
  useEffect(() => {
    if (!openId && list.data && list.data.length) {
      const first = list.data.find((p) => p.status === 'ready' || p.status === 'questions' || p.status === 'running') ?? list.data[0];
      setState({ proposalId: first.id });
    }
  }, [openId, list.data]);

  const sorted = useMemo(() => [...(list.data ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [list.data]);

  return (
    <div className="view">
      <PanelHeader title="Review" />
      {list.loading && !list.data && <Loading what="Loading proposals" />}
      {list.error && <ErrorBox message={list.error} onRetry={list.reload} />}
      {list.data && sorted.length === 0 && (
        <Empty>
          Nothing to review. Paste text in the <button type="button" className="linklike" onClick={() => goView('inbox')}>Inbox</button> and the proposal will appear here.
        </Empty>
      )}
      {sorted.length > 0 && (
        <ul className="proposal-list" aria-label="Proposals">
          {sorted.map((p) => (
            <ProposalRow key={p.id} p={p} active={p.id === openId} />
          ))}
        </ul>
      )}
      {openId && <ProposalDetail key={openId} id={openId} onChanged={list.reload} />}
    </div>
  );
}

function ProposalRow({ p, active }: { p: ProposalSummary; active: boolean }) {
  return (
    <li>
      <button type="button" className={`prow ${active ? 'active' : ''}`} aria-current={active} onClick={() => setState({ proposalId: p.id })}>
        <span className="t">{p.sourceTitle || (p.kind === 'capture' ? 'Quick capture' : 'Proposal')}</span>
        <span className={`badge ${p.status}`}>{STATUS_TEXT[p.status] ?? p.status}</span>
        <span className="muted">
          {p.kind} · {plural(p.itemCount, 'item')} · {timeAgo(p.createdAt)}
        </span>
      </button>
    </li>
  );
}

function ProposalDetail({ id, onChanged }: { id: string; onChanged: () => void }) {
  const version = useApp((s) => s.proposalsVersion);
  const written = useApp((s) => s.writes[id] ?? null);
  const q = useAsync(() => api.proposal(id), [id, version]);
  const p = q.data;
  const status = p?.status;

  useEffect(() => {
    if (status !== 'running') return;
    const t = setInterval(() => q.reload(), 1000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  const prev = useMemoPrev(status);
  useEffect(() => {
    if (prev === 'running' && status && status !== 'running') {
      void proposalChanged();
      onChanged();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  if (q.error && !p) return <ErrorBox message={q.error} onRetry={q.reload} />;
  if (!p) return <Loading what="Loading the proposal" />;
  return (
    <section className="proposal" data-testid="proposal" data-status={p.status} aria-label={`Proposal: ${p.sourceTitle}`}>
      <div className="proposal-head">
        <h3>{p.sourceTitle || 'Proposal'}</h3>
        <span className={`badge ${p.status}`}>{STATUS_TEXT[p.status] ?? p.status}</span>
      </div>
      <div className="muted small-text">
        {p.kind} · {p.profile ? `read by ${p.profile}` : ''} · {timeAgo(p.createdAt)}
        {p.usage ? ` · ${p.usage.inputTokens.toLocaleString()} in, ${p.usage.outputTokens.toLocaleString()} out` : ''}
      </div>
      {p.status === 'running' && <Running p={p} />}
      {p.status === 'failed' && <Failed p={p} onDiscard={() => void discardIt(p, q.setData, onChanged)} />}
      {p.status === 'questions' && <Questions p={p} onUpdate={q.setData} />}
      {p.status === 'ready' && <Ready key={p.id} p={p} onUpdate={(np) => { q.setData(np); onChanged(); }} />}
      {p.status === 'accepted' && <Accepted changeId={written?.change.id ?? p.changeId} change={written?.change ?? null} undone={written?.undone ?? false} />}
      {p.status === 'discarded' && <p className="muted">You discarded this proposal. Nothing was written.</p>}
    </section>
  );
}

function useMemoPrev<T>(v: T): T | undefined {
  const [state, setStateLocal] = useState<{ cur: T; prev: T | undefined }>({ cur: v, prev: undefined });
  if (state.cur !== v) setStateLocal({ cur: v, prev: state.cur });
  return state.prev;
}

async function discardIt(p: Proposal, set: (p: Proposal | null) => void, onChanged: () => void) {
  try {
    set(await discardProposal(p.id));
    onChanged();
  } catch (e) {
    notify('error', `Could not discard. ${errorMessage(e)}`);
  }
}

function Running({ p }: { p: Proposal }) {
  const pr = p.progress;
  return (
    <div className="running" role="status" aria-live="polite">
      <div>
        <span className="spinner" aria-hidden="true" /> {pr?.step ? pr.step : 'Reading…'}
      </div>
      {pr && pr.total > 0 && (
        <>
          <progress value={pr.done} max={pr.total} aria-label="Progress" />
          <span className="muted small-text">
            {pr.done} of {pr.total}
          </span>
        </>
      )}
    </div>
  );
}

function Failed({ p, onDiscard }: { p: Proposal; onDiscard: () => void }) {
  return (
    <div>
      <div className="state error" role="alert">
        <span>
          Reading this text did not work. {p.error || 'The AI stopped without saying why.'} Nothing was written. Check the profile in{' '}
          <button type="button" className="linklike" onClick={() => goView('settings')}>
            Settings
          </button>{' '}
          and try again.
        </span>
      </div>
      <div className="row end">
        <button type="button" className="btn" onClick={onDiscard}>
          Dismiss
        </button>
      </div>
    </div>
  );
}

function Questions({ p, onUpdate }: { p: Proposal; onUpdate: (p: Proposal) => void }) {
  const [answers, setAnswers] = useState<Record<string, string>>(() => Object.fromEntries(p.questions.map((q) => [q.id, q.answer ?? ''])));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const go = async () => {
    setBusy(true);
    setErr(null);
    try {
      const filled = Object.fromEntries(Object.entries(answers).filter(([, v]) => v.trim()));
      onUpdate(await answerProposal(p.id, filled));
    } catch (e) {
      setErr(errorMessage(e));
      setBusy(false);
    }
  };
  return (
    <form
      className="stack questions"
      onSubmit={(e) => {
        e.preventDefault();
        void go();
      }}
    >
      <p>
        <strong>Before proposing anything, the AI needs to know:</strong>
      </p>
      {p.questions.map((q) => (
        <label key={q.id}>
          <span className="q">{q.question}</span>
          <textarea rows={2} value={answers[q.id] ?? ''} onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })} placeholder="Your answer (leave empty to skip)" />
        </label>
      ))}
      {err && (
        <div className="state error" role="alert">
          {err}
        </div>
      )}
      <div className="row end">
        <button type="submit" className="btn primary" disabled={busy}>
          {busy ? 'Sending…' : 'Continue'}
        </button>
      </div>
    </form>
  );
}

function Ready({ p, onUpdate }: { p: Proposal; onUpdate: (p: Proposal) => void }) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set(p.items.filter((i) => i.selected).map((i) => i.id)));
  const [edits, setEdits] = useState<Record<string, Op>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState<'accept' | 'discard' | null>(null);
  const [err, setErr] = useState<string | null>(null);

  if (p.items.length === 0) {
    return (
      <div>
        <p>The AI read the text and found nothing new to add. What it mentions is already in the graph.</p>
        <div className="row end">
          <button type="button" className="btn" disabled={busy !== null} onClick={() => void discardIt(p, (np) => np && onUpdate(np), () => undefined)}>
            Dismiss
          </button>
        </div>
      </div>
    );
  }

  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const setGroup = (group: ProposalItem['group'], on: boolean) =>
    setSelected((s) => {
      const n = new Set(s);
      for (const i of p.items) if (i.group === group) on ? n.add(i.id) : n.delete(i.id);
      return n;
    });

  const chosen = p.items.filter((i) => selected.has(i.id));
  const accept = async () => {
    setBusy('accept');
    setErr(null);
    try {
      const ids = chosen.map((i) => i.id);
      const sent: Record<string, Op> = {};
      for (const id of ids) if (edits[id]) sent[id] = edits[id];
      const r = await acceptProposal(p, ids, sent);
      onUpdate(r.proposal);
    } catch (e) {
      setErr(`Nothing was written. ${errorMessage(e)}`);
      setBusy(null);
    }
  };
  const discard = async () => {
    setBusy('discard');
    try {
      onUpdate(await discardProposal(p.id));
    } catch (e) {
      setErr(errorMessage(e));
      setBusy(null);
    }
  };

  return (
    <div className="ready">
      {GROUPS.map((g) => {
        const items = p.items.filter((i) => i.group === g.id);
        if (!items.length) return null;
        const on = items.filter((i) => selected.has(i.id)).length;
        return (
          <fieldset key={g.id} className="group">
            <legend>
              {g.title} <span className="muted">({on}/{items.length})</span>
            </legend>
            <div className="row group-tools">
              <button type="button" className="linklike" onClick={() => setGroup(g.id, true)}>
                Select all
              </button>
              <button type="button" className="linklike" onClick={() => setGroup(g.id, false)}>
                Select none
              </button>
            </div>
            <ul className="items">
              {items.map((it) => (
                <li key={it.id} className={`item ${selected.has(it.id) ? 'on' : ''}`}>
                  <div className="item-main">
                    <input type="checkbox" id={`it-${it.id}`} checked={selected.has(it.id)} onChange={() => toggle(it.id)} />
                    <label htmlFor={`it-${it.id}`} className="item-label">
                      {it.label}
                      {opTouchesHidden(it.op) && <Lock />}
                      {edits[it.id] && <span className="badge edited">edited</span>}
                    </label>
                    <button type="button" className="linklike" aria-expanded={editing === it.id} onClick={() => setEditing(editing === it.id ? null : it.id)}>
                      {editing === it.id ? 'Done' : 'Edit'}
                    </button>
                  </div>
                  {it.quote && <blockquote className="quote">{it.quote}</blockquote>}
                  {it.reason && <div className="reason">{it.reason}</div>}
                  {editing === it.id && <OpEditor op={edits[it.id] ?? it.op} onChange={(op) => setEdits({ ...edits, [it.id]: op })} />}
                </li>
              ))}
            </ul>
          </fieldset>
        );
      })}
      {err && (
        <div className="state error" role="alert">
          {err}
        </div>
      )}
      <div className="sticky-actions">
        <button type="button" className="btn" disabled={busy !== null} onClick={() => void discard()}>
          {busy === 'discard' ? 'Discarding…' : 'Discard'}
        </button>
        <button type="button" className="btn primary" disabled={busy !== null || chosen.length === 0} onClick={() => void accept()}>
          {busy === 'accept' ? 'Writing…' : `Accept selected (${chosen.length})`}
        </button>
      </div>
    </div>
  );
}

function Accepted({ changeId, change, undone }: { changeId: string | null; change: Change | null; undone: boolean }) {
  const [state0, setLocal] = useState<'idle' | 'busy' | 'undone'>('idle');
  const state = undone ? 'undone' : state0;
  const [err, setErr] = useState<string | null>(null);
  const c = change;
  return (
    <div className="state ok" role="status">
      <div>
        <strong>{state === 'undone' ? 'Undone.' : 'Written.'}</strong>{' '}
        {c ? (
          <>
            {c.summary}. {plural(c.counts.nodes, 'node')}, {plural(c.counts.links, 'link')} and {plural(c.counts.entries, 'entry', 'entries')} were added or changed.
          </>
        ) : (
          'This proposal was accepted earlier.'
        )}
      </div>
      {err && <div className="error-text">{err}</div>}
      {changeId && state !== 'undone' && (
        <div className="row end">
          <button
            type="button"
            className="btn"
            disabled={state === 'busy'}
            onClick={async () => {
              setLocal('busy');
              setErr(null);
              try {
                await undoChange(changeId);
                setLocal('undone');
                notify('ok', 'Undone. The change was reversed in one step.');
              } catch (e) {
                setErr(isCode(e, 'conflict') ? conflictText() : errorMessage(e));
                setLocal('idle');
              }
            }}
          >
            {state === 'busy' ? 'Undoing…' : 'Undo this change'}
          </button>
        </div>
      )}
    </div>
  );
}

const STATUS_OPTIONS: (Status | '')[] = ['', 'active', 'paused', 'done', 'rejected'];

function OpEditor({ op, onChange }: { op: Op; onChange: (op: Op) => void }) {
  const meta = useApp((s) => s.meta);
  if (op.op === 'createNode') {
    return (
      <div className="editor">
        <label>
          Title
          <input value={op.title} onChange={(e) => onChange({ ...op, title: e.target.value })} />
        </label>
        <label>
          Kind
          <input list="review-kinds" value={op.kind} onChange={(e) => onChange({ ...op, kind: e.target.value })} />
          <datalist id="review-kinds">
            {(meta?.kinds ?? []).map((k) => (
              <option key={k.kind} value={k.kind} />
            ))}
          </datalist>
        </label>
        <label>
          Status
          <select value={op.status ?? ''} onChange={(e) => onChange({ ...op, status: (e.target.value || null) as Status | null })}>
            {STATUS_OPTIONS.map((s) => (
              <option key={s} value={s}>
                {s || 'none'}
              </option>
            ))}
          </select>
        </label>
        {(DUE_KINDS.includes(op.kind) || op.due) && (
          <label>
            Due date
            <input type="date" value={op.due ?? ''} onChange={(e) => onChange({ ...op, due: e.target.value || null })} />
          </label>
        )}
        <label>
          Notes
          <textarea rows={3} value={op.notes ?? ''} onChange={(e) => onChange({ ...op, notes: e.target.value })} />
        </label>
      </div>
    );
  }
  if (op.op === 'updateNode') {
    const patch = op.patch;
    const set = (k: keyof typeof patch, v: string | null) => onChange({ ...op, patch: { ...patch, [k]: v } });
    return (
      <div className="editor">
        {'title' in patch && (
          <label>
            Title
            <input value={patch.title ?? ''} onChange={(e) => set('title', e.target.value)} />
          </label>
        )}
        {'kind' in patch && (
          <label>
            Kind
            <input value={patch.kind ?? ''} onChange={(e) => set('kind', e.target.value)} />
          </label>
        )}
        {'status' in patch && (
          <label>
            Status
            <select value={patch.status ?? ''} onChange={(e) => set('status', e.target.value || null)}>
              {STATUS_OPTIONS.map((s) => (
                <option key={s} value={s}>
                  {s || 'none'}
                </option>
              ))}
            </select>
          </label>
        )}
        {'due' in patch && (
          <label>
            Due date
            <input type="date" value={patch.due ?? ''} onChange={(e) => set('due', e.target.value || null)} />
          </label>
        )}
        {'notes' in patch && (
          <label>
            Notes
            <textarea rows={4} value={patch.notes ?? ''} onChange={(e) => set('notes', e.target.value)} />
          </label>
        )}
      </div>
    );
  }
  if (op.op === 'createLink') {
    return (
      <div className="editor">
        <label>
          Type
          <input value={op.type} onChange={(e) => onChange({ ...op, type: e.target.value.trim().replace(/[\s-]+/g, '_').toUpperCase() })} />
        </label>
        <label>
          Note
          <input value={op.note ?? ''} onChange={(e) => onChange({ ...op, note: e.target.value })} />
        </label>
      </div>
    );
  }
  if (op.op === 'addEntry') {
    return (
      <div className="editor">
        <label>
          Date
          <input type="date" value={op.date} onChange={(e) => onChange({ ...op, date: e.target.value })} />
        </label>
        <label>
          Text
          <input value={op.text} onChange={(e) => onChange({ ...op, text: e.target.value })} />
        </label>
        <div className="row">
          <label className="grow">
            Number
            <input
              inputMode="decimal"
              value={op.value ?? ''}
              onChange={(e) => {
                const v = e.target.value.trim();
                onChange({ ...op, value: v === '' || Number.isNaN(Number(v)) ? null : Number(v) });
              }}
            />
          </label>
          <label className="grow">
            Unit
            <input value={op.unit ?? ''} onChange={(e) => onChange({ ...op, unit: e.target.value || null })} />
          </label>
        </div>
      </div>
    );
  }
  return <div className="muted small-text">This item cannot be edited, only accepted or left out.</div>;
}
