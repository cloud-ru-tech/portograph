import type { PortRef } from '../../model/document.js';
import { nodeTierIfAny } from './tier.js';
import { bottom } from '../../geometry/planar.js';
import { portId } from '../skeleton-graph.js';
import { standingWrapUnits, wrapUnitIndex } from '../wrap-unit.js';
import { SideHintRefusal } from '../placement-refusal.js';
import type { NormalisedDocument } from '../../model/document.js';
import type { LayoutGroup, LayoutLink, LayoutModel, PathSegment, PlacedWrap, WrapRequest } from '../../model/layout.js';
import { isCantonFrame } from './canton.js';

/** A command can keep this many failed wrap placements before it stops probing. */
export const WRAP_PROBES = 2;

/** The request whose cells include this layout group. */
export function wrapRequestOf(model: LayoutModel, group: string): WrapRequest | undefined {
  return model.wrapRequests?.find(request => request.cells.includes(group));
}

/** The budget bit matters only to a document with an auto source. */
export function hasAutoWrap(document: NormalisedDocument): boolean {
  return Object.values(document.groups).some(group => group.lines === 'auto')
    || Object.values(document.frames ?? {}).some(frame => frame.lines === 'auto');
}

export function hasKeyedWrap(document: NormalisedDocument): boolean {
  return Object.values(document.groups).some(group => group.lines !== undefined)
    || Object.values(document.frames ?? {}).some(frame => frame.lines !== undefined);
}

export function selectedWrap(model: LayoutModel, group: string): Extract<WrapRequest, { state: 'wrap' }> | undefined {
  const request = wrapRequestOf(model, group);
  return request?.state === 'wrap' ? request : undefined;
}

export function placedWrapOf(model: LayoutModel, group: string): PlacedWrap | undefined {
  return model.rowWraps?.find(wrap => wrap.group === group);
}

/** The canton that directly holds this member cell, if any. */
export function wrapCanton(model: LayoutModel, group: LayoutGroup | undefined): string | undefined {
  const frames = model.document.frames, parent = group?.frame === undefined ? undefined : frames?.[group.frame]?.parent;
  return parent !== undefined && isCantonFrame(model, parent) ? parent : undefined;
}

export function hasPlacedCantonWrap(model: LayoutModel): boolean {
  return model.rowWraps?.some(wrap => wrapCanton(model, model.groups[wrap.group]) !== undefined) === true;
}

/** The held face, when stage 5 has a cluster to reserve on it. */
export function heldFace(model: LayoutModel, node: string, side: 'top' | 'bottom'): PlacedWrap['held'][number] | undefined {
  const group = model.document.nodes[node]?.group;
  return group === undefined ? undefined : placedWrapOf(model, group)?.held.find(face => face.node === node && face.side === side);
}

/** Keyed bar bundles keep their reference on a one-line control and after a retry. */
export function wrapBundleHub(model: LayoutModel, bundle: { nodes: readonly string[] }): string | undefined {
  if (model.wrapRequests === undefined) return undefined;
  const [a, b] = bundle.nodes;
  for (const [hub, member] of [[a, b], [b, a]] as const) {
    if (hub === undefined || member === undefined) continue;
    const bar = model.document.nodes[hub]?.group, row = model.document.nodes[member]?.group;
    if (bar === undefined || row === undefined || model.document.groups[bar]?.shape !== 'bar') continue;
    const request = wrapRequestOf(model, row);
    if (request !== undefined && request.state !== 'declined') return hub;
  }
  return undefined;
}

/** A selected bundle's held member end. The bar's face stays under the bar slot writer. */
export function heldBundleMember(model: LayoutModel, bundle: { nodes: readonly string[] }): string | undefined {
  return model.rowWraps === undefined ? undefined : bundle.nodes.find(id => {
    const group = model.document.nodes[id]?.group;
    return group !== undefined && placedWrapOf(model, group)?.held.some(face => face.node === id);
  });
}

/** The reach beyond a line that the wrap plan reserves for a member's pills. */
export function wrapPillReach(model: LayoutModel, id: string, side: 'top' | 'bottom'): number {
  const node = model.nodes[id]!, box = node.bounds!;
  return Math.max(0, ...node.ports.flatMap(port => port.pill === undefined ? [] : [
    side === 'top' ? box.y - port.pill.bounds.y : bottom(port.pill.bounds) - bottom(box),
  ]));
}

export function wrapLines(placed: PlacedWrap): string[][] {
  const lines: string[][] = Array.from({ length: placed.lines }, () => []);
  placed.units.forEach((unit, at) => lines[at % placed.lines]!.push(...unit));
  return lines;
}

export function inPlacedWrap(model: LayoutModel, node: string): boolean {
  const group = model.document.nodes[node]?.group;
  return group !== undefined && placedWrapOf(model, group) !== undefined;
}

/** A link with an attached end on a placed wrap. */
export function touchesPlacedWrap(model: LayoutModel, link: LayoutLink): boolean {
  const ends = link.attachments;
  return ends !== undefined && (inPlacedWrap(model, ends.from.node) || inPlacedWrap(model, ends.to.node));
}

export function inSelectedWrap(model: LayoutModel, node: string): boolean {
  const group = model.document.nodes[node]?.group;
  return group !== undefined && selectedWrap(model, group) !== undefined;
}

export function touchesSelectedWrap(model: LayoutModel, link: LayoutLink): boolean {
  return model.wrapRequests !== undefined && link.attachments !== undefined
    && (inSelectedWrap(model, link.attachments.from.node) || inSelectedWrap(model, link.attachments.to.node));
}

type Slot = NonNullable<NonNullable<LayoutModel['freeze']>['wrapFarSlots']>[number];

/** The predicate shared by a face writer and the reader of its saved order. */
export function keepsWrapSlots(slots: readonly Pick<Slot, 'port' | 'index'>[], order: readonly PortRef[]): boolean {
  return slots.every(({ port, index }) => order[index] !== undefined && portId(order[index]!) === port);
}

function farWrapPortIds(model: LayoutModel, among?: ReadonlySet<string>): Set<string> {
  const ids = new Set<string>();
  if (!model.wrapRequests?.some(request => request.state === 'wrap')) return ids;
  for (const link of model.links) {
    if (link.layer !== 'routed' || link.attachments === undefined) continue;
    for (const [own, far] of [[link.attachments.from, link.attachments.to], [link.attachments.to, link.attachments.from]] as const) {
      const id = portId(far);
      if (among !== undefined && !among.has(id)) continue;
      const group = model.document.nodes[own.node]!.group, request = selectedWrap(model, group);
      if (request === undefined) continue;
      const wrap = placedWrapOf(model, group);
      if (wrap !== undefined) {
        if (wrap.stems.some(stem => stem.link === link.id && stem.port === portId(own))) ids.add(id);
        continue;
      }
      // Stage 5 reads its stage-4 order before the wrap stands.
      const order = model.groups[group]!.rowOrder;
      const standing = order === undefined ? undefined : standingWrapUnits(request.units, order);
      const at = standing === undefined ? -1 : wrapUnitIndex(standing, own.node);
      const a = nodeTierIfAny(model, own.node), b = nodeTierIfAny(model, far.node);
      if (at >= 0 && a !== undefined && b !== undefined && a !== b
        && (request.requested === 'auto' || at % request.lines !== (a > b ? 0 : request.lines - 1))) ids.add(id);
    }
  }
  return ids;
}

const slotsFor = (before: readonly PortRef[], owned: ReadonlySet<string>): Pick<Slot, 'port' | 'index'>[] =>
  before.flatMap((ref, index) => {
    const port = portId(ref);
    return owned.has(port) ? [{ port, index }] : [];
  });

/** A face order may move an unowned slot, but no member or far port of a far-line end. */
export function keepsWrapFarSlots(model: LayoutModel, before: readonly PortRef[], after: readonly PortRef[]): boolean {
  if (!model.wrapRequests?.some(request => request.state === 'wrap') || before.length < 2) return true;
  const changed = new Set(before.filter((ref, i) => after[i] === undefined || portId(ref) !== portId(after[i]!)).map(portId));
  return !changed.size || keepsWrapSlots(slotsFor(before, farWrapPortIds(model, changed)), after);
}

/** At the freeze, keep only the backing slots of plain hubs. The bar writer owns its own slots. */
export function readWrapFarSlots(model: LayoutModel): Slot[] {
  if (!model.rowWraps?.length) return [];
  const ids = farWrapPortIds(model);
  if (!ids.size) return [];
  return Object.values(model.nodes).flatMap(node => {
    if (model.document.groups[model.document.nodes[node.id]!.group]?.shape === 'bar') return [];
    return node.ports.flatMap(port => {
      const id = portId(port.ref), { side, engineOrder } = port;
      return ids.has(id) && (side === 'top' || side === 'bottom') && engineOrder !== undefined
        ? [{ port: id, node: node.id, side, index: engineOrder }] : [];
    });
  });
}

export function checkWrapSpans(model: LayoutModel, ids: ReadonlySet<string>): void {
  if (model.wrapRequests === undefined || !ids.size) return;
  for (const link of model.links) if (ids.has(link.id) && touchesSelectedWrap(model, link)) {
    throw new SideHintRefusal('Span hint on ' + link.id + ' touches a selected wrap', { code: 'span', owners: [link.owner] });
  }
}

/** The live corridor is relative to the installed anchors and group box, not absolute saved coordinates. */
export function stemOf(model: LayoutModel, link: LayoutLink, end: 'from' | 'to'): PathSegment | undefined {
  const ref = link.attachments?.[end];
  if (!ref) return undefined;
  const group = model.document.nodes[ref.node]?.group;
  if (group === undefined) return undefined;
  const stem = placedWrapOf(model, group)?.stems.find(item => item.link === link.id && item.port === portId(ref));
  if (!stem) return undefined;
  const from = model.nodes[ref.node]?.ports.find(port => portId(port.ref) === stem.port)?.anchor;
  const box = model.groups[group]?.bounds;
  return from && box ? { from, to: { x: from.x, y: stem.side === 'top' ? box.y : bottom(box) }, owner: link.owner } : undefined;
}

// A live snapshot can carry its command's test authority. It is never written to JSON.
const testWrapRefusals = Symbol('testWrapRefusals');
type TestModel = LayoutModel & { [testWrapRefusals]?: true };

export function acceptsTestWrapRefusals(model: LayoutModel): boolean {
  return (model as TestModel)[testWrapRefusals] === true;
}

export function markTestWrapRefusals(model: LayoutModel): void {
  Object.defineProperty(model, testWrapRefusals, { value: true });
}

export function inheritTestWrapRefusals(source: LayoutModel, snapshot: LayoutModel): void {
  if (acceptsTestWrapRefusals(source)) markTestWrapRefusals(snapshot);
}
