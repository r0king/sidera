// Digest: a week at a time. What moved in each area, what was logged, which areas were quiet.
import { useState } from 'react';
import type { DigestMove, Digest as DigestT, NodeRef } from '../../../shared/types.ts';
import { api, errorMessage, isCode } from '../api.ts';
import { goView, selectNode, today } from '../actions.ts';
import { linkTypeText } from '../mapStyle.ts';
import { areaColour } from '../store.ts';
import { Empty, ErrorBox, Loading, PanelHeader, fmtNumber, plural, shortDate, useAsync } from '../ui.tsx';

function shift(date: string, days: number): string {
  const d = new Date(date + 'T12:00:00');
  d.setDate(d.getDate() + days);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** How many names an area lists before "Show all". */
const NAMES = 8;

function Names({ label, items }: { label: string; items: NodeRef[] }) {
  const [all, setAll] = useState(false);
  if (items.length === 0) return null;
  const shown = all ? items : items.slice(0, NAMES);
  return (
    <div className="moved-part">
      <span className="muted small-text">{label}</span>
      <div className="chips">
        {shown.map((n) => (
          <button key={n.id} type="button" className="chip" onClick={() => void selectNode(n.id)}>
            {n.title}
          </button>
        ))}
        {shown.length < items.length && (
          <button type="button" className="linklike" onClick={() => setAll(true)}>
            Show all {items.length}
          </button>
        )}
      </div>
    </div>
  );
}

function MovedArea({ move }: { move: DigestMove }) {
  const counts = [
    move.added.length > 0 && `${move.added.length} new`,
    move.closed.length > 0 && `${move.closed.length} done`,
    move.linkCount > 0 && plural(move.linkCount, 'link'),
  ].filter(Boolean);
  const name = (n: NodeRef) => (
    <button type="button" className="linklike" onClick={() => void selectNode(n.id)}>
      {n.title}
    </button>
  );
  return (
    <li className="moved-area" data-testid="moved-area">
      <div className="moved-head">
        <span className="dot" style={{ background: areaColour(move.area?.id ?? null) }} />
        <strong>{move.area?.title ?? 'No area'}</strong>
        <span className="muted small-text">{counts.join(' · ')}</span>
      </div>
      <Names label="Added" items={move.added} />
      <Names label="Done" items={move.closed} />
      {move.linkCount > 0 && (
        <details>
          <summary>{plural(move.linkCount, 'link')} made</summary>
          <ul>
            {move.links.map((l) => (
              <li key={l.id}>
                {name(l.from)} <span className="muted">{linkTypeText(l.type)}</span> {name(l.to)}
              </li>
            ))}
            {move.linkCount > move.links.length && <li className="muted">and {move.linkCount - move.links.length} more</li>}
          </ul>
        </details>
      )}
    </li>
  );
}

export function Digest() {
  const [to, setTo] = useState(today());
  const from = shift(to, -6);
  const q = useAsync(() => api.digest(from, to), [to]);
  const [summary, setSummary] = useState<{ key: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [noProvider, setNoProvider] = useState(false);
  const d: DigestT | null = q.data;
  const key = `${from}|${to}`;

  const write = async () => {
    setBusy(true);
    setErr(null);
    setNoProvider(false);
    try {
      const r = await api.digestSummary(from, to);
      setSummary({ key, text: r.summary ?? 'The AI returned no summary.' });
    } catch (e) {
      if (isCode(e, 'no_provider')) setNoProvider(true);
      else setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const maxEntries = Math.max(1, ...(d?.byArea.map((a) => a.entries + a.nodesTouched) ?? [1]));
  const shownSummary = summary?.key === key ? summary.text : d?.summary ?? null;

  return (
    <div className="view">
      <PanelHeader title="Digest" />
      <div className="row week-nav">
        <button type="button" className="btn small" onClick={() => setTo(shift(to, -7))} aria-label="Previous week">
          ← Earlier
        </button>
        <span className="grow center">
          {shortDate(from)} – {shortDate(to)}
        </span>
        <button type="button" className="btn small" disabled={to >= today()} onClick={() => setTo(shift(to, 7) > today() ? today() : shift(to, 7))} aria-label="Next week">
          Later →
        </button>
      </div>
      {q.loading && !d && <Loading what="Loading the digest" />}
      {q.error && <ErrorBox message={q.error} onRetry={q.reload} />}
      {d && (
        <>
          <div className="stats">
            <div>
              <strong>{d.changes}</strong>
              <span>changes</span>
            </div>
            <div>
              <strong>{d.nodesCreated.length}</strong>
              <span>new nodes</span>
            </div>
            <div>
              <strong>{d.entries.length}</strong>
              <span>entries</span>
            </div>
          </div>

          <div className="stack">
            <div className="row">
              <button type="button" className="btn" disabled={busy} onClick={() => void write()}>
                {busy ? 'Writing…' : 'Write a summary'}
              </button>
            </div>
            {noProvider && (
              <div className="state warn" role="status" data-testid="no-provider">
                <span>
                  No AI provider is set up for the digest. Choose one in{' '}
                  <button type="button" className="linklike" onClick={() => goView('settings')}>
                    Settings
                  </button>
                  .
                </span>
              </div>
            )}
            {err && (
              <div className="state error" role="alert">
                {err}
              </div>
            )}
            {shownSummary && (
              <div className="summary-box" aria-live="polite">
                {shownSummary.split(/\n{2,}/).map((p, i) => (
                  <p key={i}>{p}</p>
                ))}
              </div>
            )}
          </div>

          {d.neglected.length > 0 && (
            <div className="state warn neglected" data-testid="neglected">
              <div>
                <strong>No activity this week:</strong>
              </div>
              <div className="chips">
                {d.neglected.map((a) => (
                  <button key={a.id} type="button" className="chip" onClick={() => void selectNode(a.id)}>
                    <span className="dot" style={{ background: areaColour(a.id) }} /> {a.title}
                  </button>
                ))}
              </div>
            </div>
          )}

          <h3 className="sub">What moved</h3>
          {d.moved.length === 0 ? (
            <p className="muted">Nothing was added, finished or linked.</p>
          ) : (
            <>
              <p className="muted small-text" data-testid="moved-totals">
                {d.nodesCreated.length} new · {plural(d.moved.reduce((sum, m) => sum + m.closed.length, 0), 'task')} done · {plural(d.linksMade, 'link')} made
              </p>
              <ul className="moved">
                {d.moved.map((m) => (
                  <MovedArea key={`${from}|${m.area?.id ?? ''}`} move={m} />
                ))}
              </ul>
            </>
          )}

          <h3 className="sub">Activity per area</h3>
          {d.byArea.length === 0 && <Empty>No area had activity in this period.</Empty>}
          <ul className="bars" aria-label="Activity per area">
            {d.byArea.map((a) => {
              const total = a.entries + a.nodesTouched;
              return (
                <li key={a.area.id}>
                  <span className="bar-label">{a.area.title}</span>
                  <svg viewBox="0 0 100 10" preserveAspectRatio="none" className="bar" role="img" aria-label={`${plural(a.entries, 'entry', 'entries')}, ${plural(a.nodesTouched, 'node')} touched`}>
                    <rect x="0" y="0" width="100" height="10" rx="2" className="bar-bg" />
                    <rect x="0" y="0" width={Math.max(2, (total / maxEntries) * 100)} height="10" rx="2" fill={areaColour(a.area.id)} />
                  </svg>
                  <span className="muted small-text">
                    {a.entries} entries · {a.nodesTouched} touched
                  </span>
                </li>
              );
            })}
          </ul>

          <h3 className="sub">Entries logged</h3>
          {d.entries.length === 0 && <p className="muted">Nothing was logged in this period.</p>}
          <ul className="rows">
            {d.entries.map((e) => (
              <li key={e.id}>
                <button type="button" className="tl-entry" onClick={() => void selectNode(e.nodeId)}>
                  <span className="t">{e.nodeTitle}</span>
                  <span className="muted kind">{shortDate(e.date)}</span>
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
        </>
      )}
    </div>
  );
}
