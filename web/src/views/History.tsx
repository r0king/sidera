// History: every change, who made it, and undo.
import { useState } from 'react';
import type { Actor, Change } from '../../../shared/types.ts';
import { api, errorMessage, isCode } from '../api.ts';
import { conflictText, undoChange } from '../actions.ts';
import { notify } from '../store.ts';
import { Empty, ErrorBox, Loading, PanelHeader, plural, timeAgo, useAsync } from '../ui.tsx';

const WHO: Record<Actor, string> = { user: 'You', ai: 'The AI', setup: 'Setup' };

export function History() {
  const q = useAsync(() => api.changes(100, 0), []);
  const [busy, setBusy] = useState<string | null>(null);
  const [errs, setErrs] = useState<Record<string, string>>({});

  const undo = async (c: Change) => {
    setBusy(c.id);
    setErrs((e) => ({ ...e, [c.id]: '' }));
    try {
      await undoChange(c.id);
      notify('ok', `Undid: ${c.summary}`);
      q.reload();
    } catch (e) {
      setErrs((x) => ({ ...x, [c.id]: isCode(e, 'conflict') ? conflictText() : `Could not undo. ${errorMessage(e)}` }));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="view">
      <PanelHeader title="History">
        <button type="button" className="btn small" onClick={q.reload}>
          Refresh
        </button>
      </PanelHeader>
      {q.loading && !q.data && <Loading what="Loading history" />}
      {q.error && <ErrorBox message={q.error} onRetry={q.reload} />}
      {q.data && q.data.length === 0 && <Empty>No changes yet. Everything you or the AI writes will be listed here, and can be undone.</Empty>}
      <ul className="rows changes">
        {(q.data ?? []).map((c) => (
          <li key={c.id} className={`change ${c.undone ? 'undone' : ''}`}>
            <div className="change-top">
              <span className={`who ${c.actor}`}>{WHO[c.actor] ?? c.actor}</span>
              <span className="muted">{timeAgo(c.createdAt)}</span>
              {c.undone && <span className="badge discarded">Undone{c.undoneAt ? ` ${timeAgo(c.undoneAt)}` : ''}</span>}
            </div>
            <div className="summary">{c.summary}</div>
            <div className="change-bottom">
              <span className="muted small-text">
                {plural(c.counts.nodes, 'node')} · {plural(c.counts.links, 'link')} · {plural(c.counts.entries, 'entry', 'entries')}
              </span>
              {!c.undone && (
                <button type="button" className="btn small" disabled={busy !== null} onClick={() => void undo(c)}>
                  {busy === c.id ? 'Undoing…' : 'Undo'}
                </button>
              )}
            </div>
            {errs[c.id] && (
              <div className="state error" role="alert">
                {errs[c.id]}
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
