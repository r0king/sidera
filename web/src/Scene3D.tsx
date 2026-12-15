// The 3D view: a night sky with the graph as constellations. Loaded lazily together with three.js.
//
// Everything that changes per frame or per selection happens on three.js objects directly, never through React:
// node objects are built once per node and restyled in place, labels are a handful of reused text sprites,
// and one requestAnimationFrame loop handles the pulse and keeps label sizes constant on screen.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ForceGraph3D from 'react-force-graph-3d';
import * as THREE from 'three';
import { mapCommands } from './actions.ts';
import { ACCENT_PATH, BG, FONT, adjacency, iconFade, iconPath, endId, isHub, nodeRadius, prefersReducedMotion, visibleRect, type SceneProps } from './mapStyle.ts';
import { areaColour, graph, useApp, type GLink, type GNode } from './store.ts';
import { KindIcon } from './KindIcon.tsx';

const SKY = '#060913';
const LINK_BASE = '#7888c2';
const LINK_EMPH = '#e4e9ff';
const LINK_DIM = '#1d233a';
const BAND = 78; // height between area bands when layers are on
const FOV = 50;

// ------------------------------------------------------------------ shared resources, made once

let glowTex: THREE.CanvasTexture | null = null;
let ringTex: THREE.CanvasTexture | null = null;
const coreGeo = new THREE.SphereGeometry(1, 14, 10);
const pickGeo = new THREE.SphereGeometry(1, 6, 4);
const pickMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });

function canvasTexture(draw: (g: CanvasRenderingContext2D, s: number) => void, size = 128): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  draw(g, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
function glow(): THREE.CanvasTexture {
  glowTex ??= canvasTexture((g, s) => {
    const gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    gr.addColorStop(0, 'rgba(255,255,255,1)');
    gr.addColorStop(0.16, 'rgba(255,255,255,0.6)');
    gr.addColorStop(0.42, 'rgba(255,255,255,0.15)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, s, s);
  });
  return glowTex;
}
function ring(): THREE.CanvasTexture {
  ringTex ??= canvasTexture((g, s) => {
    g.strokeStyle = 'rgba(255,255,255,0.95)';
    g.lineWidth = s * 0.028;
    g.beginPath();
    g.arc(s / 2, s / 2, s * 0.44, 0, Math.PI * 2);
    g.stroke();
    g.strokeStyle = 'rgba(255,255,255,0.22)';
    g.lineWidth = s * 0.08;
    g.beginPath();
    g.arc(s / 2, s / 2, s * 0.44, 0, Math.PI * 2);
    g.stroke();
  });
  return ringTex;
}

const coreMats = new Map<string, THREE.MeshBasicMaterial>();
function coreMat(colour: string, opacity: number, wire: boolean): THREE.MeshBasicMaterial {
  const key = `${colour}|${opacity}|${wire}`;
  let m = coreMats.get(key);
  if (!m) {
    m = new THREE.MeshBasicMaterial({ color: new THREE.Color(colour), transparent: opacity < 1, opacity, wireframe: wire });
    coreMats.set(key, m);
  }
  return m;
}
const spriteMats = new Map<string, THREE.SpriteMaterial>();
function glowMat(colour: string, opacity: number, kind: 'glow' | 'ring'): THREE.SpriteMaterial {
  const key = `${kind}|${colour}|${opacity}`;
  let m = spriteMats.get(key);
  if (!m) {
    m = new THREE.SpriteMaterial({
      map: kind === 'glow' ? glow() : ring(),
      color: new THREE.Color(colour),
      transparent: true,
      opacity,
      depthWrite: false,
      blending: kind === 'glow' ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    spriteMats.set(key, m);
  }
  return m;
}

// ------------------------------------------------------------------ kind icons

const iconTex = new Map<string, THREE.CanvasTexture>();
/** The kind's line icon, white on clear, tinted by the sprite material. */
function kindTexture(kind: string): THREE.CanvasTexture {
  let tex = iconTex.get(kind);
  if (tex) return tex;
  const s = 128;
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const g = c.getContext('2d')!;
  g.scale(s / 24, s / 24);
  g.lineWidth = 2.1;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.strokeStyle = '#ffffff';
  g.stroke(iconPath(kind));
  tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  iconTex.set(kind, tex);
  return tex;
}

function makeIcon(kind: string): THREE.Sprite {
  // One material per node, because each fades on its own as the camera moves.
  const mat = new THREE.SpriteMaterial({ map: kindTexture(kind), color: new THREE.Color(BG), transparent: true, opacity: 0, depthWrite: false, fog: false });
  const sp = new THREE.Sprite(mat);
  sp.raycast = () => {};
  sp.renderOrder = 5;
  sp.visible = false;
  return sp;
}

// ------------------------------------------------------------------ labels

interface Label {
  sprite: THREE.Sprite;
  w: number; // css pixels at 1x
  h: number;
}
const labelCache = new Map<string, Label>();
function makeLabel(text: string, area: boolean): Label {
  const key = (area ? 'A|' : 'N|') + text;
  const hit = labelCache.get(key);
  if (hit) return hit;
  const scale = 2;
  const fs = area ? 15 : 12.5;
  const font = `${area ? 600 : 500} ${fs * scale}px ${FONT}`;
  const probe = document.createElement('canvas').getContext('2d')!;
  probe.font = font;
  const tw = Math.ceil(probe.measureText(text).width);
  const pad = 8 * scale;
  const c = document.createElement('canvas');
  c.width = tw + pad * 2;
  c.height = Math.ceil(fs * scale * 1.35) + pad;
  const g = c.getContext('2d')!;
  g.font = font;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineJoin = 'round';
  g.lineWidth = 5 * scale;
  g.strokeStyle = 'rgba(7,10,20,0.92)';
  g.strokeText(text, c.width / 2, c.height / 2);
  g.fillStyle = '#eef1f8';
  g.fillText(text, c.width / 2, c.height / 2);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false, fog: false });
  const sprite = new THREE.Sprite(mat);
  sprite.renderOrder = 20;
  sprite.center.set(0.5, 1.15);
  sprite.raycast = () => {};
  const l = { sprite, w: c.width / scale, h: c.height / scale };
  labelCache.set(key, l);
  return l;
}

// ------------------------------------------------------------------ sky

function buildSky(): THREE.Group {
  const sky = new THREE.Group();
  let seed = 7;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const layer = (count: number, size: number, alpha: number, map?: THREE.Texture) => {
    const pos = new Float32Array(count * 3);
    const col = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const u = rnd() * 2 - 1;
      const th = rnd() * Math.PI * 2;
      const r = 2600 + rnd() * 1400;
      const s = Math.sqrt(1 - u * u);
      pos.set([r * s * Math.cos(th), r * u, r * s * Math.sin(th)], i * 3);
      const warm = rnd();
      const b = 0.55 + rnd() * 0.45;
      col.set(warm > 0.82 ? [b, b * 0.9, b * 0.75] : warm > 0.6 ? [b * 0.78, b * 0.86, b] : [b, b, b], i * 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const mat = new THREE.PointsMaterial({ size, vertexColors: true, sizeAttenuation: false, transparent: true, opacity: alpha, depthWrite: false, fog: false, map: map ?? null, blending: map ? THREE.AdditiveBlending : THREE.NormalBlending });
    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false;
    pts.raycast = () => {};
    sky.add(pts);
  };
  layer(2600, 1.3, 0.55);
  layer(900, 2, 0.75);
  layer(140, 9, 0.7, glow());
  return sky;
}

// ------------------------------------------------------------------ node objects

interface NodeObj {
  node: GNode;
  group: THREE.Group;
  core: THREE.Mesh;
  glow: THREE.Sprite;
  pick: THREE.Mesh;
  haze?: THREE.Sprite;
  ring?: THREE.Sprite;
  done?: THREE.Sprite;
  label?: Label;
  /** The kind's icon, made the first time the node is seen up close. */
  icon?: THREE.Sprite;
  coreR?: number;
  lastKey?: string;
}

interface Look {
  lit: boolean;
  selected: boolean;
  path: boolean;
  near: boolean;
  hover: boolean;
}

function buildNode(n: GNode): NodeObj {
  const group = new THREE.Group();
  group.userData.id = n.id;
  const core = new THREE.Mesh(coreGeo, coreMat('#ffffff', 1, false));
  const gl = new THREE.Sprite(glowMat('#ffffff', 0.5, 'glow'));
  gl.raycast = () => {};
  const pick = new THREE.Mesh(pickGeo, pickMat);
  group.add(gl, core, pick);
  const o: NodeObj = { node: n, group, core, glow: gl, pick };
  if (n.kind === 'group') {
    // A group is a small hub: a ring like an area's, without the haze.
    const rg = new THREE.Sprite(glowMat('#ffffff', 0.7, 'ring'));
    rg.raycast = () => {};
    group.add(rg);
    o.ring = rg;
  } else if (n.kind === 'area') {
    const haze = new THREE.Sprite(glowMat('#ffffff', 0.1, 'glow'));
    haze.raycast = () => {};
    haze.renderOrder = -1;
    const rg = new THREE.Sprite(glowMat('#ffffff', 0.7, 'ring'));
    rg.raycast = () => {};
    group.add(haze, rg);
    o.haze = haze;
    o.ring = rg;
  }
  return o;
}

/** Restyles a node object in place. Cheap when nothing changed for it. */
function styleNode(o: NodeObj, look: Look) {
  const n = o.node;
  const key = `${n.status}|${n.areaId}|${n.degree}|${look.lit}|${look.selected}|${look.path}|${look.near}|${look.hover}`;
  if (o.lastKey === key) return;
  o.lastKey = key;
  const colour = areaColour(n.areaId);
  const r = nodeRadius(n);
  const area = n.kind === 'area';
  const lit = look.lit;
  const boost = look.selected ? 1.5 : look.hover || look.path ? 1.25 : look.near ? 1.1 : 1;
  const coreR = r * 0.5 * (lit ? 1 : 0.8);
  o.core.scale.setScalar(coreR);
  o.coreR = coreR;
  o.pick.scale.setScalar(Math.max(coreR * 2, 4.5));

  let coreOpacity = lit ? 1 : 0.35;
  let glowOpacity = lit ? 0.55 : 0.05;
  let wire = false;
  if (n.status === 'rejected') {
    wire = true;
    coreOpacity = lit ? 0.85 : 0.25;
    glowOpacity = lit ? 0.14 : 0.03;
  } else if (n.status === 'paused') {
    coreOpacity = lit ? 0.5 : 0.2;
    glowOpacity = lit ? 0.28 : 0.04;
  }
  if (look.selected || look.path || look.hover) glowOpacity = Math.min(1, glowOpacity + 0.3);
  o.core.material = coreMat(look.path && !look.selected ? '#fff3cf' : lit ? colour : '#6a7392', coreOpacity, wire);
  o.glow.material = glowMat(look.path ? ACCENT_PATH : colour, Math.round(glowOpacity * 100) / 100, 'glow');
  o.glow.scale.setScalar(r * (area ? 9 : 6.4) * boost * (lit ? 1 : 0.55));

  if (o.haze) {
    o.haze.material = glowMat(colour, lit ? 0.09 : 0.02, 'glow');
    o.haze.scale.setScalar(180);
  }
  if (o.ring) {
    o.ring.material = glowMat(colour, lit ? (area ? 0.75 : 0.5) : 0.12, 'ring');
    o.ring.scale.setScalar(coreR * 3.4);
  }
  // done: a green ring around the core
  if (n.status === 'done') {
    if (!o.done) {
      o.done = new THREE.Sprite(glowMat('#7bd88f', 0.9, 'ring'));
      o.done.raycast = () => {};
      o.group.add(o.done);
    }
    o.done.visible = true;
    o.done.material = glowMat('#7bd88f', lit ? 0.9 : 0.2, 'ring');
    o.done.scale.setScalar(coreR * 3.1);
  } else if (o.done) o.done.visible = false;
}

// ------------------------------------------------------------------ the component

interface Hover {
  id: string;
}

const ORBIT_KEY = 'sidera.3d.orbit';
const LABELS_KEY = 'sidera.3d.labels';
const LAYERS_KEY = 'sidera.3d.layers';

function readBool(key: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    if (v === '1') return true;
    if (v === '0') return false;
  } catch { /* ignore */ }
  return fallback;
}

function writeBool(key: string, v: boolean) {
  try {
    localStorage.setItem(key, v ? '1' : '0');
  } catch { /* ignore */ }
}

export default function Scene3D(p: SceneProps) {
  const { data, selectedId, focusSet, pathSet, focusMode, width, height, insets, onSelect, onBackground, version } = p;
  const meta = useApp((s) => s.meta);
  const fg = useRef<any>(null); // eslint-disable-line @typescript-eslint/no-explicit-any
  const wrap = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const reduced = useMemo(() => prefersReducedMotion(), []);

  const [orbit, setOrbit] = useState(() => !reduced && readBool(ORBIT_KEY, true));
  const [labelsOn, setLabelsOn] = useState(() => readBool(LABELS_KEY, true));
  const [layers, setLayers] = useState(() => readBool(LAYERS_KEY, false));
  const [hover, setHover] = useState<Hover | null>(null);

  useEffect(() => writeBool(ORBIT_KEY, orbit), [orbit]);
  useEffect(() => writeBool(LABELS_KEY, labelsOn), [labelsOn]);
  useEffect(() => writeBool(LAYERS_KEY, layers), [layers]);

  // Everything the imperative code reads lives in one ref.
  const live = useRef({ selectedId, focusSet, pathSet, focusMode, labelsOn, hoverId: null as string | null, orbit, width, height, insets, layers });
  live.current = { ...live.current, selectedId, focusSet, pathSet, focusMode, labelsOn, hoverId: hover?.id ?? null, orbit, width, height, insets, layers };

  const objs = useRef(new Map<string, NodeObj>());
  const shown = useRef<Label[]>([]);
  const selRing = useRef<THREE.Sprite | null>(null);
  const interacted = useRef(false);
  const lastInput = useRef(performance.now());
  const mouse = useRef({ x: 0, y: 0 });
  const planes = useRef<THREE.Group | null>(null);

  const adj = useMemo(() => {
    void version;
    return adjacency();
  }, [version]);
  const adjRef = useRef(adj);
  adjRef.current = adj;
  const byDegree = useMemo(() => [...data.nodes].filter((n) => n.kind !== 'area').sort((a, b) => b.degree - a.degree).slice(0, 90), [data]);
  const byDegreeRef = useRef(byDegree);
  byDegreeRef.current = byDegree;

  const dimming = pathSet.size > 0 || (focusMode && focusSet !== null);

  const lookOf = useCallback((id: string): Look => {
    const s = live.current;
    const lit = s.pathSet.size > 0 ? s.pathSet.has(id) || id === s.selectedId : s.focusMode && s.focusSet ? s.focusSet.has(id) : true;
    return {
      lit,
      selected: id === s.selectedId,
      path: s.pathSet.has(id),
      near: !!s.focusSet && s.focusSet.has(id),
      hover: id === s.hoverId,
    };
  }, []);

  const restyleAll = useCallback(() => {
    for (const [id, o] of objs.current) styleNode(o, lookOf(id));
  }, [lookOf]);

  const nodeObject = useCallback(
    (node: object) => {
      const n = node as GNode;
      let o = objs.current.get(n.id);
      if (!o || o.node !== n) {
        o = buildNode(n);
        objs.current.set(n.id, o);
      }
      styleNode(o, lookOf(n.id));
      return o.group;
    },
    [lookOf],
  );

  // ------------------------------------------------------------ links
  const pairCurve = useMemo(() => {
    void version;
    const count = new Map<string, number>();
    const idx = new Map<string, number>();
    for (const l of data.links) {
      const k = [endId(l.source), endId(l.target)].sort().join('|');
      count.set(k, (count.get(k) ?? 0) + 1);
    }
    const seen = new Map<string, number>();
    for (const l of data.links) {
      const k = [endId(l.source), endId(l.target)].sort().join('|');
      const i = seen.get(k) ?? 0;
      seen.set(k, i + 1);
      if ((count.get(k) ?? 1) > 1) idx.set(l.id, i + 1);
    }
    return idx;
  }, [data]);

  const emph = useCallback(
    (l: GLink): boolean => {
      const a = endId(l.source);
      const b = endId(l.target);
      if (pathSet.size > 0) return pathSet.has(a) && pathSet.has(b);
      const h = hover?.id ?? null;
      return (selectedId !== null && (a === selectedId || b === selectedId)) || (h !== null && (a === h || b === h));
    },
    [pathSet, selectedId, hover],
  );
  const linkColor = useCallback(
    (l: GLink) => {
      if (pathSet.size > 0) return emph(l) ? ACCENT_PATH : LINK_DIM;
      if (emph(l)) return LINK_EMPH;
      if (dimming) return LINK_DIM;
      const s = graph.nodes.get(endId(l.source));
      const t = graph.nodes.get(endId(l.target));
      if (l.type === 'PART_OF' && isHub(t)) return areaColour(s?.areaId ?? null);
      return LINK_BASE;
    },
    [emph, pathSet, dimming],
  );
  const particles = useCallback((l: GLink) => (emph(l) ? (pathSet.size > 0 ? 4 : 3) : 0), [emph, pathSet]);
  const arrow = useCallback((l: GLink) => (emph(l) ? 4 : 0), [emph]);
  const curvature = useCallback((l: GLink) => (pairCurve.has(l.id) ? 0.28 : 0), [pairCurve]);
  const curveRot = useCallback((l: GLink) => ((pairCurve.get(l.id) ?? 0) * Math.PI * 2) / 3, [pairCurve]);

  // ------------------------------------------------------------ camera helpers
  const dirRef = useRef(new THREE.Vector3(0.28, 0.34, 1).normalize());
  const moveCamera = useCallback(
    (centre: THREE.Vector3, dist: number, ms: number) => {
      const g = fg.current;
      if (!g) return;
      const cam = g.camera() as THREE.PerspectiveCamera;
      const dir = cam.position.clone().sub(g.controls().target ?? centre);
      if (dir.lengthSq() < 1) dir.copy(dirRef.current);
      dir.normalize();
      g.cameraPosition({ x: centre.x + dir.x * dist, y: centre.y + dir.y * dist, z: centre.z + dir.z * dist }, centre, reduced ? 0 : ms);
    },
    [reduced],
  );
  const distanceFor = useCallback((radius: number) => {
    const s = live.current;
    const vr = visibleRect(s.width, s.height, s.insets);
    const aspect = Math.max(0.5, vr.w / Math.max(1, vr.h));
    const half = Math.atan(Math.tan((FOV * Math.PI) / 360) * Math.min(1, aspect));
    return (radius * 1.02) / Math.sin(half);
  }, []);
  const sphereOf = useCallback((nodes: GNode[]) => {
    const pts = nodes.filter((n) => n.x !== undefined);
    if (!pts.length) return null;
    const c = new THREE.Vector3();
    for (const n of pts) c.add(new THREE.Vector3(n.x, n.y ?? 0, n.z ?? 0));
    c.multiplyScalar(1 / pts.length);
    let r = 20;
    for (const n of pts) r = Math.max(r, c.distanceTo(new THREE.Vector3(n.x, n.y ?? 0, n.z ?? 0)) + 12);
    return { c, r };
  }, []);
  /**
   * The centre and distance that fit every node on screen. Width and height are fitted separately,
   * so a tall phone screen is filled top to bottom. The width is measured all the way round the
   * vertical axis, so the idle orbit never swings a node off the side of the screen.
   */
  const fitView = useCallback((nodes: GNode[]) => {
    const g = fg.current;
    const pts = nodes.filter((n) => n.x !== undefined).map((n) => new THREE.Vector3(n.x, n.y ?? 0, n.z ?? 0));
    if (!g || !pts.length) return null;
    const cam = g.camera() as THREE.PerspectiveCamera;
    const lo = new THREE.Vector3(Infinity, Infinity, Infinity);
    const hi = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
    for (const p of pts) { lo.min(p); hi.max(p); }
    const centre = lo.clone().add(hi).multiplyScalar(0.5);
    // The camera's current direction, and the same direction turned round the vertical axis in
    // steps, so whatever the idle orbit turns to still shows every node.
    const target = (g.controls().target as THREE.Vector3 | undefined) ?? centre;
    const base = cam.position.clone().sub(target);
    if (base.lengthSq() < 1) base.copy(dirRef.current);
    base.normalize();
    const dirs = Array.from({ length: 8 }, (_, k) => base.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), (k * Math.PI) / 4));
    const s = live.current;
    const vr = visibleRect(s.width, s.height, s.insets);
    const aspect = Math.max(0.3, s.width / Math.max(1, s.height));
    const tanV = Math.tan((FOV * Math.PI) / 360);
    // How much of the screen the nodes may use, as a fraction of the half-width and half-height
    // (leaving room for glow and labels, and for the parts covered by a sheet).
    const limX = 0.86 * (vr.w / Math.max(1, s.width));
    const limY = 0.84 * (vr.h / Math.max(1, s.height));
    const fits = (d: number) => {
      for (const dir of dirs) {
        const pos = centre.clone().add(dir.clone().multiplyScalar(d));
        const fwd = dir.clone().negate();
        const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize();
        const up = new THREE.Vector3().crossVectors(right, fwd).normalize();
        for (const p of pts) {
          const v = p.clone().sub(pos);
          const z = v.dot(fwd);
          if (z <= 1) return false;
          if (Math.abs(v.dot(right) / (z * tanV * aspect)) > limX) return false;
          if (Math.abs(v.dot(up) / (z * tanV)) > limY) return false;
        }
      }
      return true;
    };
    let near = 40;
    let far = 400;
    while (!fits(far) && far < 200_000) { near = far; far *= 2; }
    for (let i = 0; i < 24; i++) {
      const mid = (near + far) / 2;
      if (fits(mid)) far = mid; else near = mid;
    }
    return { centre, dist: far };
  }, []);
  const frameAll = useCallback(
    (ms: number) => {
      const f = fitView(data.nodes);
      if (f) { moveCamera(f.centre, f.dist, ms); return; }
      const sp = sphereOf(data.nodes);
      if (sp) moveCamera(sp.c, distanceFor(sp.r), ms);
    },
    [data, fitView, sphereOf, moveCamera, distanceFor],
  );
  const flyToNode = useCallback(
    (id: string, ms: number, tries = 0) => {
      const n = graph.nodes.get(id);
      if (!n || !fg.current) return;
      if (n.x === undefined) {
        if (tries < 14) setTimeout(() => flyToNode(id, ms, tries + 1), 150);
        return;
      }
      const near = [...(live.current.focusSet ?? [id])].map((i) => graph.nodes.get(i)).filter((x): x is GNode => !!x && x.x !== undefined);
      const c = new THREE.Vector3(n.x, n.y ?? 0, n.z ?? 0);
      let r = 28;
      for (const o of near) r = Math.max(r, c.distanceTo(new THREE.Vector3(o.x, o.y ?? 0, o.z ?? 0)) + 10);
      moveCamera(c, Math.min(560, Math.max(n.kind === 'area' ? 210 : 140, distanceFor(r))), ms);
    },
    [moveCamera, distanceFor],
  );

  // ------------------------------------------------------------ one-time scene setup, loop and hooks
  useEffect(() => {
    let raf = 0;
    let stopped = false;
    let sky: THREE.Group | null = null;
    let scene: THREE.Scene | null = null;
    const frameTimers: ReturnType<typeof setTimeout>[] = [];
    const tmp = new THREE.Vector3();
    const v = new THREE.Vector3();
    const t0 = performance.now();

    const setup = () => {
      const g = fg.current;
      if (!g) {
        raf = requestAnimationFrame(setup);
        return;
      }
      scene = g.scene() as THREE.Scene;
      scene.fog = new THREE.FogExp2(0x090c15, 0.00042);
      sky = buildSky();
      scene.add(sky);
      const ctl = g.controls();
      if (ctl) {
        ctl.autoRotate = false;
        ctl.autoRotateSpeed = 0.4;
        ctl.enableDamping = true;
        ctl.dampingFactor = 0.12;
        ctl.minDistance = 25;
        ctl.maxDistance = 9000;
      }
      g.d3Force('charge')?.strength(-120)?.distanceMax?.(420);
      g.d3Force('link')?.distance(42);
      let nodes: GNode[] = [];
      const gravity = (alpha: number) => {
        for (const n of nodes) {
          const s = (n.degree === 0 ? 0.07 : 0.018) * alpha;
          n.vx = (n.vx ?? 0) - (n.x ?? 0) * s;
          n.vy = (n.vy ?? 0) - (n.y ?? 0) * s;
          n.vz = (n.vz ?? 0) - (n.z ?? 0) * s;
        }
      };
      (gravity as unknown as { initialize: (ns: GNode[]) => void }).initialize = (ns) => {
        nodes = ns;
      };
      g.d3Force('gravity', gravity);
      // enter from far out, then ease in to frame the graph
      const sp = sphereOf(data.nodes);
      const d = sp ? distanceFor(sp.r) : 400;
      const centre = sp?.c ?? new THREE.Vector3();
      g.cameraPosition({ x: centre.x + dirRef.current.x * d * 3.4, y: centre.y + dirRef.current.y * d * 3.4, z: centre.z + dirRef.current.z * d * 3.4 }, centre, 0);
      // The layout keeps spreading for a few seconds, so frame it again as it grows, until someone touches it.
      for (const [at, ms] of [[500, 2600], [3000, 1600], [6500, 1600], [11000, 1600]] as const) {
        frameTimers.push(setTimeout(() => {
          if (!stopped && !live.current.selectedId && live.current.pathSet.size === 0 && !interacted.current && !live.current.hoverId) frameAll(ms);
        }, at));
      }
      applyViewOffset();
      loop();
    };

    const applyViewOffset = () => {
      const g = fg.current;
      const cam = g?.camera?.() as THREE.PerspectiveCamera | undefined;
      if (!cam) return;
      const s = live.current;
      const vr = visibleRect(s.width, s.height, s.insets);
      cam.setViewOffset(s.width, s.height, -(vr.cx - s.width / 2), -(vr.cy - s.height / 2), s.width, s.height);
      cam.updateProjectionMatrix();
    };
    viewOffset.current = applyViewOffset;

    // label choice: five times a second, with a coarse screen-space collision check
    const chooseLabels = () => {
      const g = fg.current;
      if (!g) return;
      const cam = g.camera() as THREE.PerspectiveCamera;
      const s = live.current;
      for (const l of shown.current) {
        l.sprite.visible = false;
      }
      const out: Label[] = [];
      if (!s.labelsOn) {
        shown.current = out;
        return;
      }
      const vr = visibleRect(s.width, s.height, s.insets);
      const boxes: number[] = [];
      const hit = (x0: number, y0: number, x1: number, y1: number) => {
        for (let i = 0; i < boxes.length; i += 4) if (x0 < boxes[i + 2] && x1 > boxes[i] && y0 < boxes[i + 3] && y1 > boxes[i + 1]) return true;
        return false;
      };
      const tryLabel = (n: GNode, force: boolean) => {
        const o = objs.current.get(n.id);
        if (!o || n.x === undefined) return;
        if (!force && !lookOf(n.id).lit) return;
        v.set(n.x, n.y ?? 0, n.z ?? 0).project(cam);
        if (v.z > 1) return;
        const sx = (v.x * 0.5 + 0.5) * s.width;
        const sy = (-v.y * 0.5 + 0.5) * s.height;
        if (sx < vr.l || sx > vr.l + vr.w || sy < vr.t || sy > vr.t + vr.h) return;
        const area = n.kind === 'area';
        const l = (o.label ??= makeLabel(area ? n.title : n.title.length > 30 ? n.title.slice(0, 29) + '…' : n.title, area));
        const x0 = sx - l.w / 2;
        const y0 = sy + 6;
        if (!force && hit(x0, y0, x0 + l.w, y0 + l.h)) return;
        boxes.push(x0, y0, x0 + l.w, y0 + l.h);
        if (l.sprite.parent !== o.group) o.group.add(l.sprite);
        l.sprite.visible = true;
        out.push(l);
      };
      const done = new Set<string>();
      const go = (n: GNode | undefined, force: boolean) => {
        if (!n || done.has(n.id)) return;
        done.add(n.id);
        tryLabel(n, force);
      };
      for (const n of graph.nodes.values()) if (n.kind === 'area') go(n, true);
      if (s.selectedId) go(graph.nodes.get(s.selectedId), true);
      if (s.hoverId) go(graph.nodes.get(s.hoverId), true);
      for (const n of graph.nodes.values()) if (n.kind === 'group') go(n, false);
      for (const id of s.pathSet) go(graph.nodes.get(id), false);
      if (s.focusSet) {
        const near = [...s.focusSet].map((id) => graph.nodes.get(id)).filter((n): n is GNode => !!n).sort((a, b) => b.degree - a.degree);
        for (const n of near.slice(0, 40)) go(n, false);
      }
      // the most connected nodes, when the camera is near enough for the text to be useful
      const camDist = cam.position.length();
      const limit = camDist < 260 ? 45 : camDist < 520 ? 22 : camDist < 900 ? 9 : 0;
      let c = 0;
      for (const n of byDegreeRef.current) {
        if (c >= limit) break;
        if (done.has(n.id)) continue;
        go(n, false);
        c++;
      }
      shown.current = out;
    };

    let lastChoose = 0;
    const loop = () => {
      if (stopped) return;
      raf = requestAnimationFrame(loop);
      const g = fg.current;
      if (!g || document.hidden) return;
      const now = performance.now();
      const s = live.current;
      const cam = g.camera() as THREE.PerspectiveCamera;
      // The sky is a backdrop at any distance: it travels with the camera. The haze scales with the
      // distance too, so a graph framed from far away (a tall phone screen) is as bright as a close one.
      if (sky) sky.position.copy(cam.position);
      const fog = scene?.fog as THREE.FogExp2 | undefined;
      const tgt = g.controls()?.target as THREE.Vector3 | undefined;
      if (fog && tgt) fog.density = 0.42 / Math.max(500, cam.position.distanceTo(tgt));
      if (now - lastChoose > 220) {
        lastChoose = now;
        chooseLabels();
        // idle: a very slow orbit when nothing is selected or hovered and nobody is touching the scene
        const ctl = g.controls();
        if (ctl) ctl.autoRotate = s.orbit && !reduced && !s.selectedId && s.pathSet.size === 0 && !s.hoverId && now - lastInput.current > 5000 && !interacted.current;
      }
      // labels keep a constant size on screen
      const k = (2 * Math.tan((FOV * Math.PI) / 360)) / s.height;
      // up close, each node shows its kind's icon on the side facing the camera
      for (const o of objs.current.values()) {
        const n = o.node;
        if (n.x === undefined || !o.coreR) continue;
        tmp.set(n.x, n.y ?? 0, n.z ?? 0);
        const dist = cam.position.distanceTo(tmp);
        const fade = iconFade(o.coreR / (k * dist));
        if (fade <= 0 || n.status === 'rejected') {
          if (o.icon) o.icon.visible = false;
          continue;
        }
        if (!o.icon) o.group.add((o.icon = makeIcon(n.kind)));
        const ic = o.icon;
        ic.visible = true;
        (ic.material as THREE.SpriteMaterial).opacity = fade * (n.status === 'paused' ? 0.7 : 1);
        ic.scale.setScalar(o.coreR * 1.25);
        // just in front of the sphere's surface, so nearer nodes still hide it
        ic.position.copy(cam.position).sub(tmp).setLength(o.coreR * 1.02);
      }
      for (const l of shown.current) {
        l.sprite.getWorldPosition(tmp);
        const dist = cam.position.distanceTo(tmp);
        const hpx = l.h * k * dist;
        l.sprite.scale.set((l.w / l.h) * hpx, hpx, 1);
      }
      // the selection ring breathes
      const ring = selRing.current;
      if (ring && ring.visible) {
        const base = ring.userData.base as number;
        const pulse = reduced ? 1 : 1 + 0.14 * Math.sin((now - t0) / 520);
        ring.scale.setScalar(base * pulse);
        (ring.material as THREE.SpriteMaterial).opacity = reduced ? 0.9 : 0.55 + 0.4 * (0.5 + 0.5 * Math.sin((now - t0) / 520));
      }
    };

    raf = requestAnimationFrame(setup);
    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
      frameTimers.forEach(clearTimeout);
      if (scene && sky) {
        scene.remove(sky);
        sky.traverse((o) => {
          const m = o as THREE.Points;
          m.geometry?.dispose?.();
        });
      }
      if (planes.current && scene) scene.remove(planes.current);
      viewOffset.current = () => {};
    };
    // the scene is built once per mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const viewOffset = useRef<() => void>(() => {});

  // size or covered area changed
  useEffect(() => {
    viewOffset.current();
  }, [width, height, insets]);

  // selection, path, hover, dimming: restyle the node objects in place
  useEffect(() => {
    restyleAll();
    // the pulsing ring sits on the selected node
    let ring = selRing.current;
    if (!ring) {
      ring = new THREE.Sprite(glowMat('#ffffff', 0.9, 'ring'));
      ring.raycast = () => {};
      ring.renderOrder = 5;
      selRing.current = ring;
    }
    const o = selectedId ? objs.current.get(selectedId) : undefined;
    if (o) {
      o.group.add(ring);
      const base = nodeRadius(o.node) * 0.5 * 4.6;
      ring.userData.base = base;
      ring.scale.setScalar(base);
      ring.visible = true;
    } else ring.visible = false;
    fg.current?.refresh?.();
  }, [selectedId, focusSet, pathSet, focusMode, hover, version, restyleAll]);

  // fly to a newly selected node, then frame its neighbourhood once the layout has moved
  useEffect(() => {
    if (!selectedId) return;
    interacted.current = true;
    flyToNode(selectedId, 1100);
    const t = setTimeout(() => {
      if (live.current.selectedId === selectedId) flyToNode(selectedId, 900);
    }, 1500);
    return () => clearTimeout(t);
  }, [selectedId, flyToNode]);

  // commands for the rest of the page
  useEffect(() => {
    mapCommands.center = (id) => flyToNode(id, 1100);
    mapCommands.fit = () => frameAll(900);
    mapCommands.fitPath = () => {
      setTimeout(() => {
        const sp = sphereOf([...live.current.pathSet].map((id) => graph.nodes.get(id)).filter((n): n is GNode => !!n));
        if (sp) moveCamera(sp.c, distanceFor(sp.r), 1000);
      }, 600);
    };
    (window as unknown as { __sidera?: unknown }).__sidera = {
      project: (id: string) => {
        const g = fg.current;
        const n = graph.nodes.get(id);
        const rect = wrap.current?.getBoundingClientRect();
        if (!g || !n || n.x === undefined || !rect) return null;
        const c = g.graph2ScreenCoords(n.x, n.y ?? 0, n.z ?? 0);
        return { x: rect.left + c.x, y: rect.top + c.y };
      },
    };
    return () => {
      mapCommands.center = () => {};
      mapCommands.fit = () => {};
      mapCommands.fitPath = () => {};
      delete (window as unknown as { __sidera?: unknown }).__sidera;
    };
  }, [flyToNode, frameAll, sphereOf, moveCamera, distanceFor]);

  // layers: lift each area's nodes onto its own height band
  useEffect(() => {
    const g = fg.current;
    if (!g) return;
    const scene = g.scene() as THREE.Scene;
    const areas = meta?.areas ?? [];
    const band = new Map<string, number>();
    areas.forEach((a, i) => band.set(a.id, (i - (areas.length - 1) / 2) * BAND));
    if (layers) {
      let nodes: GNode[] = [];
      const force = (alpha: number) => {
        for (const n of nodes) {
          const target = n.areaId ? band.get(n.areaId) : undefined;
          if (target === undefined) continue;
          n.vy = (n.vy ?? 0) + (target - (n.y ?? 0)) * 0.22 * alpha;
        }
      };
      (force as unknown as { initialize: (ns: GNode[]) => void }).initialize = (ns) => {
        nodes = ns;
      };
      g.d3Force('layer', force);
      const grp = new THREE.Group();
      areas.forEach((a, i) => {
        const y = (i - (areas.length - 1) / 2) * BAND;
        const col = areaColour(a.id);
        const disc = new THREE.Mesh(new THREE.CircleGeometry(250, 64), new THREE.MeshBasicMaterial({ color: new THREE.Color(col), transparent: true, opacity: 0.05, side: THREE.DoubleSide, depthWrite: false }));
        disc.rotation.x = -Math.PI / 2;
        disc.position.y = y;
        disc.raycast = () => {};
        const edge = new THREE.Mesh(new THREE.RingGeometry(247.5, 250, 96), new THREE.MeshBasicMaterial({ color: new THREE.Color(col), transparent: true, opacity: 0.3, side: THREE.DoubleSide, depthWrite: false }));
        edge.rotation.x = -Math.PI / 2;
        edge.position.y = y;
        edge.raycast = () => {};
        grp.add(disc, edge);
      });
      scene.add(grp);
      planes.current = grp;
      g.d3ReheatSimulation();
      const t = setTimeout(() => {
        if (!live.current.selectedId && live.current.pathSet.size === 0 && !live.current.hoverId) frameAll(1400);
      }, 1800);
      return () => clearTimeout(t);
    } else {
      g.d3Force('layer', null);
      if (planes.current) {
        scene.remove(planes.current);
        planes.current = null;
        g.d3ReheatSimulation();
        const t = setTimeout(() => {
          if (!live.current.selectedId && live.current.pathSet.size === 0 && !live.current.hoverId) frameAll(1200);
        }, 1800);
        return () => clearTimeout(t);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layers]);

  const lastNodeClick = useRef(0);
  const dataRef = useRef(data);
  dataRef.current = data;
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  // input handling: any input stops the idle orbit at once; recover clean touch taps on 3D nodes
  // (three-render-objects cancels clicks whenever a touch pointermove fires because movementX is undefined).
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    let tap: { id: number; x: number; y: number; t: number } | null = null;
    const proj = new THREE.Vector3();
    const stop = () => {
      lastInput.current = performance.now();
      const c = fg.current?.controls?.();
      if (c) c.autoRotate = false;
    };
    const onDown = (e: PointerEvent) => {
      stop();
      if (e.pointerType === 'touch' && e.isPrimary) {
        interacted.current = true;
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
      if (!d || e.pointerId !== d.id) return;
      if (performance.now() - d.t > 450 || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 12) return;
      const g = fg.current;
      if (!g) return;
      const rect = el.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      setTimeout(() => {
        if (lastNodeClick.current >= d.t) return;
        const cam = g.camera?.() as THREE.PerspectiveCamera | undefined;
        if (!cam) return;
        const s = live.current;
        const k = (2 * Math.tan((FOV * Math.PI) / 360)) / Math.max(1, s.height);
        let best: GNode | null = null;
        let bestScore = Infinity;
        for (const n of dataRef.current.nodes) {
          if (n.x === undefined) continue;
          proj.set(n.x, n.y ?? 0, n.z ?? 0);
          const camDist = cam.position.distanceTo(proj);
          proj.project(cam);
          if (proj.z < -1 || proj.z > 1) continue;
          const nx = (proj.x * 0.5 + 0.5) * s.width;
          const ny = (-proj.y * 0.5 + 0.5) * s.height;
          const distPx = Math.hypot(nx - sx, ny - sy);
          const rPx = (nodeRadius(n) * 0.5) / Math.max(0.001, k * camDist);
          const hitPx = Math.max(28, rPx + 14);
          if (distPx <= hitPx) {
            const score = distPx + camDist * 0.002;
            if (score < bestScore) {
              best = n;
              bestScore = score;
            }
          }
        }
        if (best) {
          lastNodeClick.current = performance.now();
          interacted.current = true;
          onSelectRef.current(best.id);
        }
      }, 45);
    };
    const move = (e: PointerEvent) => {
      mouse.current = { x: e.clientX, y: e.clientY };
      const c = card.current;
      if (c) {
        const rect = el.getBoundingClientRect();
        c.style.transform = `translate(${Math.min(e.clientX - rect.left + 16, rect.width - 270)}px, ${Math.min(e.clientY - rect.top + 18, rect.height - 140)}px)`;
      }
    };
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onCancel);
    el.addEventListener('wheel', stop, { passive: true });
    el.addEventListener('pointermove', move);
    window.addEventListener('keydown', stop);
    return () => {
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onCancel);
      el.removeEventListener('wheel', stop);
      el.removeEventListener('pointermove', move);
      window.removeEventListener('keydown', stop);
    };
  }, []);

  const onHover = useCallback((n: object | null) => {
    const id = n ? (n as GNode).id : null;
    live.current.hoverId = id;
    if (id) {
      const c = fg.current?.controls?.();
      if (c) c.autoRotate = false;
    }
    setHover(id ? { id } : null);
  }, []);
  const onEngineStop = useCallback(() => {
    if (!live.current.selectedId && live.current.pathSet.size === 0 && !interacted.current && !live.current.hoverId) frameAll(1100);
  }, [frameAll]);
  const onNodeClick = useCallback((n: object) => {
    lastNodeClick.current = performance.now();
    interacted.current = true;
    onSelect((n as GNode).id);
  }, [onSelect]);

  const hn = hover ? graph.nodes.get(hover.id) : null;
  useEffect(() => {
    const c = card.current;
    const el = wrap.current;
    if (!c || !el || !hover) return;
    const rect = el.getBoundingClientRect();
    c.style.transform = `translate(${Math.min(mouse.current.x - rect.left + 16, rect.width - 270)}px, ${Math.min(mouse.current.y - rect.top + 18, rect.height - 140)}px)`;
  }, [hover]);

  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

  return (
    <div className="scene3d" ref={wrap}>
      <ForceGraph3D
        ref={fg}
        width={width}
        height={height}
        graphData={data}
        backgroundColor={SKY}
        controlType="orbit"
        enableNodeDrag={!coarse}
        showNavInfo={false}
        nodeLabel={() => ''}
        nodeThreeObject={nodeObject}
        nodeThreeObjectExtend={false}
        linkColor={linkColor}
        linkOpacity={0.5}
        linkWidth={0}
        linkCurvature={curvature}
        linkCurveRotation={curveRot}
        linkDirectionalArrowLength={arrow}
        linkDirectionalArrowRelPos={1}
        linkDirectionalArrowColor={linkColor}
        linkDirectionalParticles={particles}
        linkDirectionalParticleSpeed={0.006}
        linkDirectionalParticleWidth={1.7}
        linkDirectionalParticleColor={linkColor}
        onEngineStop={onEngineStop}
        onNodeClick={onNodeClick}
        onNodeHover={onHover}
        onBackgroundClick={onBackground}
        warmupTicks={110}
        cooldownTime={4500}
        d3VelocityDecay={0.3}
      />
      <div className="scene3d-tools float" role="toolbar" aria-label="3D view" data-testid="scene3d-tools">
        <button type="button" className="btn small quiet" data-testid="3d-fit" onClick={() => frameAll(900)} title="Fit the whole graph in view">
          Fit
        </button>
        <button type="button" className="btn small quiet" data-testid="3d-orbit" aria-pressed={orbit} disabled={reduced} onClick={() => setOrbit((v) => !v)} title="Slowly orbit when idle">
          Orbit
        </button>
        <button type="button" className="btn small quiet" data-testid="3d-labels" aria-pressed={labelsOn} onClick={() => setLabelsOn((v) => !v)} title="Show or hide names">
          Labels
        </button>
        <button type="button" className="btn small quiet" data-testid="3d-layers" aria-pressed={layers} onClick={() => setLayers((v) => !v)} title="Lift each area onto its own level">
          Layers
        </button>
      </div>
      {hn && (
        <div className="hover3d float" ref={card} data-testid="hover-card">
          <strong>{hn.title}</strong>
          <span className="muted small-text hover-kind">
            <KindIcon kind={hn.kind} size={13} />
            {hn.kind}
            {hn.status ? ` · ${hn.status}` : ''} · {hn.degree} {hn.degree === 1 ? 'link' : 'links'}
          </span>
          {hn.notes.trim() && <span className="small-text">{hn.notes.trim().split('\n')[0].slice(0, 110)}</span>}
        </div>
      )}
    </div>
  );
}
