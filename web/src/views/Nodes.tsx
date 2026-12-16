// Browse nodes: a paginated list filtered by area, kind, or status.
import { useMemo, useState } from 'react';
import type { Status } from '../../../shared/types.ts';
import { openNode } from '../actions.ts';
import { api } from '../api.ts';
import { KindIcon } from '../KindIcon.tsx';
import { isHiddenFromAi, Lock } from '../Lock.tsx';
import { areaColour, useApp } from '../store.ts';
import { Empty, ErrorBox, Loading, PanelHeader, plural, shortDate, timeAgo, usePaged } from '../ui.tsx';

const PAGE = 50;
const STATUSES: { value: Status | 'none'; label: string }[] = [
  { value: 'active', label: 'active' },
  { value: 'paused', label: 'paused' },
  { value: 'done', label: 'done' },
  { value: 'rejected', label: 'rejected' },
  { value: 'none', label: 'No status' },
];

export function Nodes({ embedded = false }: { embedded?: boolean } = {}) {
  const version = useApp((s) => s.dataVersion);
  const meta = useApp((s) => s.meta);
  const [areaId, setAreaId] = useState('');
  const [kind, setKind] = useState('');
  const [status, setStatus] = useState('');

  const list = usePaged(
    (offset, limit) =>
      api.nodes({
        areaId: areaId || undefined,
        kind: kind || undefined,
        status: (status || undefined) as Status | 'none' | undefined,
        limit,
        offset,
      }),
    PAGE,
    [areaId, kind, status, version],
    (n) => n.id,
  );

  const areaById = useMemo(() => new Map((meta?.areas ?? []).map((a) => [a.id, a.title])), [meta?.areas]);
  const kinds = useMemo(() => [...(meta?.kinds ?? [])].sort((a, b) => a.kind.localeCompare(b.kind)), [meta?.kinds]);
  const filtered = !!(areaId || kind || status);

  const clearFilters = () => {
    setAreaId('');
    setKind('');
    setStatus('');
  };

  return (
    <div className="view" data-testid="nodes-view">
      {!embedded && (
        <PanelHeader title="Nodes">
          <button type="button" className="btn small" onClick={list.reload}>
            Refresh
          </button>
        </PanelHeader>
      )}
      <div className="list-filters" data-testid="nodes-filters">
        <div className="tl-filter-row">
          <select aria-label="Filter by area" data-testid="nodes-area" value={areaId} onChange={(e) => setAreaId(e.target.value)}>
            <option value="">All areas</option>
            {(meta?.areas ?? []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.title}
              </option>
            ))}
            <option value="none">No area</option>
          </select>
          <select aria-label="Filter by kind" data-testid="nodes-kind" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">All kinds</option>
            {kinds.map((k) => (
              <option key={k.kind} value={k.kind}>
                {k.kind} ({k.count})
              </option>
            ))}
          </select>
          <select aria-label="Filter by status" data-testid="nodes-status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All statuses</option>
            {STATUSES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
          {filtered && (
            <button type="button" className="btn small quiet" data-testid="nodes-clear" onClick={clearFilters}>
              Clear
            </button>
          )}
        </div>
      </div>
      {!list.loading && !list.error && list.items.length > 0 && (
        <div className="muted small-text nodes-count" data-testid="nodes-count">
          {plural(list.items.length, 'node')}
          {list.hasMore ? '+' : ''} · recently changed first
        </div>
      )}
      {list.loading && list.items.length === 0 && <Loading what="Loading nodes" />}
      {list.error && list.items.length === 0 && <ErrorBox message={list.error} onRetry={list.reload} />}
      {!list.loading && !list.error && list.items.length === 0 && (
        <Empty>
          {filtered ? (
            <>
              No nodes match these filters.{' '}
              <button type="button" className="linklike" onClick={clearFilters}>
                Clear filters
              </button>
            </>
          ) : (
            'No nodes yet. Add text or create a node to start building your graph.'
          )}
        </Empty>
      )}
      <ul className="rows">
        {list.items.map((n) => {
          const areaName = n.areaId && n.areaId !== n.id ? areaById.get(n.areaId) : undefined;
          const notePreview = n.notes.trim();
          return (
            <li key={n.id}>
              <button
                type="button"
                className="node-row"
                data-testid="node-row"
                data-id={n.id}
                data-kind={n.kind}
                data-status={n.status ?? 'none'}
                data-area={n.areaId ?? 'none'}
                onClick={() => openNode(n.id)}
              >
                <div className="node-row-top">
                  <span className="node-row-title">
                    <span className="kind-glyph" style={{ color: areaColour(n.areaId) }} aria-hidden="true">
                      <KindIcon kind={n.kind} size={15} />
                    </span>
                    <span className="t">{n.title}</span>
                    {isHiddenFromAi(n) && <Lock />}
                  </span>
                  <span className="muted kind">{n.kind}</span>
                </div>
                {notePreview && <div className="node-row-notes">{notePreview}</div>}
                <div className="node-row-meta">
                  {n.status && <span className={`badge st-${n.status}`}>{n.status}</span>}
                  {areaName && <span className="muted small-text">{areaName}</span>}
                  {n.due && <span className="muted small-text">Due {shortDate(n.due)}</span>}
                  {n.degree > 0 && <span className="muted small-text">{plural(n.degree, 'link')}</span>}
                  <span className="muted small-text">{timeAgo(n.updatedAt)}</span>
                </div>
              </button>
            </li>
          );
        })}
      </ul>
      {list.error && list.items.length > 0 && <ErrorBox message={list.error} onRetry={list.loadMore} />}
      {list.hasMore && (
        <div className="load-more">
          <button type="button" className="btn" data-testid="nodes-more" disabled={list.loadingMore} onClick={list.loadMore}>
            {list.loadingMore ? 'Loading…' : 'Load more'}
          </button>
        </div>
      )}
    </div>
  );
}
