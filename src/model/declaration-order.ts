import type { NormalisedDocument } from './document.js';
import { checkedOrder, equal } from './json-equality.js';

/** Orders in the file only. The live model and its layout snapshot do not carry this record. */
export interface DeclarationOrder {
  groups: string[];
  nodes: string[];
  frames: string[];
}

export type SavedDocument = NormalisedDocument & { savedOrder?: DeclarationOrder };

function orderRecord(value: unknown, field: string): Partial<Record<keyof DeclarationOrder, unknown>> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Invalid ${field} record`);
  return value;
}

export function readDeclarationOrder(document: NormalisedDocument, record: unknown, field: string): DeclarationOrder {
  const order = orderRecord(record, field);
  return {
    groups: checkedOrder(order.groups, document.groups, `${field}.groups`),
    nodes: checkedOrder(order.nodes, document.nodes, `${field}.nodes`),
    frames: checkedOrder(order.frames, document.frames ?? {}, `${field}.frames`),
  };
}

export function matchOrder(actual: readonly string[], expected: readonly string[], field: string, witness: string): void {
  const mismatch = actual.findIndex((id, at) => id !== expected[at]);
  if (mismatch !== -1) throw new Error(`${field} contradicts ${witness}: expected ID ${expected[mismatch]}, found ${actual[mismatch]}`);
}

function orderedIds(document: SavedDocument, field: keyof DeclarationOrder, explicitField: 'groupOrder' | 'nodeOrder' | 'frameOrder'): string[] {
  const map = document[field] ?? {};
  const explicit = document[explicitField];
  const witness = `document.${explicitField}`;
  const stated = explicit === undefined ? undefined : checkedOrder(explicit, map, witness);
  if (document.savedOrder === undefined) return stated ?? (field === 'frames' ? legacyFrameIds(document) : Object.keys(map));
  const fieldPath = `document.savedOrder.${field}`;
  const order = checkedOrder(orderRecord(document.savedOrder, 'document.savedOrder')[field], map, fieldPath);
  if (stated !== undefined) matchOrder(order, stated, fieldPath, witness);
  return order;
}

/** Read group declaration order from the saved document when it carries an order record. */
export const orderedGroupIds = (document: SavedDocument): string[] => orderedIds(document, 'groups', 'groupOrder');

/** Read node declaration order from the saved document when it carries an order record. */
export const orderedNodeIds = (document: SavedDocument): string[] => orderedIds(document, 'nodes', 'nodeOrder');

/** An array-index key takes its numeric position in the 0.4.1 frame map. */
function isArrayIndex(id: string): boolean {
  const index = Number(id);
  return Number.isInteger(index) && index >= 0 && index < 0xffffffff && String(index) === id;
}

/** Recover only the string-key sibling slots that the legacy rank cells establish. */
function legacyFrameIds(document: SavedDocument): string[] {
  const frames = document.frames ?? {}, ids = Object.keys(frames);
  if (ids.length === 0 || document.groupOrder === undefined) return ids;
  // Stage 1 emits the rank cells of canton members in member declaration order.
  // Read each member at its first cell. Keep array-index keys in their legacy positions.
  const parents = new Map<string, string>(), siblings = new Map<string, string[]>();
  for (const cell of orderedGroupIds(document)) {
    const member = document.groups[cell]!.frame;
    if (member === undefined || isArrayIndex(member) || parents.has(member)) continue;
    const frame = frames[member], parent = frame?.parent;
    if (frame === undefined || parent === undefined || frames[parent]?.kind !== 'canton' || !frame.cells.includes(cell)) continue;
    parents.set(member, parent);
    const order = siblings.get(parent) ?? [];
    order.push(member);
    siblings.set(parent, order);
  }
  const members = new Map([...siblings].map(([parent, order]) => [parent, order.values()]));
  return ids.map(id => {
    const parent = parents.get(id);
    return parent === undefined ? id : members.get(parent)!.next().value!;
  });
}

/** Read recorded frame order, or recover the sibling order a legacy document establishes. */
export const orderedFrameIds = (document: SavedDocument): string[] => orderedIds(document, 'frames', 'frameOrder');

export function inOrder<T>(map: Record<string, T>, order: readonly string[]): Record<string, T> {
  const ids = [...new Set([...order, ...Object.keys(map)])].filter(id => Object.hasOwn(map, id));
  return equal(Object.keys(map), ids) ? map : Object.fromEntries(ids.map(id => [id, map[id]!]));
}

/** Apply checked file order before any stage reads the document. */
export function applyDocumentOrder(document: SavedDocument, { groups, nodes, frames }: DeclarationOrder, field: string): void {
  if (document.groupOrder !== undefined) matchOrder(groups, checkedOrder(document.groupOrder, document.groups, 'document.groupOrder'), `${field}.groups`, 'document.groupOrder');
  if (document.nodeOrder !== undefined) matchOrder(nodes, checkedOrder(document.nodeOrder, document.nodes, 'document.nodeOrder'), `${field}.nodes`, 'document.nodeOrder');
  if (document.frameOrder !== undefined) matchOrder(frames, checkedOrder(document.frameOrder, document.frames ?? {}, 'document.frameOrder'), `${field}.frames`, 'document.frameOrder');
  document.groups = inOrder(document.groups, groups);
  document.nodes = inOrder(document.nodes, nodes);
  if (document.frames !== undefined) document.frames = inOrder(document.frames, frames);
  // Integer-like keys enumerate in numeric order even when their declaration order differs.
  if (document.groupOrder === undefined && !equal(Object.keys(document.groups), groups)) document.groupOrder = groups;
  if (document.nodeOrder === undefined && !equal(Object.keys(document.nodes), nodes)) document.nodeOrder = nodes;
  // Explicit file or placed frame order must also survive the legacy cell-order reader.
  if (document.frameOrder === undefined && !equal(legacyFrameIds(document), frames)) document.frameOrder = frames;
  delete document.savedOrder;
}
