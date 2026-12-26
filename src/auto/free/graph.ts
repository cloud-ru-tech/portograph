import { roomOfFrame } from '../rooms.js';
import type { Cable, Item, Network, Rooms } from '../types.js';

export const SIBLING_BASE_GAP = 36;
export const GROUP_SIDE_PAD = 16;
export const GROUP_TITLE_GAP = 16; // matches types.ts: title.h + 16
export const GROUP_TOP_CONTENT_PAD = 12; // breathing room below title strip
export const COMPONENT_GAP = 56;

export interface InternalItem {
  readonly id: string;
  readonly index: number;
  readonly kind: 'node' | 'group';
  readonly parent: string | undefined;
  readonly item: Item;
  readonly minW: number;
  readonly minH: number;
  readonly titleStripH: number;
  /** The inner room of a group by side (`Network.room`). Absent for a node and for a frame that needs none. */
  readonly room: Rooms[string] | undefined;
  readonly margin: number;
  readonly childIds: string[];
  readonly descendants: string[]; // all descendant item IDs (excluding self)
  depth: number;
  /** Center coordinates during continuous optimization */
  cx: number;
  cy: number;
  /** Current box dimensions (exact item.w/h for nodes; >= minW/minH for groups) */
  w: number;
  h: number;
}

export interface InternalEdge {
  readonly id: string;
  readonly fromItem: string;
  readonly toItem: string;
  readonly primary: boolean;
  readonly labelW: number;
  readonly labelH: number;
  /** A pair of neighbours through a port (`Network.pull`), not a cable: it pulls like one, needs no room for a line
   * and has no direction. `fromItem` and `toItem` of a pair are its lesser and its greater id, so the two ids of a
   * pair can come either way and no rule reads which is which. */
  readonly pull?: true;
}

export interface PairStats {
  count: number;
  primaryCount: number;
  maxLabelW: number;
  maxLabelH: number;
}

export interface FreeGraph {
  readonly net: Network;
  readonly items: Map<string, InternalItem>;
  readonly itemList: InternalItem[];
  readonly rootIds: string[];
  readonly edges: InternalEdge[]; // non-self-loop edges between valid items
  readonly selfLoopMargin: Map<string, number>; // extra clearance for self-loops with labels
  readonly peerPairs: Array<[string, string]>;
  readonly pairStats: Map<string, PairStats>; // unordered item pair key -> stats
  readonly topAncestor: Map<string, string>; // itemId -> root itemId
  readonly ancestors: Map<string, Set<string>>; // itemId -> set of strict ancestor IDs
}

export function pairKey(a: string, b: string): string {
  return a < b ? `${a}\0${b}` : `${b}\0${a}`;
}

/**
 * Parse a Network into an immutable hierarchy + normalized edge/peer graph.
 * Defensively handles missing parents, cycles in parent pointers, empty groups,
 * group frame endpoints, repeated/shared pins, parallel cables, and self-loops.
 */
export function buildFreeGraph(net: Network): FreeGraph {
  const rawById = new Map<string, Item>();
  for (const item of net.items) {
    rawById.set(item.id, item);
  }

  // Validate parent pointers (break any accidental cycle or dangling parent reference)
  const validParent = new Map<string, string | undefined>();
  for (const item of net.items) {
    const p = item.parent;
    if (!p || !rawById.has(p) || p === item.id) {
      validParent.set(item.id, undefined);
      continue;
    }
    // Only groups can act as containers; also guard against cycles
    const pItem = rawById.get(p);
    if (!pItem || pItem.kind !== 'group') {
      validParent.set(item.id, undefined);
      continue;
    }
    const seen = new Set<string>([item.id]);
    let cur: string | undefined = p;
    let cyclic = false;
    while (cur) {
      if (seen.has(cur)) {
        cyclic = true;
        break;
      }
      seen.add(cur);
      const next: string | undefined = rawById.get(cur)?.parent;
      cur = next !== undefined && rawById.has(next) ? next : undefined;
    }
    validParent.set(item.id, cyclic ? undefined : p);
  }

  const items = new Map<string, InternalItem>();
  const itemList: InternalItem[] = [];

  net.items.forEach((item, index) => {
    const isGroup = item.kind === 'group';
    const titleStripH = isGroup ? Math.max(0, item.title.h) + GROUP_TITLE_GAP : 0;
    const minW = isGroup
      ? Math.max(item.w, item.title.w + 2 * GROUP_SIDE_PAD + 8, 40)
      : item.w;
    const minH = isGroup
      ? Math.max(item.h, titleStripH + GROUP_TOP_CONTENT_PAD + GROUP_SIDE_PAD, 32)
      : item.h;

    const internal: InternalItem = {
      id: item.id,
      index,
      kind: isGroup ? 'group' : 'node',
      parent: validParent.get(item.id),
      item,
      minW,
      minH,
      titleStripH,
      room: isGroup ? roomOfFrame(net.room, item.id) : undefined,
      margin: Math.max(0, item.margin),
      childIds: [],
      descendants: [],
      depth: 0,
      cx: 0,
      cy: 0,
      w: minW,
      h: minH,
    };
    items.set(item.id, internal);
    itemList.push(internal);
  });

  const rootIds: string[] = [];
  for (const it of itemList) {
    if (it.parent !== undefined) {
      items.get(it.parent)?.childIds.push(it.id);
    } else {
      rootIds.push(it.id);
    }
  }

  // Compute depths, ancestors, top ancestors, and descendant lists
  const topAncestor = new Map<string, string>();
  const ancestors = new Map<string, Set<string>>();

  function dfsHierarchy(id: string, depth: number, rootId: string, ancPath: string[]): string[] {
    const it = items.get(id)!;
    it.depth = depth;
    topAncestor.set(id, rootId);
    ancestors.set(id, new Set(ancPath));
    const desc: string[] = [];
    const nextAnc = [...ancPath, id];
    for (const cid of it.childIds) {
      desc.push(cid);
      desc.push(...dfsHierarchy(cid, depth + 1, rootId, nextAnc));
    }
    it.descendants.push(...desc);
    return desc;
  }

  for (const rid of rootIds) {
    dfsHierarchy(rid, 0, rid, []);
  }

  // Resolve pins -> owner items
  const pinOwner = new Map<string, string>();
  for (const pin of net.pins) {
    if (items.has(pin.owner)) {
      pinOwner.set(pin.id, pin.owner);
    }
  }

  // Normalize cables (preserve primary flag, label dimensions, group endpoints, parallel edges, self-loops)
  const edges: InternalEdge[] = [];
  const selfLoopMargin = new Map<string, number>();
  const pairStats = new Map<string, PairStats>();

  const recordEdge = (c: Cable, fromItem: string, toItem: string): void => {
    const lw = c.label ? Math.max(0, c.label.w) : 0;
    const lh = c.label ? Math.max(0, c.label.h) : 0;
    if (fromItem === toItem) {
      const need = Math.max(24, lw + 12, lh + 12);
      const prev = selfLoopMargin.get(fromItem) ?? 0;
      if (need > prev) selfLoopMargin.set(fromItem, need);
      return;
    }
    edges.push({
      id: c.id,
      fromItem,
      toItem,
      primary: c.primary,
      labelW: lw,
      labelH: lh,
    });
    const key = pairKey(fromItem, toItem);
    let st = pairStats.get(key);
    if (!st) {
      st = { count: 0, primaryCount: 0, maxLabelW: 0, maxLabelH: 0 };
      pairStats.set(key, st);
    }
    st.count++;
    if (c.primary) st.primaryCount++;
    if (lw > st.maxLabelW) st.maxLabelW = lw;
    if (lh > st.maxLabelH) st.maxLabelH = lh;
  };

  for (const link of net.links) {
    const a = pinOwner.get(link.from);
    const b = pinOwner.get(link.to);
    if (!a || !b) continue;
    recordEdge(link, a, b);
  }
  // The neighbours through a port pull like a cable between the two items. They are no cables: no pair count and no
  // sibling clearance reads them (`computeSiblingLinkStats`).
  for (const [p, q] of net.pull ?? []) {
    const [a, b] = p < q ? [p, q] : [q, p];
    if (a !== b && items.has(a) && items.has(b)) edges.push({ id: 'pull ' + a + ' ' + b, fromItem: a, toItem: b, primary: false, labelW: 0, labelH: 0, pull: true });
  }

  // Normalize peer groups into unique unordered item pairs
  const peerPairs: Array<[string, string]> = [];
  const seenPeers = new Set<string>();
  for (const group of net.peers) {
    const valid = group.filter(id => items.has(id));
    if (valid.length < 2) continue;
    // Connect all pairs in small peer groups (<= 6), or consecutive chain in larger peer groups
    if (valid.length <= 6) {
      for (let i = 0; i < valid.length; i++) {
        for (let j = i + 1; j < valid.length; j++) {
          const a = valid[i]!;
          const b = valid[j]!;
          if (a === b) continue;
          const k = pairKey(a, b);
          if (!seenPeers.has(k)) {
            seenPeers.add(k);
            peerPairs.push([a, b]);
          }
        }
      }
    } else {
      for (let i = 0; i < valid.length - 1; i++) {
        const a = valid[i]!;
        const b = valid[i + 1]!;
        if (a === b) continue;
        const k = pairKey(a, b);
        if (!seenPeers.has(k)) {
          seenPeers.add(k);
          peerPairs.push([a, b]);
        }
      }
    }
  }

  return {
    net,
    items,
    itemList,
    rootIds,
    edges,
    selfLoopMargin,
    peerPairs,
    pairStats,
    topAncestor,
    ancestors,
  };
}

/** Check if item a is a strict ancestor of item b (or equal). */
export function isAncestorOrSelf(g: FreeGraph, a: string, b: string): boolean {
  if (a === b) return true;
  return g.ancestors.get(b)?.has(a) ?? false;
}

/**
 * Given two items u, v, return the distinct direct children of their lowest common ancestor
 * that contain u and v respectively, or undefined if one is an ancestor of the other.
 */
export function lcaSiblingPair(g: FreeGraph, u: string, v: string): [string, string] | undefined {
  if (isAncestorOrSelf(g, u, v) || isAncestorOrSelf(g, v, u)) return undefined;

  let a = u;
  let b = v;
  let ia = g.items.get(a)!;
  let ib = g.items.get(b)!;

  while (ia.depth > ib.depth) {
    a = ia.parent!;
    ia = g.items.get(a)!;
  }
  while (ib.depth > ia.depth) {
    b = ib.parent!;
    ib = g.items.get(b)!;
  }
  while (ia.parent !== ib.parent) {
    a = ia.parent!;
    b = ib.parent!;
    ia = g.items.get(a)!;
    ib = g.items.get(b)!;
  }
  return [a, b];
}

/**
 * Precompute pairwise link-label & multiplicity clearance between any two siblings in the hierarchy.
 * Returns a map keyed by pairKey(siblingA, siblingB) -> PairStats.
 */
export function computeSiblingLinkStats(g: FreeGraph): Map<string, PairStats> {
  const stats = new Map<string, PairStats>();
  for (const e of g.edges) {
    const pair = e.pull ? undefined : lcaSiblingPair(g, e.fromItem, e.toItem);
    if (!pair) continue;
    const key = pairKey(pair[0], pair[1]);
    let st = stats.get(key);
    if (!st) {
      st = { count: 0, primaryCount: 0, maxLabelW: 0, maxLabelH: 0 };
      stats.set(key, st);
    }
    st.count++;
    if (e.primary) st.primaryCount++;
    if (e.labelW > st.maxLabelW) st.maxLabelW = e.labelW;
    if (e.labelH > st.maxLabelH) st.maxLabelH = e.labelH;
  }
  return stats;
}

/**
 * Estimate initial bounding box for every item bottom-up before optimization starts.
 * Nodes keep exact item.w / item.h; groups get compact area-based initial dimensions.
 */
export function estimateInitialSizes(g: FreeGraph): void {
  function compute(id: string): void {
    const it = g.items.get(id)!;
    if (it.kind === 'node' || it.childIds.length === 0) {
      it.w = it.minW;
      it.h = it.minH;
      return;
    }
    let totalArea = 0;
    let maxChildW = 0;
    let maxChildH = 0;
    for (const cid of it.childIds) {
      compute(cid);
      const ch = g.items.get(cid)!;
      const effW = ch.w + 2 * ch.margin + SIBLING_BASE_GAP;
      const effH = ch.h + 2 * ch.margin + SIBLING_BASE_GAP;
      totalArea += effW * effH;
      if (effW > maxChildW) maxChildW = effW;
      if (effH > maxChildH) maxChildH = effH;
    }
    const side = Math.sqrt(totalArea);
    const estW = Math.max(it.minW, maxChildW + 2 * GROUP_SIDE_PAD, side * 1.15 + 2 * GROUP_SIDE_PAD);
    const estH = Math.max(
      it.minH,
      maxChildH + it.titleStripH + GROUP_TOP_CONTENT_PAD + GROUP_SIDE_PAD,
      side * 0.85 + it.titleStripH + GROUP_TOP_CONTENT_PAD + GROUP_SIDE_PAD,
    );
    it.w = estW;
    it.h = estH;
  }

  for (const rid of g.rootIds) {
    compute(rid);
  }
}
