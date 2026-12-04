import { attemptCounters } from './attempt-counters.js';
import { assignedBundleOrderFault } from './wrap-bundle-order.js';
import { barReach } from './bars.js';
import { orderWrappedBundleMembers, seatWrapBundleBlocks } from './bundle-geometry.js';
import { orderedNodeIds, serializeLayoutModel, type SavedLayout } from '../model/model.js';
import type { LayoutModel, PlacedWrap, WrapAutoChoice, WrapRefusalProof, WrapRequest } from '../model/layout.js';
import { belowClearance, near, right, bottom } from '../geometry/planar.js';
import { compareId, nodeGap, bandGap, portId, portIdName } from './skeleton-graph.js';
import { equal } from '../model/json-equality.js';
import { sizeNode } from './size.js';
import { moveGroup, skeletonBandFaults, stackBands } from './skeleton-geometry.js';
import { obstacleX } from './stagger.js';
import { cantonTitlePeers, fitRegionGroup, wrapBoxInsets } from './regions.js';
import { faceSlots, rebuildNodeGeometry } from './node-geometry.js';
import { installedWrapFault, wrapFill, wrapLinesY, wrapPlan, wrapPlanFailure, wrapPlanSeatsHold, type WrapPlanRefusal, type WrapPlanResult, type WrapUnit } from './row-wrap.js';
import { rowGap } from './sides-two.js';
import { placedWrapOf, wrapCanton, wrapPillReach } from './read/lines.js';
import { WrapPlacementRefusal } from './placement-refusal.js';
import { NO_MOVE_EPS, PLACEMENT_EPS } from './tolerance.js';
import { DEFAULT_STROKE_WIDTHS, linkStrokeWidth } from '../theme/geometry.js';
import { stageReached } from '../model/layout.js';
import { portEndInsets } from './port-insets.js';
import { findPort, straightCorridorClear } from './row-paths.js';
import { readFaces } from './far-end-faults.js';
import { nudgingDistance } from './bands.js';
import { transitTiers } from './read/tier.js';
import { memberTrackRooms, trackRoomBetween } from './overlay-tracks.js';
import { freeOverlayPorts, sameOverlaySeatSize } from './overlay-nest.js';
import { neighbourPitch } from './pair-pitch.js';
import { autoCountNotes, overlayBarApproaches, provedRefusal, usesBarTrial, wrapRefusalText } from './wrap-refusal-proof.js';
import { heldSlots, orderOppositeStemSeats, stemPairGeometry } from './wrap-face-geometry.js';
import { labelSideFault } from './wrap-label-sides.js';
import { chooseWrapSlotOrder, wrapSlotOrderFault } from './wrap-slot-order.js';
import { facePitchFault, farLineDrops, isPlainDrop, stemRecord, wrapBarFault, wrapDropsOf, wrapFaceFault, type WrapDrop } from './wrap-drops.js';
import { autoChoiceOrder, autoWrapChoice } from './wrap-auto.js';
import { groupHasEndpoint } from '../score/model.js';
import { collectWrapBarFault } from './wrap-bar-collect.js';

type Selected = Extract<WrapRequest, { state: 'wrap' }>;
type Held = PlacedWrap['held'][number];

/**
 * A member with no routed end keeps its one-line span when the canton carries a routed feed past its tier.
 * An overlay end on the member does not hold the routed feed, so it does not give up the room.
 */
export function cantonFeedSpan(model: LayoutModel, group: LayoutModel['groups'][string], order: readonly string[]): number | undefined {
  const canton = wrapCanton(model, group);
  if (canton === undefined) return undefined;
  const members = new Set(order), tier = group.tier!;
  const links = model.links.filter(link => link.attachments !== undefined && link.technique !== 'stub');
  if (links.some(link => link.layer === 'routed'
    && (members.has(link.attachments!.from.node) || members.has(link.attachments!.to.node)))) return undefined;
  const tierOf = (node: string): number => model.groups[model.document.nodes[node]!.group]!.tier!;
  if (!links.some(link => {
    if (link.layer !== 'routed') return false;
    const from = tierOf(link.attachments!.from.node), to = tierOf(link.attachments!.to.node);
    return Math.min(from, to) < tier && tier < Math.max(from, to) && groupHasEndpoint(model, canton, link);
  })) return undefined;
  return order.reduce((span, id, at) => span + model.nodes[id]!.bounds!.width
    + (at === 0 ? 0 : rowGap(model, order[at - 1]!, id, false)), 0);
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

function measuredUnits(model: LayoutModel, order: readonly string[], drops: readonly WrapDrop[], originY: number): WrapUnit[] {
  const ends = new Map<string, WrapDrop[]>();
  for (const drop of drops) {
    const list = ends.get(drop.own.node) ?? [];
    list.push(drop);
    ends.set(drop.own.node, list);
  }
  return order.map(id => {
    const node = model.nodes[id]!, box = node.bounds!, hull = obstacleX(model, id);
    const cluster = (side: Held['side']) => (ends.get(id) ?? []).filter(end => end.side === side).map(end => {
      const anchor = findPort(model, end.own)!.anchor!;
      return { node: id, link: end.link.id, offset: anchor.x - box.x, y: anchor.y - box.y, stroke: linkStrokeWidth(end.link) };
    });
    return { width: box.width, height: box.height, baselineTop: box.y - originY,
      topReach: wrapPillReach(model, id, 'top'), bottomReach: wrapPillReach(model, id, 'bottom'),
      lo: hull.low - box.x, hi: hull.high - box.x, up: cluster('top'), down: cluster('bottom'),
      bodyStroke: node.strokeWidth ?? DEFAULT_STROKE_WIDTHS.node,
      pills: node.ports.flatMap(port => {
        if (port.pill === undefined || port.pill.layer === 'overlay') return [];
        const rect = port.pill.bounds;
        return [{ rect: { ...rect, x: rect.x - box.x, y: rect.y - box.y }, stroke: DEFAULT_STROKE_WIDTHS.pill }];
      }) };
  });
}

function measureGaps(model: LayoutModel, order: readonly string[]): { pairs: number[][]; max: number } {
  let max = 0;
  const pairs = order.map((a, i) => order.map((b, j) => {
    const gap = j > i ? nodeGap(model, a, b) : 0;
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

function wrapTrackInput(model: LayoutModel, order: readonly string[], lines: number, drops: readonly WrapDrop[]) {
  const tracks = drops.some(drop => drop.link.bundle !== undefined)
    || (drops.some(drop => drop.side === 'top') && drops.some(drop => drop.side === 'bottom'));
  const rowGaps = order.map((node, at) => {
    if (at < lines) return 0;
    const previous = order[at - lines]!, gap = rowGap(model, previous, node, false);
    return tracks ? Math.max(gap, trackRoomBetween(model, previous, node)) : gap;
  });
  // Both-way and bundled drops can widen the gaps between facing exits (Section 5, "Track separation").
  return { rowGaps, ...(tracks ? { trackRooms: memberTrackRooms(model, order, lines) } : {}) };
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

function planFailure(plan: WrapPlanRefusal, model: LayoutModel, order: readonly string[], source: string) {
  if (plan.reason === 'stem-blocked') return provedRefusal({
    kind: 'stem-blocked', link: plan.port.link, blocker: { kind: 'node', id: order[plan.blocker]! },
  });
  if (plan.reason === 'stem-pair' && plan.ports[0].node === plan.ports[1].node && plan.faces[0] !== plan.faces[1]) {
    const [a, b] = plan.ports, firstAbove = plan.faces[0] === 'top';
    return provedRefusal({
      kind: 'stem-pair', node: a.node, top: (firstAbove ? a : b).link, bottom: (firstAbove ? b : a).link,
      distance: plan.distance, need: plan.requiredDistance, geometry: stemPairGeometry(model.nodes[a.node]!),
    });
  }
  // Same-face pitch was checked before the plan. Other pair faults cannot be certified as one-unit refusals.
  throw new Error('lost-lines: ' + source + ' failed its preflight ' + plan.reason);
}

function chooseAutoWrap(model: LayoutModel, request: Selected, order: readonly string[], x: number, y: number,
  feedSpan: number | undefined, measure: (draft: LayoutModel, lines: number) => WrapPlanResult): Extract<WrapPlanResult, { state: 'placed' }> {
  const { source, group } = request, auto = model.wrapInput!.auto!, allowance = auto.allowances![source]!;
  const members = order.map(node => ({ node, width: model.nodes[node]!.bounds!.width, height: model.nodes[node]!.bounds!.height }));
  const readNodes = (ids: readonly string[]) => Object.fromEntries(ids.map(id => [id,
    JSON.parse(JSON.stringify(model.nodes[id])) as LayoutModel['nodes'][string]]));
  const preflight = readNodes(order), peers = cantonTitlePeers(model, model.groups[group]!);
  const choice: WrapAutoChoice = { source, members, preflight, ...(peers.length ? { titlePeers: readNodes(peers) } : {}),
    lines: 1, inset: wrapBoxInsets(model, model.groups[group]!, feedSpan), probes: [{
    lines: 1,
    seats: order.map(node => ({ node, x: model.nodes[node]!.bounds!.x - x, y: model.nodes[node]!.bounds!.y - y })),
  }] };
  const plans = new Map<number, Extract<WrapPlanResult, { state: 'placed' }>>();
  let firstFailure: ReturnType<typeof planFailure> | undefined;
  for (let lines = 2; lines <= order.length; lines++) {
    const draft = wrapRowDraft(model, model.groups[group]!);
    const plan = measure(draft, lines);
    if (plan.state === 'refused') {
      const failure = planFailure(plan, draft, order, source);
      firstFailure ??= failure;
      choice.probes.push({ lines, failure: failure.proof, ...(plan.attempt === undefined ? {} : { attempt: plan.attempt }) });
      continue;
    }
    plans.set(lines, plan);
    choice.probes.push({ lines, seats: order.map((node, at) => ({ node, x: plan.offsets[at]!, y: plan.tops[at]! })) });
  }
  if (!plans.size && firstFailure !== undefined) throw new WrapPlacementRefusal([{
    source, ...firstFailure, proof: { ...firstFailure.proof, allCounts: choice },
  }]);
  choice.lines = autoWrapChoice(choice, allowance);
  if (choice.lines === 1) throw new WrapPlacementRefusal([{ source, ...provedRefusal({ kind: 'no-gain', choice }) }]);
  model.diagnostics.push(...autoCountNotes(choice));
  request.lines = choice.lines;
  auto.choices = [...auto.choices ?? [], choice].sort(autoChoiceOrder);
  return plans.get(choice.lines)!;
}

function placeRow(model: LayoutModel, request: Selected): PlacedWrap {
  const group = model.groups[request.group]!, order = group.rowOrder!;
  const feedSpan = cantonFeedSpan(model, group, order);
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
  const boxes = order.map(id => model.nodes[id]!.bounds!);
  const x = Math.min(...boxes.map(box => box.x)), y = Math.min(...boxes.map(box => box.y));
  const units = measuredUnits(model, order, drops, y);
  const gaps = measureGaps(model, order);
  const measure = (draft: LayoutModel, lines: number): WrapPlanResult => {
    const { tops } = wrapLinesY(units, wrapFill(units.length, lines), gaps.max);
    for (const [at, id] of order.entries()) moveMember(draft, id, boxes[at]!.x, y + tops[at]!);
    rebuildNodeGeometry(draft, order, 'current');
    return wrapPlan({ units, lines, nodeGaps: gaps.pairs, ...wrapTrackInput(draft, order, lines, drops) }, request.lines === 0);
  };
  const plan = request.lines === 0 ? chooseAutoWrap(model, request, order, x, y, feedSpan, measure) : measure(model, request.lines);
  if (plan.state !== 'placed' && plan.reason !== 'stem-blocked') {
    throw new WrapPlacementRefusal([{ source: request.source, ...planFailure(plan, model, order, request.source) }]);
  }
  // An explicit blocked plan stays on the draft only. The freeze tests the complete checkpoint.
  const candidate = plan.state === 'placed' ? plan : plan.candidate;
  for (const [at, id] of order.entries()) moveMember(model, id, x + candidate.offsets[at]!, y + candidate.tops[at]!);
  rebuildNodeGeometry(model, order, 'current');
  fitRegionGroup(model, group);
  const top = lineTops(candidate.tops, request.lines);
  const result: PlacedWrap = { group: group.id, lines: request.lines, units: order.map(id => [id]),
    widths: units.map(unit => unit.width), offsets: candidate.offsets,
    tops: top.map(value => value - top[0]!),
    yOffsets: candidate.tops.map((value, at) => value - top[at % request.lines]!),
    heights: units.map(unit => unit.height), held, stems: [], ...(feedSpan === undefined ? {} : { feedSpan }) };
  result.stems = farLineDrops(result, drops).map(stemRecord);
  // Each labelled drop needs a side for its label (field ticket 28): refused here, the row keeps one line on the retry.
  const sides = labelSideFault(model, result, drops);
  if (sides !== undefined) throw new WrapPlacementRefusal([{ source: request.source, ...provedRefusal(sides) }]);
  return result;
}

function translatePlainWrap(model: LayoutModel, group: LayoutModel['groups'][string], dx: number): void {
  moveGroup(model, group, dx, 0);
  rebuildNodeGeometry(model, group.nodes, 'current');
}

function wrapRowDraft(model: LayoutModel, group: LayoutModel['groups'][string]): LayoutModel {
  const local = { ...group, bounds: { ...group.bounds! } };
  const draft = { ...model, groups: { ...model.groups, [group.id]: local }, nodes: { ...model.nodes }, labels: [...model.labels] };
  for (const id of group.nodes) {
    const node = model.nodes[id]!;
    draft.nodes[id] = { ...node, bounds: { ...node.bounds! }, ports: node.ports.map(port =>
      ({ ...port, ...(port.anchor === undefined ? {} : { anchor: { ...port.anchor } }) })) };
  }
  return draft;
}

/** A captured body uses the authored content and its own measured faces, never invented box room. */
function autoBodyHolds(model: LayoutModel, node: LayoutModel['nodes'][string] | undefined, id: string): boolean {
  const box = node?.bounds, actual = model.nodes[id];
  if (!node || node.id !== id || !box || !actual || node.strokeWidth !== actual.strokeWidth || !node.size
    || ![box.x, box.y, box.width, box.height].every(Number.isFinite) || box.width <= 0 || box.height <= 0
    || !near(box.width, node.size.width) || !near(box.height, node.size.height) || !Array.isArray(node.ports)) return false;
  const known = new Set(actual.ports.map(port => portId(port.ref)));
  for (const link of model.links) if (link.meshBus !== undefined) for (const end of [link.from, link.to]) {
    if (end.node === id) known.add(portId(end));
  }
  for (const port of node.ports) {
    const side = port?.side, anchor = port?.anchor;
    if (!port?.ref || !known.delete(portId(port.ref)) || !anchor || ![anchor.x, anchor.y].every(Number.isFinite)) return false;
    if (side === 'top' || side === 'bottom') {
      if (!near(anchor.y, box.y + (side === 'top' ? 0 : box.height))
        || belowClearance(anchor.x, box.x) || belowClearance(box.x + box.width, anchor.x)) return false;
    } else if (side === 'left' || side === 'right') {
      if (!near(anchor.x, box.x + (side === 'left' ? 0 : box.width))
        || belowClearance(anchor.y, box.y) || belowClearance(box.y + box.height, anchor.y)) return false;
    } else return false;
  }
  const measured = { ...node };
  delete measured.size;
  delete measured.sizeFloor;
  sizeNode({ ...model, stage: 'sides-two', nodes: { [id]: measured } }, id);
  return equal(node.contentInsets, measured.contentInsets) && equal(node.contentSize, measured.contentSize)
    && !belowClearance(box.width, measured.size!.width) && !belowClearance(box.height, measured.size!.height);
}

/** Bind the observed plan coordinates to the tight bounds of the measured row. */
export function autoProbeSeatsFault(model: LayoutModel, groupId: string, choice: WrapAutoChoice): string | undefined {
  const order = choice.members.map(item => item.node), group = model.groups[groupId]!, ids = new Set(order);
  if (order.some(id => !autoBodyHolds(model, choice.preflight[id], id))) return 'preflight body or port geometry differs';
  const nodes = { ...model.nodes, ...choice.titlePeers, ...choice.preflight };
  // Resolve can preserve a mesh bus on a refused row. These observations were made with the row selected.
  const links = model.links.map(link => {
    if (link.meshBus === undefined || link.attachments === undefined
      || ![link.attachments.from.node, link.attachments.to.node].some(id => ids.has(id))) return link;
    const unbussed = { ...link };
    delete unbussed.meshBus;
    if (link.from.node !== undefined && link.to.node !== undefined) unbussed.attachments = { from: link.from, to: link.to };
    return unbussed;
  });
  const measured = { ...model, nodes, links };
  const drops = wrapDropsOf(measured, groupId), origin = Math.min(...order.map(id => nodes[id]!.bounds!.y));
  const pills = wrapRowDraft(measured, group);
  rebuildNodeGeometry(pills, order, 'current');
  for (const id of order) {
    const byId = new Map(pills.nodes[id]!.ports.map(port => [portId(port.ref), port.pill]));
    if (nodes[id]!.ports.some(port => !equal(port.pill, byId.get(portId(port.ref))))) return 'preflight pill bounds differ on ' + id;
  }
  const installed = placedWrapOf(model, groupId);
  const held = heldClusters(measured, drops, false);
  for (const face of held) {
    const node = nodes[face.node]!, x = node.bounds!.x;
    const offsets = new Map(node.ports.map(port => [portId(port.ref), port.anchor?.x]));
    const standing = installed?.held.find(item => item.node === face.node && item.side === face.side);
    for (const slot of face.slots) {
      if (!near(offsets.get(slot.port) ?? Infinity, x + slot.x)) return 'preflight held port moved on ' + face.node;
      if (standing && !standing.slots.some(item => item.port === slot.port && near(item.x, slot.x))) return 'preflight differs from the held port ' + slot.port;
    }
  }
  const units = measuredUnits(measured, order, drops, origin), gaps = measureGaps(measured, order);
  const base = choice.probes[0]!;
  if (!('seats' in base)) return 'missing one-line probe';
  const x = Math.min(...order.map(id => nodes[id]!.bounds!.x));
  if (base.seats.some(seat => !near(seat.x, nodes[seat.node]!.bounds!.x - x) || !near(seat.y, nodes[seat.node]!.bounds!.y - origin))) {
    return 'one-line probe differs from its measured bodies';
  }
  for (const [at, id] of order.entries()) if (at > 0) {
    const previous = order[at - 1]!, a = nodes[previous]!.bounds!, b = nodes[id]!.bounds!;
    if (!near(b.x - a.x - a.width, rowGap(measured, previous, id, false))) {
      return 'one-line probe differs from the packed preflight spacing';
    }
  }
  // There is no bus on the measured row or later label padding. Padding and
  // the title floor are read from the same measured scene as the selector.
  const clean: LayoutModel = { ...measured, labelBands: [] };
  delete clean.labelPadding;
  delete clean.meshBuses;
  delete clean.busBands;
  const peers = cantonTitlePeers(clean, group);
  if (Object.keys(choice.titlePeers ?? {}).length !== peers.length || peers.some(id => !autoBodyHolds(model, choice.titlePeers?.[id], id))) {
    return 'invalid canton title peer geometry';
  }
  const peerCells = new Set(peers.map(id => model.document.nodes[id]!.group));
  for (const cell of peerCells) {
    const members = model.groups[cell]!.nodes, boxes = members.map(id => nodes[id]!.bounds!);
    for (const [at, a] of boxes.entries()) for (let next = at + 1; next < boxes.length; next++) {
      const b = boxes[next]!, dx = Math.max(a.x - b.x - b.width, b.x - a.x - a.width, 0);
      const dy = Math.max(a.y - b.y - b.height, b.y - a.y - a.height, 0);
      if (belowClearance(Math.hypot(dx, dy), nodeGap(clean, members[at]!, members[next]!))) {
        return 'canton title peer bodies overlap or lose their clearance';
      }
    }
  }
  const inset = wrapBoxInsets(clean, group, cantonFeedSpan(clean, group, order));
  if (!near(choice.inset.width, inset.width) || !near(choice.inset.height, inset.height) || !near(choice.inset.minWidth, inset.minWidth)) {
    return 'probe inset or title floor differs from the measured row';
  }
  for (const probe of choice.probes.slice(1)) {
    // Project the known y coordinates for readers of room. No stage, solver
    // or seat writer runs. The certificate checks these y coordinates too.
    const atProbe = { ...measured, nodes: { ...measured.nodes } };
    const tops = wrapLinesY(units, wrapFill(order.length, probe.lines), gaps.max).tops;
    for (const [at, nodeId] of order.entries()) {
      const seat = { node: nodeId, y: tops[at]! };
      const node = measured.nodes[seat.node]!, y = origin + seat.y, dy = y - node.bounds!.y;
      atProbe.nodes[seat.node] = { ...node, bounds: { ...node.bounds!, y }, ports: node.ports.map(port => ({
        ...port,
        ...(port.anchor === undefined ? {} : { anchor: { ...port.anchor, y: port.anchor.y + dy } }),
        ...(port.pill === undefined ? {} : { pill: { ...port.pill, bounds: { ...port.pill.bounds, y: port.pill.bounds.y + dy } } }),
      })) };
    }
    const input = { units, lines: probe.lines, nodeGaps: gaps.pairs, ...wrapTrackInput(atProbe, order, probe.lines, drops) };
    if ('seats' in probe) {
      if (!wrapPlanSeatsHold(input, probe.seats.map(seat => seat.x), probe.seats.map(seat => seat.y), near)) {
        return 'probe ' + probe.lines + ' differs from its tight bounds';
      }
    } else {
      const failure = wrapPlanFailure(input, probe.attempt, near);
      if (failure === undefined || !equal(planFailure(failure, atProbe, order, choice.source).proof, probe.failure)) {
        return 'probe ' + probe.lines + ' does not prove its refusal';
      }
    }
  }
  return undefined;
}

function plainWrapTrial(model: LayoutModel, group: LayoutModel['groups'][string], dx: number): LayoutModel {
  const draft = wrapRowDraft(model, group);
  translatePlainWrap(draft, draft.groups[group.id]!, dx);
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
export function placeRowWraps(model: LayoutModel, testRefusals?: ReadonlySet<string>, slotGroups?: ReadonlySet<string>): void {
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
    try { return [placeRow(model, request)]; }
    catch (error) {
      if (!(error instanceof WrapPlacementRefusal)) throw error;
      refusedRows.push(...error.refused);
      return [];
    }
  });
  if (refusedRows.length) throw new WrapPlacementRefusal(refusedRows);
  model.rowWraps = placed;
  for (const wrap of placed) if (wrap.feedSpan !== undefined) fitRegionGroup(model, model.groups[wrap.group]!);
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
    const order = slotGroups?.has(wrap.group) ? chooseWrapSlotOrder(model, wrap) : undefined;
    return order === undefined ? [] : [{ wrap, order }];
  });
  const reseated: string[] = [];
  for (const { wrap, order } of choices) {
    const boxes = wrap.units.map(([node]) => ({ ...model.nodes[node!]!.bounds! }));
    for (const { node, slot } of order.seats) {
      const box = boxes[slot]!;
      moveMember(model, node, box.x, box.y);
      wrap.units[slot] = [node];
      reseated.push(node);
    }
    wrap.slotOrder = order;
  }
  if (reseated.length) rebuildNodeGeometry(model, reseated, 'current');
}

/** Keep the rejected checkpoint, not a second copy of the geometry the predicate reads (R5). */
export function withBarTrial<T extends { proof?: WrapRefusalProof }>(model: LayoutModel, fault: T, before?: LayoutModel): T {
  const proof = fault.proof;
  if (proof === undefined || !usesBarTrial(proof)) return fault;
  const save = (snapshot: LayoutModel): SavedLayout => JSON.parse(serializeLayoutModel({ ...snapshot, runtime: { stages: [] } }));
  return { ...fault, proof: { ...proof, trial: { layout: save(model), ...(before === undefined ? {} : { before: save(before) }) } } };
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

/** One net under the writers. Compare the reserved geometry with the installed geometry, not with a new plan. */
export function validateRowWraps(model: LayoutModel, barFailure: 'invalid' | 'refuse' = 'invalid', before?: LayoutModel): void {
  const requests = model.wrapRequests?.filter((item): item is Selected => item.state === 'wrap') ?? [];
  if (!requests.length && model.rowWraps === undefined) return;
  const named = (group: string, rule: number, text: string): never => { throw new Error('lost-lines: ' + group + ' rule ' + rule + ' (' + text + ')'); };
  if (!Array.isArray(model.rowWraps) || !requests.length) named('rowWraps', 1, 'unexpected or missing record list');
  const selected = new Set(requests.map(request => request.group)), seen = new Set<string>();
  const refused: WrapPlacementRefusal['refused'] = [];
  const refuse = (request: Selected, rule: number, fault: Omit<(typeof refused)[number], 'source'>): void => {
    if (collectWrapBarFault({ source: request.source, ...fault })) return;
    if (barFailure === 'invalid') named(request.group, rule, fault.text);
    refused.push({ source: request.source, ...withBarTrial(model, fault, before) });
  };
  const free = stageReached(model.stage, 'bands') && model.rowWraps?.some(wrap => wrap?.held?.length)
    ? freeOverlayPorts(model).free : () => false;
  for (const wrap of model.rowWraps!) {
    if (wrap === null || typeof wrap !== 'object' || !selected.has(wrap.group) || seen.has(wrap.group)) named(wrap?.group ?? 'rowWraps', 1, 'unexpected or duplicate group');
    seen.add(wrap.group);
  }
  for (const request of requests) {
    const id = request.group, group = model.groups[id], wrap = placedWrapOf(model, id);
    const fail = (rule: number, text: string): never => named(id, rule, text);
    if (wrap === undefined || wrap.lines !== request.lines || request.lines < 2 || request.lines > request.units.length
      || (request.requested !== 'auto' && request.lines !== Math.min(request.units.length, request.requested))) {
      fail(1, 'missing record or wrong line count');
    }
    const { units, offsets, tops, yOffsets, widths, heights, lines, held, stems } = wrap!;
    const standing = group?.rowOrder, count = request.units.length;
    const members = new Set(request.units.flat());
    const validUnits = Array.isArray(units) && units.length === count
      && units.every(unit => Array.isArray(unit) && unit.length === 1 && typeof unit[0] === 'string');
    if (!validUnits || !Array.isArray(standing) || standing.length !== count || new Set(standing).size !== count
      || members.size !== count || standing.some(node => !members.has(node) || model.nodes[node]?.id !== node)) {
      fail(2, 'units do not match rowOrder and the request');
    }
    const order = units.flat();
    if (wrap!.slotOrder === undefined && order.some((node, at) => node !== standing![at])) fail(2, 'units do not match rowOrder');
    const slotFault = wrapSlotOrderFault(model, request, wrap!);
    if (slotFault !== undefined) fail(2, slotFault);
    const boxes = order.map(node => model.nodes[node]?.bounds);
    if (boxes.some(box => box === undefined)) fail(3, 'a unit has no bounds');
    // The writer measures the span in stage-4 row order, before any slot reseat.
    const feedSpan = cantonFeedSpan(model, group!, standing!);
    if (wrap!.feedSpan !== feedSpan || (feedSpan !== undefined && group!.bounds!.width < feedSpan - PLACEMENT_EPS)) fail(3, 'canton feed span');
    const measured = boxes as NonNullable<(typeof boxes)[number]>[];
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
    const gaps = measureGaps(model, order!);
    for (let line = 1; line < lines; line++) {
      const above = order!.filter((_, at) => at % lines === line - 1), below = order!.filter((_, at) => at % lines === line);
      const low = Math.max(...above.map(node => bottom(model.nodes[node]!.bounds!)));
      const gap = gaps.max + Math.max(...above.map(node => wrapPillReach(model, node, 'bottom')))
        + Math.max(...below.map(node => wrapPillReach(model, node, 'top')));
      if (belowClearance(top[line]! - low, gap)) fail(4, 'line ' + (line + 1) + ' does not clear the line above');
    }
    const drops = wrapDropsOf(model, id);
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
      const fault = installedWrapFault({ units: measuredUnits(model, order!, drops, top[0]!), lines, nodeGaps: gaps.pairs,
        ...wrapTrackInput(model, order!, lines, drops) },
        measured, group!.bounds!);
      if (fault?.reason === 'stem-blocked' && model.stage === 'sides-two') {
        refuse(request, 5, provedRefusal({ kind: 'stem-blocked', link: fault.port.link, blocker: { kind: 'node', id: order[fault.blocker]! } }));
        continue;
      }
      if (fault !== undefined) fail(5, fault.reason === 'spacing' ? order![fault.later]! + ' does not clear ' + order![fault.earlier]! : fault.reason);
      const installed = stageReached(model.stage, 'bars');
      const bar = wrapBarFault(model, wrap!, drops, installed ? 'installed' : 'predict');
      if (bar !== undefined) refuse(request, 7, bar);
      const overlay = bar === undefined ? beyondBarFault(model, id, drops) : undefined;
      if (overlay !== undefined) refuse(request, 5, overlay);
      continue;
    }
    for (const [j, b] of measured.entries()) for (let i = 0; i < j; i++) {
      attemptCounters.wrapCost.validatorPairs++;
      const a = measured[i]!;
      if (Math.floor(i / lines) === Math.floor(j / lines)) {
        if (b.x < a.x - PLACEMENT_EPS) fail(5, 'units are out of order in one period');
      } else if (i % lines !== j % lines || j - i === lines) {
        const gap = j - i === lines ? rowGap(model, order![i]!, order![j]!, false) : gaps.pairs[i]![j]!;
        if (belowClearance(b.x - right(a), gap)) fail(5, order![j]! + ' does not clear ' + order![i]!);
      }
    }
    if (!Array.isArray(held) || held.length || !Array.isArray(stems) || stems.length
      || model.links.some(link => link.layer === 'routed' && link.attachments !== undefined
        && [link.attachments.from.node, link.attachments.to.node].some(node => model.document.nodes[node]?.group === id))) fail(8, 'a wrap without routed ends holds a routed end, cluster or stem');
  }
  if (refused.length) throw new WrapPlacementRefusal(refused, model.stage);
}
