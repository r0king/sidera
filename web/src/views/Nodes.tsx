// Browse nodes: a paginated list filtered by area, kind, status, or unlinked, with batch actions.
import { useEffect, useMemo, useState } from 'react';
import type { NodeDetail, Status } from '../../../shared/types.ts';
import { commit, conflictText, openNode, undoChange } from '../actions.ts';
import { api, errorMessage, isCode } from '../api.ts';
import { batchAreaPlan, batchPrivacyPlan, batchStatusPlan, type BatchPlan } from '../batchOps.ts';
import { KindIcon } from '../KindIcon.tsx';
import { isHiddenFromAi, Lock } from '../Lock.tsx';
import { areaColour, notify, useApp } from '../store.ts';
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
  const [unlinked, setUnlinked] = useState(false);
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [areaChoice, setAreaChoice] = useState('');

  const list = usePaged(
    (offset, limit) =>
      api.nodes({
        areaId: areaId || undefined,
        kind: kind || undefined,
        status: (status || undefined) as Status | 'none' | undefined,
        unlinked: unlinked ? '1' : undefined,
        limit,
        offset,
      }),
    PAGE,
    [areaId, kind, status, unlinked, version],
    (n) => n.id,
  );

  useEffect(() => {
    setSelected(new Set());
  }, [areaId, kind, status, unlinked]);

  const areaById = useMemo(() => new Map((meta?.areas ?? []).map((a) => [a.id, a.title])), [meta?.areas]);
  const kinds = useMemo(() => [...(meta?.kinds ?? [])].sort((a, b) => a.kind.localeCompare(b.kind)), [meta?.kinds]);
  const filtered = !!(areaId || kind || status || unlinked);
  const visibleSelected = useMemo(() => list.items.filter((n) => selected.has(n.id)), [list.items, selected]);
  const allHidden = visibleSelected.length > 0 && visibleSelected.every((n) => (n.hiddenFrom ?? []).includes('ai'));

  const clearFilters = () => {
    setAreaId('');
    setKind('');
    setStatus('');
    setUnlinked(false);
  };

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const applyPlan = async (plan: BatchPlan) => {
    if (plan.noopReason) {
      notify('info', plan.noopReason);
      return;
    }
    const result = await commit(plan.summary, plan.ops);
    setSelected(new Set());
    setSelectMode(false);
    notify(
      'ok',
      plan.toast,
      {
        label: 'Undo',
        run: () => {
          void undoChange(result.change.id).catch((e) =>
            notify('error', isCode(e, 'conflict') ? conflictText() : `Could not undo. ${errorMessage(e)}`),
          );
        },
      },
      { changeId: result.change.id },
    );
  };

  const runBatch = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      notify('error', `Could not update selected nodes. ${errorMessage(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const runAreaMove = async (value: string) => {
    const targetArea =
      value === 'none'
        ? null
        : (() => {
            const title = areaById.get(value);
            return title ? { id: value, title } : null;
          })();
    if (value !== 'none' && !targetArea) {
      setAreaChoice('');
      return;
    }
    const eligible = visibleSelected.filter((n) => n.kind !== 'area');
    if (eligible.length === 0) {
      notify('info', 'Areas cannot be moved into another area.');
      setAreaChoice('');
      return;
    }
    await runBatch(async () => {
      try {
        const details: NodeDetail[] = [];
        for (let i = 0; i < eligible.length; i += 10) {
          const chunk = await Promise.all(eligible.slice(i, i + 10).map((n) => api.node(n.id)));
          details.push(...chunk);
        }
        const areaIds = new Set((meta?.areas ?? []).map((a) => a.id));
        await applyPlan(batchAreaPlan(details, areaIds, targetArea));
      } finally {
        setAreaChoice('');
      }
    });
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
          <button
            type="button"
            className={`btn small ${unlinked ? 'on' : ''}`}
            aria-pressed={unlinked}
            data-testid="nodes-unlinked"
            onClick={() => setUnlinked((v) => !v)}
          >
            Unlinked
          </button>
          {filtered && (
            <button type="button" className="btn small quiet" data-testid="nodes-clear" onClick={clearFilters}>
              Clear
            </button>
          )}
        </div>
      </div>
      {!list.loading && !list.error && (list.items.length > 0 || selectMode) && (
        <div className="nodes-bar">
          <div className="muted small-text" data-testid="nodes-count">
            {plural(list.items.length, 'node')}
            {list.hasMore ? '+' : ''} · recently changed first
          </div>
          <button
            type="button"
            className="btn small quiet"
            data-testid="nodes-select-toggle"
            aria-pressed={selectMode}
            disabled={busy}
            onClick={() => {
              setSelectMode((v) => !v);
              setSelected(new Set());
            }}
          >
            {selectMode ? 'Cancel' : 'Select'}
          </button>
        </div>
      )}
      {selectMode && (
        <div className="batch-bar" data-testid="nodes-batch-bar" role="region" aria-label="Batch actions">
          <div className="batch-bar-top">
            <span className="batch-count" data-testid="batch-count">
              {visibleSelected.length > 0 ? `${visibleSelected.length} selected` : 'Tap nodes below to select'}
            </span>
            <div className="row">
              <button
                type="button"
                className="btn small quiet"
                data-testid="batch-select-all"
                disabled={busy || list.items.length === 0 || visibleSelected.length === list.items.length}
                onClick={() => setSelected(new Set(list.items.map((n) => n.id)))}
              >
                Select all
              </button>
              <button
                type="button"
                className="btn small quiet"
                data-testid="batch-clear"
                disabled={busy || visibleSelected.length === 0}
                onClick={() => setSelected(new Set())}
              >
                Clear
              </button>
            </div>
          </div>
          <div className="batch-actions">
            <button
              type="button"
              className="btn small"
              data-testid="batch-done"
              disabled={busy || visibleSelected.length === 0}
              onClick={() => void runBatch(() => applyPlan(batchStatusPlan(visibleSelected, 'done')))}
            >
              Done
            </button>
            <button
              type="button"
              className="btn small"
              data-testid="batch-drop"
              disabled={busy || visibleSelected.length === 0}
              onClick={() => void runBatch(() => applyPlan(batchStatusPlan(visibleSelected, 'rejected')))}
            >
              Drop
            </button>
            <button
              type="button"
              className="btn small"
              data-testid="batch-privacy"
              data-action={allHidden ? 'show-ai' : 'hide-ai'}
              disabled={busy || visibleSelected.length === 0}
              onClick={() => void runBatch(() => applyPlan(batchPrivacyPlan(visibleSelected, !allHidden)))}
            >
              {allHidden ? 'Let AI see' : 'Hide from AI'}
            </button>
            <select
              aria-label="Move selected to area"
              data-testid="batch-area"
              disabled={busy || visibleSelected.length === 0}
              value={areaChoice}
              onChange={(e) => {
                const v = e.target.value;
                setAreaChoice(v);
                if (v) void runAreaMove(v);
              }}
            >
              <option value="">Move to area…</option>
              {(meta?.areas ?? []).map((a) => (
                <option key={a.id} value={a.id}>
                  {a.title}
                </option>
              ))}
              <option value="none">No area</option>
            </select>
          </div>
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
          const isSelected = selectMode && selected.has(n.id);
          return (
            <li key={n.id}>
              <button
                type="button"
                className={`node-row${isSelected ? ' is-selected' : ''}`}
                data-testid="node-row"
                data-id={n.id}
                data-kind={n.kind}
                data-status={n.status ?? 'none'}
                data-area={n.areaId ?? 'none'}
                data-degree={n.degree}
                role={selectMode ? 'checkbox' : undefined}
                aria-checked={selectMode ? isSelected : undefined}
                data-selected={selectMode ? (isSelected ? 'true' : 'false') : undefined}
                onClick={() => (selectMode ? toggle(n.id) : openNode(n.id))}
              >
                <div className="node-row-top">
                  <span className="node-row-title">
                    {selectMode && (
                      <span className={`node-check${isSelected ? ' checked' : ''}`} aria-hidden="true">
                        {isSelected ? '✓' : ''}
                      </span>
                    )}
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
