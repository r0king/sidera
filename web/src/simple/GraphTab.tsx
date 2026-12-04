// Graph: search, the map as it is in Full mode (2D, or 3D loaded on demand), and a node opened as a bottom sheet.
import { selectNode } from '../actions.ts';
import { MapView } from '../MapView.tsx';
import { NodePicker } from '../NodePicker.tsx';
import { setState, useApp } from '../store.ts';
import { MemorySection } from './Memory.tsx';
import { TabHeader } from './parts.tsx';

export function GraphTab() {
  const mode = useApp((s) => s.mode);

  return (
    <section className="tab graph" data-testid="graph-tab">
      <TabHeader
        title="Graph"
        actions={
          <div className="seg" role="group" aria-label="Map dimensions">
            <button type="button" data-testid="mode-2d" aria-pressed={mode === '2d'} onClick={() => setState({ mode: '2d' })}>
              2D
            </button>
            <button type="button" data-testid="mode-3d" aria-pressed={mode === '3d'} onClick={() => setState({ mode: '3d' })}>
              3D
            </button>
          </div>
        }
      />
      <div className="graph-search">
        <NodePicker inputId="map-search" label="Search the graph" placeholder="Search your graph…" clearOnPick onPick={(n) => void selectNode(n.id)} className="grow-picker" />
      </div>
      <div className="graph-map">
        <MapView />
      </div>
      <MemorySection />
    </section>
  );
}
