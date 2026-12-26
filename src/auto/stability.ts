import { onFrame } from '../attachment.js';
import { knownLabelStyle } from './port-label.js';
import { knownOuterEnds, takesOuterEnd } from './terminal.js';
import type { Body, Caption, Drawing, Face, Point, Rect, Terminal } from './types.js';

const FACES = new Set<Face>(['N', 'E', 'S', 'W']);
const FACE_INDEX: Record<Face, number> = { N: 0, E: 1, S: 2, W: 3 };
const ITEM_KINDS = new Set<Body['kind']>(['node', 'group', 'mesh']);
const PIN_KINDS = new Set<Terminal['kind']>(['named', 'anonymous', 'frame']);

const SPREAD_EPS = 1e-9;
const TIE_EPS = 1e-4;
const ZERO_EPS = 1e-12;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isValidRect(value: unknown): value is Rect {
  if (!isRecord(value)) return false;
  const { x, y, w, h } = value;
  return isFiniteNumber(x) && isFiniteNumber(y) && isFiniteNumber(w) && isFiniteNumber(h) &&
    w > 0 && h > 0 && Number.isFinite(x + w) && Number.isFinite(y + h);
}

function isValidPoint(value: unknown): value is Point {
  return isRecord(value) && isFiniteNumber(value.x) && isFiniteNumber(value.y);
}

function isValidCaption(value: unknown): value is Caption {
  if (!isRecord(value)) return false;
  const { text, w, h, font, weight, lineHeight } = value;
  return typeof text === 'string' &&
    isFiniteNumber(w) && w > 0 &&
    isFiniteNumber(h) && h > 0 &&
    isFiniteNumber(font) && font > 0 &&
    (weight === 400 || weight === 700) &&
    isFiniteNumber(lineHeight) && lineHeight > 0;
}

function assertOptionalString(value: unknown, label: string): void {
  if (value !== undefined && typeof value !== 'string') {
    throw new Error(`Invalid previous geometry: ${label} must be a string`);
  }
}

function assertValidRect(value: unknown, label: string): asserts value is Rect {
  if (!isValidRect(value)) {
    throw new Error(`Invalid previous geometry: ${label} must have finite coordinates and positive dimensions`);
  }
}

function assertValidCaption(value: unknown, label: string): asserts value is Caption {
  if (!isValidCaption(value)) {
    throw new Error(`Invalid previous geometry: ${label} must be a valid caption`);
  }
}

/**
 * Validates that an untrusted value has the structural shape, finite positive
 * dimensions, unique identifiers, acyclic group nesting, and valid references
 * of a Portograf Drawing.
 */
export function assertPreviousGeometry(value: unknown): asserts value is Drawing {
  if (!isRecord(value)) {
    throw new Error('Invalid previous geometry: expected a drawing object');
  }
  assertValidRect(value.canvas, 'canvas');
  if (value.title !== undefined) assertValidCaption(value.title, 'title');
  if (value.titleBox !== undefined) assertValidRect(value.titleBox, 'titleBox');

  if (!Array.isArray(value.items)) {
    throw new Error('Invalid previous geometry: items must be an array');
  }
  if (!Array.isArray(value.pins)) {
    throw new Error('Invalid previous geometry: pins must be an array');
  }
  if (!Array.isArray(value.links)) {
    throw new Error('Invalid previous geometry: links must be an array');
  }

  const itemsById = new Map<string, Body>();
  for (let i = 0; i < value.items.length; i++) {
    const raw: unknown = value.items[i];
    const at = `items[${i}]`;
    if (!isRecord(raw)) throw new Error(`Invalid previous geometry: ${at} must be an object`);
    if (!isNonEmptyString(raw.id)) throw new Error(`Invalid previous geometry: ${at}.id must be a non-empty string`);
    if (itemsById.has(raw.id)) throw new Error(`Invalid previous geometry: duplicate item id ${raw.id}`);
    if (typeof raw.kind !== 'string' || !ITEM_KINDS.has(raw.kind as Body['kind'])) {
      throw new Error(`Invalid previous geometry: ${at}.kind must be node, group or mesh`);
    }
    if (raw.parent !== undefined && !isNonEmptyString(raw.parent)) {
      throw new Error(`Invalid previous geometry: ${at}.parent must be a non-empty string`);
    }
    assertValidRect(raw, at);
    assertValidCaption(raw.title, `${at}.title`);
    assertValidRect(raw.titleBox, `${at}.titleBox`);
    if (!isFiniteNumber(raw.margin) || raw.margin < 0) {
      throw new Error(`Invalid previous geometry: ${at}.margin must be a finite non-negative number`);
    }
    assertOptionalString(raw.role, `${at}.role`);
    assertOptionalString(raw.class, `${at}.class`);
    assertOptionalString(raw.icon, `${at}.icon`);
    assertOptionalString(raw.cardIcon, `${at}.cardIcon`);
    // Absent keeps the title clear of links; true lets a chord pass behind a group title.
    if (raw.titleHalo !== undefined && (raw.titleHalo !== true || raw.kind !== 'group')) {
      throw new Error(`Invalid previous geometry: ${at}.titleHalo must be true on a group or absent`);
    }
    if (raw.mesh !== undefined) {
      if (!Array.isArray(raw.mesh)) {
        throw new Error(`Invalid previous geometry: ${at}.mesh must be an array`);
      }
      for (let j = 0; j < raw.mesh.length; j++) {
        const member: unknown = raw.mesh[j];
        if (!Array.isArray(member) || member.length !== 3 ||
            typeof member[0] !== 'string' || typeof member[1] !== 'string' || typeof member[2] !== 'string') {
          throw new Error(`Invalid previous geometry: ${at}.mesh[${j}] must be a 3-string tuple`);
        }
      }
    }
    itemsById.set(raw.id, raw as unknown as Body);
  }

  // Validate item parent references and ensure parent hierarchy is acyclic.
  const state = new Map<string, 1 | 2>();
  for (const [id, item] of itemsById) {
    if (item.parent !== undefined) {
      const parent = itemsById.get(item.parent);
      if (!parent) throw new Error(`Invalid previous geometry: item ${id} references unknown parent ${item.parent}`);
      if (parent.kind !== 'group') throw new Error(`Invalid previous geometry: parent ${item.parent} of ${id} must be a group`);
    }
    if (state.get(id) === 2) continue;
    const trail: string[] = [];
    let cur: string | undefined = id;
    while (cur !== undefined) {
      const s = state.get(cur);
      if (s === 2) break;
      if (s === 1) throw new Error(`Invalid previous geometry: cyclic group nesting involving ${cur}`);
      state.set(cur, 1);
      trail.push(cur);
      cur = itemsById.get(cur)?.parent;
    }
    for (const node of trail) state.set(node, 2);
  }

  const pinsById = new Map<string, Terminal>();
  for (let i = 0; i < value.pins.length; i++) {
    const raw: unknown = value.pins[i];
    const at = `pins[${i}]`;
    if (!isRecord(raw)) throw new Error(`Invalid previous geometry: ${at} must be an object`);
    if (!isNonEmptyString(raw.id)) throw new Error(`Invalid previous geometry: ${at}.id must be a non-empty string`);
    if (pinsById.has(raw.id)) throw new Error(`Invalid previous geometry: duplicate pin id ${raw.id}`);
    if (!isNonEmptyString(raw.owner)) throw new Error(`Invalid previous geometry: ${at}.owner must be a non-empty string`);
    const owner = itemsById.get(raw.owner);
    if (!owner) throw new Error(`Invalid previous geometry: pin ${raw.id} references unknown owner ${raw.owner}`);
    if (typeof raw.kind !== 'string' || !PIN_KINDS.has(raw.kind as Terminal['kind'])) {
      throw new Error(`Invalid previous geometry: ${at}.kind must be named, anonymous or frame`);
    }
    if (raw.kind === 'frame' && !onFrame(owner)) {
      throw new Error(`Invalid previous geometry: frame pin ${raw.id} must belong to a group`);
    }
    if (typeof raw.active !== 'boolean') {
      throw new Error(`Invalid previous geometry: ${at}.active must be a boolean`);
    }
    if (typeof raw.side !== 'string' || !FACES.has(raw.side as Face)) {
      throw new Error(`Invalid previous geometry: ${at}.side must be N, E, S or W`);
    }
    assertValidRect(raw, at);
    assertOptionalString(raw.class, `${at}.class`);
    if (raw.textRotation !== undefined && raw.textRotation !== -90) {
      throw new Error(`Invalid previous geometry: ${at}.textRotation must be -90`);
    }
    if (raw.fan !== undefined && (!isFiniteNumber(raw.fan) || raw.fan < 0)) {
      throw new Error(`Invalid previous geometry: ${at}.fan must be a finite non-negative number`);
    }
    if (raw.label !== undefined) assertValidCaption(raw.label, `${at}.label`);
    if (raw.turn !== undefined && raw.turn !== 'always') throw new Error(`Invalid previous geometry: ${at}.turn must be always or absent`);
    if (!knownLabelStyle(raw.labelStyle)) throw new Error(`Invalid previous geometry: ${at}.labelStyle must be compact or absent`);
    pinsById.set(raw.id, raw as unknown as Terminal);
  }

  const linkIds = new Set<string>();
  for (let i = 0; i < value.links.length; i++) {
    const raw: unknown = value.links[i];
    const at = `links[${i}]`;
    if (!isRecord(raw)) throw new Error(`Invalid previous geometry: ${at} must be an object`);
    if (!isNonEmptyString(raw.id)) throw new Error(`Invalid previous geometry: ${at}.id must be a non-empty string`);
    if (linkIds.has(raw.id)) throw new Error(`Invalid previous geometry: duplicate link id ${raw.id}`);
    if (!isNonEmptyString(raw.from) || !pinsById.has(raw.from)) {
      throw new Error(`Invalid previous geometry: link ${raw.id} references unknown from pin`);
    }
    if (!isNonEmptyString(raw.to) || !pinsById.has(raw.to)) {
      throw new Error(`Invalid previous geometry: link ${raw.id} references unknown to pin`);
    }
    if (typeof raw.primary !== 'boolean') {
      throw new Error(`Invalid previous geometry: ${at}.primary must be a boolean`);
    }
    if (!Array.isArray(raw.points) || raw.points.length < 2 || !raw.points.every(isValidPoint)) {
      throw new Error(`Invalid previous geometry: ${at}.points must contain at least 2 finite points`);
    }
    if (raw.label !== undefined) assertValidCaption(raw.label, `${at}.label`);
    if (raw.labelBox !== undefined) assertValidRect(raw.labelBox, `${at}.labelBox`);
    assertOptionalString(raw.class, `${at}.class`);
    assertOptionalString(raw.dash, `${at}.dash`);
    if (raw.trace !== undefined && (!isFiniteNumber(raw.trace) || !Number.isInteger(raw.trace) || raw.trace < 0)) {
      throw new Error(`Invalid previous geometry: ${at}.trace must be a non-negative integer`);
    }
    if (!knownOuterEnds(raw.outerEnds)) {
      throw new Error(`Invalid previous geometry: ${at}.outerEnds must be from, to or both`);
    }
    for (const [end, id] of [['from', raw.from], ['to', raw.to]] as const) {
      if (raw.outerEnds !== end && raw.outerEnds !== 'both') continue;
      const pin = pinsById.get(id)!;
      const uses = value.links.reduce((n: number, l) => n + (isRecord(l) ? Number(l.from === id) + Number(l.to === id) : 0), 0);
      if (!takesOuterEnd(pin, itemsById.get(pin.owner)) || uses !== 1) {
        throw new Error(`Invalid previous geometry: ${at}.outerEnds names port ${id}, which is not a named port of a node with one link`);
      }
    }
    linkIds.add(raw.id);
  }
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

  const ownerSig = (ownerId: string): string => {
    const item = anyItemById.get(ownerId);
    if (item && item.kind === 'mesh') return meshSignature(item);
    return `id:${ownerId}`;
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

    // Owner must be an unambiguous surviving node with unchanged ownership.
    const ownerPair = surviving.get(pPin.owner);
    if (!ownerPair || ownerPair.prev.kind !== 'node') continue;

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
