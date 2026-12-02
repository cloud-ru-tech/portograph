import type { NormalisedDocument } from '../../model/document.js';
import type { LayoutLink, LayoutModel, PlacedWrap, WrapRequest } from '../../model/layout.js';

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

/** The held face, when stage 5 has a cluster to reserve on it. */
export function heldFace(model: LayoutModel, node: string, side: 'top' | 'bottom'): PlacedWrap['held'][number] | undefined {
  const group = model.document.nodes[node]?.group;
  return group === undefined ? undefined : placedWrapOf(model, group)?.held.find(face => face.node === node && face.side === side);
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
