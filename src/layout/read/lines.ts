import type { NormalisedDocument } from '../../model/document.js';
import type { LayoutModel, WrapRequest } from '../../model/layout.js';

/** The request whose cells include this layout group. */
export function wrapRequestOf(model: LayoutModel, group: string): WrapRequest | undefined {
  return model.wrapRequests?.find(request => request.cells.includes(group));
}

/** The budget bit matters only to a document with an auto source. */
export function hasAutoWrap(document: NormalisedDocument): boolean {
  return Object.values(document.groups).some(group => group.lines === 'auto')
    || Object.values(document.frames ?? {}).some(frame => frame.lines === 'auto');
}
