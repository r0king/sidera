// Timeline: what is still to do by due date, then recent log entries from every node, grouped by day, with filters and paging.
import { useMemo, useState } from 'react';
import { api } from '../api.ts';
import { openNode, selectNode, today } from '../actions.ts';
import { dueDay, dueWords } from '../dueText.ts';
import { KindIcon } from '../KindIcon.tsx';
import { useApp } from '../store.ts';
import { Empty, ErrorBox, Loading, PanelHeader, dayLabel, fmtNumber, useAsync, usePaged } from '../ui.tsx';

const PAGE = 100;

export function Timeline() {
  const version = useApp((s) => s.dataVersion);
  const meta = useApp((s) => s.meta);
  const [areaId, setAreaId] = useState('');
  const [kind, setKind] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [showDates, setShowDates] = useState(false);

  const day = today();
  const list = usePaged(
    (offset, limit) =>
      api.timeline({
        areaId: areaId || undefined,
        kind: kind || undefined,
        from: from || undefined,
        to: to || undefined,
        limit,
        offset,
      }),
    PAGE,
    [areaId, kind, from, to, version],
    (e) => e.id,
  );
  // Everything open with a date, however far off.
  const due = useAsync(() => api.due({ date: day, days: 3650 }), [version, day]);
  const toDo = useMemo(() => {
    const raw = due.data?.items ?? [];
    if (!areaId && !kind && !from && !to) return raw;
    return raw.filter((d) => {
      if (areaId && (areaId === 'none' ? d.node.areaId !== null : d.node.areaId !== areaId)) return false;
      if (kind && d.node.kind !== kind) return false;
      if (from && d.due < from) return false;
      if (to && d.due > to) return false;
      return true;
    });
  }, [due.data, areaId, kind, from, to]);

  const days = useMemo(() => {
    const by = new Map<string, typeof list.items>();
    for (const e of [...list.items].sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt))) {
      const group = by.get(e.date);
      if (group) group.push(e);
      else by.set(e.date, [e]);
    }
    return [...by.entries()];
  }, [list.items]);

  const kinds = useMemo(() => [...(meta?.kinds ?? [])].sort((a, b) => a.kind.localeCompare(b.kind)), [meta?.kinds]);
  const filtered = !!(areaId || kind || from || to);
  const datesOpen = showDates || !!(from || to);
  const clearFilters = () => {
    setAreaId('');
    setKind('');
    setFrom('');
    setTo('');
    setShowDates(false);
  };

  return (
    <div className="view">
      <PanelHeader title="Timeline">
        <button
          type="button"
          className="btn small"
          onClick={() => {
            list.reload();
            due.reload();
          }}
        >
          Refresh
        </button>
      </PanelHeader>
      <div className="list-filters" data-testid="timeline-filters">
        <div className="tl-filter-row">
          <select aria-label="Filter by area" data-testid="timeline-area" value={areaId} onChange={(e) => setAreaId(e.target.value)}>
            <option value="">All areas</option>
            {(meta?.areas ?? []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.title}
              </option>
            ))}
            <option value="none">No area</option>
          </select>
          <select aria-label="Filter by kind" data-testid="timeline-kind" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">All kinds</option>
            {kinds.map((k) => (
              <option key={k.kind} value={k.kind}>
                {k.kind}
              </option>
            ))}
          </select>
          <button
            type="button"
            className={`btn small ${datesOpen ? 'on' : ''}`}
            aria-expanded={datesOpen}
            data-testid="timeline-dates-btn"
            onClick={() => setShowDates((v) => !v)}
          >
            Dates
          </button>
          {filtered && (
            <button type="button" className="btn small quiet" data-testid="timeline-clear" onClick={clearFilters}>
              Clear
            </button>
          )}
        </div>
        {datesOpen && (
          <div className="tl-dates">
            <label className="tl-date">
              <span className="muted small-text">From</span>
              <input type="date" aria-label="From date" data-testid="timeline-from" value={from} onChange={(e) => setFrom(e.target.value)} />
            </label>
            <label className="tl-date">
              <span className="muted small-text">To</span>
              <input type="date" aria-label="To date" data-testid="timeline-to" value={to} onChange={(e) => setTo(e.target.value)} />
            </label>
          </div>
        )}
      </div>
      {list.loading && list.items.length === 0 && <Loading what="Loading the timeline" />}
      {list.error && list.items.length === 0 && <ErrorBox message={list.error} onRetry={list.reload} />}
      {toDo.length > 0 && (
        <section className="tl-due" data-testid="timeline-due">
          <h3>Still to do, by due date</h3>
          <ul className="rows">
            {toDo.map((d) => (
              <li key={d.node.id}>
                <button type="button" className="tl-entry" data-testid="timeline-due-row" data-id={d.node.id} onClick={() => openNode(d.node.id)}>
                  <span className="t">
                    <KindIcon kind={d.node.kind} size={14} className="inline" /> {d.node.title}
                  </span>
                  <span className="muted kind">{dueDay(d.due, day)}</span>
                  <span className={`text${d.daysLeft < 0 ? ' due-late' : ''}`}>{dueWords(d.due, day)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {due.error && <ErrorBox message={`Could not load due dates. ${due.error}`} onRetry={due.reload} />}
      {!list.loading && !list.error && days.length === 0 && (
        <Empty>
          {filtered ? (
            <>
              No log entries match these filters.{' '}
              <button type="button" className="linklike" onClick={clearFilters}>
                Clear filters
              </button>
            </>
          ) : (
            'No log entries yet. Add one from a node, or use quick capture in the Inbox.'
          )}
        </Empty>
      )}
      {days.map(([date, entries]) => (
        <section key={date} className="tl-day">
          <h3>{dayLabel(date)}</h3>
          <ul className="rows">
            {entries.map((e) => (
              <li key={e.id}>
                <button type="button" className="tl-entry" data-testid="timeline-entry" onClick={() => void selectNode(e.nodeId)}>
                  <span className="t">{e.nodeTitle}</span>
                  <span className="muted kind">{e.nodeKind}</span>
                  <span className="text">{e.text}</span>
                  {e.value !== null && (
                    <span className="num">
                      {fmtNumber(e.value)} {e.unit ?? ''}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {list.error && list.items.length > 0 && <ErrorBox message={list.error} onRetry={list.loadMore} />}
      {list.hasMore && (
        <div className="load-more">
          <button type="button" className="btn" data-testid="timeline-more" disabled={list.loadingMore} onClick={list.loadMore}>
            {list.loadingMore ? 'Loading…' : 'Load more'}
          </button>
        </div>
      )}
    </div>
  );
}
