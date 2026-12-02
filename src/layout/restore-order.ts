import type { LayoutModel } from '../model/layout.js';
import type { SavedLayout } from '../model/model.js';
import { applyDocumentOrder, inOrder, matchOrder, orderedFrameIds, orderedGroupIds, orderedNodeIds, readDeclarationOrder,
  type DeclarationOrder } from '../model/declaration-order.js';
import { checkedOrder } from '../model/json-equality.js';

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

function legacyFrameOrder(model: LayoutModel, groupIds: readonly string[]): string[] {
  const { document } = model, frames = document.frames ?? {};
  if (model.frames?.length) return checkedOrder(model.frames.map(frame => frame.id), frames, 'Saved frames');
  const ids = orderedFrameIds(document);
  if (document.frameOrder !== undefined || document.groupOrder === undefined) return ids;

  // Stage 1 emits the rank cells of canton members in member declaration order.
  // Read each member at its first cell. Keep all other frame slots as stored.
  const parents = new Map<string, string>(), siblings = new Map<string, string[]>();
  for (const cell of groupIds) {
    const member = document.groups[cell]!.frame;
    if (member === undefined || parents.has(member)) continue;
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

function legacyOrder(model: LayoutModel): DeclarationOrder {
  const { document } = model;
  const groupIds = orderedGroupIds(document), nodeIds = orderedNodeIds(document);
  const frames = legacyFrameOrder(model, groupIds);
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

function statedOrder(model: SavedLayout, record: DeclarationOrder | undefined): DeclarationOrder {
  const { document } = model;
  const actual = record === undefined ? undefined : readDeclarationOrder(document, record, 'declarationOrder');
  const witness = document.savedOrder === undefined ? 'legacy document order' : 'document.savedOrder';
  const expected = document.savedOrder === undefined ? legacyOrder(model) : readDeclarationOrder(document, document.savedOrder, witness);
  if (actual !== undefined) for (const field of ['groups', 'nodes', 'frames'] as const) {
    matchOrder(actual[field], expected[field], `declarationOrder.${field}`, witness);
  }
  if (model.frames?.length) matchOrder(expected.frames, checkedOrder(model.frames.map(frame => frame.id), document.frames ?? {}, 'Saved frames'), 'declarationOrder.frames', 'saved frames');
  if (model.freeze?.floors !== undefined) matchOrder(expected.nodes, checkedOrder(model.freeze.floors.map(floor => floor.node), document.nodes, 'Frozen floors'), 'declarationOrder.nodes', 'frozen floors');
  return expected;
}

/** Restore the ordered maps before any replay. Keep the saved orders out of the live model. */
export function restoreDeclarationOrder(model: SavedLayout): void {
  const { document, declarationOrder } = model;
  // A caller can resolve the saved document alone. It still carries its order without a file record.
  const { groups, nodes, frames } = declarationOrder === undefined && document.savedOrder === undefined
    ? legacyOrder(model) : statedOrder(model, declarationOrder);
  applyDocumentOrder(document, { groups, nodes, frames }, 'declarationOrder');
  model.groups = inOrder(model.groups, groups);
  model.nodes = inOrder(model.nodes, nodes);
  delete model.declarationOrder;
}
