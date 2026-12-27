import {
  COMPONENT_GAP,
  GROUP_SIDE_PAD,
  GROUP_TOP_CONTENT_PAD,
  SIBLING_BASE_GAP,
  pairKey,
  type FreeGraph,
  type InternalItem,
  type PairStats,
} from './graph.js';

export interface OverlapOptions {
  siblingLinkStats: Map<string, PairStats>;
  targetAspect: number;
  allowFrontierWrap: boolean;
  channelGapFn?: (a: InternalItem, b: InternalItem) => number;
}

/** Shift an item and all its descendants by (dx, dy). */
export function shiftSubtree(g: FreeGraph, id: string, dx: number, dy: number): void {
  if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) return;
  const it = g.items.get(id)!;
  it.cx += dx;
  it.cy += dy;
  for (const did of it.descendants) {
    const d = g.items.get(did)!;
    d.cx += dx;
    d.cy += dy;
  }
}

/**
 * Recompute every group's bounding box bottom-up from its direct children,
 * strictly enforcing child margins, title strip (title.h + 16) + top padding,
 * side padding, and minimum group width/height (preserving empty groups as-is).
 */
export function computeGroupBoxes(g: FreeGraph, rootSubset?: string[]): void {
  const computeOne = (id: string): void => {
    const it = g.items.get(id)!;
    if (it.kind === 'node') {
      it.w = it.minW;
      it.h = it.minH;
      return;
    }
    if (it.childIds.length === 0) {
      it.w = it.minW;
      it.h = it.minH;
      return;
    }

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (const cid of it.childIds) {
      computeOne(cid);
      const ch = g.items.get(cid)!;
      const halfW = ch.w / 2 + ch.margin;
      const halfH = ch.h / 2 + ch.margin;
      if (ch.cx - halfW < minX) minX = ch.cx - halfW;
      if (ch.cx + halfW > maxX) maxX = ch.cx + halfW;
      if (ch.cy - halfH < minY) minY = ch.cy - halfH;
      if (ch.cy + halfH > maxY) maxY = ch.cy + halfH;
    }

    const topNeed = it.titleStripH + GROUP_TOP_CONTENT_PAD;
    // The inner room of a side adds to its pad (`Network.room`). The title strip holds the room of the top up to its
    // height; a title at the bottom leaves the top, which then gets all its room. The pad under the strip stays in
    // each case: the room is less the half of a dot (`innerRoom`), and the pad holds that half.
    const room = it.room;
    const roomTop = room ? (it.item.titleSide === 'bottom' ? room.N : Math.max(0, room.N - it.titleStripH)) : 0;
    const rawMinX = room ? minX - GROUP_SIDE_PAD - room.W : minX - GROUP_SIDE_PAD;
    const rawMaxX = room ? maxX + GROUP_SIDE_PAD + room.E : maxX + GROUP_SIDE_PAD;
    const rawMinY = room ? minY - topNeed - roomTop : minY - topNeed;
    const rawMaxY = room ? maxY + GROUP_SIDE_PAD + room.S : maxY + GROUP_SIDE_PAD;

    const rawW = rawMaxX - rawMinX;
    const rawH = rawMaxY - rawMinY;

    const finalW = Math.max(it.minW, rawW);
    const finalH = Math.max(it.minH, rawH);
    const extraW = finalW - rawW;

    const left = rawMinX - extraW / 2;
    const top = rawMinY;

    it.w = finalW;
    it.h = finalH;
    it.cx = left + finalW / 2;
    it.cy = top + finalH / 2;
  };

  const roots = rootSubset ?? g.rootIds;
  for (const rid of roots) {
    computeOne(rid);
  }
}

/** Required edge-to-edge gap between two sibling bodies along X and Y. */
export function requiredGap(
  g: FreeGraph,
  a: InternalItem,
  b: InternalItem,
  opts: OverlapOptions,
): { gx: number; gy: number } {
  const selfA = g.selfLoopMargin.get(a.id) ?? 0;
  const selfB = g.selfLoopMargin.get(b.id) ?? 0;
  const base = SIBLING_BASE_GAP + a.margin + b.margin + selfA * 0.5 + selfB * 0.5;
  const st = opts.siblingLinkStats.get(pairKey(a.id, b.id));
  const labelX = st && st.maxLabelW > 0 ? st.maxLabelW + 18 : 0;
  const labelY = st && st.maxLabelH > 0 ? st.maxLabelH + 18 : 0;
  const parallelBonus = st && st.count > 1 ? Math.min(24, (st.count - 1) * 6) : 0;
  const channelExtra = opts.channelGapFn ? opts.channelGapFn(a, b) : 0;

  return {
    gx: base + labelX + parallelBonus + channelExtra,
    gy: base + labelY + parallelBonus + channelExtra,
  };
}

/**
 * Detect whether a container's direct children face a shared external frontier.
 * Returns 'x' (spread horizontally, external links pull vertically),
 *         'y' (spread vertically, external links pull horizontally), or null.
 */
export function detectFrontierAxis(g: FreeGraph, containerId: string): 'x' | 'y' | null {
  const container = g.items.get(containerId)!;
  const childIds = container.childIds;
  if (childIds.length < 2) return null;

  const containerSubtree = new Set<string>([containerId, ...container.descendants]);
  const itemToChild = new Map<string, number>();
  childIds.forEach((cid, idx) => {
    itemToChild.set(cid, idx);
    for (const d of g.items.get(cid)!.descendants) {
      itemToChild.set(d, idx);
    }
  });

  let extLinks = 0;
  let internalLinks = 0;
  let sumDx = 0;
  let sumDy = 0;
  let sumDist = 0;
  let sumAbsDx = 0;
  let sumAbsDy = 0;
  const linkedChildren = new Set<number>();

  for (const e of g.edges) {
    const aIn = containerSubtree.has(e.fromItem) && e.fromItem !== containerId;
    const bIn = containerSubtree.has(e.toItem) && e.toItem !== containerId;
    if (aIn && bIn) {
      const ca = itemToChild.get(e.fromItem);
      const cb = itemToChild.get(e.toItem);
      if (ca !== undefined && cb !== undefined && ca !== cb) internalLinks++;
    } else if (aIn !== bIn) {
      const inId = aIn ? e.fromItem : e.toItem;
      const outId = aIn ? e.toItem : e.fromItem;
      if (outId === containerId) continue; // boundary link to own container frame
      const nIn = g.items.get(inId)!;
      const nOut = g.items.get(outId)!;
      const w = e.primary ? 1.5 : 0.75;
      const dx = nOut.cx - nIn.cx;
      const dy = nOut.cy - nIn.cy;
      sumDx += dx * w;
      sumDy += dy * w;
      sumDist += Math.hypot(dx, dy) * w;
      sumAbsDx += Math.abs(dx) * w;
      sumAbsDy += Math.abs(dy) * w;
      extLinks++;
      const ci = itemToChild.get(inId);
      if (ci !== undefined) linkedChildren.add(ci);
    }
  }

  if (extLinks === 0 || linkedChildren.size < 2 || linkedChildren.size < childIds.length * 0.6) {
    return null;
  }
  if (internalLinks > 0 && linkedChildren.size < childIds.length) {
    return null;
  }

  if (sumDist > 1e-3) {
    const netX = Math.abs(sumDx) / sumDist;
    const netY = Math.abs(sumDy) / sumDist;
    if (netY > 0.06 && netY > netX * 1.5) return 'x';
    if (netX > 0.06 && netX > netY * 1.5) return 'y';
  }
  if (sumAbsDy > sumAbsDx * 1.25) return 'x';
  if (sumAbsDx > sumAbsDy * 1.25) return 'y';
  return null;
}

/**
 * Resolve overlaps among a list of sibling item IDs.
 * Supports 1D frontier sweep (single-band or 2-row compact wrap for variant 1),
 * 2D continuous MTV projection with aspect preference, and guaranteed exact zero-overlap fallback.
 */
export function resolveSiblingOverlaps(
  g: FreeGraph,
  siblingIds: string[],
  opts: OverlapOptions,
  frontierAxis: 'x' | 'y' | null = null,
  maxIters = 60,
): void {
  const k = siblingIds.length;
  if (k < 2) return;

  if (frontierAxis === 'x' || frontierAxis === 'y') {
    const items = siblingIds.map(id => g.items.get(id)!);
    if (opts.allowFrontierWrap && k >= 8) {
      wrapCompactFrontier(g, items, frontierAxis, opts);
      // Verify and clean any residual 2D overlap
      resolve2DMTV(g, siblingIds, opts, 30);
      return;
    }
    sweep1DFrontier(g, items, frontierAxis, opts);
    return;
  }

  resolve2DMTV(g, siblingIds, opts, maxIters);
}

/** 1D minimum-displacement sweep along a single facing frontier axis. */
function sweep1DFrontier(
  g: FreeGraph,
  items: InternalItem[],
  axis: 'x' | 'y',
  opts: OverlapOptions,
): void {
  const sorted = [...items].sort((a, b) => {
    const diff = axis === 'x' ? a.cx - b.cx : a.cy - b.cy;
    return Math.abs(diff) > 1e-3 ? diff : a.index - b.index;
  });

  const n = sorted.length;
  const orig = sorted.map(it => (axis === 'x' ? it.cx : it.cy));
  const origMean = orig.reduce((s, v) => s + v, 0) / n;
  const target = new Float64Array(orig);

  // Forward pass enforcing exact pairwise gaps
  for (let i = 1; i < n; i++) {
    const prev = sorted[i - 1]!;
    const cur = sorted[i]!;
    const gaps = requiredGap(g, prev, cur, opts);
    const gap = axis === 'x' ? gaps.gx : gaps.gy;
    const span = axis === 'x' ? (prev.w + cur.w) / 2 : (prev.h + cur.h) / 2;
    const minPos = target[i - 1]! + span + gap;
    if (target[i]! < minPos) target[i] = minPos;
  }

  // Backward pass to keep items close to original coordinates where slack exists
  for (let i = n - 2; i >= 0; i--) {
    const cur = sorted[i]!;
    const next = sorted[i + 1]!;
    const gaps = requiredGap(g, cur, next, opts);
    const gap = axis === 'x' ? gaps.gx : gaps.gy;
    const span = axis === 'x' ? (cur.w + next.w) / 2 : (cur.h + next.h) / 2;
    const maxPos = target[i + 1]! - span - gap;
    const clamped = Math.min(target[i]!, Math.max(orig[i]!, maxPos));
    target[i] = clamped;
  }

  let newMean = 0;
  for (let i = 0; i < n; i++) newMean += target[i]!;
  newMean /= n;
  const shift = origMean - newMean;

  // Gently align cross-axis coordinate to form a clean unobstructed frontier
  const crossMean =
    sorted.reduce((s, it) => s + (axis === 'x' ? it.cy : it.cx), 0) / n;

  for (let i = 0; i < n; i++) {
    const it = sorted[i]!;
    if (axis === 'x') {
      const dx = target[i]! + shift - it.cx;
      const dy = (crossMean - it.cy) * 0.85;
      shiftSubtree(g, it.id, dx, dy);
    } else {
      const dy = target[i]! + shift - it.cy;
      const dx = (crossMean - it.cx) * 0.85;
      shiftSubtree(g, it.id, dx, dy);
    }
  }
}

/**
 * Compact 2-band frontier folding (used by variant 1 on wide frontiers) to offer a tighter
 * overview aspect ratio while keeping items ordered and overlap-free.
 */
function wrapCompactFrontier(
  g: FreeGraph,
  items: InternalItem[],
  axis: 'x' | 'y',
  opts: OverlapOptions,
): void {
  const sorted = [...items].sort((a, b) => {
    const diff = axis === 'x' ? a.cx - b.cx : a.cy - b.cy;
    return Math.abs(diff) > 1e-3 ? diff : a.index - b.index;
  });

  const half = Math.ceil(sorted.length / 2);
  const bandA = sorted.slice(0, half);
  const bandB = sorted.slice(half);

  const origCx = sorted.reduce((s, it) => s + it.cx, 0) / sorted.length;
  const origCy = sorted.reduce((s, it) => s + it.cy, 0) / sorted.length;

  const placeBand = (band: InternalItem[], crossOffset: number): void => {
    let cursor = 0;
    const positions: number[] = [];
    for (let i = 0; i < band.length; i++) {
      const cur = band[i]!;
      if (i > 0) {
        const prev = band[i - 1]!;
        const gaps = requiredGap(g, prev, cur, opts);
        const gap = axis === 'x' ? gaps.gx : gaps.gy;
        const span = axis === 'x' ? (prev.w + cur.w) / 2 : (prev.h + cur.h) / 2;
        cursor += span + gap;
      }
      positions.push(cursor);
    }
    const mid = (positions[0]! + positions[positions.length - 1]!) / 2;
    for (let i = 0; i < band.length; i++) {
      const it = band[i]!;
      const p = positions[i]! - mid;
      if (axis === 'x') {
        shiftSubtree(g, it.id, origCx + p - it.cx, origCy + crossOffset - it.cy);
      } else {
        shiftSubtree(g, it.id, origCx + crossOffset - it.cx, origCy + p - it.cy);
      }
    }
  };

  const maxCrossA = Math.max(...bandA.map(it => (axis === 'x' ? it.h + 2 * it.margin : it.w + 2 * it.margin)));
  const maxCrossB = Math.max(...bandB.map(it => (axis === 'x' ? it.h + 2 * it.margin : it.w + 2 * it.margin)));
  const crossStep = (maxCrossA + maxCrossB) / 2 + SIBLING_BASE_GAP + 12;

  placeBand(bandA, -crossStep / 2);
  placeBand(bandB, crossStep / 2);
}

/** Exact 2D Minimum Translation Vector overlap projection + guaranteed zero-overlap sweep fallback. */
function resolve2DMTV(
  g: FreeGraph,
  siblingIds: string[],
  opts: OverlapOptions,
  maxIters: number,
): void {
  const k = siblingIds.length;
  if (k < 2) return;

  const items = siblingIds.map(id => g.items.get(id)!);
  const masses = items.map(it => Math.max(1, it.descendants.length + 1));

  // Gentle aspect bias: if targetAspect > 1.2, slightly prefer horizontal spread; if < 0.85, vertical
  const xCostMult = opts.targetAspect > 1.2 ? 0.92 : opts.targetAspect < 0.85 ? 1.08 : 1.0;

  let hasOverlap = false;
  for (let iter = 0; iter < maxIters; iter++) {
    hasOverlap = false;
    for (let i = 0; i < k; i++) {
      const a = items[i]!;
      for (let j = i + 1; j < k; j++) {
        const b = items[j]!;
        const { gx, gy } = requiredGap(g, a, b, opts);
        const ox = (a.w + b.w) / 2 + gx - Math.abs(a.cx - b.cx);
        const oy = (a.h + b.h) / 2 + gy - Math.abs(a.cy - b.cy);
        if (ox > 0.05 && oy > 0.05) {
          hasOverlap = true;
          let dx = a.cx - b.cx;
          let dy = a.cy - b.cy;
          if (Math.hypot(dx, dy) < 1e-4) {
            dx = a.index < b.index ? -1 : 1;
            dy = (i + j) % 2 === 0 ? -0.35 : 0.35;
          }

          let moveX = 0;
          let moveY = 0;
          if (ox * xCostMult <= oy) {
            moveX = (dx >= 0 ? ox : -ox) * 0.54;
          } else {
            moveY = (dy >= 0 ? oy : -oy) * 0.54;
          }

          const ma = masses[i]!;
          const mb = masses[j]!;
          const total = ma + mb;
          const wa = mb / total;
          const wb = ma / total;
          shiftSubtree(g, a.id, moveX * 2 * wa, moveY * 2 * wa);
          shiftSubtree(g, b.id, -moveX * 2 * wb, -moveY * 2 * wb);
        }
      }
    }
    if (!hasOverlap) break;
  }

  // Exact guaranteed fallback if dense cluster still has residual overlap after maxIters
  if (hasOverlap) {
    exactDeterministicSeparate(g, items, opts);
  }
}

/** Deterministic greedy non-overlap guarantee (row-wise sweep) when iterative MTV does not fully converge. */
function exactDeterministicSeparate(
  g: FreeGraph,
  items: InternalItem[],
  opts: OverlapOptions,
): void {
  // Sort by y then x, resolve any overlapping pair deterministically along the minimal separating axis
  const ordered = [...items].sort((a, b) => a.cy - b.cy || a.cx - b.cx || a.index - b.index);
  for (let i = 1; i < ordered.length; i++) {
    const cur = ordered[i]!;
    for (let attempt = 0; attempt < ordered.length * 2; attempt++) {
      let blocker: InternalItem | undefined;
      let bestOx = 0;
      let bestOy = 0;
      for (let j = 0; j < i; j++) {
        const prev = ordered[j]!;
        const { gx, gy } = requiredGap(g, prev, cur, opts);
        const ox = (prev.w + cur.w) / 2 + gx - Math.abs(prev.cx - cur.cx);
        const oy = (prev.h + cur.h) / 2 + gy - Math.abs(prev.cy - cur.cy);
        if (ox > 0.01 && oy > 0.01) {
          blocker = prev;
          bestOx = ox;
          bestOy = oy;
          break;
        }
      }
      if (!blocker) break;
      if (bestOx <= bestOy) {
        const dir = cur.cx >= blocker.cx ? 1 : -1;
        shiftSubtree(g, cur.id, dir * (bestOx + 1), 0);
      } else {
        shiftSubtree(g, cur.id, 0, bestOy + 1);
      }
    }
  }
}

/**
 * Bottom-up hierarchical overlap projection for a connected component (or full root set).
 * Guarantees strict containment for all groups and zero overlap among siblings at every depth.
 */
export function enforceHierarchicalNonOverlap(
  g: FreeGraph,
  rootSubset: string[],
  opts: OverlapOptions,
  passes = 3,
): void {
  const recurse = (id: string): void => {
    const it = g.items.get(id)!;
    if (it.kind === 'node' || it.childIds.length === 0) return;

    for (const cid of it.childIds) {
      recurse(cid);
    }

    if (it.childIds.length > 1) {
      const frontier = detectFrontierAxis(g, id);
      resolveSiblingOverlaps(g, it.childIds, opts, frontier, 60);
    }
    computeGroupBoxes(g, [id]);
  };

  for (let p = 0; p < passes; p++) {
    computeGroupBoxes(g, rootSubset);
    for (const rid of rootSubset) {
      recurse(rid);
    }

    if (rootSubset.length > 1) {
      // Detect middle band of low-child items sandwiched between top/bottom or left/right hubs
      resolveTopBandIfPresent(g, rootSubset, opts);
      resolveSiblingOverlaps(g, rootSubset, opts, null, 80);
    }
    computeGroupBoxes(g, rootSubset);
  }
}

/**
 * If a component contains a middle band of >= 4 sibling root items connected on BOTH sides
 * along Y (or BOTH sides along X), spread that band along the perpendicular axis so items
 * do not stack behind each other.
 */
function resolveTopBandIfPresent(
  g: FreeGraph,
  rootSubset: string[],
  opts: OverlapOptions,
): void {
  if (rootSubset.length < 6) return;

  const horizBand: string[] = [];
  const vertBand: string[] = [];

  for (const rid of rootSubset) {
    const it = g.items.get(rid)!;
    if (it.descendants.length > 2) continue;
    const subtree = new Set<string>([rid, ...it.descendants]);
    let hasAbove = false;
    let hasBelow = false;
    let hasLeft = false;
    let hasRight = false;
    let cnt = 0;
    for (const e of g.edges) {
      const aIn = subtree.has(e.fromItem);
      const bIn = subtree.has(e.toItem);
      if (aIn !== bIn) {
        const nIn = g.items.get(aIn ? e.fromItem : e.toItem)!;
        const nOut = g.items.get(aIn ? e.toItem : e.fromItem)!;
        if (nOut.cy < nIn.cy - 20) hasAbove = true;
        if (nOut.cy > nIn.cy + 20) hasBelow = true;
        if (nOut.cx < nIn.cx - 20) hasLeft = true;
        if (nOut.cx > nIn.cx + 20) hasRight = true;
        cnt++;
      }
    }
    if (cnt >= 2 && hasAbove && hasBelow) horizBand.push(rid);
    else if (cnt >= 2 && hasLeft && hasRight) vertBand.push(rid);
  }

  if (horizBand.length >= 4 && horizBand.length >= vertBand.length) {
    resolveSiblingOverlaps(g, horizBand, opts, 'x', 40);
    computeGroupBoxes(g, rootSubset);
  } else if (vertBand.length >= 4) {
    resolveSiblingOverlaps(g, vertBand, opts, 'y', 40);
    computeGroupBoxes(g, rootSubset);
  }
}

interface ComponentBox {
  rootIds: string[];
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  w: number;
  h: number;
}

function measureComponent(g: FreeGraph, rootIds: string[]): ComponentBox {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const rid of rootIds) {
    const it = g.items.get(rid)!;
    const selfPad = (g.selfLoopMargin.get(rid) ?? 0) * 0.5;
    const padX = it.w / 2 + it.margin + selfPad;
    const padY = it.h / 2 + it.margin + selfPad;
    if (it.cx - padX < minX) minX = it.cx - padX;
    if (it.cx + padX > maxX) maxX = it.cx + padX;
    if (it.cy - padY < minY) minY = it.cy - padY;
    if (it.cy + padY > maxY) maxY = it.cy + padY;
  }
  return {
    rootIds,
    minX,
    maxX,
    minY,
    maxY,
    w: Math.max(1, maxX - minX),
    h: Math.max(1, maxY - minY),
  };
}

/**
 * Pack disconnected root components cleanly in 2D continuous space to match targetAspect
 * while minimizing wasted area and preserving exact COMPONENT_GAP clearance.
 */
export function packComponents(
  g: FreeGraph,
  components: string[][],
  targetAspect: number,
): void {
  if (components.length <= 1) return;

  const boxes = components.map(rids => measureComponent(g, rids));
  // Sort largest area first for compact shelf packing, breaking ties deterministically by original order
  const indexed = boxes.map((box, idx) => ({ box, idx, area: box.w * box.h }));
  indexed.sort((a, b) => b.area - a.area || a.idx - b.idx);

  const totalArea = indexed.reduce((s, o) => s + o.area, 0);
  const maxW = Math.max(...indexed.map(o => o.box.w));
  const sumW = indexed.reduce((s, o) => s + o.box.w + COMPONENT_GAP, -COMPONENT_GAP);

  // Evaluate candidate shelf target widths around ideal aspect ratio
  const idealW = Math.sqrt(totalArea * Math.max(0.25, targetAspect));
  const candidates = new Set<number>([
    Math.max(maxW, idealW * 0.7),
    Math.max(maxW, idealW),
    Math.max(maxW, idealW * 1.35),
    Math.max(maxW, idealW * 1.8),
    maxW,
    sumW,
  ]);
  for (let i = 0; i < Math.min(indexed.length, 6); i++) {
    let prefix = 0;
    for (let j = 0; j <= i; j++) {
      prefix += indexed[j]!.box.w + (j > 0 ? COMPONENT_GAP : 0);
    }
    candidates.add(Math.max(maxW, prefix));
  }

  let bestScore = Infinity;
  let bestOffsets: Array<{ idx: number; x: number; y: number }> = [];

  for (const rowLimit of candidates) {
    let curX = 0;
    let curY = 0;
    let rowH = 0;
    let totalW = 0;
    const placements: Array<{ idx: number; x: number; y: number }> = [];

    for (const entry of indexed) {
      const { box, idx } = entry;
      if (curX > 0 && curX + box.w > rowLimit + 1e-3) {
        curX = 0;
        curY += rowH + COMPONENT_GAP;
        rowH = 0;
      }
      placements.push({ idx, x: curX, y: curY });
      curX += box.w + COMPONENT_GAP;
      if (curX - COMPONENT_GAP > totalW) totalW = curX - COMPONENT_GAP;
      if (box.h > rowH) rowH = box.h;
    }

    const totalH = Math.max(1, curY + rowH);
    const actualAspect = totalW / totalH;
    const aspectErr = Math.abs(Math.log(Math.max(1e-3, actualAspect) / Math.max(1e-3, targetAspect)));
    const deadRatio = Math.max(0, (totalW * totalH - totalArea) / Math.max(1, totalW * totalH));
    const score = aspectErr + 0.45 * deadRatio;
    if (score < bestScore) {
      bestScore = score;
      bestOffsets = placements;
    }
  }

  for (const p of bestOffsets) {
    const comp = boxes[p.idx]!;
    const dx = p.x - comp.minX;
    const dy = p.y - comp.minY;
    for (const rid of comp.rootIds) {
      shiftSubtree(g, rid, dx, dy);
    }
  }
}
