// The map: 2D by default, 3D loaded on demand. Node and link objects come from the store and keep their identity.
// Nothing here re-renders React per frame: drawing reads refs, and label collision runs inside the canvas callback.
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import ForceGraph2D from 'react-force-graph-2d';
import { clearSelection, loadOverview, mapCommands, openNode, selectNode, takePendingCenter } from './actions.ts';
import {
  ACCENT_PATH, BG, FONT, HALO, LABEL, LABEL_DIM, adjacency, iconFade, iconPath, clip, endId, isAreaPartOf, linkTypeText, nodeRadius, prefersReducedMotion, visibleRect, withAlpha,
  type SceneProps,
} from './mapStyle.ts';
import { AREA_NONE, STATUS_NONE, areaColour, getState, graph, setState, useApp, useGraphVersion, type GLink, type GNode } from './store.ts';
import { Loading } from './ui.tsx';

// three.js lives behind this import() and is fetched only when the user turns on 3D.
const Scene3D = lazy(() => import('./Scene3D.tsx')) as unknown as ComponentType<SceneProps>;

/** A weak pull towards the middle so nodes without links stay in view. Stronger for nodes with no links at all. */
function gravityForce(k: number, with3d: boolean) {
  let nodes: GNode[] = [];
  const f = (alpha: number) => {
    for (const n of nodes) {
      const s = (n.degree === 0 ? k * 1.4 : k) * alpha;
      n.vx = (n.vx ?? 0) - (n.x ?? 0) * s;
      n.vy = (n.vy ?? 0) - (n.y ?? 0) * s;
      if (with3d) n.vz = ((n as { vz?: number }).vz ?? 0) - (n.z ?? 0) * s;
    }
  };
  f.initialize = (ns: GNode[]) => {
    nodes = ns;
  };
  return f;
}

interface Vis {
  selectedId: string | null;
  hoverId: string | null;
  dimming: boolean;
  focusMode: boolean;
  pathSet: Set<string>;
  focusSet: Set<string> | null;
  focusOrder: GNode[];
  order: GNode[];
  adj: Map<string, GLink[]>;
  insets: { l: number; r: number; t: number; b: number };
}

export function MapView() {
  const version = useGraphVersion();
  const selectedId = useApp((s) => s.selectedId);
  const focusMode = useApp((s) => s.focusMode);
  const mode = useApp((s) => s.mode);
  const filters = useApp((s) => s.filters);
  const pathIds = useApp((s) => s.pathIds);
  const graphLoading = useApp((s) => s.graphLoading);
  const graphError = useApp((s) => s.graphError);
  const meta = useApp((s) => s.meta);
  const insets = useApp((s) => s.insets);

  const wrap = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  const fg = useRef<any>(null); // eslint-disable-line @typescript-eslint/no-explicit-any
  const sizeRef = useRef(size);
  sizeRef.current = size;

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const apply = () => setSize({ w: Math.max(200, el.clientWidth), h: Math.max(200, el.clientHeight) });
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    apply();
    return () => ro.disconnect();
  }, []);

  const pathSet = useMemo(() => new Set(pathIds), [pathIds]);
  const filtersActive = filters.areas.length + filters.kinds.length + filters.statuses.length > 0;

  const data = useMemo(() => {
    void version;
    const keepSel = filtersActive ? selectedId : null;
    const ok = (n: GNode) => {
      if (n.id === keepSel || pathSet.has(n.id)) return true;
      if (filters.areas.length && !filters.areas.includes(n.areaId ?? AREA_NONE)) return false;
      if (filters.kinds.length && !filters.kinds.includes(n.kind)) return false;
      if (filters.statuses.length && !filters.statuses.includes(n.status ?? STATUS_NONE)) return false;
      return true;
    };
    const nodes: GNode[] = [];
    const ids = new Set<string>();
    for (const n of graph.nodes.values()) {
      if (ok(n)) {
        nodes.push(n);
        ids.add(n.id);
      }
    }
    const links: GLink[] = [];
    for (const l of graph.links.values()) if (ids.has(l.from) && ids.has(l.to)) links.push(l);
    return { nodes, links };
  }, [version, filters, filtersActive, selectedId, pathSet]);

  const adj = useMemo(() => {
    void version;
    return adjacency();
  }, [version]);

  const focusSet = useMemo(() => {
    if (!selectedId) return null;
    const s = new Set<string>([selectedId]);
    for (const l of adj.get(selectedId) ?? []) s.add(l.from === selectedId ? l.to : l.from);
    return s;
  }, [adj, selectedId]);

  // Label order: areas first, then the most connected. Built when the data changes, not per frame.
  const rank = (n: GNode) => (n.kind === 'area' ? 2 : n.kind === 'group' ? 1 : 0);
  const order = useMemo(() => [...data.nodes].sort((a, b) => rank(b) - rank(a) || b.degree - a.degree), [data]);
  const focusOrder = useMemo(
    () => (focusSet ? [...focusSet].map((id) => graph.nodes.get(id)).filter((n): n is GNode => !!n).sort((a, b) => b.degree - a.degree) : []),
    [focusSet],
  );

  const vis = useRef<Vis>({ selectedId, hoverId: null, dimming: false, focusMode, pathSet, focusSet, focusOrder, order, adj, insets });
  const dimming = pathSet.size > 0 || (focusMode && focusSet !== null);
  vis.current = { ...vis.current, selectedId, dimming, focusMode, pathSet, focusSet, focusOrder, order, adj, insets };

  const refresh = useCallback(() => fg.current?.refresh?.(), []);
  useEffect(() => {
    refresh();
  }, [selectedId, dimming, pathSet, focusSet, version, refresh]);

  const isLit = (v: Vis, id: string): boolean => {
    if (v.pathSet.size > 0) return v.pathSet.has(id) || id === v.selectedId;
    if (v.focusMode && v.focusSet) return v.focusSet.has(id);
    return true;
  };
  const linkLit = (v: Vis, l: GLink): boolean => {
    const a = endId(l.source);
    const b = endId(l.target);
    if (v.pathSet.size > 0) return v.pathSet.has(a) && v.pathSet.has(b);
    if (v.focusMode && v.selectedId) return a === v.selectedId || b === v.selectedId;
    return true;
  };
  const linkEmph = (v: Vis, l: GLink): boolean => {
    const a = endId(l.source);
    const b = endId(l.target);
    if (v.pathSet.size > 0) return v.pathSet.has(a) && v.pathSet.has(b);
    const h = v.hoverId;
    return (v.selectedId !== null && (a === v.selectedId || b === v.selectedId)) || (h !== null && (a === h || b === h));
  };

  // ------------------------------------------------------------ node drawing
  const paintNode = useCallback((node: object, ctx: CanvasRenderingContext2D, scale: number) => {
    const n = node as GNode;
    if (n.x === undefined || n.y === undefined) return;
    const v = vis.current;
    const r = nodeRadius(n);
    const lit = !v.dimming || isLit(v, n.id);
    const colour = areaColour(n.areaId);
    const isArea = n.kind === 'area';
    const base = lit ? 1 : 0.13;
    const px = 1 / scale;
    ctx.globalAlpha = base;
    if (isArea) {
      ctx.beginPath();
      ctx.arc(n.x, n.y, r + 9, 0, 2 * Math.PI);
      ctx.fillStyle = withAlpha(colour, 0.1);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(n.x, n.y, r + 4.5, 0, 2 * Math.PI);
      ctx.lineWidth = 1.2 * px;
      ctx.strokeStyle = withAlpha(colour, 0.55);
      ctx.stroke();
    } else if (n.kind === 'group') {
      ctx.beginPath();
      ctx.arc(n.x, n.y, r + 3, 0, 2 * Math.PI);
      ctx.lineWidth = 1 * px;
      ctx.strokeStyle = withAlpha(colour, 0.45);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(n.x, n.y, r, 0, 2 * Math.PI);
    if (n.status === 'rejected') {
      ctx.fillStyle = BG;
      ctx.fill();
      ctx.setLineDash([2.4 * px, 1.8 * px]);
      ctx.lineWidth = 1.3 * px;
      ctx.strokeStyle = colour;
      ctx.stroke();
      ctx.setLineDash([]);
    } else if (n.status === 'paused') {
      ctx.globalAlpha = base * 0.45;
      ctx.fillStyle = colour;
      ctx.fill();
      ctx.globalAlpha = base;
      ctx.lineWidth = 1 * px;
      ctx.strokeStyle = colour;
      ctx.stroke();
    } else {
      ctx.fillStyle = colour;
      ctx.fill();
      if (n.status === 'done') {
        ctx.beginPath();
        ctx.arc(n.x, n.y, r + 2.2, 0, 2 * Math.PI);
        ctx.lineWidth = 1.2 * px;
        ctx.strokeStyle = '#7bd88f';
        ctx.stroke();
      }
    }
    // zoomed in: the kind's icon inside the node, dark on the fill (in the colour on a hollow node)
    const fade = iconFade(r * scale);
    if (fade > 0) {
      const size = r * 1.25;
      const k = size / 24;
      ctx.save();
      ctx.globalAlpha = base * fade * (n.status === 'paused' ? 0.8 : 1);
      ctx.translate(n.x - size / 2, n.y - size / 2);
      ctx.scale(k, k);
      ctx.lineWidth = 2.1;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = n.status === 'rejected' ? colour : n.status === 'paused' ? LABEL : BG;
      ctx.stroke(iconPath(n.kind));
      ctx.restore();
      ctx.globalAlpha = base;
    }
    if (n.id === v.selectedId || v.pathSet.has(n.id)) {
      ctx.globalAlpha = 1;
      ctx.beginPath();
      ctx.arc(n.x, n.y, r + (isArea ? 8 : 4), 0, 2 * Math.PI);
      ctx.lineWidth = 1.8 * px;
      ctx.strokeStyle = n.id !== v.selectedId ? ACCENT_PATH : '#ffffff';
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }, []);

  const paintPointer = useCallback((node: object, colour: string, ctx: CanvasRenderingContext2D, scale: number) => {
    const n = node as GNode;
    if (n.x === undefined || n.y === undefined) return;
    const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    const r = Math.max(nodeRadius(n) + (coarse ? 6 : 3), coarse ? 14 / Math.max(scale, 0.2) : 0);
    ctx.fillStyle = colour;
    ctx.beginPath();
    ctx.arc(n.x, n.y, r, 0, 2 * Math.PI);
    ctx.fill();
  }, []);

  // ------------------------------------------------------------ labels, drawn once per frame after all nodes
  // A coarse grid of the boxes already drawn this frame keeps titles from colliding.
  const grid = useRef(new Map<number, number[]>());
  const boxes = useRef<number[]>([]);
  const onPost = useCallback((ctx: CanvasRenderingContext2D, scale: number) => {
    const v = vis.current;
    const m = ctx.getTransform();
    const k = m.a; // device pixels per graph unit
    const dpr = k / scale;
    const W = ctx.canvas.width;
    const H = ctx.canvas.height;
    const vr = visibleRect(W / dpr, H / dpr, v.insets);
    const minX = vr.l * dpr - 20;
    const maxX = (vr.l + vr.w) * dpr + 20;
    const minY = vr.t * dpr - 20;
    const maxY = (vr.t + vr.h) * dpr + 20;
    const CELL = 64;
    const g = grid.current;
    g.clear();
    const bx = boxes.current;
    bx.length = 0;

    const overlaps = (x0: number, y0: number, x1: number, y1: number): boolean => {
      for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++) {
        for (let cy = Math.floor(y0 / CELL); cy <= Math.floor(y1 / CELL); cy++) {
          const list = g.get(cx * 8192 + cy);
          if (!list) continue;
          for (const i of list) if (x0 < bx[i + 2] && x1 > bx[i] && y0 < bx[i + 3] && y1 > bx[i + 1]) return true;
        }
      }
      return false;
    };
    const claim = (x0: number, y0: number, x1: number, y1: number) => {
      const i = bx.length;
      bx.push(x0, y0, x1, y1);
      for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++) {
        for (let cy = Math.floor(y0 / CELL); cy <= Math.floor(y1 / CELL); cy++) {
          const key = cx * 8192 + cy;
          const list = g.get(key);
          if (list) list.push(i);
          else g.set(key, [i]);
        }
      }
    };

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.lineJoin = 'round';

    const drawLabel = (n: GNode, force: boolean): boolean => {
      if (n.x === undefined || n.y === undefined) return false;
      const sx = k * n.x + m.e;
      const sy = k * n.y + m.f;
      if (sx < minX || sx > maxX || sy < minY || sy > maxY) return false;
      const isArea = n.kind === 'area';
      const fs = (isArea ? 14.5 : 12.5) / scale;
      ctx.font = `${isArea ? 600 : 500} ${fs}px ${FONT}`;
      const text = clip(n.title, isArea ? 36 : 28);
      const w = ctx.measureText(text).width * k;
      const r = nodeRadius(n) * k;
      const gap = (isArea ? 12 : 4) * dpr;
      const x0 = sx - w / 2 - 3 * dpr;
      const x1 = sx + w / 2 + 3 * dpr;
      const y0 = sy + r + gap;
      const y1 = y0 + fs * k * 1.15;
      if (!force && overlaps(x0, y0, x1, y1)) return false;
      claim(x0, y0, x1, y1);
      const lit = !v.dimming || isLit(v, n.id);
      ctx.globalAlpha = lit ? 1 : 0.5;
      ctx.lineWidth = 4 / scale;
      ctx.strokeStyle = HALO;
      ctx.strokeText(text, n.x, y0 / k - m.f / k);
      ctx.fillStyle = n.status === 'rejected' ? LABEL_DIM : LABEL;
      ctx.fillText(text, n.x, y0 / k - m.f / k);
      if (n.status === 'rejected') ctx.fillRect(n.x - w / k / 2, y0 / k - m.f / k + fs * 0.56, w / k, Math.max(0.7 / scale, 0.4));
      ctx.globalAlpha = 1;
      return true;
    };

    // 1. areas always, the selected node, the hovered node
    const forced = new Set<string>();
    for (const n of v.order) {
      if (n.kind !== 'area') break;
      drawLabel(n, true);
      forced.add(n.id);
    }
    for (const id of [v.selectedId, v.hoverId]) {
      if (!id || forced.has(id)) continue;
      const n = graph.nodes.get(id);
      if (n) {
        drawLabel(n, true);
        forced.add(id);
      }
    }
    for (const id of v.pathSet) {
      if (forced.has(id)) continue;
      const n = graph.nodes.get(id);
      if (n) {
        drawLabel(n, false);
        forced.add(id);
      }
    }
    // 2. the neighbours of the selected node, then 3. everything else by connectedness, skipping collisions
    let tries = 0;
    for (const n of v.focusOrder) {
      if (forced.has(n.id)) continue;
      drawLabel(n, false);
      forced.add(n.id);
    }
    if (!v.dimming) {
      // few titles when zoomed out, more as you come closer
      const budget = Math.round(6 * Math.pow(scale, 2.2)) + 6;
      let drawn = 0;
      for (const n of v.order) {
        if (drawn >= budget || ++tries > 600) break;
        if (forced.has(n.id)) continue;
        if (drawLabel(n, false)) drawn++;
      }
    }

    // 4. link types, only on links touching the selected or hovered node, never PART_OF into an area
    if (scale >= 0.55) {
      const seen = new Set<string>();
      let count = 0;
      ctx.font = `500 ${10.5 / scale}px ${FONT}`;
      ctx.textBaseline = 'middle';
      const ids = v.pathSet.size > 0 ? [...v.pathSet] : [v.selectedId, v.hoverId];
      for (const id of ids) {
        if (!id) continue;
        for (const l of v.adj.get(id) ?? []) {
          if (seen.has(l.id) || count > 40) continue;
          seen.add(l.id);
          const s = l.source as GNode;
          const t = l.target as GNode;
          if (typeof s !== 'object' || typeof t !== 'object' || s.x === undefined || t.x === undefined) continue;
          if (isAreaPartOf(l) || !linkEmph(v, l)) continue;
          const mx = (s.x + t.x) / 2;
          const my = ((s.y ?? 0) + (t.y ?? 0)) / 2;
          const text = linkTypeText(l.type);
          const sx = k * mx + m.e;
          const sy = k * my + m.f;
          if (sx < minX || sx > maxX || sy < minY || sy > maxY) continue;
          const w = ctx.measureText(text).width * k;
          const h = 12 * dpr;
          if (overlaps(sx - w / 2, sy - h / 2, sx + w / 2, sy + h / 2)) continue;
          claim(sx - w / 2, sy - h / 2, sx + w / 2, sy + h / 2);
          ctx.lineWidth = 3.5 / scale;
          ctx.strokeStyle = HALO;
          ctx.strokeText(text, mx, my);
          ctx.fillStyle = '#b9c3dc';
          ctx.fillText(text, mx, my);
          count++;
        }
      }
    }
    ctx.textBaseline = 'alphabetic';
  }, []);

  const linkColour = useCallback((l: object) => {
    const link = l as GLink;
    const v = vis.current;
    if (v.pathSet.size > 0) return linkEmph(v, link) ? ACCENT_PATH : 'rgba(150,165,210,0.05)';
    if (v.dimming && !linkLit(v, link)) return 'rgba(150,165,210,0.05)';
    if (linkEmph(v, link)) return 'rgba(238,241,248,0.85)';
    if (isAreaPartOf(link)) {
      const s = graph.nodes.get(endId(link.source));
      return withAlpha(areaColour(s?.areaId ?? null), 0.3);
    }
    return 'rgba(150,165,210,0.26)';
  }, []);
  const linkWidth = useCallback((l: object) => (linkEmph(vis.current, l as GLink) ? 1.6 : 0.7), []);
  const arrowLen = useCallback((l: object) => (linkEmph(vis.current, l as GLink) ? 4.2 : 0), []);

  // ------------------------------------------------------------ forces and first fit
  const fitted = useRef(false);
  useEffect(() => {
    if (mode !== '2d') return;
    const g = fg.current;
    if (!g) return;
    g.d3Force?.('charge')?.strength(-130)?.distanceMax?.(380);
    g.d3Force?.('link')?.distance(58);
    g.d3Force?.('gravity', gravityForce(0.03, false));
  }, [mode]);

  // ------------------------------------------------------------ camera
  const anim = useRef(0);
  const camera = useCallback((x: number, y: number, k: number, ms: number) => {
    const g = fg.current;
    if (!g) return;
    cancelAnimationFrame(anim.current);
    if (ms <= 0 || prefersReducedMotion()) {
      g.zoom(k);
      g.centerAt(x, y);
      return;
    }
    const c0 = g.centerAt?.() ?? { x, y };
    const k0 = g.zoom() || k;
    const t0 = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / ms);
      const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      // interpolate zoom geometrically so it feels even
      g.zoom(k0 * Math.pow(k / k0, e));
      g.centerAt(c0.x + (x - c0.x) * e, c0.y + (y - c0.y) * e);
      if (t < 1) anim.current = requestAnimationFrame(step);
    };
    anim.current = requestAnimationFrame(step);
  }, []);

  /** Camera centre (graph units) that puts graph point (wx, wy) in the middle of the uncovered area at zoom k. */
  const aimAt = useCallback((wx: number, wy: number, k: number) => {
    const { w, h } = sizeRef.current;
    const vr = visibleRect(w, h, vis.current.insets);
    return { x: wx + (w / 2 - vr.cx) / k, y: wy + (h / 2 - vr.cy) / k };
  }, []);

  const fitNodes = useCallback(
    (nodes: GNode[], ms: number, maxK = 3) => {
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (const n of nodes) {
        if (n.x === undefined || n.y === undefined) continue;
        const r = nodeRadius(n) + 14;
        x0 = Math.min(x0, n.x - r);
        x1 = Math.max(x1, n.x + r);
        y0 = Math.min(y0, n.y - r);
        y1 = Math.max(y1, n.y + r);
      }
      if (!isFinite(x0)) return;
      const { w, h } = sizeRef.current;
      const vr = visibleRect(w, h, vis.current.insets);
      const pad = 36;
      const k = Math.max(0.12, Math.min(maxK, (vr.w - pad * 2) / Math.max(40, x1 - x0), (vr.h - pad * 2) / Math.max(40, y1 - y0)));
      const a = aimAt((x0 + x1) / 2, (y0 + y1) / 2, k);
      camera(a.x, a.y, k, ms);
    },
    [aimAt, camera],
  );

  const frameSelection = useCallback(
    (id: string, ms: number) => {
      const n = graph.nodes.get(id);
      if (!n || n.x === undefined || n.y === undefined) return;
      const near = [...(vis.current.focusSet ?? [id])].map((i) => graph.nodes.get(i)).filter((x): x is GNode => !!x && x.x !== undefined);
      const { w, h } = sizeRef.current;
      const vr = visibleRect(w, h, vis.current.insets);
      let dx = 60;
      let dy = 60;
      for (const o of near) {
        dx = Math.max(dx, Math.abs((o.x ?? 0) - n.x) + 40);
        dy = Math.max(dy, Math.abs((o.y ?? 0) - n.y) + 40);
      }
      const k = Math.max(0.5, Math.min(2.1, (vr.w / 2 - 30) / dx, (vr.h / 2 - 30) / dy));
      const a = aimAt(n.x, n.y, k);
      camera(a.x, a.y, k, ms);
    },
    [aimAt, camera],
  );

  useEffect(() => {
    if (mode !== '2d') return;
    const centre = (id: string, tries = 0) => {
      const n = graph.nodes.get(id);
      if (!n || !fg.current) return;
      if (n.x === undefined) {
        if (tries < 14) setTimeout(() => centre(id, tries + 1), 150);
        return;
      }
      const g = fg.current;
      const k0 = Math.max(g.zoom?.() ?? 1, 1);
      const a = aimAt(n.x, n.y ?? 0, k0);
      camera(a.x, a.y, k0, 450);
      // the neighbourhood settles a moment later; frame it once it has
      setTimeout(() => {
        if (getState().selectedId === id) frameSelection(id, 650);
      }, 1100);
    };
    mapCommands.center = centre;
    mapCommands.fit = () => fitNodes(data.nodes, 500);
    mapCommands.fitPath = () => {
      setTimeout(() => fitNodes([...vis.current.pathSet].map((id) => graph.nodes.get(id)).filter((n): n is GNode => !!n), 700, 2.4), 500);
    };
    const pending = takePendingCenter();
    if (pending) setTimeout(() => centre(pending), 400);
    return () => {
      mapCommands.center = () => {};
      mapCommands.fit = () => {};
      mapCommands.fitPath = () => {};
    };
  }, [mode, aimAt, camera, fitNodes, frameSelection, data]);

  // A panel opened or closed: keep the selected node (or whatever was in the middle) in the middle of what is still visible.
  const lastInsets = useRef(insets);
  useEffect(() => {
    const prev = lastInsets.current;
    lastInsets.current = insets;
    if (mode !== '2d' || !fg.current) return;
    if (prev.l === insets.l && prev.r === insets.r && prev.t === insets.t && prev.b === insets.b) return;
    const g = fg.current;
    const id = getState().selectedId;
    const sel = id ? graph.nodes.get(id) : undefined;
    if (sel && sel.x !== undefined) {
      const k = g.zoom();
      const a = aimAt(sel.x, sel.y ?? 0, k);
      camera(a.x, a.y, k, 380);
      return;
    }
    const { w, h } = sizeRef.current;
    const old = visibleRect(w, h, prev);
    const world = g.screen2GraphCoords?.(old.cx, old.cy);
    if (!world) return;
    const k = g.zoom();
    const a = aimAt(world.x, world.y, k);
    camera(a.x, a.y, k, 380);
  }, [insets, mode, aimAt, camera]);

  const onEngineStop = useCallback(() => {
    if (fitted.current || getState().selectedId || graph.nodes.size === 0) return;
    fitted.current = true;
    fitNodes(data.nodes, 450, 2.6);
  }, [fitNodes, data]);

  useEffect(() => {
    const el = wrap.current;
    const stop = () => cancelAnimationFrame(anim.current);
    el?.addEventListener('wheel', stop, { passive: true });
    return () => {
      el?.removeEventListener('wheel', stop);
    };
  }, []);

  const lastNodeClick = useRef(0);
  const dataRef = useRef(data);
  dataRef.current = data;

  const onNodeClick = useCallback((node: object) => {
    lastNodeClick.current = performance.now();
    const id = (node as GNode).id;
    if (getState().uiMode === 'simple') openNode(id);
    else void selectNode(id);
  }, []);
  const onHover = useCallback(
    (n: object | null) => {
      vis.current.hoverId = n ? (n as GNode).id : null;
      refresh();
    },
    [refresh],
  );
  const onDragEnd = useCallback((node: object) => {
    const n = node as GNode;
    n.fx = n.x;
    n.fy = n.y;
  }, []);

  // force-graph cancels clicks whenever a touch pointermove fires (because ev.movementX is undefined on touch),
  // so small natural finger movement swallows node taps. Recover clean touch taps by hit-testing the graph.
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    let tap: { id: number; x: number; y: number; t: number } | null = null;
    const onDown = (e: PointerEvent) => {
      cancelAnimationFrame(anim.current);
      if (e.pointerType === 'touch' && e.isPrimary && getState().mode === '2d') {
        tap = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now() };
      } else {
        tap = null;
      }
    };
    const onCancel = () => {
      tap = null;
    };
    const onUp = (e: PointerEvent) => {
      const d = tap;
      tap = null;
      if (!d || e.pointerId !== d.id || getState().mode !== '2d') return;
      if (performance.now() - d.t > 450 || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 12) return;
      const g = fg.current;
      if (!g) return;
      const rect = el.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      setTimeout(() => {
        if (lastNodeClick.current >= d.t) return;
        const pt = g.screen2GraphCoords?.(sx, sy);
        const zoom = g.zoom?.() || 1;
        if (!pt) return;
        let best: GNode | null = null;
        let bestDist = Infinity;
        for (const n of dataRef.current.nodes) {
          if (n.x === undefined || n.y === undefined) continue;
          const distPx = Math.hypot(n.x - pt.x, n.y - pt.y) * zoom;
          const hitPx = Math.max(nodeRadius(n) * zoom + 10, 22);
          if (distPx <= hitPx && distPx < bestDist) {
            best = n;
            bestDist = distPx;
          }
        }
        if (best) onNodeClick(best);
      }, 40);
    };
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onCancel);
    return () => {
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onCancel);
    };
  }, [onNodeClick]);

  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  const noNodes = !graphLoading && !graphError && graph.nodes.size === 0;
  const onSelect3d = useCallback((id: string) => (getState().uiMode === 'simple' ? openNode(id) : void selectNode(id, { center: false })), []);
  const onBg = useCallback(() => clearSelection(), []);

  return (
    <div className="map" ref={wrap} data-testid="map" aria-label="Graph map">
      {mode === '2d' ? (
        <ForceGraph2D
          ref={fg}
          width={size.w}
          height={size.h}
          graphData={data}
          backgroundColor="rgba(0,0,0,0)"
          enableNodeDrag={!coarse}
          nodeRelSize={1}
          nodeVal={(n: object) => nodeRadius(n as GNode) ** 2}
          nodeLabel={() => ''}
          nodeCanvasObjectMode={() => 'replace'}
          nodeCanvasObject={paintNode}
          nodePointerAreaPaint={paintPointer}
          onRenderFramePost={onPost}
          linkColor={linkColour}
          linkWidth={linkWidth}
          linkLabel={() => ''}
          linkDirectionalArrowLength={arrowLen}
          linkDirectionalArrowRelPos={1}
          linkDirectionalArrowColor={linkColour}
          onNodeClick={onNodeClick}
          onNodeHover={onHover}
          onNodeDragEnd={onDragEnd}
          onBackgroundClick={onBg}
          warmupTicks={graph.nodes.size > 0 && !fitted.current ? 120 : 0}
          cooldownTime={2200}
          onEngineStop={onEngineStop}
          d3VelocityDecay={0.34}
          minZoom={0.1}
          maxZoom={10}
        />
      ) : (
        <Suspense fallback={<div className="map-overlay"><Loading what="Loading the 3D view" /></div>}>
          <Scene3D
            data={data}
            version={version}
            selectedId={selectedId}
            focusSet={focusSet}
            pathSet={pathSet}
            focusMode={focusMode}
            width={size.w}
            height={size.h}
            insets={insets}
            onSelect={onSelect3d}
            onBackground={onBg}
          />
        </Suspense>
      )}

      {graphLoading && (
        <div className="map-overlay">
          <Loading what="Loading the map" />
        </div>
      )}
      {graphError && (
        <div className="map-overlay">
          <div className="state error" role="alert">
            <span>{graphError}</span>
            <button type="button" className="btn small" onClick={() => void loadOverview()}>
              Try again
            </button>
          </div>
        </div>
      )}
      {noNodes && (
        <div className="map-overlay">
          <div className="state empty big">
            <strong>The map is empty.</strong>
            <span>Add some text in the Inbox and Sidera will propose the first nodes. Nothing is added until you accept it.</span>
          </div>
        </div>
      )}
      {mode === '2d' && <div className="map-foot" aria-live="polite">
        <span>
          {data.nodes.length} shown{meta ? ` of ${meta.stats.nodes}` : ''} nodes
        </span>
        {filtersActive && (
          <button type="button" className="linklike" onClick={() => setState({ filters: { areas: [], kinds: [], statuses: [] } })}>
            clear filters
          </button>
        )}
        <button type="button" className="linklike" onClick={() => mapCommands.fit()}>
          fit to screen
        </button>
      </div>}
    </div>
  );
}
