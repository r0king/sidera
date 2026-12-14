// Things the page does: load parts of the graph, make changes, undo, show paths, decide on proposals.
import type { ApplyResult, Change, Op, Proposal, Subgraph } from '../../shared/types.ts';
import { api, errorMessage, isCode } from './api.ts';
import { acceptToastText } from './proposalText.ts';
import { dismissToastsForChange, getState, graph, notify, setAreaOrder, setState, setUiMode, type ViewId } from './store.ts';

/** How many nodes a neighbourhood loads at first. "Show more" adds MORE_STEP at a time. */
export const NEIGHBOUR_LIMIT = 40;
export const MORE_STEP = 80;

/** The map registers what it can do here so panels can ask it to move the camera. */
export const mapCommands: { center: (id: string) => void; fitPath: () => void; fit: () => void } = {
  center: (id) => {
    pendingCenter = id;
  },
  fitPath: () => {},
  fit: () => {},
};
/** A centre request that arrived before the map existed (switching from Simple to Full). */
let pendingCenter: string | null = null;
export function takePendingCenter(): string | null {
  const id = pendingCenter;
  pendingCenter = null;
  return id;
}

export function today(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export async function loadMeta() {
  try {
    const meta = await api.meta();
    setAreaOrder(meta.areas.map((a) => a.id));
    setState({ meta });
  } catch (e) {
    notify('error', `Could not load the list of areas and kinds. ${errorMessage(e)}`);
  }
}

export async function loadOverview() {
  setState({ graphLoading: true, graphError: null });
  try {
    const sub = await api.overview(300);
    graph.merge(sub);
    setState({ graphLoading: false });
  } catch (e) {
    setState({ graphLoading: false, graphError: `Could not load the map. ${errorMessage(e)}` });
  }
}

export async function loadInitial() {
  await loadMeta();
  await Promise.all([loadOverview(), refreshProposals()]);
}

/** Re-reads the proposal list. Simple's feed, Full's Review list and the rail badge all read it. */
export async function refreshProposals() {
  try {
    const list = await api.proposals(50);
    setState({ proposals: list, pendingCount: list.filter((p) => p.status === 'ready' || p.status === 'questions').length });
  } catch {
    /* the badge is a convenience; the views report real errors */
  }
}
export const refreshPending = refreshProposals;

/** Tells every open proposal view to re-read, then refreshes the list. */
export async function proposalChanged() {
  setState({ proposalsVersion: getState().proposalsVersion + 1 });
  await refreshProposals();
}

export async function expandNode(id: string, limit?: number) {
  const n = limit ?? graph.limits.get(id) ?? NEIGHBOUR_LIMIT;
  const sub = await api.neighbours(id, 1, n);
  graph.merge(sub, { center: id, replaceAround: true, limit: n });
}

/** Loads more of a node's neighbours onto the map. */
export async function showMoreLinks(id: string) {
  try {
    await expandNode(id, (graph.limits.get(id) ?? NEIGHBOUR_LIMIT) + MORE_STEP);
  } catch (e) {
    notify('error', `Could not load more links. ${errorMessage(e)}`);
  }
}

export async function selectNode(id: string | null, opts: { center?: boolean; openPanel?: boolean } = {}) {
  setState({ selectedId: id });
  if (!id) return;
  try {
    if (!graph.nodes.has(id) || !graph.expanded.has(id)) await expandNode(id);
    if (getState().selectedId !== id) return;
    if (opts.center !== false) mapCommands.center(id);
  } catch (e) {
    notify('error', `Could not load the neighbourhood of that node. ${errorMessage(e)}`);
  }
}

/** Opens a node the way the current mode shows nodes: the readable card in Simple, the map and panel in Full. */
export function openNode(id: string) {
  if (getState().uiMode === 'simple') setState({ nodeCardId: id });
  else void selectNode(id);
}

export function openNodeOnMap(id: string) {
  setUiMode('full');
  void selectNode(id);
}

export function clearSelection() {
  setState({ selectedId: null });
}

export function goView(view: ViewId | null) {
  if (view === 'settings' && getState().uiMode === 'simple') {
    setState({ settingsOpen: true });
    return;
  }
  setState({ view });
}

export function closeSettings() {
  setState({ settingsOpen: false, settingsVersion: getState().settingsVersion + 1 });
}

export function openReview(proposalId: string | null) {
  if (getState().uiMode !== 'full') setUiMode('full');
  setState({ view: 'review', proposalId });
}

export function openSource(sourceId: string) {
  setState({ view: 'inbox', sourceId });
}

/** Reload what is shown after a change whose reach is unknown (undo): the overview and the open neighbourhoods. */
export async function reloadVisible() {
  const s = getState();
  const centres = [...graph.expanded].slice(-25);
  if (s.selectedId && !centres.includes(s.selectedId)) centres.push(s.selectedId);
  try {
    const [overview, ...subs] = await Promise.all([
      api.overview(300),
      ...centres.map((id) => api.neighbours(id, 1, graph.limits.get(id) ?? NEIGHBOUR_LIMIT).catch(() => null)),
    ]);
    const keep = new Set<string>(overview.nodes.map((n) => n.id));
    for (const sub of subs) if (sub) sub.nodes.forEach((n) => keep.add(n.id));
    const stale = [...graph.nodes.keys()].filter((id) => !keep.has(id));
    if (stale.length) graph.removeNodes(stale);
    graph.merge(overview);
    subs.forEach((sub, i) => {
      if (sub) graph.merge(sub, { center: centres[i], replaceAround: true, limit: graph.limits.get(centres[i]) ?? NEIGHBOUR_LIMIT });
    });
    if (s.selectedId && !graph.nodes.has(s.selectedId)) setState({ selectedId: null });
  } catch (e) {
    setState({ graphError: `Could not refresh the map. ${errorMessage(e)}` });
  }
  await loadMeta();
  setState({ dataVersion: getState().dataVersion + 1 });
  void refreshProposals();
}

/** Brings the map and open panels in line with a change the server has applied. */
export async function afterApply(ops: Op[], result: ApplyResult) {
  const removedNodes: string[] = [];
  const removedLinks: string[] = [];
  for (const op of ops) {
    if (op.op === 'deleteNode') removedNodes.push(op.id);
    else if (op.op === 'mergeNodes') removedNodes.push(op.removeId);
    else if (op.op === 'deleteLink') removedLinks.push(op.id);
  }
  // Marking an area changes every node in it, and the page holds many of them.
  if (ops.some((op) => op.op === 'updateNode' && 'hiddenFrom' in op.patch)) {
    await reloadVisible();
    return;
  }
  if (removedLinks.length) graph.removeLinks(removedLinks);
  if (removedNodes.length) graph.removeNodes(removedNodes);
  const gone = new Set(removedNodes);
  const created = new Set(Object.values(result.idMap));
  const live = result.touched.filter((id) => !gone.has(id));
  if (live.length) setState({ lastTouchedId: live[live.length - 1] });
  const targets = live.filter((id) => graph.nodes.has(id) || created.has(id));
  if (targets.length > 30) {
    await reloadVisible();
    return;
  }
  await Promise.all(
    targets.map((id) =>
      expandNode(id).catch((e) => {
        notify('error', `Saved, but could not refresh a node on the map. ${errorMessage(e)}`);
      }),
    ),
  );
  await loadMeta();
  setState({ dataVersion: getState().dataVersion + 1 });
}

/** Every edit the page makes. Resolves with the result, or throws after telling the user. */
export async function commit(summary: string, ops: Op[]): Promise<ApplyResult> {
  const result = await api.applyChange(summary, ops);
  await afterApply(ops, result);
  return result;
}

export async function undoLast(): Promise<Change | null> {
  try {
    const change = await api.undoLast();
    markUndone(change.id);
    notify('ok', `Undid: ${change.summary}`);
    await reloadVisible();
    return change;
  } catch (e) {
    if (isCode(e, 'not_found')) notify('info', 'There is nothing to undo.');
    else if (isCode(e, 'conflict')) notify('error', conflictText());
    else notify('error', `Could not undo. ${errorMessage(e)}`);
    return null;
  }
}

function markUndone(changeId: string) {
  dismissToastsForChange(changeId);
  const writes = getState().writes;
  const next = { ...writes };
  let hit = false;
  for (const [k, w] of Object.entries(writes)) {
    if (w.change.id === changeId && !w.undone) {
      next[k] = { ...w, undone: true };
      hit = true;
    }
  }
  if (hit) setState({ writes: next });
}

export async function undoChange(id: string): Promise<Change> {
  const change = await api.undoChange(id);
  markUndone(id);
  await reloadVisible();
  return change;
}

export function conflictText(): string {
  return 'This change cannot be undone on its own, because something it touched has been changed again since. Undo the newer changes first.';
}

// ------------------------------------------------------------------ proposals

/** Writes the chosen items, updates the map and remembers what was written so the card can offer Undo. */
export async function acceptProposal(p: Proposal, itemIds: string[], edits?: Record<string, Op>): Promise<{ proposal: Proposal; result: ApplyResult }> {
  const r = await api.accept(p.id, itemIds, edits && Object.keys(edits).length ? edits : undefined);
  const ids = new Set(itemIds);
  const ops = p.items.filter((i) => ids.has(i.id)).map((i) => edits?.[i.id] ?? i.op);
  setState({ writes: { ...getState().writes, [p.id]: { change: r.result.change, undone: false } } });
  const changeId = r.result.change.id;
  notify(
    'ok',
    acceptToastText(r.result.change.counts, p.kind, ops),
    {
      label: 'Undo',
      run: () => {
        void undoChange(changeId).catch((e) =>
          notify('error', isCode(e, 'conflict') ? conflictText() : `Could not undo. ${errorMessage(e)}`),
        );
      },
    },
    { changeId },
  );
  void afterApply(ops, r.result);
  void proposalChanged();
  return r;
}

export async function discardProposal(id: string): Promise<Proposal> {
  const p = await api.discard(id);
  void proposalChanged();
  return p;
}

export async function answerProposal(id: string, answers: Record<string, string>): Promise<Proposal> {
  const p = await api.answer(id, answers);
  void proposalChanged();
  return p;
}

/** Lights up a list of nodes and the links between them, loading any that are not on the map yet. */
export async function showPath(ids: string[], owner: string | null) {
  setState({ pathIds: ids, pathOwner: owner });
  const todo = ids.filter((id) => !graph.expanded.has(id)).slice(0, 40);
  await Promise.all(todo.map((id) => expandNode(id, 12).catch(() => undefined)));
  if (getState().pathOwner === owner) mapCommands.fitPath();
}

export function showSubgraphPath(sub: Subgraph, ids: string[], owner: string | null) {
  graph.merge(sub);
  setState({ pathIds: ids, pathOwner: owner });
  setTimeout(() => mapCommands.fitPath(), 50);
}

export function clearPath() {
  setState({ pathIds: [], pathOwner: null });
}
