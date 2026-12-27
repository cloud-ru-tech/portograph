import { FACES, isValidRect, structureFault } from './drawing-structure.js';
import type { Body, Drawing, Face, Point, Rect, Terminal } from './types.js';

const FACE_INDEX: Record<Face, number> = { N: 0, E: 1, S: 2, W: 3 };

const SPREAD_EPS = 1e-9;
const TIE_EPS = 1e-4;
const ZERO_EPS = 1e-12;

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/** Refuses a previous drawing whose structure is damaged (`drawing-structure.ts`). */
export function assertPreviousGeometry(value: unknown): asserts value is Drawing {
  const fault = structureFault(value);
  if (fault) throw new Error('Invalid previous geometry: ' + fault);
}

interface IndexedDrawing {
  uniqueItems: Map<string, Body>;
  duplicateItemIds: Set<string>;
  childrenByParent: Map<string | undefined, Map<string, number>>;
  ancestorKey: Map<string, string | null>;
  uniqueNamedPins: Map<string, Terminal>;
  uniquePinById: Map<string, Terminal>;
  repeatedPortKeys: Set<string>;
  namedPortsByOwner: Map<string, Map<string, number>>;
  incidentLinksByOwner: Map<string, Map<string, number>>;
}

function addCount(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function equalMultiset(a: Map<string, number> | undefined, b: Map<string, number> | undefined): boolean {
  const sizeA = a?.size ?? 0;
  const sizeB = b?.size ?? 0;
  if (sizeA !== sizeB) return false;
  if (!a || !b) return true;
  for (const [key, count] of a) {
    if (b.get(key) !== count) return false;
  }
  return true;
}

function isAuthoredItem(item: Body): boolean {
  return (item.kind === 'node' || item.kind === 'group') &&
    isNonEmptyString(item.id) && !item.id.includes(':');
}

function meshSignature(item: Body): string {
  if (!item.mesh || !item.mesh.length) return `mesh:${item.id}`;
  const edges = item.mesh
    .map(([, from, to]) => (from <= to ? `${from}~${to}` : `${to}~${from}`))
    .sort();
  return `mesh:${item.class ?? ''}:${edges.join(',')}`;
}

function itemMemberSignature(item: Body, duplicateIds: Set<string>): string {
  if (item.kind === 'mesh') return meshSignature(item);
  if (duplicateIds.has(item.id)) return `dup:${item.kind}:${item.id}`;
  return `${item.kind}:${item.id}`;
}

/**
 * Extracts the base port name for a named pin on its owner, flagging any
 * ordinal-suffixed pin (`#2`, `#3`, ...) as repeated/ambiguous.
 */
function parseNamedPin(pin: Terminal): { baseKey: string; hasOrdinal: boolean } | undefined {
  if (pin.kind !== 'named' || !isNonEmptyString(pin.id) || !isNonEmptyString(pin.owner)) return undefined;
  if (pin.id.includes(':') || pin.owner.includes(':')) return undefined;
  const prefix = `${pin.owner}.`;
  const local = pin.id.startsWith(prefix) ? pin.id.slice(prefix.length) : pin.id;
  if (!local.length) return undefined;
  const hash = local.indexOf('#');
  const baseName = hash === -1 ? local : local.slice(0, hash);
  if (!baseName.length) return undefined;
  return { baseKey: `${pin.owner}\0${baseName}`, hasOrdinal: hash !== -1 };
}

function indexDrawing(drawing: Drawing): IndexedDrawing {
  const itemCounts = new Map<string, number>();
  for (const item of drawing.items) {
    if (isNonEmptyString(item.id)) addCount(itemCounts, item.id);
  }
  const uniqueItems = new Map<string, Body>();
  const duplicateItemIds = new Set<string>();
  const anyItemById = new Map<string, Body>();
  for (const item of drawing.items) {
    if (!isNonEmptyString(item.id)) continue;
    const count = itemCounts.get(item.id) ?? 0;
    if (count > 1) {
      duplicateItemIds.add(item.id);
    } else {
      uniqueItems.set(item.id, item);
      anyItemById.set(item.id, item);
    }
  }

  const childrenByParent = new Map<string | undefined, Map<string, number>>();
  for (const item of drawing.items) {
    const parent = item.parent;
    let bucket = childrenByParent.get(parent);
    if (!bucket) {
      bucket = new Map<string, number>();
      childrenByParent.set(parent, bucket);
    }
    addCount(bucket, itemMemberSignature(item, duplicateItemIds));
  }

  // Memoized ancestor chain key per unique item; null denotes cyclic/broken ancestry.
  const ancestorKey = new Map<string, string | null>();
  for (const id of uniqueItems.keys()) {
    if (ancestorKey.has(id)) continue;
    const path: string[] = [];
    const seen = new Set<string>();
    let cur: string | undefined = id;
    let base: string | null = '';
    while (cur !== undefined) {
      const existing = ancestorKey.get(cur);
      if (existing !== undefined) {
        base = existing;
        break;
      }
      if (seen.has(cur)) {
        base = null;
        break;
      }
      seen.add(cur);
      const item = uniqueItems.get(cur);
      if (!item) {
        base = null;
        break;
      }
      path.push(cur);
      const parent = item.parent;
      if (parent === undefined) {
        base = '';
        break;
      }
      if (duplicateItemIds.has(parent) || !uniqueItems.has(parent)) {
        base = null;
        break;
      }
      cur = parent;
    }
    let acc = base;
    for (let i = path.length - 1; i >= 0; i--) {
      const nodeId = path[i]!;
      const parent = uniqueItems.get(nodeId)?.parent;
      if (acc === null) {
        ancestorKey.set(nodeId, null);
      } else {
        const key = parent === undefined ? '' : (acc ? `${acc}\0${parent}` : parent);
        ancestorKey.set(nodeId, key);
        acc = key;
      }
    }
  }

  const pinIdCounts = new Map<string, number>();
  const baseKeyCounts = new Map<string, number>();
  const repeatedPortKeys = new Set<string>();
  for (const pin of drawing.pins) {
    if (isNonEmptyString(pin.id)) addCount(pinIdCounts, pin.id);
    const parsed = parseNamedPin(pin);
    if (parsed) {
      addCount(baseKeyCounts, parsed.baseKey);
      if (parsed.hasOrdinal) repeatedPortKeys.add(parsed.baseKey);
    }
  }
  for (const [baseKey, count] of baseKeyCounts) {
    if (count > 1) repeatedPortKeys.add(baseKey);
  }

  const uniqueNamedPins = new Map<string, Terminal>();
  const uniquePinById = new Map<string, Terminal>();
  const namedPortsByOwner = new Map<string, Map<string, number>>();
  for (const pin of drawing.pins) {
    if (!isNonEmptyString(pin.id)) continue;
    const isUniqueId = pinIdCounts.get(pin.id) === 1;
    if (isUniqueId) uniquePinById.set(pin.id, pin);
    if (pin.kind === 'named' && isNonEmptyString(pin.owner)) {
      let ports = namedPortsByOwner.get(pin.owner);
      if (!ports) {
        ports = new Map<string, number>();
        namedPortsByOwner.set(pin.owner, ports);
      }
      addCount(ports, pin.id);
      const parsed = parseNamedPin(pin);
      if (isUniqueId && parsed && !repeatedPortKeys.has(parsed.baseKey)) {
        uniqueNamedPins.set(pin.id, pin);
      }
    }
  }

  // The kind is part of the owner: after an edit a group can have the name that a node had, and a link to it is
  // another link.
  const ownerSig = (ownerId: string): string => {
    const item = anyItemById.get(ownerId);
    if (item && item.kind === 'mesh') return meshSignature(item);
    return `${item?.kind ?? 'id'}:${ownerId}`;
  };

  const pinSig = (pin: Terminal): string => {
    const parsed = parseNamedPin(pin);
    if (parsed && !repeatedPortKeys.has(parsed.baseKey) && pinIdCounts.get(pin.id) === 1) {
      return `named:${ownerSig(pin.owner)}:${pin.id}`;
    }
    return `${pin.kind}:${ownerSig(pin.owner)}`;
  };

  const incidentLinksByOwner = new Map<string, Map<string, number>>();
  const recordLink = (owner: string, sig: string) => {
    let bucket = incidentLinksByOwner.get(owner);
    if (!bucket) {
      bucket = new Map<string, number>();
      incidentLinksByOwner.set(owner, bucket);
    }
    addCount(bucket, sig);
  };
  for (const link of drawing.links) {
    const fromPin = uniquePinById.get(link.from);
    const toPin = uniquePinById.get(link.to);
    if (!fromPin || !toPin) continue;
    const edgeSig = `${pinSig(fromPin)}->${pinSig(toPin)}`;
    recordLink(fromPin.owner, edgeSig);
    if (toPin.owner !== fromPin.owner) recordLink(toPin.owner, edgeSig);
  }

  return {
    uniqueItems,
    duplicateItemIds,
    childrenByParent,
    ancestorKey,
    uniqueNamedPins,
    uniquePinById,
    repeatedPortKeys,
    namedPortsByOwner,
    incidentLinksByOwner,
  };
}

function rectCenter(r: Rect): Point {
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}

/**
 * Tie-aware normalized Kendall discordance in O(n log n) via a Fenwick tree.
 * Pairs tied in `previous` (within `eps`) are skipped; pairs strictly ordered
 * in `previous` that collapse to a tie in `current` incur 0.5 penalty, and
 * strictly reversed pairs incur 1.0 penalty.
 */
function axisDiscordance(prev: number[], curr: number[], eps: number): { cost: number; pairs: number } {
  const n = prev.length;
  if (n < 2) return { cost: 0, pairs: 0 };

  // Assign compressed 1-based tie buckets for current values.
  const currOrder = Array.from({ length: n }, (_, i) => i).sort((a, b) => curr[a]! - curr[b]!);
  const currRank = new Int32Array(n);
  let maxRank = 0;
  let bucketAnchor = 0;
  for (let i = 0; i < n; i++) {
    const idx = currOrder[i]!;
    const v = curr[idx]!;
    if (i === 0 || v - bucketAnchor > eps) {
      maxRank++;
      bucketAnchor = v;
    }
    currRank[idx] = maxRank;
  }

  const prevOrder = Array.from({ length: n }, (_, i) => i).sort((a, b) => prev[a]! - prev[b]!);
  const bit = new Int32Array(maxRank + 1);
  const add = (pos: number) => {
    for (let i = pos; i <= maxRank; i += i & -i) bit[i] = bit[i]! + 1;
  };
  const sum = (pos: number): number => {
    let acc = 0;
    for (let i = pos; i > 0; i -= i & -i) acc += bit[i]!;
    return acc;
  };

  let penalty = 0;
  let pairs = 0;
  let seen = 0;
  let start = 0;
  while (start < n) {
    const anchor = prev[prevOrder[start]!]!;
    let end = start + 1;
    while (end < n && prev[prevOrder[end]!]! - anchor <= eps) end++;
    if (seen > 0) {
      for (let i = start; i < end; i++) {
        const r = currRank[prevOrder[i]!]!;
        const less = sum(r - 1);
        const leq = sum(r);
        const equal = leq - less;
        const greater = seen - leq;
        penalty += greater + 0.5 * equal;
        pairs += seen;
      }
    }
    for (let i = start; i < end; i++) {
      add(currRank[prevOrder[i]!]!);
    }
    seen += end - start;
    start = end;
  }

  return { cost: pairs > 0 ? penalty / pairs : 0, pairs };
}

/**
 * Scale- and translation-invariant arrangement cost in [0, 1] for k >= 2 matched boxes.
 * Combines RMS normalized displacement (O(k)) with spread-weighted tie-aware
 * axis order discordance (O(k log k)).
 */
function arrangementCost(pairs: { prev: Rect; curr: Rect }[]): number | undefined {
  const k = pairs.length;
  if (k < 2) return undefined;

  let pxMean = 0, pyMean = 0, qxMean = 0, qyMean = 0;
  const pCenters: Point[] = new Array(k);
  const qCenters: Point[] = new Array(k);
  for (let i = 0; i < k; i++) {
    const pair = pairs[i]!;
    const p = rectCenter(pair.prev);
    const q = rectCenter(pair.curr);
    pCenters[i] = p;
    qCenters[i] = q;
    pxMean += p.x; pyMean += p.y;
    qxMean += q.x; qyMean += q.y;
  }
  pxMean /= k; pyMean /= k;
  qxMean /= k; qyMean /= k;

  let pSumSq = 0, qSumSq = 0;
  const ux = new Array<number>(k);
  const uy = new Array<number>(k);
  const vx = new Array<number>(k);
  const vy = new Array<number>(k);
  for (let i = 0; i < k; i++) {
    const p = pCenters[i]!;
    const q = qCenters[i]!;
    const dxp = p.x - pxMean, dyp = p.y - pyMean;
    const dxq = q.x - qxMean, dyq = q.y - qyMean;
    ux[i] = dxp; uy[i] = dyp;
    vx[i] = dxq; vy[i] = dyq;
    pSumSq += dxp * dxp + dyp * dyp;
    qSumSq += dxq * dxq + dyq * dyq;
  }

  const sp = Math.sqrt(pSumSq / k);
  const sq = Math.sqrt(qSumSq / k);
  if (sp <= SPREAD_EPS && sq <= SPREAD_EPS) return 0;
  if (sp <= SPREAD_EPS || sq <= SPREAD_EPS) return 1;

  let diffSq = 0;
  let varXp = 0;
  let varYp = 0;
  for (let i = 0; i < k; i++) {
    const nux = ux[i]! / sp, nuy = uy[i]! / sp;
    const nvx = vx[i]! / sq, nvy = vy[i]! / sq;
    ux[i] = nux; uy[i] = nuy;
    vx[i] = nvx; vy[i] = nvy;
    varXp += nux * nux;
    varYp += nuy * nuy;
    const ex = nvx - nux, ey = nvy - nuy;
    diffSq += ex * ex + ey * ey;
  }
  varXp /= k;
  varYp /= k;

  // Since RMS(|u|) == RMS(|v|) == 1, RMS(|v - u|) is mathematically bounded in [0, 2].
  const movement = Math.min(1, Math.sqrt(diffSq / k) / 2);

  let orderWeighted = 0;
  let orderWeight = 0;
  if (varXp > 1e-6) {
    const dx = axisDiscordance(ux, vx, TIE_EPS);
    if (dx.pairs > 0) {
      orderWeighted += varXp * dx.cost;
      orderWeight += varXp;
    }
  }
  if (varYp > 1e-6) {
    const dy = axisDiscordance(uy, vy, TIE_EPS);
    if (dy.pairs > 0) {
      orderWeighted += varYp * dy.cost;
      orderWeight += varYp;
    }
  }

  if (orderWeight <= 0) return movement;
  return 0.65 * movement + 0.35 * (orderWeighted / orderWeight);
}

function faceDistance(a: Face, b: Face): number {
  const diff = Math.abs(FACE_INDEX[a] - FACE_INDEX[b]);
  return Math.min(diff, 4 - diff) / 2; // 0 same, 0.5 adjacent, 1.0 opposite
}

function normalizedFaceCoord(pin: Terminal, owner: Rect): number {
  const c = rectCenter(pin);
  return (pin.side === 'N' || pin.side === 'S')
    ? (c.x - owner.x) / owner.w
    : (c.y - owner.y) / owner.h;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value) || value <= ZERO_EPS) return 0;
  return value >= 1 ? 1 : value;
}

function survivingItems(prev: IndexedDrawing, curr: IndexedDrawing) {
  // Step 1: Identify surviving unambiguous authored items with unchanged kind and ownership.
  const surviving = new Map<string, { prev: Body; curr: Body }>();
  for (const [id, pItem] of prev.uniqueItems) {
    if (!isAuthoredItem(pItem)) continue;
    const cItem = curr.uniqueItems.get(id);
    if (!cItem || !isAuthoredItem(cItem) || pItem.kind !== cItem.kind) continue;
    if (!isValidRect(pItem) || !isValidRect(cItem)) continue;
    const pAnc = prev.ancestorKey.get(id);
    const cAnc = curr.ancestorKey.get(id);
    if (pAnc === undefined || pAnc === null || cAnc === undefined || cAnc === null || pAnc !== cAnc) continue;
    surviving.set(id, { prev: pItem, curr: cItem });
  }
  return surviving;
}

/** Absolute places for a passage slide. Match owners as for the stability cost,
 * but keep even a lone body and every pin, including dots and frame ports.
 * A slide preserves array order and may move only places already changed or new. */
export function heldPlaces(previous: Drawing, current: Drawing) {
  const prev = indexDrawing(previous), curr = indexDrawing(current);
  const surviving = survivingItems(prev, curr);
  const sameCenter = (a: Rect, b: Rect) => {
    const p = rectCenter(a), q = rectCenter(b);
    return Math.abs(p.x - q.x) <= TIE_EPS && Math.abs(p.y - q.y) <= TIE_EPS;
  };
  const bodies = current.items.map(b => {
    const pair = surviving.get(b.id);
    return pair && sameCenter(pair.prev, b);
  });
  const pins = current.pins.map(p => {
    const old = prev.uniquePinById.get(p.id);
    return old && old.kind === p.kind && old.owner === p.owner && surviving.has(p.owner) &&
      old.side === p.side && sameCenter(old, p);
  });
  return (copy: Drawing) =>
    copy.items.every((b, i) => !bodies[i] || sameCenter(current.items[i]!, b)) &&
    copy.pins.every((p, i) => !pins[i] || (p.side === current.pins[i]!.side && sameCenter(current.pins[i]!, p)));
}

/**
 * Compares a candidate drawing against a previous drawing across a topology edit.
 * Returns a normalized stability cost in [0, 1] (lower is better), or `undefined`
 * when no comparable unaffected arrangements or unambiguous surviving ports exist.
 */
export function stabilityCost(previous: Drawing, current: Drawing): number | undefined {
  const prev = indexDrawing(previous);
  const curr = indexDrawing(current);

  const surviving = survivingItems(prev, curr);

  // Step 2: Detect directly affected items and propagate upward through enclosing groups.
  const affected = new Set<string>();
  const markAffectedWithAncestors = (id: string) => {
    let cur: string | undefined = id;
    while (cur !== undefined && !affected.has(cur)) {
      affected.add(cur);
      cur = surviving.get(cur)?.prev.parent;
    }
  };

  for (const [id, pair] of surviving) {
    if (pair.prev.kind === 'group') {
      if (!equalMultiset(prev.childrenByParent.get(id), curr.childrenByParent.get(id))) {
        markAffectedWithAncestors(id);
        continue;
      }
    }
    if (!equalMultiset(prev.namedPortsByOwner.get(id), curr.namedPortsByOwner.get(id)) ||
        !equalMultiset(prev.incidentLinksByOwner.get(id), curr.incidentLinksByOwner.get(id))) {
      markAffectedWithAncestors(id);
    }
  }

  // Step 3: Measure normalized movement and recognizable arrangement of unaffected items.
  // Root scope covers flat topologies and unaffected top-level groups/nodes;
  // compare unaffected siblings even when a third child changed their parent.
  const topLevelPairs: { prev: Rect; curr: Rect }[] = [];
  const childrenByGroup = new Map<string, { prev: Rect; curr: Rect }[]>();
  for (const [id, pair] of surviving) {
    if (affected.has(id)) continue;
    const parent = pair.prev.parent;
    if (parent === undefined) {
      topLevelPairs.push(pair);
    } else {
      let bucket = childrenByGroup.get(parent);
      if (!bucket) {
        bucket = [];
        childrenByGroup.set(parent, bucket);
      }
      bucket.push(pair);
    }
  }

  const topCost = arrangementCost(topLevelPairs);
  let groupCostSum = 0;
  let groupWeightSum = 0;
  for (const children of childrenByGroup.values()) {
    const cost = arrangementCost(children);
    if (cost !== undefined) {
      groupCostSum += cost * children.length;
      groupWeightSum += children.length;
    }
  }
  const internalGroupCost = groupWeightSum > 0 ? groupCostSum / groupWeightSum : undefined;

  let groupStability: number | undefined;
  if (topCost !== undefined && internalGroupCost !== undefined) {
    groupStability = 0.5 * topCost + 0.5 * internalGroupCost;
  } else {
    groupStability = topCost ?? internalGroupCost;
  }

  // Step 4: Measure side changes and relative order of unambiguous surviving named ports.
  interface MatchedPort {
    prev: Terminal;
    curr: Terminal;
    prevOwner: Body;
    currOwner: Body;
  }
  const portsByOwner = new Map<string, MatchedPort[]>();
  let sidePenaltySum = 0;
  let survivingPortCount = 0;

  for (const [pinId, pPin] of prev.uniqueNamedPins) {
    const cPin = curr.uniqueNamedPins.get(pinId);
    if (!cPin) continue;
    if (pPin.owner !== cPin.owner) continue;
    if (!isValidRect(pPin) || !isValidRect(cPin)) continue;
    if (!FACES.has(pPin.side) || !FACES.has(cPin.side)) continue;

    // Skip if base port name is repeated in either drawing.
    const parsed = parseNamedPin(pPin);
    if (!parsed || prev.repeatedPortKeys.has(parsed.baseKey) || curr.repeatedPortKeys.has(parsed.baseKey)) {
      continue;
    }

    // Owner must be an unambiguous surviving node or group with unchanged kind and ownership. A port on a frame
    // counts as a port of a node does (ADR-0033).
    const ownerPair = surviving.get(pPin.owner);
    if (!ownerPair) continue;

    survivingPortCount++;
    sidePenaltySum += faceDistance(pPin.side, cPin.side);
    let bucket = portsByOwner.get(pPin.owner);
    if (!bucket) {
      bucket = [];
      portsByOwner.set(pPin.owner, bucket);
    }
    bucket.push({ prev: pPin, curr: cPin, prevOwner: ownerPair.prev, currOwner: ownerPair.curr });
  }

  let portStability: number | undefined;
  if (survivingPortCount > 0) {
    const sideCost = sidePenaltySum / survivingPortCount;
    let orderWeightedSum = 0;
    let orderWeightSum = 0;

    for (const ports of portsByOwner.values()) {
      if (ports.length < 2) continue;
      const byTransition = new Map<string, MatchedPort[]>();
      for (const entry of ports) {
        const key = `${entry.prev.side}:${entry.curr.side}`;
        let group = byTransition.get(key);
        if (!group) {
          group = [];
          byTransition.set(key, group);
        }
        group.push(entry);
      }
      for (const group of byTransition.values()) {
        if (group.length < 2) continue;
        const pCoords = group.map(e => normalizedFaceCoord(e.prev, e.prevOwner));
        const qCoords = group.map(e => normalizedFaceCoord(e.curr, e.currOwner));
        const { cost, pairs } = axisDiscordance(pCoords, qCoords, TIE_EPS);
        if (pairs > 0) {
          orderWeightedSum += cost * group.length;
          orderWeightSum += group.length;
        }
      }
    }

    portStability = orderWeightSum > 0
      ? 0.55 * sideCost + 0.45 * (orderWeightedSum / orderWeightSum)
      : sideCost;
  }

  if (groupStability === undefined && portStability === undefined) return undefined;
  if (groupStability !== undefined && portStability !== undefined) {
    return clamp01(0.6 * groupStability + 0.4 * portStability);
  }
  return clamp01((groupStability ?? portStability)!);
}
