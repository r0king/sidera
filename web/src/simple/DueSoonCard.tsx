// "Due soon" in the Inbox: open tasks and issues that are overdue or due within a week, with Done, a week
// later and Drop. All three are ordinary changes (in History, undoable).
import { useEffect, useState } from 'react';
import type { DueThing, Op } from '../../../shared/types.ts';
import { api, errorMessage, isCode } from '../api.ts';
import { commit, conflictText, openNode, today, undoChange } from '../actions.ts';
import { dueDay, dueWords, laterDate } from '../dueText.ts';
import { KindIcon } from '../KindIcon.tsx';
import { notify, useApp } from '../store.ts';
import { plural, useAsync } from '../ui.tsx';
import { Card } from './cards.tsx';

/** Rows shown before "Show more". */
const FIRST = 5;

type Action = 'done' | 'later' | 'drop';

export function DueSoonCard() {
  const dataVersion = useApp((s) => s.dataVersion);
  const day = today();
  const [tick, setTick] = useState(0);
  const q = useAsync(() => api.due({ date: day }), [dataVersion, tick, day]);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  // Rows acted on, hidden at once while the list reloads.
  const [gone, setGone] = useState<Set<string>>(new Set());
  const list = q.data;
  // A fresh list already leaves out what was acted on, and brings back anything undone elsewhere.
  useEffect(() => setGone(new Set()), [list]);

  if (!list) return null;
  const items = list.items.filter((d) => !gone.has(d.node.id));
  if (items.length === 0) return null;
  const shown = all ? items : items.slice(0, FIRST);
  const hiddenCount = list.total - list.items.length;

  async function act(d: DueThing, action: Action) {
    const { id, title } = d.node;
    // A week later, counted from today when it is already overdue.
    const next = laterDate(d.due > day ? d.due : day, 7);
    const change: { summary: string; said: string; patch: Extract<Op, { op: 'updateNode' }>['patch'] } =
      action === 'done'
        ? { summary: `Marked "${title}" done`, said: `Marked "${title}" done.`, patch: { status: 'done' } }
        : action === 'drop'
          ? { summary: `Dropped "${title}"`, said: `Dropped "${title}".`, patch: { status: 'rejected' } }
          : { summary: `Moved "${title}" to ${dueDay(next, day)}`, said: `"${title}" is now due ${dueDay(next, day)}.`, patch: { due: next } };
    setBusy(id);
    try {
      const result = await commit(change.summary, [{ op: 'updateNode', id, patch: change.patch }]);
      if (action !== 'later') setGone((g) => new Set(g).add(id));
      setTick((t) => t + 1);
      notify('ok', change.said, {
        label: 'Undo',
        run: () => {
          void undoChange(result.change.id).then(
            () => setTick((t) => t + 1),
            (e) => notify('error', isCode(e, 'conflict') ? conflictText() : `Could not undo. ${errorMessage(e)}`),
          );
        },
      });
    } catch (e) {
      notify('error', `Could not change "${title}". ${errorMessage(e)}`);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card kind="due-soon" label="Due soon" aside={<span className="muted small-text">{plural(list.total, 'thing')}</span>}>
      <div data-testid="due-soon-card" className="stale">
        <p className="muted stale-lead">Overdue, or due in the next {list.days} days.</p>
        <ul className="stale-rows">
          {shown.map((d) => (
            <li key={d.node.id} className="stale-row" data-testid="due-row" data-id={d.node.id}>
              <button type="button" className="stale-open" onClick={() => openNode(d.node.id)}>
                <KindIcon kind={d.node.kind} size={15} className="otd-icon" />
                <span className="otd-text">
                  <span className="otd-title">{d.node.title}</span>
                  <span className={`otd-sub${d.daysLeft < 0 ? ' due-late' : ''}`}>
                    {d.node.kind.charAt(0).toUpperCase() + d.node.kind.slice(1)} · {dueWords(d.due, day)}
                  </span>
                </span>
              </button>
              <div className="stale-actions">
                <button type="button" className="btn small" data-testid="due-done" disabled={busy !== null} onClick={() => void act(d, 'done')}>
                  Done
                </button>
                <button type="button" className="btn small quiet" data-testid="due-later" disabled={busy !== null} onClick={() => void act(d, 'later')}>
                  +1 week
                </button>
                <button type="button" className="btn small quiet" data-testid="due-drop" disabled={busy !== null} onClick={() => void act(d, 'drop')}>
                  Drop
                </button>
              </div>
            </li>
          ))}
        </ul>
        {items.length > FIRST && (
          <button type="button" className="btn small quiet stale-all" data-testid="due-all" onClick={() => setAll((v) => !v)}>
            {all ? 'Show fewer' : `Show ${items.length - FIRST} more`}
          </button>
        )}
        {all && hiddenCount > 0 && <p className="muted small-text">And {plural(hiddenCount, 'more thing')} not listed here.</p>}
      </div>
    </Card>
  );
}
