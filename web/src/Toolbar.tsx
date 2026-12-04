// Floating controls over the map: search, filters, focus mode, 2D/3D.
import { useEffect, useRef, useState } from 'react';
import { clearPath, selectNode } from './actions.ts';
import { NodePicker } from './NodePicker.tsx';
import { AREA_NONE, STATUS_NONE, areaColour, setState, useApp, type Filters } from './store.ts';

const STATUSES = ['active', 'paused', 'done', 'rejected'];

function toggle(list: string[], v: string): string[] {
  return list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
}

export function Toolbar() {
  const mode = useApp((s) => s.mode);
  const focus = useApp((s) => s.focusMode);
  const filters = useApp((s) => s.filters);
  const meta = useApp((s) => s.meta);
  const pathCount = useApp((s) => s.pathIds.length);
  const [open, setOpen] = useState(false);
  const pop = useRef<HTMLDivElement>(null);
  const count = filters.areas.length + filters.kinds.length + filters.statuses.length;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (pop.current && !pop.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const set = (f: Partial<Filters>) => setState({ filters: { ...filters, ...f } });

  return (
    <div className="toolbar" role="toolbar" aria-label="Map controls">
      <NodePicker
        inputId="map-search"
        label="Search the graph (press / to jump here)"
        placeholder="Search…  ( / )"
        clearOnPick
        onPick={(n) => void selectNode(n.id)}
        className="grow-picker"
      />
      <div className="pop-wrap" ref={pop}>
        <button type="button" className={`btn ${count ? 'on' : ''}`} aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((o) => !o)}>
          Filters{count ? ` (${count})` : ''}
        </button>
        {open && (
          <div className="popover" role="dialog" aria-label="Filters">
            <fieldset>
              <legend>Area</legend>
              <div className="checks">
                {(meta?.areas ?? []).map((a) => (
                  <label key={a.id}>
                    <input type="checkbox" checked={filters.areas.includes(a.id)} onChange={() => set({ areas: toggle(filters.areas, a.id) })} />
                    <span className="dot" style={{ background: areaColour(a.id) }} />
                    {a.title}
                  </label>
                ))}
                <label>
                  <input type="checkbox" checked={filters.areas.includes(AREA_NONE)} onChange={() => set({ areas: toggle(filters.areas, AREA_NONE) })} />
                  <span className="dot" style={{ background: areaColour(null) }} />
                  No area
                </label>
              </div>
            </fieldset>
            <fieldset>
              <legend>Kind</legend>
              <div className="checks">
                {(meta?.kinds ?? []).map((k) => (
                  <label key={k.kind}>
                    <input type="checkbox" checked={filters.kinds.includes(k.kind)} onChange={() => set({ kinds: toggle(filters.kinds, k.kind) })} />
                    {k.kind} <span className="muted">{k.count}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset>
              <legend>Status</legend>
              <div className="checks">
                {[...STATUSES, STATUS_NONE].map((st) => (
                  <label key={st}>
                    <input type="checkbox" checked={filters.statuses.includes(st)} onChange={() => set({ statuses: toggle(filters.statuses, st) })} />
                    {st === STATUS_NONE ? 'no status' : st}
                  </label>
                ))}
              </div>
            </fieldset>
            <p className="muted small-text">
              Nothing ticked in a group means everything shows. Rejected nodes are dashed with a slash, done nodes have a green ring, paused nodes are faded.
            </p>
            <div className="row end">
              <button type="button" className="btn small" disabled={!count} onClick={() => setState({ filters: { areas: [], kinds: [], statuses: [] } })}>
                Clear filters
              </button>
            </div>
          </div>
        )}
      </div>
      <label className="check-btn" title="Dim everything except the selected node and its direct neighbours">
        <input type="checkbox" checked={focus} onChange={(e) => setState({ focusMode: e.target.checked })} />
        Focus
      </label>
      {pathCount > 0 && (
        <button type="button" className="btn on" onClick={() => clearPath()} title="Stop highlighting the path">
          Clear path ({pathCount})
        </button>
      )}
      <div className="seg" role="group" aria-label="Map dimensions">
        <button type="button" data-testid="mode-2d" aria-pressed={mode === '2d'} onClick={() => setState({ mode: '2d' })}>
          2D
        </button>
        <button type="button" data-testid="mode-3d" aria-pressed={mode === '3d'} onClick={() => setState({ mode: '3d' })}>
          3D
        </button>
      </div>
    </div>
  );
}
