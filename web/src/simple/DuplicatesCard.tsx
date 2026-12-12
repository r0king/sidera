// "Maybe the same" in the Inbox: pairs of nodes that look like one thing saved twice, and groups of three or
// more, with Keep this (an ordinary merge of everything else into it, in History and undoable) and Not the
// same (only hides them). Names are checked at once; notes are then read by meaning in the background.
import { useEffect, useState } from 'react';
import type { DuplicateDetail, DuplicateList, DuplicatePair, DuplicateSide } from '../../../shared/types.ts';
import { api, errorMessage, isCode } from '../api.ts';
import { commit, conflictText, openNode, undoChange } from '../actions.ts';
import { KindIcon } from '../KindIcon.tsx';
import { notify, useApp } from '../store.ts';
import { plural, useAsync } from '../ui.tsx';
import { Card } from './cards.tsx';

/** Cards shown before "Show more". */
const FIRST = 2;

/** "Habit · 3 links · 2 log entries". */
function sideText(s: DuplicateSide): string {
  const parts = [s.node.kind.charAt(0).toUpperCase() + s.node.kind.slice(1)];
  parts.push(s.node.degree ? plural(s.node.degree, 'link') : 'no links');
  if (s.entries) parts.push(plural(s.entries, 'log entry', 'log entries'));
  return parts.join(' · ');
}

const WHY: Record<DuplicatePair['why'], string> = { same: 'Same name', similar: 'Similar names', meaning: 'Similar notes' };

/** A pair (two nodes) or a group (three or more) on one card. */
interface Entry {
  id: string;
  group: boolean;
  why: DuplicatePair['why'];
  detail?: DuplicateDetail;
  nodes: DuplicateSide[];
}

/** "88% alike. Both mention lake, walk." Says why notes were offered, so a wrong match is easy to spot. */
function detailText(d: DuplicateDetail): string {
  const alike = `${d.closeness}% alike.`;
  return d.shared.length ? `${alike} Both mention ${d.shared.join(', ')}.` : `${alike} Few words in common; the meaning is close.`;
}

function entriesOf(list: DuplicateList): Entry[] {
  return [
    ...list.groups.map((g) => ({ id: g.id, group: true, why: g.why, detail: g.detail, nodes: g.nodes })),
    ...list.pairs.map((p) => ({ id: p.id, group: false, why: p.why, detail: p.detail, nodes: [...p.nodes] })),
  ];
}

export function DuplicatesCard() {
  const dataVersion = useApp((s) => s.dataVersion);
  const [tick, setTick] = useState(0);
  const quick = useAsync(() => api.duplicates(), [dataVersion, tick]);
  // The same list with notes compared by meaning. It is asked for again until every note has been read.
  const [deep, setDeep] = useState<DuplicateList | null>(null);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  // Cards acted on, hidden at once while the list reloads.
  const [gone, setGone] = useState<Set<string>>(new Set());
  const list = deep ?? quick.data;

  useEffect(() => {
    let dead = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      try {
        const next = await api.duplicates(true);
        if (dead) return;
        setDeep(next);
        const m = next.meaning;
        if (m && !m.failed && m.checked < m.of) timer = setTimeout(() => void run(), 400);
      } catch {
        // The names-only list is already showing; the meaning check is a bonus.
      }
    };
    void run();
    return () => {
      dead = true;
      clearTimeout(timer);
    };
  }, [dataVersion, tick]);
  useEffect(() => setGone(new Set()), [list]);

  if (!list) return null;
  const entries = entriesOf(list).filter((e) => !gone.has(e.id));
  if (entries.length === 0) return null;
  const shown = all ? entries : entries.slice(0, FIRST);
  const hiddenCount = list.total - list.pairs.length - list.groups.length;
  const reading = list.meaning && !list.meaning.failed && list.meaning.checked < list.meaning.of ? list.meaning : null;
  const reload = () => {
    setDeep(null);
    setTick((t) => t + 1);
  };
  const hide = (id: string, on: boolean) =>
    setGone((g) => {
      const next = new Set(g);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  async function keep(e: Entry, keepSide: DuplicateSide) {
    const others = e.nodes.filter((s) => s !== keepSide);
    const { title } = keepSide.node;
    const what = others.length === 1 ? `"${others[0].node.title}" into "${title}"` : `${others.length} others into "${title}"`;
    setBusy(e.id);
    try {
      const result = await commit(
        `Merged ${what}`,
        others.map((s) => ({ op: 'mergeNodes' as const, keepId: keepSide.node.id, removeId: s.node.id })),
      );
      hide(e.id, true);
      notify('ok', `Merged ${what}.`, {
        label: 'Undo',
        run: () => {
          void undoChange(result.change.id).then(
            () => {
              hide(e.id, false);
              reload();
            },
            (err) => notify('error', isCode(err, 'conflict') ? conflictText() : `Could not undo. ${errorMessage(err)}`),
          );
        },
      });
      reload();
    } catch (err) {
      notify('error', `Could not merge ${what}. ${errorMessage(err)}`);
    } finally {
      setBusy(null);
    }
  }

  async function notSame(e: Entry) {
    const nodes = e.nodes.map((s) => s.node);
    const names = e.group ? `These ${nodes.length}` : `"${nodes[0].title}" and "${nodes[1].title}"`;
    setBusy(e.id);
    try {
      if (e.group) await api.notSameGroup(nodes.map((n) => n.id));
      else await api.notSame(nodes[0].id, nodes[1].id);
      hide(e.id, true);
      notify('ok', `${names} will not be offered again.`, {
        label: 'Undo',
        run: () => {
          const undo = e.group ? api.undoNotSameGroup(nodes.map((n) => n.id)) : api.undoNotSame(nodes[0].id, nodes[1].id);
          void undo.then(
            () => {
              hide(e.id, false);
              reload();
            },
            (err) => notify('error', `Could not undo. ${errorMessage(err)}`),
          );
        },
      });
      reload();
    } catch (err) {
      notify('error', `Could not save that. ${errorMessage(err)}`);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card kind="duplicates" label="Maybe the same" aside={<span className="muted small-text">{plural(list.total, 'match', 'matches')}</span>}>
      <div data-testid="dup-card" className="stale">
        <p className="muted stale-lead">These look like one thing saved more than once. Keep one, and the others' links, log and sources move onto it.</p>
        <ul className="stale-rows">
          {shown.map((e) => (
            <li key={e.id} className="dup-pair" data-testid={e.group ? 'dup-group' : 'dup-pair'} data-id={e.id}>
              <span className="dup-why muted small-text">{e.group ? `${WHY[e.why]} · ${e.nodes.length} together` : WHY[e.why]}</span>
              {e.detail && (
                <span className="dup-why muted small-text" data-testid="dup-detail">
                  {detailText(e.detail)}
                </span>
              )}
              {e.nodes.map((s, i) => (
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
                    aria-label={`Keep "${s.node.title}" and merge ${e.group ? 'all the others' : 'the other'} into it`}
                    onClick={() => void keep(e, s)}
                  >
                    Keep this
                  </button>
                </div>
              ))}
              <div className="dup-foot">
                <button type="button" className="btn small quiet" data-testid="dup-not-same" disabled={busy !== null} onClick={() => void notSame(e)}>
                  Not the same
                </button>
              </div>
            </li>
          ))}
        </ul>
        {entries.length > FIRST && (
          <button type="button" className="btn small quiet stale-all" data-testid="dup-all" onClick={() => setAll((v) => !v)}>
            {all ? 'Show fewer' : `Show ${entries.length - FIRST} more`}
          </button>
        )}
        {all && hiddenCount > 0 && <p className="muted small-text">And {plural(hiddenCount, 'more match', 'more matches')} not listed here.</p>}
        {reading && (
          <p className="muted small-text" data-testid="dup-reading">
            Still reading notes for similar ones ({reading.checked} of {reading.of}).
          </p>
        )}
      </div>
    </Card>
  );
}
