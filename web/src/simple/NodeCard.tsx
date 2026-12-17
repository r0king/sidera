// A readable card for one node: what it is, how it connects, what was logged and where it came from.
import { useState } from 'react';
import { api } from '../api.ts';
import { openNode, openNodeOnMap } from '../actions.ts';
import { SeriesChart } from '../chart.tsx';
import { AudienceSwitch } from '../AudienceSwitch.tsx';
import { KindIcon } from '../KindIcon.tsx';
import { ExportBox } from '../ExportBox.tsx';
import { DueField, takesDue } from '../DueField.tsx';
import { OrganiseCard } from '../Organise.tsx';
import { isHiddenFromAi, Lock } from '../Lock.tsx';
import { LinkGroups } from '../NodeLinks.tsx';
import { AddEntry, EntryRow, useRunner } from '../NodePanel.tsx';
import { areaColour, graph, setState, useApp } from '../store.ts';
import { Sheet } from './Sheet.tsx';
import { ErrorBox, Loading, plural, useAsync } from '../ui.tsx';

const LOG_PREVIEW = 6;

export function NodeCard({ id, onClose }: { id: string; onClose: () => void }) {
  const version = useApp((s) => s.dataVersion);
  const meta = useApp((s) => s.meta);
  const detail = useAsync(() => api.node(id), [id, version]);
  const series = useAsync(() => api.series(id), [id, version]);
  const { busy, err, run } = useRunner();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [allLog, setAllLog] = useState(false);
  const d = detail.data;
  const n = d?.node;
  const area = n ? (n.areaId && n.areaId !== n.id ? (meta?.areas.find((a) => a.id === n.areaId)?.title ?? graph.nodes.get(n.areaId)?.title) : null) : null;
  const q = n ? `"${n.title}"` : '';
  // The group it is filed in, when there is one: "in Work › Bugs".
  const parent = d?.links.find((l) => l.direction === 'out' && l.type === 'PART_OF' && l.other.kind === 'group')?.other.title ?? null;
  const place = area && parent && parent !== area ? `${area} › ${parent}` : (area ?? parent);

  return (
    <Sheet title={n ? n.title : 'Node'} onClose={onClose} testid="node-card" drawer bare>
      <div className="node-card">
        {detail.error && !d && <ErrorBox message={detail.error} onRetry={detail.reload} />}
        {!d && !detail.error && <Loading what="Loading" />}
        {d && n && (
          <>
            <header className="nc-head">
              <span className="kind-tile big" style={{ color: areaColour(n.areaId) }} aria-hidden="true">
                <KindIcon kind={n.kind} size={22} />
              </span>
              <div className="nc-titles">
                <h2>
                  {n.title}
                  {isHiddenFromAi(n) && <Lock />}
                </h2>
                <div className="nc-meta">
                  <span className="badge">{n.kind}</span>
                  {n.status && <span className={`badge st-${n.status}`}>{n.status}</span>}
                  {place && <span className="muted small-text">in {place}</span>}
                </div>
              </div>
            </header>
            <div className="nc-actions">
              <button type="button" className="btn" data-testid="open-on-map" onClick={() => openNodeOnMap(n.id)}>
                Open on the map
              </button>
              <button
                type="button"
                className="btn"
                data-testid="node-card-merge"
                onClick={() => setState({ dialog: { kind: 'merge', nodeId: n.id, title: n.title } })}
              >
                Merge into another node…
              </button>
            </div>
            {err && (
              <div className="state error" role="alert">
                {err}
              </div>
            )}

            {takesDue(n) && <DueField key={n.id} node={n} run={run} busy={busy} />}
            <AudienceSwitch audience="ai" node={n} areaTitle={area ?? null} run={run} busy={busy} />
            <OrganiseCard detail={d} />
            {(n.kind === 'area' || n.kind === 'group') && <ExportBox key={n.id} node={n} />}

            <section className="nc-section">
              <h3>
                Notes
                {!editing && (
                  <button type="button" className="linklike" onClick={() => { setDraft(n.notes); setEditing(true); }}>
                    Edit
                  </button>
                )}
              </h3>
              {editing ? (
                <>
                  <textarea aria-label="Notes" rows={5} value={draft} onChange={(e) => setDraft(e.target.value)} autoFocus />
                  <div className="card-actions">
                    <button type="button" className="btn quiet" onClick={() => setEditing(false)}>
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="btn primary"
                      disabled={busy}
                      onClick={async () => {
                        if (await run(`Edited notes of ${q}`, [{ op: 'updateNode', id: n.id, patch: { notes: draft } }])) setEditing(false);
                      }}
                    >
                      {busy ? 'Saving…' : 'Save notes'}
                    </button>
                  </div>
                </>
              ) : n.notes.trim() ? (
                <p className="notes">{n.notes}</p>
              ) : (
                <p className="muted">Nothing written yet.</p>
              )}
            </section>

            <section className="nc-section">
              <h3>
                Connected to <span className="muted">{plural(d.links.length, 'thing')}</span>
              </h3>
              {d.links.length === 0 ? <p className="muted">Not connected to anything yet.</p> : <LinkGroups links={d.links} onOpen={(oid) => openNode(oid)} />}
            </section>

            <section className="nc-section">
              <h3>
                Log <span className="muted">{plural(d.entries.length, 'entry', 'entries')}</span>
              </h3>
              {(series.data ?? []).map((s, i) => (
                <SeriesChart key={(s.unit ?? '') + i} series={s} />
              ))}
              <AddEntry node={n} units={Array.from(new Set((series.data ?? []).map((s) => s.unit).filter((u): u is string => !!u)))} run={run} busy={busy} />
              {d.entries.length === 0 && <p className="muted">Nothing logged yet.</p>}
              <ul className="rows log">
                {(allLog ? d.entries : d.entries.slice(0, LOG_PREVIEW)).map((e) => (
                  <EntryRow key={e.id} e={e} onDelete={() => void run(`Deleted a log entry of ${q}`, [{ op: 'deleteEntry', id: e.id }])} />
                ))}
              </ul>
              {!allLog && d.entries.length > LOG_PREVIEW && (
                <button type="button" className="linklike more" onClick={() => setAllLog(true)}>
                  Show all {d.entries.length}
                </button>
              )}
            </section>

            {d.citations.length > 0 && (
              <section className="nc-section">
                <h3>Where it came from</h3>
                <ul className="rows">
                  {d.citations.map((c, i) => (
                    <li key={i} className="cite">
                      <blockquote>{c.quote}</blockquote>
                      <span className="muted small-text">{c.sourceTitle || 'Source'}</span>{' '}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
