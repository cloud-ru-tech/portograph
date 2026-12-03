import type { Rect } from '../model/geometry.js';
import { keptDuoEntries, keptDuoLinkIds } from '../resolve/duos.js';
import type { DuoFrames } from './duo-frame.js';
import { standingWrapUnits, wrapUnitBoxes, wrapUnits } from './wrap-unit.js';
import { attemptCounters } from './attempt-counters.js';
import { assignedBundleOrderFault } from './wrap-bundle-order.js';
import { barReach } from './bars.js';
import { orderWrappedBundleMembers, seatWrapBundleBlocks } from './bundle-geometry.js';
import { orderedNodeIds, serializeLayoutModel, type SavedLayout } from '../model/model.js';
import type { LayoutModel, PlacedWrap, WrapDropSeatId, WrapRefusalProof, WrapRequest, WrapReservationClaim } from '../model/layout.js';
import { belowClearance, near, right, bottom } from '../geometry/planar.js';
import { compareId, nodeGap, bandGap, portId, portIdName } from './skeleton-graph.js';
import { moveGroup, skeletonBandFaults, stackBands } from './skeleton-geometry.js';
import { obstacleX } from './stagger.js';
import { fitRegionGroup } from './regions.js';
import { faceSlots, rebuildNodeGeometry } from './node-geometry.js';
import { installedWrapFault, wrapFill, wrapLinesY, wrapPlan, type WrapPlanRefusal, type WrapPort, type WrapUnit } from './row-wrap.js';
import { rowGap } from './sides-two.js';
import { placedWrapOf, wrapCanton, wrapPillReach } from './read/lines.js';
import { WrapPlacementRefusal } from './placement-refusal.js';
import { NO_MOVE_EPS, PLACEMENT_EPS } from './tolerance.js';
import { DEFAULT_STROKE_WIDTHS, linkStrokeWidth } from '../theme/geometry.js';
import { stageReached } from '../model/layout.js';
import { portEndInsets } from './port-insets.js';
import { findPort, straightCorridorClear } from './row-paths.js';
import { readFaces } from './far-end-faults.js';
import { nodeObstacleReach, nudgingDistance } from './bands.js';
import { transitTiers } from './read/tier.js';
import { memberTrackRooms, trackRoomBetween } from './overlay-tracks.js';
import { freeOverlayPorts, sameOverlaySeatSize } from './overlay-nest.js';
import { neighbourPitch } from './pair-pitch.js';
import { overlayBarApproaches, provedRefusal, wrapRefusalText, wrapUnitOrderFault } from './wrap-refusal-proof.js';
import { heldSlots, orderOppositeStemSeats, stemPairGeometry } from './wrap-face-geometry.js';
import { labelSideFault } from './wrap-label-sides.js';
import { chooseWrapSlotOrder, wrapSlotOrderFault } from './wrap-slot-order.js';
import { facePitchFault, farLineDrops, isPlainDrop, stemRecord, wrapBarFault, wrapDropsOf, wrapFaceFault, type WrapDrop } from './wrap-drops.js';
import { groupHasEndpoint } from '../score/model.js';
import { collectWrapBarFault } from './wrap-bar-collect.js';

type Selected = Extract<WrapRequest, { state: 'wrap' }>;
type Held = PlacedWrap['held'][number];

/**
 * A member with no routed end keeps its one-line span when the canton carries a routed feed past its tier.
 * An overlay end on the member does not hold the routed feed, so it does not give up the room.
 */
function cantonFeedSpan(model: LayoutModel, group: LayoutModel['groups'][string], order: readonly string[], pending?: DuoFrames): number | undefined {
  const canton = wrapCanton(model, group);
  if (canton === undefined) return undefined;
  const members = new Set(order), tier = group.tier!;
  const links = model.links.filter(link => link.attachments !== undefined && link.technique !== 'stub');
  const inner = keptDuoLinkIds(model);
  if (links.some(link => link.layer === 'routed' && !inner.has(link.id)
    && (members.has(link.attachments!.from.node) || members.has(link.attachments!.to.node)))) return undefined;
  const tierOf = (node: string): number => model.groups[model.document.nodes[node]!.group]!.tier!;
  if (!links.some(link => {
    if (link.layer !== 'routed') return false;
    const from = tierOf(link.attachments!.from.node), to = tierOf(link.attachments!.to.node);
    return Math.min(from, to) < tier && tier < Math.max(from, to) && groupHasEndpoint(model, canton, link);
  })) return undefined;
  const span = order.reduce((width, id, at) => width + model.nodes[id]!.bounds!.width
    + (at === 0 ? 0 : rowGap(model, order[at - 1]!, id, false, undefined, pending)), 0);
  if (model.duos === undefined) return span;
  const units = standingWrapUnits(wrapUnits(model, group), order);
  const boxes = units === undefined ? undefined : wrapUnitBoxes(model, group, units, pending);
  if (boxes === undefined || !boxes.length) return span;
  // The gaps above hold the frame reaches between units. Add only the two outside reaches.
  return span + (model.nodes[order[0]!]!.bounds!.x - boxes[0]!.x)
    + (right(boxes.at(-1)!) - right(model.nodes[order.at(-1)!]!.bounds!));
}

export const heldSlotOrder = (a: Held['slots'][number], b: Held['slots'][number]): number => compareId(a.port, b.port);

function bundlePortsOf(drops: readonly WrapDrop[]): Map<string, string> {
  return new Map(drops.flatMap(({ link, own }) => link.bundle === undefined ? [] : [[portId(own), link.bundle] as const]));
}

/** Keep each block in its 7e member order. Move whole blocks before the held run is installed. */
function seatBundleBlocks(model: LayoutModel, drops: readonly WrapDrop[]): void {
  const bundleOf = bundlePortsOf(drops);
  if (!bundleOf.size) return;
  orderWrappedBundleMembers(model,
    new Map(drops.flatMap(({ link, own }) => link.bundle === undefined ? [] : [[link.bundle, own.node] as const])));
  const faces = new Map(drops.filter(drop => drop.link.bundle !== undefined)
    .map(({ own, side }) => [JSON.stringify([own.node, side]), { node: model.nodes[own.node]!, side }]));
  for (const { node, side } of faces.values()) {
    const { ports } = faceSlots(node, side);
    seatWrapBundleBlocks(ports, bundleOf).forEach((port, index) => { port.engineOrder = index; });
  }
}

/** Translate the whole face and keep its seats by id, apart from the routed cluster. */
function heldClusters(model: LayoutModel, drops: readonly WrapDrop[], install: boolean): Held[] {
  const faces = new Map<string, { node: string; side: Held['side']; routed: Set<string> }>();
  for (const { own, side } of drops) {
    const key = JSON.stringify([own.node, side]);
    const face = faces.get(key) ?? { node: own.node, side, routed: new Set<string>() };
    face.routed.add(portId(own));
    faces.set(key, face);
  }
  return [...faces.values()].sort((a, b) => compareId(a.node, b.node) || compareId(a.side, b.side)).map(({ node, side, routed }) => {
    const member = model.nodes[node]!, box = member.bounds!, { ports, offsets } = heldSlots(member, side);
    const held: Held = { node, side, ports: [], x: [], slots: [] };
    for (const [at, port] of ports.entries()) {
      if (install) port.anchor!.x = box.x + offsets[at]!;
      const key = portId(port.ref);
      const x = offsets[at]!;
      held.slots.push({ port: key, x });
      if (routed.has(key)) { held.ports.push(key); held.x.push(x); }
    }
    held.slots.sort(heldSlotOrder);
    return held;
  });
}

function measuredUnits(model: LayoutModel, units: readonly string[][], boxes: readonly Rect[], drops: readonly WrapDrop[], originY: number): WrapUnit[] {
  const ends = new Map<string, WrapDrop[]>();
  for (const drop of drops) {
    const list = ends.get(drop.own.node) ?? [];
    list.push(drop);
    ends.set(drop.own.node, list);
  }
  return units.map((unit, at) => {
    const id = unit[0]!, node = model.nodes[id]!, box = boxes[at]!, duo = unit.length === 2;
    const reach = duo ? Math.max(...unit.map(member => nodeObstacleReach(model, model.nodes[member]!))) : 0;
    const hull = duo ? { low: box.x - reach, high: right(box) + reach } : obstacleX(model, id);
    const cluster = (side: Held['side']) => unit.flatMap(member => (ends.get(member) ?? []).filter(end => end.side === side).map(end => {
      const anchor = findPort(model, end.own)!.anchor!;
      return { node: member, id: portId(end.own), link: end.link.id, offset: anchor.x - box.x, y: anchor.y - box.y, stroke: linkStrokeWidth(end.link) };
    }));
    const local = (rect: Rect): Rect => ({ ...rect, x: rect.x - box.x, y: rect.y - box.y });
    const members = duo ? unit.flatMap((id): NonNullable<WrapUnit['members']> => {
      const { bounds, ports, strokeWidth, layer } = model.nodes[id]!;
      return [
        ...(layer === 'overlay' ? [] : [{ kind: 'body' as const, node: id, id, rect: local(bounds!), stroke: strokeWidth ?? DEFAULT_STROKE_WIDTHS.node }]),
        ...ports.flatMap(port => port.pill === undefined || port.pill.layer === 'overlay' ? [] : [{
          kind: 'pill' as const, node: id, id: portId(port.ref), rect: local(port.pill.bounds), stroke: DEFAULT_STROKE_WIDTHS.pill,
        }]),
      ];
    }) : undefined;
    return { width: box.width, height: box.height, baselineTop: box.y - originY,
      topReach: duo ? 0 : wrapPillReach(model, id, 'top'), bottomReach: duo ? 0 : wrapPillReach(model, id, 'bottom'),
      lo: hull.low - box.x, hi: hull.high - box.x, up: cluster('top'), down: cluster('bottom'),
      bodyStroke: Math.max(...unit.map(member => model.nodes[member]!.strokeWidth ?? DEFAULT_STROKE_WIDTHS.node)),
      ...(members === undefined ? {} : { members }),
      // The duo frame already encloses the pills and the strip.
      pills: duo ? [] : node.ports.flatMap(port => {
        if (port.pill === undefined || port.pill.layer === 'overlay') return [];
        const rect = port.pill.bounds;
        return [{ rect: { ...rect, x: rect.x - box.x, y: rect.y - box.y }, stroke: DEFAULT_STROKE_WIDTHS.pill, port: portId(port.ref) }];
      }) };
  });
}

function measureGaps(model: LayoutModel, units: readonly string[][]): { pairs: number[][]; max: number } {
  let max = 0;
  const pairs = units.map((a, i) => units.map((b, j) => {
    const gap = j > i ? nodeGap(model, a.at(-1)!, b[0]!) : 0;
    max = Math.max(max, gap);
    return gap;
  }));
  return { pairs, max };
}

function moveMember(model: LayoutModel, id: string, x: number, y: number): void {
  const node = model.nodes[id]!, box = node.bounds!;
  const dx = x - box.x, dy = y - box.y;
  box.x = x; box.y = y;
  for (const port of node.ports) if (port.anchor !== undefined) {
    port.anchor.x += dx; port.anchor.y += dy;
  }
}

function moveUnit(model: LayoutModel, unit: readonly string[], box: Rect, x: number, y: number): void {
  if (unit.length === 1) { moveMember(model, unit[0]!, x, y); return; }
  const dx = x - box.x, dy = y - box.y;
  for (const id of unit) {
    const body = model.nodes[id]!.bounds!;
    moveMember(model, id, body.x + dx, body.y + dy);
  }
}

/** Translate the row's body-to-body gap to the space between the two installed unit boxes. */
function wrapUnitGap(model: LayoutModel, earlier: string[], later: string[], a: Rect, b: Rect, tracks: boolean, frames?: DuoFrames): number {
  const left = earlier.at(-1)!, rightNode = later[0]!;
  const gap = rowGap(model, left, rightNode, false, undefined, frames);
  const room = tracks ? Math.max(gap, trackRoomBetween(model, left, rightNode)) : gap;
  if (earlier.length === 1 && later.length === 1) return room;
  const reach = right(a) - right(model.nodes[left]!.bounds!) + (model.nodes[rightNode]!.bounds!.x - b.x);
  return Math.max(nodeGap(model, left, rightNode), room - reach);
}

function wrapTrackInput(model: LayoutModel, units: readonly string[][], boxes: readonly Rect[], lines: number, drops: readonly WrapDrop[], frames?: DuoFrames) {
  const tracks = drops.some(drop => drop.link.bundle !== undefined)
    || (drops.some(drop => drop.side === 'top') && drops.some(drop => drop.side === 'bottom'));
  const rowGaps = units.map((unit, at) => at < lines ? 0
    : wrapUnitGap(model, units[at - lines]!, unit, boxes[at - lines]!, boxes[at]!, tracks, frames));
  // Both-way and bundled drops can widen the gaps between facing exits (Section 5, "Track separation").
  return { rowGaps, ...(tracks ? { trackRooms: memberTrackRooms(model, units, lines, boxes) } : {}) };
}

function lineTops(tops: readonly number[], lines: number): number[] {
  const least = Array<number>(lines).fill(Infinity);
  for (const [at, top] of tops.entries()) {
    const line = at % lines;
    least[line] = Math.min(least[line]!, top);
  }
  return least;
}

const nearSize = (a: number, b: number): boolean => Math.abs(a - b) <= PLACEMENT_EPS;
const nearPosition = (a: number, b: number): boolean => Math.abs(a - b) <= NO_MOVE_EPS;

/** A later rule may move a wrapped row, but not one member without the rest (R2). */
export function checkWrappedMotion(before: LayoutModel, after: LayoutModel, rule: string): void {
  const rows = before.rowWraps ?? [];
  // Only 7f trades or seats a free overlay port. Every earlier writer keeps every slot.
  const free = rows.some(wrap => wrap.held.length) && rule === 'bands' ? freeOverlayPorts(before).free : () => false;
  for (const wrap of rows) {
    const members = wrap.units.flat();
    const first = members[0]!, old = before.nodes[first]!.bounds!, next = after.nodes[first]!.bounds!;
    const dx = next.x - old.x, dy = next.y - old.y;
    for (const id of members) {
      const a = before.nodes[id]!.bounds!, b = after.nodes[id]!.bounds!;
      if (!nearSize(b.width, a.width) || !nearSize(b.height, a.height)) {
        throw new Error(rule + ' cannot resize member ' + id + ' of wrapped row ' + wrap.group);
      }
      if (!nearPosition(b.x - a.x, dx) || !nearPosition(b.y - a.y, dy)) {
        throw new Error(rule + ' cannot move wrapped row ' + wrap.group + ' members ' + first + ' and ' + id + ' independently');
      }
    }
    for (const face of wrap.held) {
      const was = before.nodes[face.node]!, now = after.nodes[face.node]!;
      const past = new Map(was.ports.map(port => [portId(port.ref), port]));
      const next = new Map(now.ports.map(port => [portId(port.ref), port]));
      for (const port of was.ports.filter(item => item.side === face.side && !free(item))) {
        const key = portId(port.ref), a = past.get(key)?.anchor, b = next.get(key)?.anchor;
        if (!a || !b || !nearPosition(b.x - a.x, dx) || !nearPosition(b.y - a.y, dy)) {
          throw new Error(rule + ' cannot move held port ' + portIdName(key) + ' independently of wrapped row ' + wrap.group);
        }
      }
    }
  }
}

function placeRow(model: LayoutModel, request: Selected, frames?: DuoFrames): PlacedWrap {
  const group = model.groups[request.group]!, order = group.rowOrder!;
  const standing = standingWrapUnits(request.units, order);
  if (standing === undefined) throw new Error('lost-lines: phase two changed the unit order of ' + request.group);
  const feedSpan = cantonFeedSpan(model, group, order, frames);
  const drops = wrapDropsOf(model, group.id), wrongFace = wrapFaceFault(model, drops);
  if (wrongFace !== undefined) throw new WrapPlacementRefusal([{ source: request.source, ...wrongFace }]);
  const conflict = assignedBundleOrderFault(model, drops, 'sides-two');
  if (conflict !== undefined) throw new WrapPlacementRefusal([{ source: request.source, ...provedRefusal(conflict) }]);
  seatBundleBlocks(model, drops);
  orderOppositeStemSeats(model, drops);
  const held = heldClusters(model, drops, true);
  if (held.length) rebuildNodeGeometry(model, order, 'current');
  const pitch = facePitchFault(model, drops);
  if (pitch !== undefined) throw new WrapPlacementRefusal([{ source: request.source, ...pitch }]);
  const boxes = wrapUnitBoxes(model, group, standing, frames);
  if (boxes === undefined) throw new Error('lost-lines: ' + request.group + ' has an unreadable unit box');
  const x = Math.min(...boxes.map(box => box.x)), y = Math.min(...boxes.map(box => box.y));
  const units = measuredUnits(model, standing, boxes, drops, y);
  const fill = wrapFill(units.length, request.lines), gaps = measureGaps(model, standing);
  const { tops } = wrapLinesY(units, fill, gaps.max);
  for (const [at, unit] of standing.entries()) moveUnit(model, unit, boxes[at]!, boxes[at]!.x, y + tops[at]!);
  rebuildNodeGeometry(model, order, 'current');
  const shifted = wrapUnitBoxes(model, group, standing, frames)!;
  const plan = wrapPlan({ units, lines: request.lines, nodeGaps: gaps.pairs,
    ...wrapTrackInput(model, standing, shifted, request.lines, drops, frames) }, standing.some(unit => unit.length === 2) ? 'all' : 'blocker');
  if (plan.state !== 'placed') {
    if (plan.reason === 'stem-pair' && plan.ports[0].node === plan.ports[1].node && plan.faces[0] !== plan.faces[1]) {
      const [a, b] = plan.ports, firstAbove = plan.faces[0] === 'top';
      throw new WrapPlacementRefusal([{ source: request.source, ...provedRefusal({
        kind: 'stem-pair', node: a.node, top: (firstAbove ? a : b).link, bottom: (firstAbove ? b : a).link,
        distance: plan.distance, need: plan.requiredDistance, geometry: stemPairGeometry(model.nodes[a.node]!),
      }) }]);
    }
    // Same-face pitch was checked before the plan. Other pair faults cannot be certified as one-unit refusals.
    throw new Error('lost-lines: ' + request.source + ' failed its preflight ' + plan.reason);
  }
  for (const [at, unit] of standing.entries()) moveUnit(model, unit, shifted[at]!, x + plan.offsets[at]!, y + plan.tops[at]!);
  rebuildNodeGeometry(model, order, 'current');
  fitRegionGroup(model, group, frames);
  const top = lineTops(plan.tops, request.lines);
  const result: PlacedWrap = { group: group.id, lines: request.lines, units: standing,
    widths: units.map(unit => unit.width), offsets: plan.offsets,
    tops: top.map(value => value - top[0]!),
    yOffsets: plan.tops.map((value, at) => value - top[at % request.lines]!),
    heights: units.map(unit => unit.height), held, stems: [], ...(feedSpan === undefined ? {} : { feedSpan }) };
  result.stems = farLineDrops(result, drops).map(stemRecord);
  // Each labelled drop needs a side for its label (field ticket 28): refused here, the row keeps one line on the retry.
  const sides = labelSideFault(model, result, drops);
  if (sides !== undefined) throw new WrapPlacementRefusal([{ source: request.source, ...provedRefusal(sides) }]);
  return result;
}

/** Check the order on the stage-4 record itself, before phase two changes any geometry. */
export function proveWrapUnitOrders(model: LayoutModel): void {
  if (model.duos === undefined) return;
  const refused = (model.wrapRequests ?? []).flatMap(request => {
    if (request.state !== 'wrap') return [];
    const order = wrapUnitOrderFault(model, request.group);
    return order === undefined ? [] : [{ source: request.source, ...provedRefusal({
      kind: 'unit-apart', group: request.group, order, trial: { layout: wrapCheckpoint(model) },
    }) }];
  });
  if (refused.length) throw new WrapPlacementRefusal(refused);
}

function translatePlainWrap(model: LayoutModel, group: LayoutModel['groups'][string], dx: number): void {
  moveGroup(model, group, dx, 0);
  rebuildNodeGeometry(model, group.nodes, 'current');
}

function plainWrapTrial(model: LayoutModel, group: LayoutModel['groups'][string], dx: number): LayoutModel {
  const local = { ...group, bounds: { ...group.bounds! } };
  const draft = { ...model, groups: { ...model.groups, [group.id]: local }, nodes: { ...model.nodes }, labels: [...model.labels] };
  for (const id of group.nodes) {
    const node = model.nodes[id]!;
    draft.nodes[id] = { ...node, bounds: { ...node.bounds! }, ports: node.ports.map(port =>
      ({ ...port, ...(port.anchor === undefined ? {} : { anchor: { ...port.anchor } }) })) };
  }
  translatePlainWrap(draft, local, dx);
  return draft;
}

/** Prefer a feasible x where more ordinary drops or near bundle members reach an existing slot. */
function seatPlainHubDrops(model: LayoutModel, groups: LayoutModel['groups'][string][], placed: readonly PlacedWrap[]): void {
  for (const [at, group] of groups.entries()) {
    const wrap = placed.find(item => item.group === group.id);
    if (wrap === undefined) continue;
    const drops = wrapDropsOf(model, group.id);
    const plain = drops.filter(drop => isPlainDrop(model, drop));
    if (!plain.length || plain.some(drop => transitTiers(model, drop.link).length
      || placed.some(item => item.group === model.document.nodes[drop.far.node]!.group))) continue;
    const far = new Set(farLineDrops(wrap, plain).map(drop => drop.link.id));
    const moves = plain.map(drop => ({ drop, dx: findPort(model, drop.far)!.anchor!.x - findPort(model, drop.own)!.anchor!.x }));
    const farBundles = moves.filter(({ drop }) => drop.link.bundle !== undefined && far.has(drop.link.id));
    const ordinary = moves.filter(({ drop }) => drop.link.bundle === undefined);
    const nearBundles = moves.filter(({ drop }) => drop.link.bundle !== undefined && !far.has(drop.link.id));
    if (!ordinary.length && !nearBundles.length) continue;
    // Keep an already unfit baseline for the normal named retry. A trial never turns a step into a far-line jog.
    const jog = (dx: number): boolean => !near(dx, 0) && Math.abs(dx) < nudgingDistance(model) - PLACEMENT_EPS;
    if (ordinary.some(({ drop, dx }) => far.has(drop.link.id) && jog(dx))) continue;
    const score = (dx: number): number => [...ordinary, ...nearBundles].filter(item => near(item.dx, dx)).length;
    const base = score(0), prior = groups[at - 1], next = groups[at + 1], gap = bandGap(model);
    const offers = [...new Set([...ordinary, ...nearBundles].map(item => item.dx))].filter(dx => score(dx) > base)
      .sort((a, b) => score(b) - score(a) || Math.abs(a) - Math.abs(b) || a - b);
    if (!offers.length) continue;
    const routed = new Set(model.links.filter(link => link.layer === 'routed' && link.technique !== 'stub'));
    const faces = [...new Set(plain.map(drop => drop.far.node).concat(group.nodes))];
    const wrong = (draft: LayoutModel): number => readFaces(draft, routed, faces).reduce((sum, face) => sum + face.wrong.length, 0);
    const baselineWrong = wrong(model);
    for (const dx of offers) {
      if (prior !== undefined && belowClearance(group.bounds!.x + dx - right(prior.bounds!), gap)) continue;
      if (next !== undefined && belowClearance(next.bounds!.x - right(group.bounds!) - dx, gap)) continue;
      if (farBundles.some(item => Math.abs(item.dx - dx) > Math.abs(item.dx) + PLACEMENT_EPS)
        || nearBundles.some(item => near(item.dx, 0) && !near(dx, 0))
        || ordinary.some(({ drop, dx: target }) => far.has(drop.link.id) && jog(target - dx))) continue;
      const draft = plainWrapTrial(model, group, dx);
      if (wrong(draft) > baselineWrong || wrapBarFault(draft, wrap, drops, 'predict') !== undefined) continue;
      const hits = moves.some(({ drop, dx: target }) => near(target, dx)
        && !straightCorridorClear(draft, drop.link, { from: findPort(draft, drop.own)!.anchor!,
          to: findPort(draft, drop.far)!.anchor!, owner: drop.link.owner }));
      if (hits) continue;
      translatePlainWrap(model, group, dx);
      break;
    }
  }
}

/** Stage 5 starts with final sides and sizes. It moves members, then closes up and stacks complete bands. */
export function placeRowWraps(model: LayoutModel, testRefusals?: ReadonlySet<string>, slotGroups?: ReadonlySet<string>, frames?: DuoFrames): void {
  const requests = model.wrapRequests?.filter((item): item is Selected => item.state === 'wrap');
  if (!requests?.length) return;
  const refused = requests.filter(request => testRefusals?.has(request.source));
  if (refused.length) throw new WrapPlacementRefusal(refused.map(({ source }) =>
    ({ source, refusal: 'test', text: 'test refused the wrapped row ' + source })));

  const affected = new Set(requests.map(request => model.groups[request.group]!.tier));
  // Save the sibling order before a title floor or a shorter row changes the box x.
  const bands = model.tierBands.filter(band => affected.has(band.tier)).map(band =>
    band.groups.map(id => model.groups[id]!).sort((a, b) => a.bounds!.x - b.bounds!.x || compareId(a.id, b.id)));
  const refusedRows: WrapPlacementRefusal['refused'] = [];
  const placed = requests.flatMap(request => {
    try { return [placeRow(model, request, frames)]; }
    catch (error) {
      if (!(error instanceof WrapPlacementRefusal)) throw error;
      refusedRows.push(...error.refused);
      return [];
    }
  });
  if (refusedRows.length) throw new WrapPlacementRefusal(refusedRows);
  model.rowWraps = placed;
  for (const wrap of placed) if (wrap.feedSpan !== undefined) fitRegionGroup(model, model.groups[wrap.group]!, frames);
  for (const groups of bands) {
    if (groups.some(group => group.frame !== undefined || group.flank !== undefined)) continue;
    let x = groups[0]!.bounds!.x;
    for (const group of groups) {
      moveGroup(model, group, x - group.bounds!.x, 0);
      x += group.bounds!.width + bandGap(model);
    }
    seatPlainHubDrops(model, groups, placed);
  }
  stackBands(model, true);
  rebuildNodeGeometry(model, orderedNodeIds(model.document), 'current');
  // R3: both the failed predicates and the source owners are independent of declaration order.
  const groups = Object.fromEntries(Object.entries(model.groups).sort(([a], [b]) => compareId(a, b)));
  const faults = skeletonBandFaults({ ...model, groups });
  if (faults.length) {
    const refused = requests.flatMap(({ source, group }) => {
      const tier = model.groups[group]!.tier!;
      const texts = faults.filter(fault => fault.tiers.includes(tier)).map(fault => fault.text);
      return texts.length ? [{ source, refusal: 'bands' as const, text: texts.join('; ') }] : [];
    });
    if (refused.length) throw new WrapPlacementRefusal(refused);
    throw new Error(faults.map(fault => fault.text).join('; '));
  }
  // Decide before moving either end of a chord. The fill has already reserved all slot geometry.
  const choices = placed.flatMap(wrap => {
    const order = slotGroups?.has(wrap.group) ? chooseWrapSlotOrder(model, wrap, frames) : undefined;
    return order === undefined ? [] : [{ wrap, order }];
  });
  const reseated: string[] = [];
  for (const { wrap, order } of choices) {
    const group = model.groups[wrap.group]!;
    const slots = wrapUnitBoxes(model, group, wrap.units, frames)!.map(box => ({ ...box }));
    const byId = new Map(wrap.units.map((unit, at) => [unit[0]!, { unit, box: slots[at]! }]));
    for (const { node, slot } of order.seats) {
      const { unit, box } = byId.get(node)!, target = slots[slot]!;
      moveUnit(model, unit, box, target.x, target.y);
      wrap.units[slot] = unit;
      reseated.push(...unit);
    }
    wrap.slotOrder = order;
  }
  if (reseated.length) rebuildNodeGeometry(model, reseated, 'current');
  proveWrapBars(model);
}

function wrapCheckpoint(model: LayoutModel): SavedLayout {
  return JSON.parse(serializeLayoutModel({ ...model, runtime: { stages: [] } })) as SavedLayout;
}

/** A clearance or installed-slot refusal keeps the checkpoint it was found on (R5). */
function withWrapTrial<T extends { proof?: WrapRefusalProof }>(model: LayoutModel, fault: T): T {
  const proof = fault.proof;
  if (proof === undefined || !('preflight' in proof) && proof.kind !== 'stem-blocked' && !(proof.kind === 'bar-slot' && proof.why === 'installed')) return fault;
  return { ...fault, proof: { ...proof, trial: { layout: wrapCheckpoint(model) } } };
}

function reservationClaim(model: LayoutModel, units: readonly string[][], drops: readonly WrapDrop[], fault: WrapPlanRefusal): WrapReservationClaim {
  const end = (port: WrapPort): WrapDropSeatId => {
    const drop = drops.find(drop => port.id === portId(drop.own) && port.link === drop.link.id)!;
    return { node: port.node, port: port.id!, link: port.link, side: drop.side };
  };
  if (fault.reason === 'stem-blocked') {
    const blockedBy = units[fault.blocker]!;
    const duo = blockedBy.length === 2 ? keptDuoEntries(model).find(([, duo]) => duo.left === blockedBy[0]) : undefined;
    const member = fault.member;
    const pill = fault.pill ?? (member?.kind === 'pill' ? member.id : undefined);
    const blocker = pill !== undefined ? { kind: 'port' as const, id: pill }
      : member !== undefined ? { kind: 'node' as const, id: member.id }
        : duo === undefined ? { kind: 'node' as const, id: blockedBy[0]! } : { kind: 'duo' as const, id: duo[0] };
    return { kind: 'stem-blocked', link: fault.port.link, blocker, preflight: {
      end: end(fault.port), distance: fault.distance, need: fault.requiredDistance,
    } };
  }
  const ends = [end(fault.ports[0]), end(fault.ports[1])] as [WrapDropSeatId, WrapDropSeatId];
  return { kind: fault.reason, preflight: { ends, ...(fault.reason === 'stem-pair'
    ? { distance: fault.distance, need: fault.requiredDistance } : { distance: fault.pitch, need: fault.requiredPitch }) } };
}

function beyondBarFault(model: LayoutModel, group: string, drops: readonly WrapDrop[]) {
  const approaches = overlayBarApproaches(model, group, drops);
  if (!approaches.length) return undefined;
  const links = new Map(model.links.map(link => [link.id, link]));
  const spans = new Map<string, { x: number; width: number }>();
  const crossings = approaches.filter(({ link, bar, beside }) => {
    // Through a whole intervening tier the member gap never owns the external run.
    if (!beside) return true;
    const overlay = links.get(link)!, ends = overlay.attachments!;
    // A group beside the bar can be approached without sharing its room. Prove the
    // approach stays beside the bar, including the seats its routed drops will hold.
    const span = spans.get(bar) ?? (stageReached(model.stage, 'bars') ? model.groups[bar]!.bounds! : barReach(model, bar)!);
    spans.set(bar, span);
    const from = findPort(model, ends.from)!.anchor!.x, to = findPort(model, ends.to)!.anchor!.x;
    const half = linkStrokeWidth(overlay) / 2;
    return Math.max(from, to) + half >= span.x - PLACEMENT_EPS
      && Math.min(from, to) - half <= span.x + span.width + PLACEMENT_EPS;
  }).map(({ link, bar }) => ({ link, bar }));
  return crossings.length ? provedRefusal({ kind: 'overlay-beyond-bar', crossings }) : undefined;
}

/**
 * Before publication, keep the routed bar proofs ahead of the overlay approach limit. A blocked stem is left to the check at the
 * sides-two publication: there the model is a complete checkpoint, and the refusal can keep it (R5).
 */
export function proveWrapBars(model: LayoutModel): void {
  if (!model.rowWraps?.length) return;
  const refused = (model.wrapRequests ?? []).flatMap(request => {
    if (request.state !== 'wrap') return [];
    const wrap = placedWrapOf(model, request.group)!;
    // The full stage-5 publication checks a duo's finite stems before it predicts the bar slots.
    if (wrap.units.some(unit => unit.length === 2)) return [];
    const drops = wrapDropsOf(model, wrap.group);
    const bar = wrapBarFault(model, wrap, drops, 'predict');
    if (bar?.proof?.kind === 'stem-blocked') return [];
    const fault = bar ?? beyondBarFault(model, wrap.group, drops);
    return fault === undefined ? [] : [{ source: request.source, ...fault }];
  });
  if (refused.length) throw new WrapPlacementRefusal(refused);
}

/** One net under the writers. Compare the reserved geometry with the installed geometry, not with a new plan. */
export function validateRowWraps(model: LayoutModel, barFailure: 'invalid' | 'refuse' = 'invalid'): void {
  const requests = model.wrapRequests?.filter((item): item is Selected => item.state === 'wrap') ?? [];
  if (!requests.length && model.rowWraps === undefined) return;
  const named = (group: string, rule: number, text: string): never => { throw new Error('lost-lines: ' + group + ' rule ' + rule + ' (' + text + ')'); };
  if (!Array.isArray(model.rowWraps) || !requests.length) named('rowWraps', 1, 'unexpected or missing record list');
  const selected = new Set(requests.map(request => request.group)), seen = new Set<string>();
  const refused: WrapPlacementRefusal['refused'] = [];
  const free = stageReached(model.stage, 'bands') && model.rowWraps?.some(wrap => wrap?.held?.length)
    ? freeOverlayPorts(model).free : () => false;
  for (const wrap of model.rowWraps!) {
    if (wrap === null || typeof wrap !== 'object' || !selected.has(wrap.group) || seen.has(wrap.group)) named(wrap?.group ?? 'rowWraps', 1, 'unexpected or duplicate group');
    seen.add(wrap.group);
  }
  for (const request of requests) {
    const id = request.group, group = model.groups[id], wrap = placedWrapOf(model, id);
    const fail = (rule: number, text: string): never => named(id, rule, text);
    if (wrap === undefined || wrap.lines !== request.lines || request.lines !== Math.min(request.units.length, Number(request.requested))) {
      fail(1, 'missing record or wrong line count');
    }
    const { units, offsets, tops, yOffsets, widths, heights, lines, held, stems } = wrap!;
    const order = group?.rowOrder;
    const standing = Array.isArray(order) ? standingWrapUnits(request.units, order) : undefined;
    const validUnits = Array.isArray(units) && units.length === request.units.length
      && units.every(unit => Array.isArray(unit) && unit.every(node => typeof node === 'string' && model.nodes[node]?.id === node));
    const seated = validUnits ? standingWrapUnits(request.units, units.flat()) : undefined;
    if (standing === undefined || seated === undefined
      || units.some((unit, at) => unit.length !== seated[at]?.length)
      || (wrap!.slotOrder === undefined && units.some((unit, at) => unit[0] !== standing[at]?.[0]))) {
      fail(2, 'units do not match rowOrder and the request');
    }
    const slotFault = wrapSlotOrderFault(model, request, wrap!);
    if (slotFault !== undefined) fail(2, slotFault);
    const boxes = wrapUnitBoxes(model, group!, units);
    if (boxes === undefined) fail(3, 'a unit has no readable bounds');
    const measured = boxes!;
    // The writer measures the span in stage-4 row order, before any slot reseat.
    const feedSpan = cantonFeedSpan(model, group!, order!);
    if (feedSpan === undefined ? wrap!.feedSpan !== undefined
      : wrap!.feedSpan === undefined || !nearSize(wrap!.feedSpan, feedSpan) || group!.bounds!.width < feedSpan - PLACEMENT_EPS) fail(3, 'canton feed span');
    const x = Math.min(...measured.map(box => box.x));
    const top = lineTops(measured.map(box => box.y), lines);
    for (const [field, stored, actual, near] of [
      ['widths', widths, measured.map(box => box.width), nearSize],
      ['heights', heights, measured.map(box => box.height), nearSize],
      ['offsets', offsets, measured.map(box => box.x - x), nearPosition],
      ['tops', tops, top.map(y => y - top[0]!), nearPosition],
      ['yOffsets', yOffsets, measured.map((box, at) => box.y - top[at % lines]!), nearPosition],
    ] as const) {
      if (!Array.isArray(stored) || stored.length !== actual.length
        || !stored.every((value, at) => Number.isFinite(value) && near(value, actual[at]!))) fail(3, field);
    }
    const gaps = measureGaps(model, units), drops = wrapDropsOf(model, id);
    const geometry = measuredUnits(model, units, measured, drops, top[0]!);
    for (let line = 1; line < lines; line++) {
      const above = geometry.filter((_, at) => at % lines === line - 1), below = geometry.filter((_, at) => at % lines === line);
      const low = Math.max(...measured.filter((_, at) => at % lines === line - 1).map(bottom));
      const gap = gaps.max + Math.max(...above.map(unit => unit.bottomReach)) + Math.max(...below.map(unit => unit.topReach));
      if (belowClearance(top[line]! - low, gap)) fail(4, 'line ' + (line + 1) + ' does not clear the line above');
    }
    const trackInput = wrapTrackInput(model, units, measured, lines, drops);
    if (drops.length) {
      const face = wrapFaceFault(model, drops);
      if (face !== undefined) fail(6, face.text);
      for (const drop of drops) if (drop.link.bundle !== undefined && stageReached(model.stage, 'bundles')
        && model.bundles.find(bundle => bundle.id === drop.link.bundle)?.lead !== drop.own.node) {
        fail(7, drop.link.bundle + ' does not name held member ' + drop.own.node + ' as its lead');
      }
      const pitch = facePitchFault(model, drops);
      if (pitch !== undefined) fail(6, pitch.text);
      // The writer's predicate on the far lines the units give, not on the stored stems (R1, R5).
      const sides = labelSideFault(model, { stems: farLineDrops(wrap!, drops).map(stemRecord) }, drops);
      if (sides !== undefined) fail(6, wrapRefusalText(sides));
      const recorded = (face: Held) => JSON.stringify([face.node, face.side]);
      const clusters = heldClusters(model, drops, false);
      if (!Array.isArray(held)) fail(8, 'missing held face list');
      const expectedFaces = new Set(clusters.map(recorded)), bundleOf = bundlePortsOf(drops);
      const byFace = new Map<string, Held>();
      for (const item of held) {
        if (!item || typeof item.node !== 'string' || (item.side !== 'top' && item.side !== 'bottom')) fail(8, 'invalid held face');
        const key = recorded(item);
        if (!expectedFaces.has(key)) fail(8, 'unexpected held face ' + key);
        if (byFace.has(key)) fail(8, 'duplicate held face ' + key);
        byFace.set(key, item);
      }
      for (const cluster of clusters) {
        const key = recorded(cluster), item = byFace.get(key);
        if (!item) fail(8, 'missing held face ' + key);
        if (!item || !Array.isArray(item.ports) || !Array.isArray(item.x)
          || item.ports.length !== cluster.ports.length || item.x.length !== cluster.x.length
          || cluster.ports.some((port, at) => port !== item.ports[at])) fail(8, 'missing, duplicate or unexpected cluster ' + key);
        const node = model.nodes[cluster.node]!, box = node.bounds!;
        if (cluster.ports.some((_, at) => !nearPosition(item!.x[at]!, cluster.x[at]!))) fail(6, 'held face ' + key + ' lost its inset');
        const expectedSlots = new Map(cluster.slots.map(slot => [slot.port, slot.x]));
        const seats = new Map<string, number>();
        if (!Array.isArray(item!.slots)) fail(6, 'held face ' + key + ' has no slot list');
        for (const slot of item!.slots) {
          if (!slot || typeof slot.port !== 'string' || !expectedSlots.has(slot.port) || seats.has(slot.port)
            || !Number.isFinite(slot.x)) fail(6, 'invalid or duplicate slot on held face ' + key + ' for ' + slot?.port);
          seats.set(slot.port, slot.x);
        }
        const { ports } = faceSlots(node, cluster.side), inset = portEndInsets(node, cluster.side);
        const blocks = new Map<string, { first: number; count: number }>();
        for (const [at, port] of ports.entries()) {
          const bundle = bundleOf.get(portId(port.ref));
          if (bundle === undefined) continue;
          const block = blocks.get(bundle) ?? { first: at, count: 0 };
          if (at !== block.first + block.count) fail(6, bundle + ' is split on held face ' + key);
          block.count++;
          blocks.set(bundle, block);
        }
        for (const [at, port] of ports.entries()) {
          const id = portId(port.ref), label = portIdName(id), x = port.anchor!.x - box.x;
          const seat = seats.get(id);
          if (seat === undefined) fail(6, 'missing slot for held port ' + label);
          if (!free(port) && !nearPosition(x, seat!)) {
            fail(6, 'held port ' + label + ' moved or lost its inset');
          }
          // Free overlay ports may change slots only in 7f. Even then the run keeps
          // its end insets and the reserved pitch between every pair of neighbours.
          const prior = ports[at - 1];
          if (belowClearance(x, inset.low) || belowClearance(box.width - x, inset.high)
            || (prior !== undefined && belowClearance(port.anchor!.x - prior.anchor!.x,
              neighbourPitch(node, cluster.side, prior.ref, port.ref)))) fail(6, 'held port ' + label + ' lost its room');
        }
        // The saved x order is the stage-5 order. A later trade can substitute only an
        // equal-size free port at an index. A later seat can move x but cannot change that index.
        const saved = ports.map(port => ({ port, x: seats.get(portId(port.ref))! }))
          .sort((a, b) => a.x - b.x || compareId(portId(a.port.ref), portId(b.port.ref)));
        const original = { ...node, ports: saved.map(({ port }, engineOrder) => ({ ...port, engineOrder })) };
        const possible = heldSlots(original, cluster.side).offsets;
        for (const [at, { port, x }] of saved.entries()) {
          const live = ports[at]!;
          if (!nearPosition(x, possible[at]!) || (port !== live && !(free(port) && free(live) && sameOverlaySeatSize(port, live)))) {
            fail(6, 'held port ' + portIdName(portId(port.ref)) + ' has no stage-5 seat');
          }
        }
      }
      const expected = farLineDrops(wrap!, drops).map(stemRecord);
      if (!Array.isArray(stems)) fail(8, 'missing stem list');
      const expectedPorts = new Set(expected.map(stem => stem.port));
      const byPort = new Map<string, PlacedWrap['stems'][number]>();
      for (const stem of stems) {
        if (!stem || typeof stem.port !== 'string') fail(8, 'invalid stem');
        if (!expectedPorts.has(stem.port)) fail(8, 'unexpected stem ' + stem.port);
        if (byPort.has(stem.port)) fail(8, 'duplicate stem ' + stem.port);
        byPort.set(stem.port, stem);
      }
      for (const stem of expected) {
        const item = byPort.get(stem.port);
        if (!item) fail(8, 'missing stem ' + stem.port);
        if (!item || stem.link !== item.link || stem.node !== item.node || stem.side !== item.side) {
          fail(8, 'wrong stem identity ' + stem.port + ' on ' + stem.link);
        }
      }
      const fault = installedWrapFault({ units: geometry, lines, nodeGaps: gaps.pairs, ...trackInput },
        measured, group!.bounds!);
      if (fault !== undefined) {
        if (fault.reason === 'spacing') fail(5, units[fault.later]!.join('/') + ' does not clear ' + units[fault.earlier]!.join('/'));
        else if (model.stage === 'sides-two' && (fault.reason === 'stem-blocked' || units.some(unit => unit.length === 2))) {
          const entry = { source: request.source, ...provedRefusal(reservationClaim(model, units, drops, fault)) };
          if (!collectWrapBarFault(entry)) {
            if (barFailure === 'invalid') fail(5, entry.text);
            refused.push(withWrapTrial(model, entry));
          }
          continue;
        } else fail(5, fault.reason);
      }
      const installed = stageReached(model.stage, 'bars');
      const bar = wrapBarFault(model, wrap!, drops, installed ? 'installed' : 'predict');
      if (bar !== undefined && !collectWrapBarFault({ source: request.source, ...bar })) {
        const nodeAtBands = model.stage === 'bands' && bar.proof?.kind === 'stem-blocked' && bar.proof.blocker.kind === 'node';
        if (barFailure === 'invalid' || model.stage === 'bands' && !nodeAtBands) fail(7, bar.text);
        refused.push({ source: request.source, ...withWrapTrial(model, bar) });
      }
      const overlay = bar === undefined ? beyondBarFault(model, id, drops) : undefined;
      if (overlay !== undefined) {
        if (barFailure === 'invalid' || model.stage === 'bands') fail(5, overlay.text);
        refused.push({ source: request.source, ...overlay });
      }
      continue;
    }
    for (const [j, b] of measured.entries()) for (let i = 0; i < j; i++) {
      attemptCounters.wrapCost.validatorPairs++;
      const a = measured[i]!;
      if (Math.floor(i / lines) === Math.floor(j / lines)) {
        if (b.x < a.x - PLACEMENT_EPS) fail(5, 'units are out of order in one period');
      } else if (i % lines !== j % lines || j - i === lines) {
        const gap = j - i === lines ? trackInput.rowGaps[j]! : gaps.pairs[i]![j]!;
        if (belowClearance(b.x - right(a), gap)) fail(5, units[j]!.join('/') + ' does not clear ' + units[i]!.join('/'));
      }
    }
    const inner = keptDuoLinkIds(model);
    if (!Array.isArray(held) || held.length || !Array.isArray(stems) || stems.length
      || model.links.some(link => link.layer === 'routed' && !inner.has(link.id) && link.attachments !== undefined
        && [link.attachments.from.node, link.attachments.to.node].some(node => model.document.nodes[node]?.group === id))) fail(8, 'a wrap without routed ends holds a routed end, cluster or stem');
  }
  if (refused.length) throw new WrapPlacementRefusal(refused, model.stage);
}
