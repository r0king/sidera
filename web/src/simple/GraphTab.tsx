// Graph: search, the map as it is in Full mode (2D, or 3D loaded on demand), or a paginated node list, and a node opened as a bottom sheet.
import { selectNode } from '../actions.ts';
import { MapView } from '../MapView.tsx';
import { NodePicker } from '../NodePicker.tsx';
import { setState, useApp } from '../store.ts';
import { Nodes } from '../views/Nodes.tsx';
import { MemorySection } from './Memory.tsx';
import { TabHeader } from './parts.tsx';

export function GraphTab() {
  const mode = useApp((s) => s.mode);
  const graphView = useApp((s) => s.graphView);

  return (
    <section className="tab graph" data-testid="graph-tab">
      <TabHeader
        title="Graph"
        actions={
          <div className="seg" role="group" aria-label="Graph view">
            <button
              type="button"
              data-testid="mode-2d"
              aria-pressed={graphView === 'map' && mode === '2d'}
              onClick={() => setState({ graphView: 'map', mode: '2d' })}
            >
              2D
            </button>
            <button
              type="button"
              data-testid="mode-3d"
              aria-pressed={graphView === 'map' && mode === '3d'}
              onClick={() => setState({ graphView: 'map', mode: '3d' })}
            >
              3D
            </button>
            <button
              type="button"
              data-testid="graph-list-btn"
              aria-pressed={graphView === 'list'}
              onClick={() => setState({ graphView: 'list' })}
            >
              List
            </button>
          </div>
        }
      />
      {graphView === 'map' ? (
        <>
          <div className="graph-search">
            <NodePicker inputId="map-search" label="Search the graph" placeholder="Search your graph…" clearOnPick onPick={(n) => void selectNode(n.id)} className="grow-picker" />
          </div>
          <div className="graph-map">
            <MapView />
          </div>
          <MemorySection />
        </>
      ) : (
        <div className="tab-scroll graph-browse" data-testid="graph-list">
          <div className="graph-browse-inner">
            <Nodes embedded />
          </div>
        </div>
      )}
    </section>
  );
}
