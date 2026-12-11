// "Gone quiet" in the Inbox: open tasks and issues with nothing new for two weeks, with Done, Snooze and Drop.
// Done and Drop are ordinary status changes (in History, undoable); Snooze only hides the item for two weeks.
import { useEffect, useState } from 'react';
import type { StaleThing } from '../../../shared/types.ts';
import { api, errorMessage, isCode } from '../api.ts';
import { commit, conflictText, openNode, undoChange } from '../actions.ts';
import { KindIcon } from '../KindIcon.tsx';
import { notify, useApp } from '../store.ts';
import { plural, useAsync } from '../ui.tsx';
import { Card } from './cards.tsx';

/** Rows shown before "Show more". */
const FIRST = 3;

/** "2 weeks", "3 months", "a year". */
export function quietFor(days: number): string {
  if (days < 60) return plural(Math.max(2, Math.floor(days / 7)), 'week');
  if (days < 365) return plural(Math.floor(days / 30), 'month');
  const years = Math.floor(days / 365);
  return years === 1 ? 'a year' : plural(years, 'year');
}

type Action = 'done' | 'snooze' | 'drop';

export function StaleCard() {
  const dataVersion = useApp((s) => s.dataVersion);
  const [tick, setTick] = useState(0);
  const q = useAsync(() => api.stale(), [dataVersion, tick]);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  // Rows acted on, hidden at once while the list reloads.
  const [gone, setGone] = useState<Set<string>>(new Set());
  const list = q.data;
  // A fresh list already leaves out what was acted on, and brings back anything undone elsewhere.
  useEffect(() => setGone(new Set()), [list]);

  if (!list) return null;
  const items = list.items.filter((s) => !gone.has(s.node.id));
  if (items.length === 0) return null;
  const shown = all ? items : items.slice(0, FIRST);
  const hiddenCount = list.total - list.items.length;
  const reload = () => setTick((t) => t + 1);
  const hide = (id: string, on: boolean) =>
    setGone((g) => {
      const next = new Set(g);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  async function act(s: StaleThing, action: Action) {
    const { id, title } = s.node;
    setBusy(id);
    try {
      if (action === 'snooze') {
        await api.snooze(id);
        hide(id, true);
        notify('ok', `"${title}" is snoozed for 2 weeks.`, {
          label: 'Undo',
          run: () => {
            void api.unsnooze(id).then(
              () => {
                hide(id, false);
                reload();
              },
              (e) => notify('error', `Could not undo. ${errorMessage(e)}`),
            );
          },
        });
        reload();
      } else {
        const done = action === 'done';
        const result = await commit(`Marked "${title}" ${done ? 'done' : 'dropped'}`, [{ op: 'updateNode', id, patch: { status: done ? 'done' : 'rejected' } }]);
        hide(id, true);
        notify('ok', done ? `Marked "${title}" done.` : `Dropped "${title}".`, {
          label: 'Undo',
          run: () => {
            void undoChange(result.change.id).then(
              () => hide(id, false),
              (e) => notify('error', isCode(e, 'conflict') ? conflictText() : `Could not undo. ${errorMessage(e)}`),
            );
          },
        });
      }
    } catch (e) {
      notify('error', `Could not change "${title}". ${errorMessage(e)}`);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card kind="stale" label="Gone quiet" aside={<span className="muted small-text">{plural(list.total, 'thing')}</span>}>
      <div data-testid="stale-card" className="stale">
        <p className="muted stale-lead">Open tasks and issues with nothing new for {list.days} days or more. Still on?</p>
        <ul className="stale-rows">
          {shown.map((s) => (
            <li key={s.node.id} className="stale-row" data-testid="stale-row" data-id={s.node.id}>
              <button type="button" className="stale-open" onClick={() => openNode(s.node.id)}>
                <KindIcon kind={s.node.kind} size={15} className="otd-icon" />
                <span className="otd-text">
                  <span className="otd-title">{s.node.title}</span>
                  <span className="otd-sub">
                    {s.node.kind.charAt(0).toUpperCase() + s.node.kind.slice(1)} · nothing new for {quietFor(s.idleDays)}
                  </span>
                </span>
              </button>
              <div className="stale-actions">
                <button type="button" className="btn small" data-testid="stale-done" disabled={busy !== null} onClick={() => void act(s, 'done')}>
                  Done
                </button>
                <button type="button" className="btn small quiet" data-testid="stale-snooze" disabled={busy !== null} onClick={() => void act(s, 'snooze')}>
                  Snooze
                </button>
                <button type="button" className="btn small quiet" data-testid="stale-drop" disabled={busy !== null} onClick={() => void act(s, 'drop')}>
                  Drop
                </button>
              </div>
            </li>
          ))}
        </ul>
        {items.length > FIRST && (
          <button type="button" className="btn small quiet stale-all" data-testid="stale-all" onClick={() => setAll((v) => !v)}>
            {all ? 'Show fewer' : `Show ${items.length - FIRST} more`}
          </button>
        )}
        {all && hiddenCount > 0 && <p className="muted small-text">And {plural(hiddenCount, 'more thing')} not listed here.</p>}
      </div>
    </Card>
  );
}
