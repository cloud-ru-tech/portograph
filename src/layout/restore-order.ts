import type { LayoutModel } from '../model/layout.js';
import type { DeclarationOrder, SavedLayout } from '../model/model.js';
import { orderedGroupIds, orderedNodeIds } from '../model/model.js';
import { equal } from '../model/json-equality.js';

function checkedOrder(value: unknown, map: Record<string, unknown>, field: string): string[] {
  if (!Array.isArray(value)) throw new Error(`${field} must be a list of IDs`);
  const seen = new Set<string>();
  for (const id of value as unknown[]) {
    if (typeof id !== 'string' || !Object.hasOwn(map, id)) throw new Error(`${field} names an unexpected ID ${JSON.stringify(id)}`);
    if (seen.has(id)) throw new Error(`${field} repeats ID ${id}`);
    seen.add(id);
  }
  for (const id of Object.keys(map)) if (!seen.has(id)) throw new Error(`${field} omits ID ${id}`);
  return [...seen];
}

/** Keep map keys where they agree with the saved pairs. Move only the predecessors a pair requires. */
function fromPrecedence(ids: string[], chains: readonly (readonly string[])[], field: string): string[] {
  const index = new Map(ids.map((id, at) => [id, at]));
  const before = new Map<string, Set<string>>();
  let conflict = false;
  for (const chain of chains) for (let at = 1; at < chain.length; at++) {
    const first = chain[at - 1]!, second = chain[at]!;
    if (first === second) continue; // A bundle can link a node to itself.
    if (!index.has(first) || !index.has(second)) continue; // Semantic replay checks the records themselves.
    conflict ||= index.get(first)! > index.get(second)!;
    const parents = before.get(second) ?? new Set<string>();
    parents.add(first);
    before.set(second, parents);
  }
  if (!conflict) return ids;
  const order: string[] = [], active = new Set<string>(), done = new Set<string>();
  for (const root of ids) {
    const pending = [{ id: root, expanded: false }];
    while (pending.length) {
      const { id, expanded } = pending.pop()!;
      if (done.has(id)) continue;
      if (expanded) {
        active.delete(id);
        done.add(id);
        order.push(id);
      } else {
        if (active.has(id)) throw new Error(`${field} has conflicting saved pairs at ${id}`);
        active.add(id);
        pending.push({ id, expanded: true });
        // The last key among unrelated predecessors is their saved map order.
        const parents = [...(before.get(id) ?? [])].sort((a, b) => index.get(b)! - index.get(a)!);
        for (const parent of parents) pending.push({ id: parent, expanded: false });
      }
    }
  }
  return order;
}

/** The expansion walks each group endpoint in node declaration order to number its links. */
function expandedNodeOrders(model: LayoutModel): string[][] {
  const expansions = new Map<number, { order: number; from: string; to: string }[]>();
  for (const link of model.links) {
    const source = model.document.links[link.sourceIndex];
    if (source === undefined || (source.from.group === undefined && source.to.group === undefined)
      || link.attachments === undefined) continue;
    const prefix = `link-${link.sourceIndex + 1}-`;
    const order = link.id.startsWith(prefix) ? Number(link.id.slice(prefix.length)) : 0;
    if (!Number.isSafeInteger(order) || order < 1) continue;
    const entries = expansions.get(link.sourceIndex) ?? [];
    entries.push({ order, from: link.attachments.from.node, to: link.attachments.to.node });
    expansions.set(link.sourceIndex, entries);
  }
  return [...expansions].flatMap(([sourceIndex, entries]) => {
    // The final key is the member number assigned by expandEndpoints, not a stored array index.
    entries.sort((a, b) => a.order - b.order);
    const source = model.document.links[sourceIndex]!;
    return (['from', 'to'] as const).flatMap(end => source[end].group === undefined
      ? [] : [[...new Set(entries.map(entry => entry[end]))]]);
  });
}

function legacyOrder(model: LayoutModel): DeclarationOrder {
  const { document } = model;
  const frames = model.frames?.length
    ? checkedOrder(model.frames.map(frame => frame.id), document.frames ?? {}, 'Saved frames')
    : Object.keys(document.frames ?? {});
  const groupIds = orderedGroupIds(document), nodeIds = orderedNodeIds(document);
  // Resolve orders an expanded group endpoint by its first cell. A plain endpoint keeps its ID.
  const groupKey = (id: string): string => document.frames?.[id]?.cells[0] ?? id;
  // expectedBands lists the plain titles in document order before it adds canton titles.
  const titledGroups = model.labelBands.filter(band => band.host === undefined
    && Object.hasOwn(document.groups, band.group) && document.groups[band.group]!.frame === undefined).map(band => band.group);
  const groups = document.groupOrder ?? fromPrecedence(groupIds, [
    titledGroups, ...model.groupLinks.map(link => link.groups.map(groupKey)),
  ], 'Group order');
  const nodes = document.nodeOrder ?? (model.freeze?.floors === undefined
    ? fromPrecedence(nodeIds, [
      ...Object.values(model.groups).map(group => group.nodes),
      ...model.bundles.map(bundle => bundle.nodes),
      ...expandedNodeOrders(model),
      // The stage-1 mesh search lists the clique in declaration order.
      ...(model.meshBuses ?? []).map(bus => bus.nodes),
    ], 'Node order')
    : checkedOrder(model.freeze.floors.map(floor => floor.node), document.nodes, 'Frozen floors'));
  return { groups, nodes, frames };
}

function readOrder(document: LayoutModel['document'], record: DeclarationOrder, field: string): DeclarationOrder {
  if (record === null || typeof record !== 'object' || Array.isArray(record)) throw new Error(`Invalid ${field} record`);
  return {
    groups: checkedOrder(record.groups, document.groups, `${field}.groups`),
    nodes: checkedOrder(record.nodes, document.nodes, `${field}.nodes`),
    frames: checkedOrder(record.frames, document.frames ?? {}, `${field}.frames`),
  };
}

function matchOrder(actual: readonly string[], expected: readonly string[], field: string, witness: string): void {
  const mismatch = actual.findIndex((id, at) => id !== expected[at]);
  if (mismatch !== -1) throw new Error(`${field} contradicts ${witness}: expected ID ${expected[mismatch]}, found ${actual[mismatch]}`);
}

function statedOrder(model: SavedLayout, record: DeclarationOrder | undefined): DeclarationOrder {
  const { document } = model;
  const actual = record === undefined ? undefined : readOrder(document, record, 'declarationOrder');
  const witness = document.savedOrder === undefined ? 'legacy document order' : 'document.savedOrder';
  const expected = document.savedOrder === undefined ? legacyOrder(model) : readOrder(document, document.savedOrder, witness);
  if (actual !== undefined) for (const field of ['groups', 'nodes', 'frames'] as const) {
    matchOrder(actual[field], expected[field], `declarationOrder.${field}`, witness);
  }
  if (document.groupOrder !== undefined) matchOrder(expected.groups, checkedOrder(document.groupOrder, document.groups, 'document.groupOrder'), 'declarationOrder.groups', 'document.groupOrder');
  if (document.nodeOrder !== undefined) matchOrder(expected.nodes, checkedOrder(document.nodeOrder, document.nodes, 'document.nodeOrder'), 'declarationOrder.nodes', 'document.nodeOrder');
  if (model.frames?.length) matchOrder(expected.frames, checkedOrder(model.frames.map(frame => frame.id), document.frames ?? {}, 'Saved frames'), 'declarationOrder.frames', 'saved frames');
  if (model.freeze?.floors !== undefined) matchOrder(expected.nodes, checkedOrder(model.freeze.floors.map(floor => floor.node), document.nodes, 'Frozen floors'), 'declarationOrder.nodes', 'frozen floors');
  return expected;
}

function inOrder<T>(map: Record<string, T>, order: readonly string[]): Record<string, T> {
  const ids = [...new Set([...order, ...Object.keys(map)])].filter(id => Object.hasOwn(map, id));
  return equal(Object.keys(map), ids) ? map : Object.fromEntries(ids.map(id => [id, map[id]!]));
}

/** Restore the ordered maps before any replay. Keep the saved orders out of the live model. */
export function restoreDeclarationOrder(model: SavedLayout): void {
  const { document, declarationOrder } = model;
  // A caller can resolve the saved document alone. It still carries its order without a file record.
  const { groups, nodes, frames } = declarationOrder === undefined && document.savedOrder === undefined
    ? legacyOrder(model) : statedOrder(model, declarationOrder);
  document.groups = inOrder(document.groups, groups);
  document.nodes = inOrder(document.nodes, nodes);
  if (document.frames !== undefined) document.frames = inOrder(document.frames, frames);
  // Integer-like keys enumerate in numeric order even when their declaration order differs.
  if (!equal(orderedGroupIds(document), groups)) document.groupOrder = groups;
  if (!equal(orderedNodeIds(document), nodes)) document.nodeOrder = nodes;
  model.groups = inOrder(model.groups, groups);
  model.nodes = inOrder(model.nodes, nodes);
  delete model.declarationOrder;
  delete document.savedOrder;
}
