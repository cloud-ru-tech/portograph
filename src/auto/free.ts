import type { Network, Placement } from './types.js';
import {
  SIBLING_BASE_GAP,
  buildFreeGraph,
  computeSiblingLinkStats,
  estimateInitialSizes,
  isAncestorOrSelf,
  type FreeGraph,
  type InternalItem,
  type PairStats,
} from './free/graph.js';
import {
  bfsAPSP,
  classicalMDS,
  directionalInit,
  orientCoordinates,
  radialHubInit,
  stressMajorization,
  type Coords,
  type DirectedEdgeWeight,
} from './free/stress.js';
import {
  computeGroupBoxes,
  enforceHierarchicalNonOverlap,
  packComponents,
  shiftSubtree,
  type OverlapOptions,
} from './free/overlap.js';

interface VariantConfig {
  readonly id: 0 | 1;
  readonly edgeScale: number;
  readonly allowFrontierWrap: boolean;
  readonly useDirectionalInit: boolean;
  readonly flipDefaultAxis: boolean;
  readonly targetAspect: number;
}

function getVariantConfig(net: Network, variant: number): VariantConfig {
  const v: 0 | 1 = Math.abs(Math.trunc(Number.isFinite(variant) ? variant : 0)) % 2 === 1 ? 1 : 0;
  const hasExplicitAspect = net.aspect !== undefined && Number.isFinite(net.aspect) && net.aspect > 0;
  const flowPortrait = net.flow === 'TB' || net.flow === 'BT';
  const baseAspect = hasExplicitAspect ? net.aspect! : flowPortrait ? 1.15 : 1.5;

  if (v === 0) {
    return {
      id: 0,
      edgeScale: 1.0,
      allowFrontierWrap: false,
      useDirectionalInit: false,
      flipDefaultAxis: false,
      targetAspect: baseAspect,
    };
  }

  // Variant 1: compact, directional/alternate-orientation candidate
  const altAspect = hasExplicitAspect
    ? Math.max(0.45, baseAspect * 0.82)
    : flowPortrait
      ? 1.6
      : 0.85;

  return {
    id: 1,
    edgeScale: 0.84,
    allowFrontierWrap: true,
    useDirectionalInit: true,
    flipDefaultAxis: net.flow === undefined,
    targetAspect: altAspect,
  };
}

/**
 * Partition root items into connected components induced by cables and peer relationships.
 */
function findRootComponents(g: FreeGraph): string[][] {
  const roots = g.rootIds;
  const m = roots.length;
  if (m === 0) return [];

  const rootIdx = new Map<string, number>();
  roots.forEach((rid, idx) => rootIdx.set(rid, idx));

  const adj: number[][] = Array.from({ length: m }, () => []);
  const addLink = (itemA: string, itemB: string): void => {
    const rA = g.topAncestor.get(itemA);
    const rB = g.topAncestor.get(itemB);
    if (!rA || !rB || rA === rB) return;
    const iA = rootIdx.get(rA)!;
    const iB = rootIdx.get(rB)!;
    adj[iA]!.push(iB);
    adj[iB]!.push(iA);
  };

  for (const e of g.edges) addLink(e.fromItem, e.toItem);
  for (const [a, b] of g.peerPairs) addLink(a, b);

  const visited = new Uint8Array(m);
  const components: string[][] = [];
  const queue: number[] = [];

  for (let i = 0; i < m; i++) {
    if (visited[i]) continue;
    visited[i] = 1;
    queue.length = 0;
    queue.push(i);
    const comp: string[] = [];
    for (let head = 0; head < queue.length; head++) {
      const u = queue[head]!;
      comp.push(roots[u]!);
      for (const v of adj[u]!) {
        if (!visited[v]) {
          visited[v] = 1;
          queue.push(v);
        }
      }
    }
    components.push(comp);
  }
  return components;
}

/** Check if an ungrouped component is a radial star/hub graph vs chain/bipartite/mesh. */
function isRadialHubGraph(degrees: number[]): boolean {
  const n = degrees.length;
  if (n < 4) return false;
  const sorted = [...degrees].sort((a, b) => b - a);
  const top1 = sorted[0]!;
  const top2 = sorted[1]!;
  const median = sorted[Math.floor(n / 2)]!;
  // Clear single dominant hub (e.g. 1 hub with many leaves/pairs) rather than a 2+ hub bipartite graph
  return top1 >= 4 && top1 >= median * 2 && top1 > top2 * 1.5;
}

/**
 * Lay out a single connected component of root items using:
 * 1) Quotient-level continuous MDS/radial/directional init + Stress Majorization + flow/aspect orientation
 * 2) Recursive top-down external-anchor initialization for nested groups
 * 3) Coupled continuous force refinement with hierarchical overlap projection
 * 4) Degree-1 pendant alignment + final exact zero-overlap convergence
 */
function layoutComponent(
  g: FreeGraph,
  compRoots: string[],
  siblingLinkStats: Map<string, PairStats>,
  cfg: VariantConfig,
): void {
  const m = compRoots.length;
  if (m === 0) return;

  // Collect all items belonging to this component
  const compRootSet = new Set<string>(compRoots);
  const compItems: InternalItem[] = [];
  for (const rid of compRoots) {
    const r = g.items.get(rid)!;
    compItems.push(r);
    for (const did of r.descendants) {
      compItems.push(g.items.get(did)!);
    }
  }
  const hasGroupsInComp = compItems.some(it => it.kind === 'group' && it.childIds.length > 0);
  const compItemSet = new Set<string>(compItems.map(it => it.id));
  const compEdges = g.edges.filter(e => compItemSet.has(e.fromItem) && compItemSet.has(e.toItem));
  const compPeers = g.peerPairs.filter(([a, b]) => compItemSet.has(a) && compItemSet.has(b));

  // Single root item (isolated node, empty group, or single outer container)
  if (m === 1) {
    const only = g.items.get(compRoots[0]!)!;
    only.cx = 0;
    only.cy = 0;
    if (only.childIds.length > 0) {
      initNestedComponent(g, only.id, cfg);
      const opts: OverlapOptions = {
        siblingLinkStats,
        targetAspect: cfg.targetAspect,
        allowFrontierWrap: cfg.allowFrontierWrap,
      };
      runCoupledRefinement(g, compRoots, compItems, compEdges, compPeers, opts, cfg, 70);
      enforceHierarchicalNonOverlap(g, compRoots, opts, 3);
    }
    computeGroupBoxes(g, compRoots);
    return;
  }

  // Build root quotient adjacency & directed flow weights
  const rootIdx = new Map<string, number>();
  compRoots.forEach((rid, idx) => rootIdx.set(rid, idx));

  const qLinkCount: Array<Map<number, number>> = Array.from({ length: m }, () => new Map());
  const qPrimaryWeight: Array<Map<number, number>> = Array.from({ length: m }, () => new Map());
  const qMaxLabel: Array<Map<number, number>> = Array.from({ length: m }, () => new Map());
  const qPeerAdj: Array<Set<number>> = Array.from({ length: m }, () => new Set());
  const qDirEdges: DirectedEdgeWeight[] = [];

  for (const e of compEdges) {
    const rA = g.topAncestor.get(e.fromItem)!;
    const rB = g.topAncestor.get(e.toItem)!;
    if (rA === rB) continue;
    const iA = rootIdx.get(rA)!;
    const iB = rootIdx.get(rB)!;
    // A pair of neighbours through a port makes the two roots adjacent and pulls them. It is no cable: it adds
    // nothing to the count of the cables between them, and it has no direction for the flow.
    const cable = e.pull ? 0 : 1;
    qLinkCount[iA]!.set(iB, (qLinkCount[iA]!.get(iB) ?? 0) + cable);
    qLinkCount[iB]!.set(iA, (qLinkCount[iB]!.get(iA) ?? 0) + cable);

    const w = e.primary ? 1.6 : 0.7;
    qPrimaryWeight[iA]!.set(iB, (qPrimaryWeight[iA]!.get(iB) ?? 0) + w);
    qPrimaryWeight[iB]!.set(iA, (qPrimaryWeight[iB]!.get(iA) ?? 0) + w);

    const lExtra = Math.max(e.labelW, e.labelH);
    if (lExtra > (qMaxLabel[iA]!.get(iB) ?? 0)) {
      qMaxLabel[iA]!.set(iB, lExtra);
      qMaxLabel[iB]!.set(iA, lExtra);
    }
    if (!e.pull) qDirEdges.push({ from: iA, to: iB, weight: w });
  }

  for (const [a, b] of compPeers) {
    const rA = g.topAncestor.get(a)!;
    const rB = g.topAncestor.get(b)!;
    if (rA === rB) continue;
    const iA = rootIdx.get(rA)!;
    const iB = rootIdx.get(rB)!;
    qPeerAdj[iA]!.add(iB);
    qPeerAdj[iB]!.add(iA);
  }

  const adjLists: number[][] = Array.from({ length: m }, (_, i) => {
    const set = new Set<number>([...qLinkCount[i]!.keys(), ...qPeerAdj[i]!]);
    return [...set];
  });
  const degrees = adjLists.map(list => list.length);
  const qDistRaw = bfsAPSP(m, adjLists);

  // Estimate radius per root item to scale ideal stress distances proportionally to real box sizes
  const radii = compRoots.map(rid => {
    const it = g.items.get(rid)!;
    return Math.hypot(it.w + 2 * it.margin, it.h + 2 * it.margin) * 0.55;
  });

  let maxMult = 1;
  let maxDeg = 1;
  for (let i = 0; i < m; i++) {
    if (degrees[i]! > maxDeg) maxDeg = degrees[i]!;
    for (const c of qLinkCount[i]!.values()) {
      if (c > maxMult) maxMult = c;
    }
  }

  const avgRadius = radii.reduce((s, r) => s + r, 0) / m;
  const baseUnitLen =
    (Math.max(130, avgRadius * 1.9 + SIBLING_BASE_GAP + 28) +
      Math.min(240, Math.sqrt(maxDeg * maxMult) * 20)) *
    cfg.edgeScale;

  // Build ideal distance & weight matrices for quotient stress majorization
  const idealD: Float64Array[] = Array.from({ length: m }, () => new Float64Array(m));
  const weights: Float64Array[] = Array.from({ length: m }, () => new Float64Array(m));
  const radialHub = !hasGroupsInComp && isRadialHubGraph(degrees);

  for (let i = 0; i < m; i++) {
    for (let j = i + 1; j < m; j++) {
      const hop = qDistRaw[i]![j]!;
      const labelPad = qMaxLabel[i]!.get(j) ?? 0;
      const isPeer = qPeerAdj[i]!.has(j);
      const edgeWeight = qPrimaryWeight[i]!.get(j) ?? 0;
      const sizeSum = radii[i]! + radii[j]! + SIBLING_BASE_GAP + (labelPad > 0 ? labelPad + 16 : 0);

      let target: number;
      let w: number;
      if (hop < 1e8) {
        if (hop === 1) {
          if (isPeer && edgeWeight === 0) {
            target = Math.max(sizeSum * 0.92, baseUnitLen * 0.8);
            w = 1.3;
          } else {
            const peerTighten = isPeer ? 0.85 : 1.0;
            target = Math.max(baseUnitLen, sizeSum + 24) * peerTighten;
            w = edgeWeight > 0 ? Math.min(2.2, 0.8 + edgeWeight * 0.35) : 1.0;
          }
        } else {
          // Sublinear scaling on radial hubs prevents inner/outer crumpling around the central hub
          const hopScale = radialHub && !cfg.useDirectionalInit ? Math.pow(hop, 0.58) : hop * 0.94;
          target = hopScale * baseUnitLen + (radii[i]! + radii[j]!) * 0.35;
          w = 1 / (hop * hop);
        }
      } else {
        target = baseUnitLen * 3;
        w = 0.05;
      }
      idealD[i]![j] = target;
      idealD[j]![i] = target;
      weights[i]![j] = w;
      weights[j]![i] = w;
    }
  }

  // Choose continuous initialization
  let initCoords: Coords;
  if (cfg.useDirectionalInit && m >= 3) {
    initCoords = directionalInit(m, adjLists, qDirEdges, baseUnitLen);
  } else if (radialHub) {
    initCoords = radialHubInit(m, degrees, baseUnitLen);
  } else {
    initCoords = classicalMDS(m, idealD);
  }

  const qPos = stressMajorization(m, idealD, weights, initCoords, 130);

  // Align with principal axis, flow preference, and aspect preference
  const effectiveFlow = g.net.flow;
  orientCoordinates(qPos, qDirEdges, effectiveFlow, cfg.targetAspect, cfg.flipDefaultAxis);

  // General bipolar hub-band unfolding:
  // If 2 high-degree hubs connect to >= 4 shared degree-2 intermediate items (e.g. multi-tier bipartite),
  // place the hubs cleanly on opposite sides of the intermediate frontier perpendicular to flow!
  unfoldBipolarBand(g, compRoots, qPos, qLinkCount, degrees, compEdges.filter(e => !e.pull).length, effectiveFlow, cfg);

  // Assign initial positions to every item in the component
  for (let i = 0; i < m; i++) {
    const rid = compRoots[i]!;
    const root = g.items.get(rid)!;
    root.cx = qPos.x[i]!;
    root.cy = qPos.y[i]!;
    for (const did of root.descendants) {
      const d = g.items.get(did)!;
      d.cx = qPos.x[i]!;
      d.cy = qPos.y[i]!;
    }
  }

  // Recursively initialize children inside nested groups toward their external neighbor anchors
  for (const rid of compRoots) {
    const r = g.items.get(rid)!;
    if (r.childIds.length > 0) {
      initGroupChildrenTopDown(g, rid, cfg);
    }
  }

  // Pairwise extra channel clearance between top-level siblings sharing heavy cross-traffic
  const channelGapFn = (a: InternalItem, b: InternalItem): number => {
    if (!compRootSet.has(a.id) || !compRootSet.has(b.id)) return 0;
    const iA = rootIdx.get(a.id);
    const iB = rootIdx.get(b.id);
    if (iA === undefined || iB === undefined) return 0;
    const cnt = qLinkCount[iA]!.get(iB) ?? 0;
    if (cnt >= 6) {
      let hubTotalA = 0;
      for (const v of qLinkCount[iA]!.values()) hubTotalA += v;
      let hubTotalB = 0;
      for (const v of qLinkCount[iB]!.values()) hubTotalB += v;
      const busier = Math.max(hubTotalA, hubTotalB);
      return Math.min(500, 100 + Math.sqrt(busier) * 24) * cfg.edgeScale;
    }
    if (cnt >= 2) return 20 * cfg.edgeScale;
    return 0;
  };

  const overlapOpts: OverlapOptions = {
    siblingLinkStats,
    targetAspect: cfg.targetAspect,
    allowFrontierWrap: cfg.allowFrontierWrap,
    channelGapFn,
  };

  // Coupled continuous optimization (for compound graphs or graphs with peers/flow)
  if (hasGroupsInComp || compPeers.length > 0 || effectiveFlow !== undefined) {
    const steps = compItems.length > 120 ? 55 : 90;
    runCoupledRefinement(g, compRoots, compItems, compEdges, compPeers, overlapOpts, cfg, steps);
  } else {
    // Pure ungrouped graph without peers/flow: stress majorization already converged globally
    enforceHierarchicalNonOverlap(g, compRoots, overlapOpts, 3);
  }

  // Final overlap enforcement + degree-1 pendant alignment + final exact verification pass
  enforceHierarchicalNonOverlap(g, compRoots, overlapOpts, 3);
  polishPendantAlignment(g, compItems, compEdges, compRoots, overlapOpts);
  enforceHierarchicalNonOverlap(g, compRoots, overlapOpts, 3);
  computeGroupBoxes(g, compRoots);
}

/**
 * Unfold symmetric bipolar hub-band structures (2 high-degree hubs connected through >= 4 shared
 * middle items) so the intermediate band spreads cleanly along the cross-flow frontier without
 * collapsing on top of either hub.
 */
function unfoldBipolarBand(
  g: FreeGraph,
  compRoots: string[],
  qPos: Coords,
  qLinkCount: Array<Map<number, number>>,
  degrees: number[],
  edgeCount: number,
  flow: 'TB' | 'BT' | 'LR' | 'RL' | undefined,
  cfg: VariantConfig,
): void {
  const m = compRoots.length;
  if (m < 6) return;

  const sortedByDeg = Array.from({ length: m }, (_, i) => i).sort(
    (a, b) => degrees[b]! - degrees[a]! || a - b,
  );
  const h0 = sortedByDeg[0]!;
  const h1 = sortedByDeg[1]!;
  const h2 = sortedByDeg[2]!;
  // Only trigger for genuine 2-hub bipolar sandwiches (not ungrouped K_{a,b} where >=3 nodes share hub degree)
  if (degrees[h0]! < 4 || degrees[h1]! < 4 || degrees[h1]! < degrees[h2]! * 1.6) return;

  const midItems: number[] = [];
  for (let i = 0; i < m; i++) {
    if (i === h0 || i === h1) continue;
    if (degrees[i]! <= 3 && qLinkCount[i]!.has(h0) && qLinkCount[i]!.has(h1)) {
      midItems.push(i);
    }
  }
  if (midItems.length < 4) return;

  // Determine hub-to-hub axis from explicit flow or default (vertical hubs, horizontal wide band)
  const horizontalFlow = flow === 'LR' || flow === 'RL' || (!flow && cfg.flipDefaultAxis);
  const reverse = flow === 'BT' || flow === 'RL';

  const avgMidSpan =
    midItems.reduce((s, idx) => {
      const it = g.items.get(compRoots[idx]!)!;
      return s + (horizontalFlow ? it.h : it.w) + 2 * it.margin + SIBLING_BASE_GAP;
    }, 0) / midItems.length;

  const totalBand = midItems.length * Math.max(120, avgMidSpan) * (cfg.allowFrontierWrap ? 0.65 : 1.0);
  const channelDist = Math.max(320, Math.min(680, Math.sqrt(edgeCount) * 34)) * cfg.edgeScale;

  // Place higher-link-count hub further from middle band to give dense crossing bundle extra room
  let h0Links = 0;
  for (const v of qLinkCount[h0]!.values()) h0Links += v;
  let h1Links = 0;
  for (const v of qLinkCount[h1]!.values()) h1Links += v;
  const d0 = h0Links >= h1Links ? channelDist : Math.max(200, channelDist * 0.45);
  const d1 = h1Links > h0Links ? channelDist : Math.max(200, channelDist * 0.45);
  const sign = reverse ? -1 : 1;

  midItems.forEach((idx, k) => {
    const pos = ((k / Math.max(1, midItems.length - 1)) - 0.5) * totalBand;
    if (horizontalFlow) {
      qPos.x[idx] = 0;
      qPos.y[idx] = pos;
    } else {
      qPos.x[idx] = pos;
      qPos.y[idx] = 0;
    }
  });

  if (horizontalFlow) {
    qPos.x[h0] = -d0 * sign;
    qPos.y[h0] = 0;
    qPos.x[h1] = d1 * sign;
    qPos.y[h1] = 0;
  } else {
    qPos.x[h0] = 0;
    qPos.y[h0] = -d0 * sign;
    qPos.x[h1] = 0;
    qPos.y[h1] = d1 * sign;
  }
}

/** Initialize a single-root nested container cleanly via internal quotient stress. */
function initNestedComponent(g: FreeGraph, rootId: string, cfg: VariantConfig): void {
  const root = g.items.get(rootId)!;
  const kids = root.childIds;
  if (kids.length === 0) return;
  if (kids.length === 1) {
    const only = g.items.get(kids[0]!)!;
    only.cx = root.cx;
    only.cy = root.cy;
    initNestedComponent(g, only.id, cfg);
    return;
  }

  // Spread children on a compact golden-angle 2D cluster, then recurse
  const childIdx = new Map<string, number>();
  kids.forEach((id, i) => childIdx.set(id, i));
  const subAdj: number[][] = Array.from({ length: kids.length }, () => []);
  const childSubtree = kids.map(id => new Set<string>([id, ...g.items.get(id)!.descendants]));

  for (const e of g.edges) {
    const a = childSubtree.findIndex(s => s.has(e.fromItem));
    const b = childSubtree.findIndex(s => s.has(e.toItem));
    if (a !== -1 && b !== -1 && a !== b) {
      subAdj[a]!.push(b);
      subAdj[b]!.push(a);
    }
  }
  for (const [pa, pb] of g.peerPairs) {
    const a = childSubtree.findIndex(s => s.has(pa));
    const b = childSubtree.findIndex(s => s.has(pb));
    if (a !== -1 && b !== -1 && a !== b) {
      subAdj[a]!.push(b);
      subAdj[b]!.push(a);
    }
  }
  const dist = bfsAPSP(kids.length, subAdj);
  const unit = 140 * cfg.edgeScale;
  const idealD = Array.from({ length: kids.length }, (_, i) => {
    const r = new Float64Array(kids.length);
    for (let j = 0; j < kids.length; j++) {
      r[j] = i === j ? 0 : dist[i]![j]! < 1e8 ? dist[i]![j]! * unit : unit * 2;
    }
    return r;
  });
  const weights = Array.from({ length: kids.length }, (_, i) => {
    const r = new Float64Array(kids.length);
    for (let j = 0; j < kids.length; j++) {
      r[j] = i === j ? 0 : dist[i]![j]! < 1e8 ? 1 / (dist[i]![j]! * dist[i]![j]!) : 0.1;
    }
    return r;
  });
  const mds = classicalMDS(kids.length, idealD);
  const pos = stressMajorization(kids.length, idealD, weights, mds, 80);
  orientCoordinates(pos, [], g.net.flow, cfg.targetAspect, cfg.flipDefaultAxis);

  kids.forEach((cid, i) => {
    const ch = g.items.get(cid)!;
    ch.cx = root.cx + pos.x[i]!;
    ch.cy = root.cy + pos.y[i]!;
    for (const did of ch.descendants) {
      const d = g.items.get(did)!;
      d.cx = ch.cx;
      d.cy = ch.cy;
    }
    if (ch.childIds.length > 0) {
      initGroupChildrenTopDown(g, cid, cfg);
    }
  });
}

/**
 * Recursively initialize direct children inside group `gid` using external neighbor anchors
 * and 1-hop internal propagation so cross-group chains orient naturally without crossings.
 */
function initGroupChildrenTopDown(g: FreeGraph, gid: string, cfg: VariantConfig): void {
  const group = g.items.get(gid)!;
  const kids = group.childIds;
  const k = kids.length;
  if (k === 0) return;

  const gcx = group.cx;
  const gcy = group.cy;

  if (k > 1) {
    const groupSubtree = new Set<string>([gid, ...group.descendants]);
    const childSets = kids.map(cid => new Set<string>([cid, ...g.items.get(cid)!.descendants]));

    const extSumX = new Float64Array(k);
    const extSumY = new Float64Array(k);
    const extWeight = new Float64Array(k);
    const intAdj: Array<Set<number>> = Array.from({ length: k }, () => new Set());

    for (const e of g.edges) {
      const aIn = groupSubtree.has(e.fromItem) && e.fromItem !== gid;
      const bIn = groupSubtree.has(e.toItem) && e.toItem !== gid;
      if (aIn && bIn) {
        const ca = childSets.findIndex(s => s.has(e.fromItem));
        const cb = childSets.findIndex(s => s.has(e.toItem));
        if (ca !== -1 && cb !== -1 && ca !== cb) {
          intAdj[ca]!.add(cb);
          intAdj[cb]!.add(ca);
        }
      } else if (aIn !== bIn) {
        const inId = aIn ? e.fromItem : e.toItem;
        const outId = aIn ? e.toItem : e.fromItem;
        if (outId === gid) continue; // boundary link to own parent frame
        const ci = childSets.findIndex(s => s.has(inId));
        if (ci !== -1) {
          const outItem = g.items.get(outId)!;
          const w = e.primary ? 1.5 : 0.75;
          extSumX[ci] = extSumX[ci]! + outItem.cx * w;
          extSumY[ci] = extSumY[ci]! + outItem.cy * w;
          extWeight[ci] = extWeight[ci]! + w;
        }
      }
    }

    // Group-level net external direction
    let grpExtDx = 0;
    let grpExtDy = 0;
    let grpExtW = 0;
    for (let i = 0; i < k; i++) {
      if (extWeight[i]! > 0) {
        grpExtDx += (extSumX[i]! / extWeight[i]! - gcx) * extWeight[i]!;
        grpExtDy += (extSumY[i]! / extWeight[i]! - gcy) * extWeight[i]!;
        grpExtW += extWeight[i]!;
      }
    }
    const grpPullsVert = grpExtW > 0 && Math.abs(grpExtDy) > Math.abs(grpExtDx) * 1.4;
    const grpPullsHoriz = grpExtW > 0 && Math.abs(grpExtDx) > Math.abs(grpExtDy) * 1.4;

    const posX = new Float64Array(k);
    const posY = new Float64Array(k);
    const hasAnchor = new Uint8Array(k);

    for (let i = 0; i < k; i++) {
      if (extWeight[i]! > 0) {
        const ax = extSumX[i]! / extWeight[i]!;
        const ay = extSumY[i]! / extWeight[i]!;
        const dx = ax - gcx;
        const dy = ay - gcy;
        const d = Math.hypot(dx, dy) || 1;
        const step = Math.min(d * 0.35, 60);
        const tie = (i / Math.max(1, k - 1) - 0.5) * 40;
        if (grpPullsVert) {
          posX[i] = ax + (Math.abs(dx) < 1 ? tie : 0);
          posY[i] = gcy;
        } else if (grpPullsHoriz) {
          posX[i] = gcx;
          posY[i] = ay + (Math.abs(dy) < 1 ? tie : 0);
        } else {
          posX[i] = gcx + (dx / d) * step + tie * 0.2;
          posY[i] = gcy + (dy / d) * step;
        }
        hasAnchor[i] = 1;
      }
    }

    // 1-hop propagation outward from anchored children to internally-connected unanchored children
    for (let i = 0; i < k; i++) {
      if (hasAnchor[i]) continue;
      let ax = 0;
      let ay = 0;
      let cnt = 0;
      for (const nb of intAdj[i]!) {
        if (hasAnchor[nb]) {
          const ex = extSumX[nb]! / extWeight[nb]! - gcx;
          const ey = extSumY[nb]! / extWeight[nb]! - gcy;
          const d = Math.hypot(ex, ey) || 1;
          ax += posX[nb]! - (ex / d) * 120 * cfg.edgeScale;
          ay += posY[nb]! - (ey / d) * 120 * cfg.edgeScale;
          cnt++;
        }
      }
      if (cnt > 0) {
        posX[i] = ax / cnt;
        posY[i] = ay / cnt;
      } else {
        const angle = i * 2.3999632;
        const r = 36 * Math.sqrt(i + 1);
        posX[i] = gcx + r * Math.cos(angle);
        posY[i] = gcy + r * Math.sin(angle);
      }
    }

    for (let i = 0; i < k; i++) {
      const cid = kids[i]!;
      const ch = g.items.get(cid)!;
      ch.cx = posX[i]!;
      ch.cy = posY[i]!;
      for (const did of ch.descendants) {
        const d = g.items.get(did)!;
        d.cx = posX[i]!;
        d.cy = posY[i]!;
      }
    }
  } else {
    const ch = g.items.get(kids[0]!)!;
    ch.cx = gcx;
    ch.cy = gcy;
    for (const did of ch.descendants) {
      const d = g.items.get(did)!;
      d.cx = gcx;
      d.cy = gcy;
    }
  }

  for (const cid of kids) {
    const ch = g.items.get(cid)!;
    if (ch.childIds.length > 0) {
      initGroupChildrenTopDown(g, cid, cfg);
    }
  }
}

/**
 * Coupled continuous force refinement with periodic hierarchical overlap projection.
 * Handles node endpoints, empty group endpoints, and non-empty group frame endpoints uniformly
 * by distributing forces on a non-empty group across its movable leaves.
 */
function runCoupledRefinement(
  g: FreeGraph,
  compRoots: string[],
  compItems: InternalItem[],
  compEdges: FreeGraph['edges'],
  compPeers: Array<[string, string]>,
  overlapOpts: OverlapOptions,
  cfg: VariantConfig,
  steps: number,
): void {
  // Movable leaves are all nodes and all empty groups in the component
  const leaves = compItems.filter(it => it.kind === 'node' || it.childIds.length === 0);
  const L = leaves.length;
  if (L <= 1) return;

  const leafIdx = new Map<string, number>();
  leaves.forEach((it, i) => leafIdx.set(it.id, i));

  // Map every item (including non-empty groups!) to its movable leaf indices
  const itemLeaves = new Map<string, number[]>();
  for (const it of compItems) {
    const ownIdx = leafIdx.get(it.id);
    if (ownIdx !== undefined) {
      itemLeaves.set(it.id, [ownIdx]);
    } else {
      const list: number[] = [];
      for (const did of it.descendants) {
        const di = leafIdx.get(did);
        if (di !== undefined) list.push(di);
      }
      itemLeaves.set(it.id, list);
    }
  }

  // Compute incident degree per item: the springs at the item, and its cables alone. A pair of neighbours through a
  // port is a spring and no cable, so no rule for the room of cables counts it.
  const itemDeg = new Map<string, number>(), cableDeg = new Map<string, number>();
  for (const it of compItems) itemDeg.set(it.id, 0);
  for (const e of compEdges) for (const id of [e.fromItem, e.toItem]) {
    itemDeg.set(id, (itemDeg.get(id) ?? 0) + 1);
    if (!e.pull) cableDeg.set(id, (cableDeg.get(id) ?? 0) + 1);
  }
  const cableCount = compEdges.filter(e => !e.pull).length;

  // Dense multi-to-multi channel bonus
  const crossTopCount = compEdges.filter(
    e => !e.pull && g.topAncestor.get(e.fromItem) !== g.topAncestor.get(e.toItem),
  ).length;
  const denseChannelBonus =
    crossTopCount > 50 ? Math.min(440, Math.sqrt(crossTopCount) * 24) * cfg.edgeScale : 0;

  // Flow bias vector (if net.flow specified)
  const flowVec =
    g.net.flow === 'LR'
      ? { x: 1, y: 0 }
      : g.net.flow === 'RL'
        ? { x: -1, y: 0 }
        : g.net.flow === 'TB'
          ? { x: 0, y: 1 }
          : g.net.flow === 'BT'
            ? { x: 0, y: -1 }
            : null;

  const fx = new Float64Array(L);
  const fy = new Float64Array(L);

  const addForceToItem = (itemId: string, dfx: number, dfy: number): void => {
    const idxs = itemLeaves.get(itemId);
    if (!idxs || idxs.length === 0) return;
    const scale = 1 / idxs.length;
    for (let k = 0; k < idxs.length; k++) {
      const idx = idxs[k]!;
      fx[idx] = fx[idx]! + dfx * scale;
      fy[idx] = fy[idx]! + dfy * scale;
    }
  };

  // Pre-collect non-empty groups for idle-member cohesion
  const nonEmptyGroups = compItems.filter(it => it.kind === 'group' && it.childIds.length > 0);
  const hasPrimaryEdges = compEdges.some(e => e.primary);

  // For large leaf counts (> 160), cap pairwise repulsion checks to keep runtime strictly bounded
  const doFullRepulsion = L <= 160;

  for (let step = 0; step < steps; step++) {
    fx.fill(0);
    fy.fill(0);
    const alpha = 0.26 * (1 - step / (steps * 1.15));

    // 1. Ideal-length link springs (primary weighted higher; skips ancestor-descendant boundary links)
    for (const e of compEdges) {
      if (isAncestorOrSelf(g, e.fromItem, e.toItem) || isAncestorOrSelf(g, e.toItem, e.fromItem)) {
        continue;
      }
      const na = g.items.get(e.fromItem)!;
      const nb = g.items.get(e.toItem)!;
      const dx = nb.cx - na.cx;
      const dy = nb.cy - na.cy;
      const dist = Math.hypot(dx, dy) || 1e-3;

      const degA = itemDeg.get(e.fromItem) ?? 1;
      const degB = itemDeg.get(e.toItem) ?? 1;
      const sameParent = na.parent !== undefined && na.parent === nb.parent;
      const labelPad = Math.max(e.labelW, e.labelH);
      const boxSpan =
        0.5 * (Math.hypot(na.w + 2 * na.margin, na.h + 2 * na.margin) +
               Math.hypot(nb.w + 2 * nb.margin, nb.h + 2 * nb.margin));
      const cablesA = cableDeg.get(e.fromItem) ?? 0, cablesB = cableDeg.get(e.toItem) ?? 0;
      const denseBridge = Math.min(cablesA, cablesB) >= 4 && Math.max(cablesA, cablesB) >= 8;

      const ideal =
        (sameParent
          ? Math.max(92, boxSpan * 0.78 + SIBLING_BASE_GAP + labelPad)
          : denseBridge
            ? Math.max(200, 210 + denseChannelBonus + labelPad)
            : Math.max(120, boxSpan * 0.72 + SIBLING_BASE_GAP + 24 + labelPad)) * cfg.edgeScale;

      const diff = dist - ideal;
      const ux = dx / dist;
      const uy = dy / dist;
      const prio = e.primary ? 1.0 : 0.55;
      const kA = (0.72 * prio) / Math.sqrt(Math.max(1, degA));
      const kB = (0.72 * prio) / Math.sqrt(Math.max(1, degB));
      addForceToItem(e.fromItem, ux * diff * kA, uy * diff * kA);
      addForceToItem(e.toItem, -ux * diff * kB, -uy * diff * kB);

      // Gentle directional flow drift when net.flow is requested. A pair of neighbours has no direction.
      if (flowVec && !e.pull && (e.primary || !hasPrimaryEdges)) {
        const proj = dx * flowVec.x + dy * flowVec.y;
        const minFlowSep = Math.max(70, (flowVec.x !== 0 ? (na.w + nb.w) / 2 : (na.h + nb.h) / 2) + SIBLING_BASE_GAP);
        if (proj < minFlowSep) {
          const push = (minFlowSep - proj) * 0.14 * prio;
          addForceToItem(e.fromItem, -flowVec.x * push, -flowVec.y * push);
          addForceToItem(e.toItem, flowVec.x * push, flowVec.y * push);
        }
      }
    }

    // 2. Peer cohesion springs (keep peer pairs close and neatly aligned side-by-side)
    for (const [aId, bId] of compPeers) {
      if (isAncestorOrSelf(g, aId, bId) || isAncestorOrSelf(g, bId, aId)) continue;
      const na = g.items.get(aId)!;
      const nb = g.items.get(bId)!;
      const dx = nb.cx - na.cx;
      const dy = nb.cy - na.cy;
      const dist = Math.hypot(dx, dy) || 1e-3;
      const sameParent = na.parent === nb.parent;
      const target =
        ((na.w + nb.w + na.h + nb.h) * 0.25 + na.margin + nb.margin + SIBLING_BASE_GAP) *
        (sameParent ? 0.95 : 1.15);
      const diff = dist - target;
      const kPeer = sameParent ? 0.55 : 0.22;
      const ux = dx / dist;
      const uy = dy / dist;
      addForceToItem(aId, ux * diff * kPeer, uy * diff * kPeer);
      addForceToItem(bId, -ux * diff * kPeer, -uy * diff * kPeer);

      // Gently align same-parent peers along the cross-flow axis so peers sit side-by-side
      if (sameParent && flowVec) {
        const flowDiff = dx * flowVec.x + dy * flowVec.y;
        addForceToItem(aId, flowVec.x * flowDiff * 0.12, flowVec.y * flowDiff * 0.12);
        addForceToItem(bId, -flowVec.x * flowDiff * 0.12, -flowVec.y * flowDiff * 0.12);
      }
    }

    // 3. Short-range repulsion between nearby leaves
    if (doFullRepulsion) {
      for (let i = 0; i < L; i++) {
        const ni = leaves[i]!;
        for (let j = i + 1; j < L; j++) {
          const nj = leaves[j]!;
          const dx = ni.cx - nj.cx;
          const dy = ni.cy - nj.cy;
          const dist = Math.hypot(dx, dy) || 1e-3;
          const desired =
            0.5 * ((ni.w + nj.w + ni.h + nj.h) * 0.5) + ni.margin + nj.margin + SIBLING_BASE_GAP;
          if (dist < desired) {
            const push = (desired - dist) * 0.22;
            const ux = dx / dist;
            const uy = dy / dist;
            fx[i] = fx[i]! + ux * push;
            fy[i] = fy[i]! + uy * push;
            fx[j] = fx[j]! - ux * push;
            fy[j] = fy[j]! - uy * push;
          }
        }
      }
    }

    // 4. Group cohesion for unlinked/low-degree sparse group members
    for (const grp of nonEmptyGroups) {
      const idxs = itemLeaves.get(grp.id);
      if (!idxs || idxs.length < 2) continue;
      let cx = 0;
      let cy = 0;
      for (let k = 0; k < idxs.length; k++) {
        const lf = leaves[idxs[k]!]!;
        cx += lf.cx;
        cy += lf.cy;
      }
      cx /= idxs.length;
      cy /= idxs.length;

      for (let k = 0; k < idxs.length; k++) {
        const li = idxs[k]!;
        const lf = leaves[li]!;
        const deg = itemDeg.get(lf.id) ?? 0;
        const kCoh = deg === 0 ? 0.26 : cableCount < 40 && deg <= 2 ? 0.05 : 0;
        if (kCoh === 0) continue;
        fx[li] = fx[li]! + (cx - lf.cx) * kCoh;
        fy[li] = fy[li]! + (cy - lf.cy) * kCoh;
      }
    }

    // Apply clamped displacements (small maxStep prevents tunneling past sibling bands)
    const maxStep = 18;
    for (let i = 0; i < L; i++) {
      let dx = fx[i]! * alpha;
      let dy = fy[i]! * alpha;
      const mag = Math.hypot(dx, dy);
      if (mag > maxStep) {
        dx = (dx / mag) * maxStep;
        dy = (dy / mag) * maxStep;
      }
      const lf = leaves[i]!;
      lf.cx += dx;
      lf.cy += dy;
    }

    if ((step + 1) % 3 === 0 || step === steps - 1) {
      enforceHierarchicalNonOverlap(g, compRoots, overlapOpts, 1);
    }
  }
}

/**
 * Gently align degree-1 pendant leaves (e.g. hosts or leaf servers) directly across from their
 * single connected neighbor along the perpendicular axis without re-introducing overlaps.
 */
function polishPendantAlignment(
  g: FreeGraph,
  compItems: InternalItem[],
  compEdges: FreeGraph['edges'],
  compRoots: string[],
  overlapOpts: OverlapOptions,
): void {
  const incident = new Map<string, string[]>();
  for (const e of compEdges) {
    if (isAncestorOrSelf(g, e.fromItem, e.toItem) || isAncestorOrSelf(g, e.toItem, e.fromItem)) {
      continue;
    }
    let aList = incident.get(e.fromItem);
    if (!aList) {
      aList = [];
      incident.set(e.fromItem, aList);
    }
    aList.push(e.toItem);

    let bList = incident.get(e.toItem);
    if (!bList) {
      bList = [];
      incident.set(e.toItem, bList);
    }
    bList.push(e.fromItem);
  }

  for (let pass = 0; pass < 3; pass++) {
    let moved = false;
    for (const it of compItems) {
      if (it.kind === 'group' && it.childIds.length > 0) continue;
      const nbs = incident.get(it.id);
      if (!nbs || nbs.length !== 1) continue;
      const nb = g.items.get(nbs[0]!)!;
      const dx = nb.cx - it.cx;
      const dy = nb.cy - it.cy;
      if (Math.abs(dy) > Math.abs(dx) * 1.15 && Math.abs(dx) > 0.5) {
        shiftSubtree(g, it.id, dx * 0.85, 0);
        moved = true;
      } else if (Math.abs(dx) > Math.abs(dy) * 1.15 && Math.abs(dy) > 0.5) {
        shiftSubtree(g, it.id, 0, dy * 0.85);
        moved = true;
      }
    }
    if (!moved) break;
    enforceHierarchicalNonOverlap(g, compRoots, overlapOpts, 1);
  }
}

/**
 * Continuous / free positioning engine.
 * Returns a top-left Rect for every item (nodes with exact w,h; groups with >= minimum w,h
 * enclosing all children with margins and title clearance) without drawing.
 */
export function placeFree(net: Network, variant: number): Placement {
  if (net.items.length === 0) return {};

  const g = buildFreeGraph(net);
  const cfg = getVariantConfig(net, variant);
  const siblingLinkStats = computeSiblingLinkStats(g);

  estimateInitialSizes(g);

  const components = findRootComponents(g);
  for (const compRoots of components) {
    layoutComponent(g, compRoots, siblingLinkStats, cfg);
  }

  // Pack disconnected components cleanly respecting targetAspect and COMPONENT_GAP
  packComponents(g, components, cfg.targetAspect);

  // Final safety bounding-box sync across full hierarchy
  computeGroupBoxes(g);

  // Normalize coordinates so outermost padded footprint starts cleanly at (0, 0)
  let minX = Infinity;
  let minY = Infinity;
  for (const it of g.itemList) {
    const left = it.cx - it.w / 2 - it.margin;
    const top = it.cy - it.h / 2 - it.margin;
    if (left < minX) minX = left;
    if (top < minY) minY = top;
  }
  const shiftX = Number.isFinite(minX) ? -minX : 0;
  const shiftY = Number.isFinite(minY) ? -minY : 0;

  const placement: Placement = {};
  for (const it of g.itemList) {
    const w = it.kind === 'node' ? it.item.w : it.w;
    const h = it.kind === 'node' ? it.item.h : it.h;
    placement[it.id] = {
      x: it.cx - w / 2 + shiftX,
      y: it.cy - h / 2 + shiftY,
      w,
      h,
    };
  }
  return placement;
}
