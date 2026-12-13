// An in-memory copy of the graph's nodes and user links, kept in step with the database.
// It makes traversal, degree and area lookups fast at tens of thousands of nodes.
// A write works on a child state (an overlay) and merges it into the root only after the
// database transaction has committed, so readers never see half a change.
import type { Audience, GraphLink, GraphNode, NodeRef, PathResult, Status, Subgraph } from '../../shared/types.ts';
import { effectiveHidden } from '../privacy.ts';

export interface NodeRec {
  id: string;
  title: string;
  kind: string;
  notes: string;
  status: Status | null;
  /** YYYY-MM-DD, or null. */
  due: string | null;
  createdAt: string;
  updatedAt: string;
  /** Audiences this node itself is hidden from. */
  hiddenFrom: Audience[];
}

export type LinkRec = GraphLink;

const NONE: ReadonlySet<string> = new Set();

export class GraphState {
  readonly parent: GraphState | null;
  private nodes = new Map<string, NodeRec | null>();
  private links = new Map<string, LinkRec | null>();
  private adj = new Map<string, Set<string>>();
  private areas: Map<string, string> | null = null;
  private areaIds: string[] | null = null;
  private byDegree: string[] | null = null;

  constructor(parent: GraphState | null = null) {
    this.parent = parent;
  }

  // ---------------------------------------------------------------- reads

  getNode(id: string): NodeRec | undefined {
    const own = this.nodes.get(id);
    if (own !== undefined) return own ?? undefined;
    return this.parent?.getNode(id);
  }

  getLink(id: string): LinkRec | undefined {
    const own = this.links.get(id);
    if (own !== undefined) return own ?? undefined;
    return this.parent?.getLink(id);
  }

  /** Ids of the links that touch this node. Do not modify the result. */
  linkIdsOf(id: string): ReadonlySet<string> {
    if (!this.parent) return this.adj.get(id) ?? NONE;
    const out = new Set<string>();
    const add = (ids: Iterable<string>) => {
      for (const lid of ids) {
        const l = this.getLink(lid);
        if (l && (l.from === id || l.to === id)) out.add(lid);
      }
    };
    add(this.parent.linkIdsOf(id));
    const own = this.adj.get(id);
    if (own) add(own);
    return out;
  }

  linksOf(id: string): LinkRec[] {
    const out: LinkRec[] = [];
    for (const lid of this.linkIdsOf(id)) {
      const l = this.getLink(lid);
      if (l) out.push(l);
    }
    return out;
  }

  findLink(from: string, to: string, type: string): LinkRec | undefined {
    for (const l of this.linksOf(from)) if (l.from === from && l.to === to && l.type === type) return l;
    return undefined;
  }

  degree(id: string): number {
    return this.linkIdsOf(id).size;
  }

  /** Root only. */
  get nodeCount(): number {
    return this.nodes.size;
  }
  get linkCount(): number {
    return this.links.size;
  }
  allNodes(): IterableIterator<NodeRec> {
    return this.nodes.values() as IterableIterator<NodeRec>;
  }
  allLinks(): IterableIterator<LinkRec> {
    return this.links.values() as IterableIterator<LinkRec>;
  }

  // ---------------------------------------------------------------- writes

  putNode(rec: NodeRec): void {
    this.nodes.set(rec.id, rec);
    if (!this.parent) this.invalidate();
  }

  delNode(id: string): void {
    if (this.parent) this.nodes.set(id, null);
    else {
      this.nodes.delete(id);
      this.invalidate();
    }
  }

  putLink(rec: LinkRec): void {
    if (!this.parent) {
      const old = this.links.get(rec.id);
      if (old) this.unindex(old);
      this.invalidate();
    }
    this.links.set(rec.id, rec);
    this.index(rec);
  }

  delLink(id: string): void {
    if (this.parent) {
      this.links.set(id, null);
      return;
    }
    const old = this.links.get(id);
    if (old) this.unindex(old);
    this.links.delete(id);
    this.invalidate();
  }

  private index(l: LinkRec) {
    for (const end of [l.from, l.to]) {
      let s = this.adj.get(end);
      if (!s) this.adj.set(end, (s = new Set()));
      s.add(l.id);
    }
  }

  private unindex(l: LinkRec) {
    for (const end of [l.from, l.to]) {
      const s = this.adj.get(end);
      if (s) {
        s.delete(l.id);
        if (s.size === 0) this.adj.delete(end);
      }
    }
  }

  /** Child only: merges this overlay into its parent. Call after the database commit. */
  commit(): void {
    const root = this.parent;
    if (!root) throw new Error('The root state has nothing to commit.');
    for (const [id, l] of this.links) {
      if (l) root.putLink(l);
      else root.delLink(id);
    }
    for (const [id, n] of this.nodes) {
      if (n) root.putNode(n);
      else root.delNode(id);
    }
  }

  private invalidate() {
    this.areas = null;
    this.areaIds = null;
    this.byDegree = null;
  }

  // ---------------------------------------------------------------- areas

  areaNodeIds(): string[] {
    if (!this.areaIds) {
      this.areaIds = [...this.nodes.values()]
        .filter((n): n is NodeRec => !!n && n.kind === 'area')
        .sort(byTitle)
        .map((n) => n.id);
    }
    return this.areaIds;
  }

  /** Nearest area by hop count over user links, ties broken by area title. Computed for the whole graph once, then cached. */
  private areaMap(): Map<string, string> {
    if (this.areas) return this.areas;
    const dist = new Map<string, number>();
    const best = new Map<string, string>();
    const rank = new Map<string, number>();
    let frontier: string[] = [];
    this.areaNodeIds().forEach((id, i) => {
      dist.set(id, 0);
      best.set(id, id);
      rank.set(id, i);
      frontier.push(id);
    });
    let level = 0;
    while (frontier.length) {
      const next: string[] = [];
      for (const u of frontier) {
        const area = best.get(u)!;
        for (const lid of this.adj.get(u) ?? NONE) {
          const l = this.links.get(lid)!;
          const v = l.from === u ? l.to : l.from;
          if (!this.nodes.has(v)) continue;
          const dv = dist.get(v);
          if (dv === undefined) {
            dist.set(v, level + 1);
            best.set(v, area);
            next.push(v);
          } else if (dv === level + 1 && rank.get(area)! < rank.get(best.get(v)!)!) {
            best.set(v, area);
          }
        }
      }
      frontier = next;
      level++;
    }
    return (this.areas = best);
  }

  areaOf(id: string): string | null {
    return this.areaMap().get(id) ?? null;
  }

  // ---------------------------------------------------------------- views

  view(n: NodeRec): GraphNode {
    const areaId = this.areaOf(n.id);
    const area = areaId && areaId !== n.id ? this.getNode(areaId) : n;
    return { ...n, areaId, degree: this.degree(n.id), hiddenEffective: effectiveHidden(n, area) };
  }

  viewById(id: string): GraphNode | null {
    const n = this.getNode(id);
    return n ? this.view(n) : null;
  }

  ref(n: NodeRec): NodeRef {
    return { id: n.id, title: n.title, kind: n.kind, status: n.status };
  }

  // ---------------------------------------------------------------- traversal (user links between Things only)

  /** Areas are included but not expanded unless asked for or unless one is the start, so one area does not flood the result. */
  neighbours(startId: string, depth: number, limit: number, throughAreas: boolean): Subgraph {
    const start = this.getNode(startId);
    if (!start) return { nodes: [], links: [] };
    const dist = new Map<string, number>([[startId, 0]]);
    const order = [startId];
    for (let qi = 0; qi < order.length; qi++) {
      const u = order[qi];
      const d = dist.get(u)!;
      if (d >= depth) continue;
      const un = this.getNode(u)!;
      if (un.kind === 'area' && u !== startId && !throughAreas) continue;
      const next: NodeRec[] = [];
      for (const l of this.linksOf(u)) {
        const v = l.from === u ? l.to : l.from;
        if (dist.has(v)) continue;
        const vn = this.getNode(v);
        if (!vn) continue;
        dist.set(v, d + 1);
        next.push(vn);
      }
      next.sort((a, b) => this.degree(b.id) - this.degree(a.id) || byTitle(a, b));
      for (const vn of next) {
        if (order.length >= limit) {
          dist.delete(vn.id);
          continue;
        }
        order.push(vn.id);
      }
    }
    return this.subgraphOf(order);
  }

  /** The given nodes and every link between two of them. */
  subgraphOf(ids: string[]): Subgraph {
    const inSet = new Set(ids);
    const seen = new Set<string>();
    const links: LinkRec[] = [];
    for (const id of ids) {
      for (const l of this.linksOf(id)) {
        if (seen.has(l.id)) continue;
        if (inSet.has(l.from) && inSet.has(l.to)) {
          seen.add(l.id);
          links.push(l);
        }
      }
    }
    const nodes = ids.map((id) => this.getNode(id)).filter((n): n is NodeRec => !!n).map((n) => this.view(n));
    return { nodes, links };
  }

  findPath(fromId: string, toId: string, maxHops: number, throughAreas: boolean): PathResult | null {
    const a = this.getNode(fromId);
    const b = this.getNode(toId);
    if (!a || !b) return null;
    if (fromId === toId) return { nodes: [this.view(a)], links: [] };
    const prev = new Map<string, { node: string; link: LinkRec } | null>([[fromId, null]]);
    let frontier = [fromId];
    for (let hops = 0; hops < maxHops && frontier.length; hops++) {
      const next: string[] = [];
      for (const u of frontier) {
        for (const l of this.linksOf(u)) {
          const v = l.from === u ? l.to : l.from;
          if (prev.has(v)) continue;
          const vn = this.getNode(v);
          if (!vn) continue;
          prev.set(v, { node: u, link: l });
          if (v === toId) return this.buildPath(prev, toId);
          if (vn.kind === 'area' && !throughAreas) continue; // an area may end a path but not join two nodes
          next.push(v);
        }
      }
      frontier = next;
    }
    return null;
  }

  private buildPath(prev: Map<string, { node: string; link: LinkRec } | null>, toId: string): PathResult {
    const ids: string[] = [toId];
    const links: LinkRec[] = [];
    for (let cur = prev.get(toId); cur; cur = prev.get(cur.node)) {
      links.unshift(cur.link);
      ids.unshift(cur.node);
    }
    return { nodes: ids.map((id) => this.view(this.getNode(id)!)), links };
  }

  /** Every area, plus the `limit` most connected other nodes, and the links among them. */
  overview(limit: number): Subgraph {
    const areaIds = this.areaNodeIds();
    if (!this.byDegree) {
      const others: NodeRec[] = [];
      for (const n of this.nodes.values()) if (n && n.kind !== 'area') others.push(n);
      others.sort((a, b) => this.degree(b.id) - this.degree(a.id) || byTitle(a, b));
      this.byDegree = others.map((n) => n.id);
    }
    return this.subgraphOf([...areaIds, ...this.byDegree.slice(0, limit)]);
  }
}

export function byTitle(a: { title: string; id: string }, b: { title: string; id: string }): number {
  const x = a.title.toLowerCase();
  const y = b.title.toLowerCase();
  return x < y ? -1 : x > y ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
