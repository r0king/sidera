// Timeline: recent log entries from every node, grouped by day.
import { useMemo } from 'react';
import { api } from '../api.ts';
import { selectNode } from '../actions.ts';
import { Empty, ErrorBox, Loading, PanelHeader, dayLabel, fmtNumber, useAsync } from '../ui.tsx';

export function Timeline() {
  const q = useAsync(() => api.timeline({ limit: 300 }), []);
  const days = useMemo(() => {
    const by = new Map<string, NonNullable<typeof q.data>>();
    for (const e of [...(q.data ?? [])].sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt))) {
      const list = by.get(e.date);
      if (list) list.push(e);
      else by.set(e.date, [e]);
    }
    return [...by.entries()];
  }, [q.data]);
  return (
    <div className="view">
      <PanelHeader title="Timeline">
        <button type="button" className="btn small" onClick={q.reload}>
          Refresh
        </button>
      </PanelHeader>
      {q.loading && !q.data && <Loading what="Loading the timeline" />}
      {q.error && <ErrorBox message={q.error} onRetry={q.reload} />}
      {q.data && days.length === 0 && <Empty>No log entries yet. Add one from a node, or use quick capture in the Inbox.</Empty>}
      {days.map(([date, entries]) => (
        <section key={date} className="day">
          <h3>{dayLabel(date)}</h3>
          <ul className="rows">
            {entries.map((e) => (
              <li key={e.id}>
                <button type="button" className="tl-entry" onClick={() => void selectNode(e.nodeId)}>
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
    </div>
  );
}
