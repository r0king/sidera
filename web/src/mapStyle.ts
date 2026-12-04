// Look and rules shared by the 2D map, the 3D scene and the small constellation, so all three agree.
import { kindPath } from './KindIcon.tsx';
import { graph, type GLink, type GNode, type Insets } from './store.ts';

/**
 * Kind icons on the map appear only once a node is big enough on screen to hold one: they fade in
 * between ICON_FROM and ICON_FULL pixels of node radius, so the zoomed-out map looks as it always has.
 */
export const ICON_FROM = 9;
export const ICON_FULL = 13;
export function iconFade(radiusPx: number): number {
  return Math.max(0, Math.min(1, (radiusPx - ICON_FROM) / (ICON_FULL - ICON_FROM)));
}

const iconPaths = new Map<string, Path2D>();
/** The kind's icon as a Path2D on the 24-unit grid, cached. */
export function iconPath(kind: string): Path2D {
  let p = iconPaths.get(kind);
  if (!p) iconPaths.set(kind, (p = new Path2D(kindPath(kind))));
  return p;
}

export const BG = '#060913';
export const HALO = 'rgba(6,9,19,0.92)';
export const LABEL = '#eef1f8';
export const LABEL_DIM = '#9aa3b8';
export const ACCENT_PATH = '#f2cf72';
export const FONT = '"Segoe UI Variable", "Segoe UI", system-ui, sans-serif';

export function endId(x: string | GNode): string {
  return typeof x === 'object' ? x.id : x;
}

/** Node radius in graph units: size by degree, clamped; areas clearly larger. */
export function nodeRadius(n: GNode): number {
  if (n.kind === 'area') return 11;
  if (n.kind === 'group') return 7;
  return 3 + Math.min(5, Math.sqrt(n.degree || 0) * 0.8);
}

export function clip(s: string, n = 30): string {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

export function linkTypeText(t: string): string {
  return t.replace(/_/g, ' ').toLowerCase();
}

/** Areas and the groups inside them: the nodes that exist to hold other nodes. */
export function isHub(n: { kind: string } | undefined): boolean {
  return n?.kind === 'area' || n?.kind === 'group';
}

/** A PART_OF link into an area or group says nothing the colour does not already say. */
export function isAreaPartOf(l: GLink): boolean {
  if (l.type !== 'PART_OF') return false;
  return isHub(graph.nodes.get(endId(l.target)));
}

const alphaCache = new Map<string, string>();
/** "#rrggbb" or "hsl(...)" with an alpha. */
export function withAlpha(colour: string, a: number): string {
  const key = colour + a;
  let c = alphaCache.get(key);
  if (c) return c;
  if (colour.startsWith('#') && colour.length === 7) {
    const r = parseInt(colour.slice(1, 3), 16);
    const g = parseInt(colour.slice(3, 5), 16);
    const b = parseInt(colour.slice(5, 7), 16);
    c = `rgba(${r},${g},${b},${a})`;
  } else if (colour.startsWith('hsl(')) c = colour.replace(')', ` / ${a})`);
  else c = colour;
  alphaCache.set(key, c);
  return c;
}

export function adjacency(): Map<string, GLink[]> {
  const adj = new Map<string, GLink[]>();
  const add = (id: string, l: GLink) => {
    const a = adj.get(id);
    if (a) a.push(l);
    else adj.set(id, [l]);
  };
  for (const l of graph.links.values()) {
    add(l.from, l);
    if (l.to !== l.from) add(l.to, l);
  }
  return adj;
}

export function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** The part of the canvas no panel covers. */
export function visibleRect(w: number, h: number, i: Insets) {
  let l = i.l;
  let r = i.r;
  if (w - l - r < 260) {
    l = 0;
    r = 0;
  }
  const t = i.t;
  const b = h - t - i.b < 200 ? 0 : i.b;
  return { l, r, t, b, cx: (l + w - r) / 2, cy: (t + h - b) / 2, w: w - l - r, h: h - t - b };
}

/** Everything a map scene (3D) needs from the 2D map's data handling. */
export interface SceneProps {
  data: { nodes: GNode[]; links: GLink[] };
  version: number;
  selectedId: string | null;
  focusSet: Set<string> | null;
  pathSet: Set<string>;
  focusMode: boolean;
  width: number;
  height: number;
  insets: Insets;
  onSelect: (id: string) => void;
  onBackground: () => void;
}
