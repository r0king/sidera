// History: every change, who made it, filtering, paging and undo.
import { useEffect, useState } from 'react';
import type { Actor, Change } from '../../../shared/types.ts';
import { api, errorMessage, isCode } from '../api.ts';
import { conflictText, undoChange } from '../actions.ts';
import { notify, useApp } from '../store.ts';
import { Empty, ErrorBox, Loading, PanelHeader, plural, timeAgo, usePaged } from '../ui.tsx';

const PAGE = 50;
const WHO: Record<Actor, string> = { user: 'You', ai: 'The AI', setup: 'Setup' };
const ACTORS: { value: '' | Actor; label: string }[] = [
  { value: '', label: 'All' },
  { value: 'user', label: 'You' },
  { value: 'ai', label: 'The AI' },
  { value: 'setup', label: 'Setup' },
];

export function History() {
  const dataVersion = useApp((s) => s.dataVersion);
  const [actor, setActor] = useState<'' | Actor>('');
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [errs, setErrs] = useState<Record<string, string>>({});

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setDebounced('');
      return;
    }
    const t = setTimeout(() => setDebounced(trimmed), 220);
    return () => clearTimeout(t);
  }, [query]);

  const list = usePaged(
    (offset, limit) => api.changes({ actor: actor || undefined, q: debounced || undefined, limit, offset }),
    PAGE,
    [actor, debounced, dataVersion],
    (c) => c.id,
  );

  const filtered = actor !== '' || debounced !== '';
  const clearFilters = () => {
    setActor('');
    setQuery('');
    setDebounced('');
  };

  const undo = async (c: Change) => {
    setBusy(c.id);
    setErrs((e) => ({ ...e, [c.id]: '' }));
    try {
      const undone = await undoChange(c.id);
      list.setItems((prev) => prev.map((x) => (x.id === c.id ? undone : x)));
      notify('ok', `Undid: ${c.summary}`);
    } catch (e) {
      setErrs((x) => ({ ...x, [c.id]: isCode(e, 'conflict') ? conflictText() : `Could not undo. ${errorMessage(e)}` }));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="view">
      <PanelHeader title="History">
        <button type="button" className="btn small" onClick={list.reload}>
          Refresh
        </button>
      </PanelHeader>
      <div className="list-filters" data-testid="history-filters">
        <input
          type="search"
          aria-label="Search changes"
          placeholder="Search changes…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          data-testid="history-search"
        />
        <div className="seg filter-seg" role="group" aria-label="Who made the change">
          {ACTORS.map((a) => (
            <button
              key={a.value || 'all'}
              type="button"
              data-testid={`history-actor-${a.value || 'all'}`}
              aria-pressed={actor === a.value}
              onClick={() => setActor(a.value)}
            >
              {a.label}
            </button>
          ))}
        </div>
      </div>
      {list.loading && list.items.length === 0 && <Loading what="Loading history" />}
      {list.error && list.items.length === 0 && <ErrorBox message={list.error} onRetry={list.reload} />}
      {!list.loading && !list.error && list.items.length === 0 && (
        <Empty>
          {filtered ? (
            <>
              No changes match.{' '}
              <button type="button" className="linklike" onClick={clearFilters}>
                Clear filters
              </button>
            </>
          ) : (
            'No changes yet. Everything you or the AI writes will be listed here, and can be undone.'
          )}
        </Empty>
      )}
      <ul className="rows changes">
        {list.items.map((c) => (
          <li key={c.id} className={`change ${c.undone ? 'undone' : ''}`} data-testid="history-row" data-actor={c.actor}>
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
      {list.error && list.items.length > 0 && <ErrorBox message={list.error} onRetry={list.loadMore} />}
      {list.hasMore && (
        <div className="load-more">
          <button type="button" className="btn" data-testid="history-more" disabled={list.loadingMore} onClick={list.loadMore}>
            {list.loadingMore ? 'Loading…' : 'Load more'}
          </button>
        </div>
      )}
    </div>
  );
}
