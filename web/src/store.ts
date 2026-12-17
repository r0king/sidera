// Client-side state: the loaded part of the graph (stable objects keyed by id) and the app's UI state.
import { useSyncExternalStore } from 'react';
import type { Change, GraphLink, GraphNode, Meta, ProposalSummary, Subgraph } from '../../shared/types.ts';

// ------------------------------------------------------------------ loaded graph

/** A node as the force layout sees it. The same object lives for as long as the node is loaded. */
export type GNode = GraphNode & { x?: number; y?: number; vx?: number; vy?: number; vz?: number; fx?: number; fy?: number; z?: number };
/** `source` and `target` are ids until the force layout replaces them with node objects. */
export type GLink = GraphLink & { source: string | GNode; target: string | GNode };

const nodes = new Map<string, GNode>();
const links = new Map<string, GLink>();
/** Nodes whose neighbourhood has been loaded. */
const expanded = new Set<string>();
/** How many nodes were asked for when a neighbourhood was loaded, so refreshes ask for the same amount. */
const limits = new Map<string, number>();
let graphVersion = 0;
const graphListeners = new Set<() => void>();

function bumpGraph() {
  graphVersion++;
  graphListeners.forEach((l) => l());
}

export const graph = {
  nodes,
  links,
  expanded,
  limits,
  get version() {
    return graphVersion;
  },
  subscribe(l: () => void) {
    graphListeners.add(l);
    return () => graphListeners.delete(l);
  },
  /** Adds or updates nodes and links in place. Existing objects keep their identity and position. */
  merge(sub: Subgraph, opts: { center?: string; replaceAround?: boolean; limit?: number } = {}) {
    const fresh: GNode[] = [];
    for (const n of sub.nodes) {
      const have = nodes.get(n.id);
      if (have) Object.assign(have, n);
      else {
        const g: GNode = { ...n };
        nodes.set(n.id, g);
        fresh.push(g);
      }
    }
    for (const l of sub.links) {
      const have = links.get(l.id);
      if (have) {
        have.type = l.type;
        have.note = l.note;
      } else links.set(l.id, { ...l, source: l.from, target: l.to });
    }
    if (opts.replaceAround && opts.center) {
      // Drop links of the centre that the server no longer reports (deleted or undone elsewhere).
      const keep = new Set(sub.links.map((l) => l.id));
      for (const [id, l] of links) if ((l.from === opts.center || l.to === opts.center) && !keep.has(id)) links.delete(id);
    }
    if (opts.center) {
      expanded.add(opts.center);
      if (opts.limit) limits.set(opts.center, opts.limit);
    }
    // Give new nodes a start position next to a node that is already placed, so the layout does not jump.
    for (const g of fresh) {
      let anchor: GNode | undefined;
      for (const l of sub.links) {
        const other = l.from === g.id ? l.to : l.to === g.id ? l.from : null;
        const o = other ? nodes.get(other) : undefined;
        if (o && o.x !== undefined) {
          anchor = o;
          break;
        }
      }
      if (anchor) {
        g.x = (anchor.x ?? 0) + (Math.random() - 0.5) * 40;
        g.y = (anchor.y ?? 0) + (Math.random() - 0.5) * 40;
        if (anchor.z !== undefined) g.z = anchor.z + (Math.random() - 0.5) * 40;
      }
    }
    bumpGraph();
  },
  /** Number of loaded links that touch a node. */
  linkCount(id: string): number {
    let n = 0;
    for (const l of links.values()) if (l.from === id || l.to === id) n++;
    return n;
  },
  removeNodes(ids: string[]) {
    const gone = new Set(ids);
    for (const id of gone) {
      nodes.delete(id);
      expanded.delete(id);
      limits.delete(id);
    }
    for (const [id, l] of links) if (gone.has(l.from) || gone.has(l.to)) links.delete(id);
    bumpGraph();
  },
  removeLinks(ids: string[]) {
    for (const id of ids) links.delete(id);
    bumpGraph();
  },
  clear() {
    nodes.clear();
    links.clear();
    expanded.clear();
    limits.clear();
    bumpGraph();
  },
};

export function useGraphVersion(): number {
  return useSyncExternalStore(graph.subscribe, () => graphVersion);
}

// ------------------------------------------------------------------ app state

export type ViewId = 'inbox' | 'review' | 'ask' | 'nodes' | 'timeline' | 'history' | 'digest' | 'settings';
export type UiMode = 'simple' | 'full';

export interface Filters {
  areas: string[]; // area ids; AREA_NONE for nodes without an area. Empty means all.
  kinds: string[];
  statuses: string[]; // a status, or STATUS_NONE
}
export const AREA_NONE = '__none';
export const STATUS_NONE = '__none';

export type DialogSpec =
  | { kind: 'confirm'; title: string; body: string; confirmLabel: string; danger?: boolean; onConfirm: () => Promise<void> | void }
  | { kind: 'newNode'; linkTo: string | null }
  | { kind: 'merge'; nodeId: string; title?: string };

export interface Toast {
  id: number;
  tone: 'info' | 'error' | 'ok';
  text: string;
  action?: { label: string; run: () => void };
  /** Change this toast offers to undo, so it can be dismissed if undone elsewhere. */
  changeId?: string;
}

/** Space on each side of the map that floating panels cover, in CSS pixels. */
export interface Insets {
  l: number;
  r: number;
  t: number;
  b: number;
}

/** What a proposal wrote, kept for the session so both modes can show it with an Undo button. */
export interface WriteRecord {
  change: Change;
  undone: boolean;
}

export interface AppState {
  uiMode: UiMode;
  view: ViewId | null;
  selectedId: string | null;
  focusMode: boolean;
  mode: '2d' | '3d';
  /** Simple mode's Graph tab: the 2D/3D map, or the paginated node list. */
  graphView: 'map' | 'list';
  filters: Filters;
  meta: Meta | null;
  pathIds: string[];
  /** Which answer's path is shown, so its toggle can show as on. */
  pathOwner: string | null;
  proposalId: string | null;
  sourceId: string | null;
  pendingCount: number;
  /** Every recent proposal; Simple's feed and Full's Review both read this. */
  proposals: ProposalSummary[] | null;
  /** Bumps when a proposal changed, so open proposal views re-read it. */
  proposalsVersion: number;
  writes: Record<string, WriteRecord>;
  toasts: Toast[];
  dialog: DialogSpec | null;
  /** The readable node card in Simple mode. */
  nodeCardId: string | null;
  /** Settings sheet opened from Simple mode. */
  settingsOpen: boolean;
  /** The command palette (Ctrl+K), for finding a node or an action from anywhere. */
  paletteOpen: boolean;
  /** Bumps when settings were closed, so the composer re-checks the AI profiles. */
  settingsVersion: number;
  linkRequest: number;
  graphError: string | null;
  graphLoading: boolean;
  /** Bumps whenever stored data changed, so open panels re-read it. */
  dataVersion: number;
  insets: Insets;
  /** The node most recently created or changed, for the small constellation. */
  lastTouchedId: string | null;
  /** The last request could not reach the server. */
  offline: boolean;
}

const UI_KEY = 'sidera.ui';
const MODE_KEY = 'sidera.mode';
const FOCUS_KEY = 'sidera.focus';

function readPref(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writePref(key: string, val: string) {
  try {
    localStorage.setItem(key, val);
  } catch {
    /* storage can be blocked; still works for the session */
  }
}

function readUiMode(): UiMode {
  // The Add shortcut (?add=1) and the Share menu (?share=1) open the add sheet, which lives in Simple mode.
  // This visit opens in Simple; the saved choice is left as it is.
  try {
    const p = new URLSearchParams(location.search);
    if (p.get('add') === '1' || p.get('share') === '1') return 'simple';
  } catch {
    /* no address (tests) */
  }
  const v = readPref(UI_KEY);
  return v === 'full' || v === 'simple' ? v : 'simple';
}

function readMapMode(): '2d' | '3d' {
  return readPref(MODE_KEY) === '3d' ? '3d' : '2d';
}

function readBoolPref(key: string, fallback: boolean): boolean {
  const v = readPref(key);
  if (v === '1') return true;
  if (v === '0') return false;
  return fallback;
}

let state: AppState = {
  uiMode: readUiMode(),
  view: null,
  selectedId: null,
  focusMode: readBoolPref(FOCUS_KEY, true),
  mode: readMapMode(),
  graphView: 'map',
  filters: { areas: [], kinds: [], statuses: [] },
  meta: null,
  pathIds: [],
  pathOwner: null,
  proposalId: null,
  sourceId: null,
  pendingCount: 0,
  proposals: null,
  proposalsVersion: 0,
  writes: {},
  toasts: [],
  dialog: null,
  nodeCardId: null,
  settingsOpen: false,
  paletteOpen: false,
  settingsVersion: 0,
  linkRequest: 0,
  graphError: null,
  graphLoading: false,
  dataVersion: 0,
  insets: { l: 0, r: 0, t: 0, b: 0 },
  lastTouchedId: null,
  offline: false,
};
const listeners = new Set<() => void>();

export function getState(): AppState {
  return state;
}

export function setState(patch: Partial<AppState>) {
  if ('mode' in patch && patch.mode) writePref(MODE_KEY, patch.mode);
  if ('focusMode' in patch && typeof patch.focusMode === 'boolean') writePref(FOCUS_KEY, patch.focusMode ? '1' : '0');
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Selectors must return primitives or stored references so React does not re-render needlessly. */
export function useApp<T>(select: (s: AppState) => T): T {
  return useSyncExternalStore(subscribe, () => select(state));
}

export function setUiMode(mode: UiMode) {
  try {
    localStorage.setItem(UI_KEY, mode);
  } catch {
    /* not remembered, still works */
  }
  setState({ uiMode: mode, nodeCardId: null, settingsOpen: false, paletteOpen: false });
}

let toastId = 1;
const toastTimers = new Map<number, ReturnType<typeof setTimeout>>();

function clearToastTimer(id: number) {
  const t = toastTimers.get(id);
  if (t !== undefined) {
    clearTimeout(t);
    toastTimers.delete(id);
  }
}

export function notify(tone: Toast['tone'], text: string, action?: Toast['action'], opts?: { changeId?: string }) {
  const id = toastId++;
  setState({ toasts: [...state.toasts, { id, tone, text, action, changeId: opts?.changeId }] });
  toastTimers.set(id, setTimeout(() => dismissToast(id), tone === 'error' ? 9000 : 5000));
}

export function dismissToast(id: number) {
  clearToastTimer(id);
  setState({ toasts: state.toasts.filter((t) => t.id !== id) });
}

export function dismissToastsForChange(changeId: string) {
  let hit = false;
  for (const t of state.toasts) {
    if (t.changeId === changeId) {
      clearToastTimer(t.id);
      hit = true;
    }
  }
  if (!hit) return;
  setState({ toasts: state.toasts.filter((t) => t.changeId !== changeId) });
}

// ------------------------------------------------------------------ colour

/** Ten area colours, inspired by star spectral classes and nebulae for high contrast on a deep night sky. */
export const AREA_PALETTE = [
  '#78b7ff', // Rigel (blue giant)
  '#f2cf72', // Capella (starlight gold)
  '#63d2c6', // Orion (ionized teal)
  '#e484ba', // Carina (nebula rose)
  '#b79cff', // Vega (celestial violet)
  '#f09a59', // Arcturus (amber giant)
  '#a8dcff', // Altair (ice blue-white)
  '#e86e68', // Antares (crimson supergiant)
  '#7fd39e', // Lyra (nebula emerald)
  '#d4ba8b', // Pleiades (warm star dust)
];
export const NEUTRAL = '#8d97b0';

function paletteAt(i: number): string {
  if (i < AREA_PALETTE.length) return AREA_PALETTE[i];
  return `hsl(${Math.round((i * 137.508) % 360)} 60% 66%)`;
}

const colourByArea = new Map<string, string>();
export function setAreaOrder(ids: string[]) {
  colourByArea.clear();
  ids.forEach((id, i) => colourByArea.set(id, paletteAt(i)));
}

export function areaColour(areaId: string | null): string {
  if (!areaId) return NEUTRAL;
  let c = colourByArea.get(areaId);
  if (!c) {
    c = paletteAt(colourByArea.size);
    colourByArea.set(areaId, c);
  }
  return c;
}
