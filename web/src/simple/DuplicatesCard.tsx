// "Maybe the same" in the Inbox: pairs of nodes that look like one thing saved twice, with Keep this
// (an ordinary merge, in History and undoable) and Not the same (only hides the pair).
import { useEffect, useState } from 'react';
import type { DuplicatePair, DuplicateSide } from '../../../shared/types.ts';
import { api, errorMessage, isCode } from '../api.ts';
import { commit, conflictText, openNode, undoChange } from '../actions.ts';
import { KindIcon } from '../KindIcon.tsx';
import { notify, useApp } from '../store.ts';
import { plural, useAsync } from '../ui.tsx';
import { Card } from './cards.tsx';

/** Pairs shown before "Show more". */
const FIRST = 2;

/** "Habit · 3 links · 2 log entries". */
function sideText(s: DuplicateSide): string {
  const parts = [s.node.kind.charAt(0).toUpperCase() + s.node.kind.slice(1)];
  parts.push(s.node.degree ? plural(s.node.degree, 'link') : 'no links');
  if (s.entries) parts.push(plural(s.entries, 'log entry', 'log entries'));
  return parts.join(' · ');
}

export function DuplicatesCard() {
  const dataVersion = useApp((s) => s.dataVersion);
  const [tick, setTick] = useState(0);
  const q = useAsync(() => api.duplicates(), [dataVersion, tick]);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  // Pairs acted on, hidden at once while the list reloads.
  const [gone, setGone] = useState<Set<string>>(new Set());
  const list = q.data;
  useEffect(() => setGone(new Set()), [list]);

  if (!list) return null;
  const pairs = list.pairs.filter((p) => !gone.has(p.id));
  if (pairs.length === 0) return null;
  const shown = all ? pairs : pairs.slice(0, FIRST);
  const hiddenCount = list.total - list.pairs.length;
  const reload = () => setTick((t) => t + 1);
  const hide = (id: string, on: boolean) =>
    setGone((g) => {
      const next = new Set(g);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  async function keep(p: DuplicatePair, keepSide: DuplicateSide) {
    const other = p.nodes.find((s) => s !== keepSide)!;
    const { title } = keepSide.node;
    setBusy(p.id);
    try {
      const result = await commit(`Merged "${other.node.title}" into "${title}"`, [{ op: 'mergeNodes', keepId: keepSide.node.id, removeId: other.node.id }]);
      hide(p.id, true);
      notify('ok', `Merged "${other.node.title}" into "${title}".`, {
        label: 'Undo',
        run: () => {
          void undoChange(result.change.id).then(
            () => {
              hide(p.id, false);
              reload();
            },
            (e) => notify('error', isCode(e, 'conflict') ? conflictText() : `Could not undo. ${errorMessage(e)}`),
          );
        },
      });
      reload();
    } catch (e) {
      notify('error', `Could not merge "${other.node.title}" into "${title}". ${errorMessage(e)}`);
    } finally {
      setBusy(null);
    }
  }

  async function notSame(p: DuplicatePair) {
    const [a, b] = p.nodes.map((s) => s.node);
    setBusy(p.id);
    try {
      await api.notSame(a.id, b.id);
      hide(p.id, true);
      notify('ok', `"${a.title}" and "${b.title}" will not be offered again.`, {
        label: 'Undo',
        run: () => {
          void api.undoNotSame(a.id, b.id).then(
            () => {
              hide(p.id, false);
              reload();
            },
            (e) => notify('error', `Could not undo. ${errorMessage(e)}`),
          );
        },
      });
      reload();
    } catch (e) {
      notify('error', `Could not save that. ${errorMessage(e)}`);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card kind="duplicates" label="Maybe the same" aside={<span className="muted small-text">{plural(list.total, 'pair')}</span>}>
      <div data-testid="dup-card" className="stale">
        <p className="muted stale-lead">These look like one thing saved twice. Keep one, and the other's links, log and sources move onto it.</p>
        <ul className="stale-rows">
          {shown.map((p) => (
            <li key={p.id} className="dup-pair" data-testid="dup-pair" data-id={p.id}>
              <span className="dup-why muted small-text">{p.why === 'same' ? 'Same name' : 'Similar names'}</span>
              {p.nodes.map((s, i) => (
                <div key={s.node.id} className="dup-side" data-testid="dup-side" data-id={s.node.id}>
                  <button type="button" className="stale-open" onClick={() => openNode(s.node.id)}>
                    <KindIcon kind={s.node.kind} size={15} className="otd-icon" />
                    <span className="otd-text">
                      <span className="otd-title">{s.node.title}</span>
                      <span className="otd-sub">{sideText(s)}</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    className={`btn small${i === 0 ? '' : ' quiet'}`}
                    data-testid="dup-keep"
                    disabled={busy !== null}
                    aria-label={`Keep "${s.node.title}" and merge the other into it`}
                    onClick={() => void keep(p, s)}
                  >
                    Keep this
                  </button>
                </div>
              ))}
              <div className="dup-foot">
                <button type="button" className="btn small quiet" data-testid="dup-not-same" disabled={busy !== null} onClick={() => void notSame(p)}>
                  Not the same
                </button>
              </div>
            </li>
          ))}
        </ul>
        {pairs.length > FIRST && (
          <button type="button" className="btn small quiet stale-all" data-testid="dup-all" onClick={() => setAll((v) => !v)}>
            {all ? 'Show fewer' : `Show ${pairs.length - FIRST} more`}
          </button>
        )}
        {all && hiddenCount > 0 && <p className="muted small-text">And {plural(hiddenCount, 'more pair')} not listed here.</p>}
      </div>
    </Card>
  );
}
