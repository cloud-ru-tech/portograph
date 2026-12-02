import type { NormalisedDocument } from '../../model/document.js';
import type { LayoutModel, PlacedWrap, WrapRequest } from '../../model/layout.js';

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

let testRuns = 0;

/** Refusals of kind test are accepted only while a test layout uses the option. */
export function openWrapRefusalTests(on: boolean): () => void {
  if (!on) return () => {};
  testRuns++;
  return () => { testRuns--; };
}

export function acceptsTestWrapRefusals(): boolean { return testRuns > 0; }
