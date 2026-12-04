import type { Diagnostic, LayoutLink, LayoutModel, PlacedWrap, WrapRequest, WrapSlotOrder } from '../model/layout.js';
import type { Rect } from '../model/geometry.js';
import { keptDuoLinkIds } from '../resolve/duos.js';
import type { DuoFrames } from './duo-frame.js';
import { wrapUnitBoxes } from './wrap-unit.js';
import { wrapPillReach } from './read/lines.js';
import { bandGap, compareId, portId } from './skeleton-graph.js';
import { findPort } from './row-paths.js';
import { overlayEndpoint } from './overlay-paths.js';
import { bundleNeighboursOf, feedingRowsOf, rowOrderOf } from './reservations.js';
import { overlayCrossingPairs } from './read/crossings.js';
import { pathBends } from './objective.js';
import { PLACEMENT_EPS } from './tolerance.js';
import { chooseChordSlots, MULTI_SLOT_CHORDS, MULTI_SLOT_UNITS, type SlotChord } from './wrap-slot-search.js';

type FarFace = WrapSlotOrder['farFaces'][number];
type Selected = Extract<WrapRequest, { state: 'wrap' }>;

const faceId = ({ node, side }: Pick<FarFace, 'node' | 'side'>): string => JSON.stringify([node, side]);
export const wrapFarFaceOrder = (a: FarFace, b: FarFace): number => compareId(a.node, b.node) || compareId(a.side, b.side);
export const wrapSlotSeatOrder = (a: WrapSlotOrder['seats'][number], b: WrapSlotOrder['seats'][number]): number => compareId(a.node, b.node);
const sameOrder = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id, at) => id === b[at]);

function freeRow(model: LayoutModel, wrap: PlacedWrap): boolean {
  const group = model.groups[wrap.group], decision = group?.rowOrderDecision;
  return group !== undefined && group.flank === undefined && group.frame === undefined
    && model.document.layout?.corridorRowOrder !== false
    && (decision === undefined || (decision.rule === 'kept' && decision.pulledFrom === undefined
      && sameOrder(decision.after, group.rowOrder ?? [])))
    && bundleNeighboursOf(model.reservations, wrap.group).length === 0
    && rowOrderOf(model.reservations, 'cell', wrap.group) === undefined
    && !feedingRowsOf(model.reservations).has(wrap.group)
    && Array.isArray(wrap.held) && wrap.held.length === 0;
}

/** Author keys precede the parser order. Named ordinals count per name, so read the parser's port array by id. */
function protectedFace(model: LayoutModel, node: string, side: FarFace['side']): FarFace | undefined {
  const parsed = model.document.nodes[node];
  if (!parsed) return undefined;
  const keys = new Map(parsed.ports.map((p, index) => [portId({ ...p, node }), { order: p.order ?? Infinity, index }]));
  const ports = model.nodes[node]?.ports.filter(port => port.side === side).map(port => portId(port.ref));
  if (!ports?.length || ports.some(id => !keys.has(id))) return undefined;
  ports.sort((a, b) => {
    const one = keys.get(a)!, two = keys.get(b)!;
    return (one.order === two.order ? 0 : one.order < two.order ? -1 : 1) || one.index - two.index;
  });
  return { node, side, ports };
}

/** Check the geometry, not only engineOrder, because a trade can move an anchor. */
function wrapFarFaceHolds(model: LayoutModel, face: FarFace): boolean {
  const byId = new Map(model.nodes[face.node]?.ports.filter(port => port.side === face.side).map(port => [portId(port.ref), port]));
  if (byId.size !== face.ports.length) return false;
  let previous = -Infinity;
  for (const [at, id] of face.ports.entries()) {
    const port = byId.get(id), x = port?.anchor?.x;
    if (port?.engineOrder !== at || x === undefined || !Number.isFinite(x) || x <= previous) return false;
    previous = x;
  }
  return true;
}

interface MemberChord extends SlotChord { farGroup: string }
interface RowChords { ids: string[]; ends: MemberChord[][]; faces: FarFace[]; links: LayoutLink[]; boxes: Rect[] }

/** Read only interchangeable slots, with no cluster, between-unit routed link, lateral exit or other order owner. */
function readRow(model: LayoutModel, wrap: PlacedWrap, pending?: DuoFrames): RowChords | undefined {
  if (!freeRow(model, wrap)) return undefined;
  const boxes = wrapUnitBoxes(model, model.groups[wrap.group]!, wrap.units, pending);
  const first = wrap.units[0], size = boxes?.[0];
  if (!first || !size) return undefined;
  const near = (a: number, b: number) => Math.abs(a - b) <= PLACEMENT_EPS;
  if (wrap.units.some((unit, index) => {
    const box = boxes![index]!;
    if (unit.length !== first.length || !near(box.width, size.width) || !near(box.height, size.height)) return true;
    return unit.some((id, at) => {
      const node = model.nodes[id]!, body = node.bounds!, ref = model.nodes[first[at]!]!, baseline = ref.bounds!;
      return body.width !== baseline.width || body.height !== baseline.height || node.strokeWidth !== ref.strokeWidth
        || !near(body.x - box.x, baseline.x - size.x) || !near(body.y - box.y, baseline.y - size.y)
        || node.ports.some(port => port.pill !== undefined && (port.side === 'left' || port.side === 'right')
          && (unit.length === 1 || port.side === (at === 0 ? 'left' : 'right')))
        || !near(wrapPillReach(model, id, 'top'), wrapPillReach(model, ref.id, 'top'))
        || !near(wrapPillReach(model, id, 'bottom'), wrapPillReach(model, ref.id, 'bottom'));
    });
  })) return undefined;
  const ids = wrap.units.map(unit => unit[0]!).sort(compareId), ends = new Map(ids.map(id => [id, [] as MemberChord[]]));
  const members = new Map(wrap.units.flatMap((unit, at) => unit.map(node => [node, { id: unit[0]!, box: boxes![at]! }] as const)));
  const inner = keptDuoLinkIds(model);
  const faces = new Map<string, FarFace>(), links: LayoutLink[] = [], tier = model.groups[wrap.group]!.tier;
  for (const link of model.links) {
    const attach = link.attachments;
    if (!attach || inner.has(link.id)) continue;
    const a = members.has(attach.from.node), b = members.has(attach.to.node);
    if (!a && !b) continue;
    if (a === b || link.layer !== 'overlay' || link.meshBus !== undefined || link.bundle !== undefined || link.technique === 'stub') return undefined;
    const [own, far] = a ? [attach.from, attach.to] : [attach.to, attach.from];
    const farGroup = model.groups[model.document.nodes[far.node]?.group ?? ''], farTier = farGroup?.tier;
    if (!farGroup || tier === undefined || farTier === undefined || tier === farTier || farGroup.flank !== undefined) return undefined;
    const port = findPort(model, own), peer = findPort(model, far), ownSide = tier < farTier ? 'bottom' : 'top';
    const farSide = ownSide === 'bottom' ? 'top' : 'bottom';
    if (port?.side !== ownSide || peer?.side !== farSide) return undefined;
    const id = faceId({ node: far.node, side: farSide });
    if (!faces.has(id)) {
      const face = protectedFace(model, far.node, farSide);
      if (!face) return undefined;
      faces.set(id, face);
    }
    const from = overlayEndpoint(model.nodes[own.node], port), to = overlayEndpoint(model.nodes[far.node], peer);
    if (!from || !to) return undefined;
    const { box, id: unit } = members.get(own.node)!;
    ends.get(unit)!.push({ farGroup: farGroup.id, from: { x: from.x - box.x, y: from.y - box.y }, to });
    links.push(link);
  }
  if (ids.some(id => ends.get(id)!.length === 0)) return undefined;
  return { ids, ends: ids.map(id => ends.get(id)!), faces: [...faces.values()].sort(wrapFarFaceOrder), links, boxes: boxes! };
}

function upperBound(row: RowChords): boolean {
  return row.ends.some(ends => ends.length > 1) && (row.ids.length > MULTI_SLOT_UNITS || row.links.length > MULTI_SLOT_CHORDS);
}

/** The ordinary publication can rule out a trial. It cannot choose an assignment. */
export function wrapSlotTargets(model: LayoutModel): { groups: Set<string>; notes: Diagnostic[] } {
  const groups = new Set<string>(), notes: Diagnostic[] = [];
  for (const wrap of model.rowWraps ?? []) {
    const row = readRow(model, wrap);
    if (!row || row.faces.some(face => !wrapFarFaceHolds(model, face)) || chordPairs(row.links) === 0) continue;
    if (upperBound(row)) {
      notes.push({ stage: 'placement', severity: 'info', code: 'ROW_WRAP_SLOT_SEARCH_LIMIT', owners: [{ kind: 'group', id: wrap.group }],
        message: 'Keep slot order of ' + wrap.group + ': the search allows at most ' + MULTI_SLOT_UNITS + ' units and ' + MULTI_SLOT_CHORDS + ' chords.' });
    } else groups.add(wrap.group);
  }
  return { groups, notes };
}

const chordPairs = (links: readonly LayoutLink[]): number =>
  overlayCrossingPairs(links.filter(link => pathBends(link) === 0).map(link => link.path!.segments));

/** Forecast the far group translations. The face offsets and the current sibling order stay fixed. */
function forecast(model: LayoutModel, row: RowChords, centre: number): Map<string, number> {
  const byTier = new Map<number, Set<string>>(), out = new Map<string, number>();
  for (const ends of row.ends) for (const { farGroup } of ends) {
    const tier = model.groups[farGroup]!.tier!, set = byTier.get(tier) ?? new Set<string>();
    set.add(farGroup);
    byTier.set(tier, set);
  }
  const gap = bandGap(model);
  for (const ids of byTier.values()) {
    const groups = [...ids].map(id => model.groups[id]!).sort((a, b) => a.bounds!.x - b.bounds!.x || compareId(a.id, b.id));
    const width = groups.reduce((sum, group) => sum + group.bounds!.width, gap * (groups.length - 1));
    let x = centre - width / 2;
    for (const group of groups) {
      out.set(group.id, x - group.bounds!.x);
      x += group.bounds!.width + gap;
    }
  }
  return out;
}

/** Stage 5 selects from the slots that the wrap plan already reserves. No geometry writer runs in the search. */
export function chooseWrapSlotOrder(model: LayoutModel, wrap: PlacedWrap, pending?: DuoFrames): WrapSlotOrder | undefined {
  const row = readRow(model, wrap, pending);
  if (!row || upperBound(row) || row.faces.some(face => !wrapFarFaceHolds(model, face))) return undefined;
  const before = wrap.units.map(unit => unit[0]!), slots = row.boxes;
  const centre = slots.reduce((sum, slot) => sum + slot.x + slot.width / 2, 0) / slots.length;
  const dx = forecast(model, row, centre);
  const chords = (member: number, slot: number): SlotChord[] => {
    const box = slots[slot]!;
    return row.ends[member]!.map(({ from, to, farGroup }) => ({
      from: { x: box.x + from.x, y: box.y + from.y }, to: { x: to.x + dx.get(farGroup)!, y: to.y },
    }));
  };
  const old = new Map(before.map((id, at) => [id, at]));
  const chosen = chooseChordSlots(row.ids.map(id => old.get(id)!), row.ends.every(ends => ends.length === 1), chords);
  return chosen === undefined ? undefined : {
    seats: row.ids.map((node, at) => ({ node, slot: chosen[at]! })),
    farFaces: row.faces,
  };
}

/** One predicate for stage 5, later writers and restore. Geometry checks then use this slot order. */
export function wrapSlotOrderFault(model: LayoutModel, request: Selected, wrap: PlacedWrap): string | undefined {
  const record = wrap.slotOrder;
  if (record === undefined) return undefined;
  if (!record || !Array.isArray(record.seats) || !Array.isArray(record.farFaces)) return 'invalid slot order record';
  const row = readRow(model, wrap);
  if (!row || upperBound(row)) return 'this row cannot reserve a slot order';
  const members = new Set(request.units.map(unit => unit[0]!)), faces = new Map(row.faces.map(face => [faceId(face), face]));
  const seen = new Set<string>(), slots = new Set<number>();
  for (const seat of record.seats) {
    if (!seat || !members.has(seat.node) || model.nodes[seat.node]?.id !== seat.node || seen.has(seat.node)) {
      return 'unexpected or duplicate seat for ' + seat?.node;
    }
    if (!Number.isInteger(seat.slot) || seat.slot < 0 || seat.slot >= members.size || slots.has(seat.slot)
      || wrap.units[seat.slot]?.[0] !== seat.node) return 'slot bijection fails for ' + seat.node;
    seen.add(seat.node); slots.add(seat.slot);
  }
  for (const node of members) if (!seen.has(node)) return 'missing slot for ' + node;
  if (sameOrder(wrap.units.flat(), model.groups[wrap.group]!.rowOrder ?? [])) return 'the stage-4 slots need no new record';
  for (const face of record.farFaces) {
    const key = face ? faceId(face) : '', expected = faces.get(key);
    if (!expected || !Array.isArray(face.ports) || !sameOrder(expected.ports, face.ports) || !wrapFarFaceHolds(model, face)) {
      return 'unexpected, duplicate or changed far face ' + key;
    }
    faces.delete(key);
  }
  if (faces.size) return 'missing far face ' + faces.keys().next().value;
  return undefined;
}

/** A change must clear chord pairs of each changed row under the same protected face sequence. */
export function keptWrapSlotImprovement(base: LayoutModel, next: LayoutModel): boolean {
  const before = new Map(base.rowWraps?.map(wrap => [wrap.group, wrap]));
  const wraps = next.rowWraps ?? [];
  if (before.size !== wraps.length || wraps.some(wrap => before.get(wrap.group)?.lines !== wrap.lines)) return false;
  const byId = new Map(next.links.map(link => [link.id, link]));
  const chosen = wraps.filter(wrap => wrap.slotOrder !== undefined);
  return chosen.length > 0 && chosen.every(wrap => {
    if (!wrap.slotOrder!.farFaces.every(face => wrapFarFaceHolds(base, face) && wrapFarFaceHolds(next, face))) return false;
    const row = readRow(base, before.get(wrap.group)!);
    if (!row) return false;
    const trialLinks = row.links.flatMap(link => byId.get(link.id) ?? []);
    return trialLinks.length === row.links.length && chordPairs(trialLinks) < chordPairs(row.links);
  });
}
