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

function legacyOrder(model: LayoutModel): DeclarationOrder {
  const { document } = model;
  const frames = model.frames?.length
    ? checkedOrder(model.frames.map(frame => frame.id), document.frames ?? {}, 'Saved frames')
    : Object.keys(document.frames ?? {});
  const groupIds = orderedGroupIds(document), nodeIds = orderedNodeIds(document);
  if (model.stage === 'normalised') return { groups: groupIds, nodes: nodeIds, frames };
  // Resolve orders an expanded group endpoint by its first cell. A plain endpoint keeps its ID.
  const groupKey = (id: string): string => document.frames?.[id]?.cells[0] ?? id;
  const groups = document.groupOrder ?? fromPrecedence(groupIds, model.groupLinks.map(link => link.groups.map(groupKey)), 'Group order');
  const nodes = document.nodeOrder ?? (model.freeze?.floors === undefined
    ? fromPrecedence(nodeIds, [...Object.values(model.groups).map(group => group.nodes), ...model.bundles.map(bundle => bundle.nodes)], 'Node order')
    : checkedOrder(model.freeze.floors.map(floor => floor.node), document.nodes, 'Frozen floors'));
  return { groups, nodes, frames };
}

function statedOrder(model: LayoutModel, record: DeclarationOrder): DeclarationOrder {
  if (record === null || typeof record !== 'object' || Array.isArray(record)) throw new Error('Invalid declarationOrder record');
  const { document } = model;
  const groups = checkedOrder(record.groups, document.groups, 'declarationOrder.groups');
  const nodes = checkedOrder(record.nodes, document.nodes, 'declarationOrder.nodes');
  const frames = checkedOrder(record.frames, document.frames ?? {}, 'declarationOrder.frames');
  if (document.groupOrder !== undefined && !equal(groups, document.groupOrder)) throw new Error('declarationOrder.groups contradicts document.groupOrder');
  if (document.nodeOrder !== undefined && !equal(nodes, document.nodeOrder)) throw new Error('declarationOrder.nodes contradicts document.nodeOrder');
  return { groups, nodes, frames };
}

function inOrder<T>(map: Record<string, T>, order: readonly string[]): Record<string, T> {
  const ids = [...new Set([...order, ...Object.keys(map)])].filter(id => Object.hasOwn(map, id));
  return equal(Object.keys(map), ids) ? map : Object.fromEntries(ids.map(id => [id, map[id]!]));
}

/** Restore the ordered maps before any replay. Keep the saved orders out of the live model. */
export function restoreDeclarationOrder(model: SavedLayout): void {
  const { document, declarationOrder } = model;
  const { groups, nodes, frames } = declarationOrder === undefined ? legacyOrder(model) : statedOrder(model, declarationOrder);
  document.groups = inOrder(document.groups, groups);
  document.nodes = inOrder(document.nodes, nodes);
  if (document.frames !== undefined) document.frames = inOrder(document.frames, frames);
  // Integer-like keys enumerate in numeric order even when their declaration order differs.
  if (!equal(orderedGroupIds(document), groups)) document.groupOrder = groups;
  if (!equal(orderedNodeIds(document), nodes)) document.nodeOrder = nodes;
  model.groups = inOrder(model.groups, groups);
  model.nodes = inOrder(model.nodes, nodes);
  delete model.declarationOrder;
}
