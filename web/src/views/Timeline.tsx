// Timeline: what is still to do by due date, then recent log entries from every node, grouped by day.
import { useMemo } from 'react';
import { api } from '../api.ts';
import { openNode, selectNode, today } from '../actions.ts';
import { dueDay, dueWords } from '../dueText.ts';
import { KindIcon } from '../KindIcon.tsx';
import { useApp } from '../store.ts';
import { Empty, ErrorBox, Loading, PanelHeader, dayLabel, fmtNumber, useAsync } from '../ui.tsx';

export function Timeline() {
  const q = useAsync(() => api.timeline({ limit: 300 }), []);
  const version = useApp((s) => s.dataVersion);
  const day = today();
  // Everything open with a date, however far off.
  const due = useAsync(() => api.due({ date: day, days: 3650 }), [version, day]);
  const toDo = due.data?.items ?? [];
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
        <button
          type="button"
          className="btn small"
          onClick={() => {
            q.reload();
            due.reload();
          }}
        >
          Refresh
        </button>
      </PanelHeader>
      {q.loading && !q.data && <Loading what="Loading the timeline" />}
      {q.error && <ErrorBox message={q.error} onRetry={q.reload} />}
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
      {q.data && days.length === 0 && <Empty>No log entries yet. Add one from a node, or use quick capture in the Inbox.</Empty>}
      {days.map(([date, entries]) => (
        <section key={date} className="tl-day">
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
