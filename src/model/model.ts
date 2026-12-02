import type { NormalisedDocument, NormalisedPort, PortRef } from './document.js';
import type { LayoutGroup, LayoutModel, LayoutNode, LayoutPort } from './layout.js';
import { applyDocumentOrder, orderedFrameIds, orderedGroupIds, orderedNodeIds, readDeclarationOrder,
  type DeclarationOrder, type SavedDocument } from './declaration-order.js';

export { orderedFrameIds, orderedGroupIds, orderedNodeIds } from './declaration-order.js';

/**
 * What M1 really does with a technique it records but does not apply. A `stub` becomes a drawn line
 * again, so it falls back to routed. A `group-link` is drawn as its members, each on the layer its
 * own family chose — aggregation says how many lines stand for the set, never which layer draws
 * them (stress ticket 23) — so naming a layer here would be wrong for an overlay set.
 */
export function unsupportedMessage(technique: 'stub' | 'group-link'): string {
  return technique === 'stub' ? 'A stub link is drawn as a routed link' : 'A group-link is drawn as its member links';
}

function serialize(value: unknown): string {
  return JSON.stringify(value, (_key, field: unknown) => {
    if (typeof field === 'number' && !Number.isFinite(field)) {
      throw new Error('Layout JSON requires finite numbers');
    }
    return field;
  }, 2);
}

function portReference(node: string, port: NormalisedPort): PortRef {
  return port.anonymous
    ? { node, anonymous: true, ordinal: port.ordinal }
    : { node, name: port.name, ordinal: port.ordinal };
}

/** The cells of a frame and of every frame below it (a canton holds member frames, a member its child frames). */
export function frameSubtreeCells(document: NormalisedDocument, id: string): string[] {
  // Index children once per call, in frame declaration order.
  const frames = document.frames ?? {}, childrenOf = new Map<string, string[]>();
  for (const child of orderedFrameIds(document)) {
    const parent = frames[child]!.parent;
    if (parent === undefined) continue;
    const list = childrenOf.get(parent);
    if (list) list.push(child);
    else childrenOf.set(parent, [child]);
  }
  const below = (frame: string): string[] => [...(frames[frame]?.cells ?? []), ...(childrenOf.get(frame) ?? []).flatMap(below)];
  return below(id);
}

/**
 * The nodes of a group as a link endpoint names it. A group that stage 1 replaced by rank cells is no
 * longer in `groups`; its frame (`document.frames`) lists its cells and the cells of its children.
 */
export function groupNodeIds(model: LayoutModel, id: string): string[] {
  const group = model.groups[id];
  if (group !== undefined) return group.nodes;
  const cells = frameSubtreeCells(model.document, id);
  const nodes = new Set(cells.flatMap(cell => model.groups[cell]?.nodes ?? []));
  return orderedNodeIds(model.document).filter(node => nodes.has(node));
}

/** Wrap validated stage-0 output without performing resolution or placement. */
export function createLayoutModel(input: NormalisedDocument): LayoutModel {
  const document = JSON.parse(serialize(input)) as SavedDocument;
  if (document.savedOrder !== undefined) {
    applyDocumentOrder(document, readDeclarationOrder(document, document.savedOrder, 'document.savedOrder'), 'document.savedOrder');
  } else if (document.frameOrder !== undefined) orderedFrameIds(document);
  // A canton entry (docs/design/canton-groups.md) stays in `document.groups` until stage 1 expands it into a frame, but it
  // is no layout group: it has no tier, no node and no box.
  const groups = Object.fromEntries(orderedGroupIds(document).flatMap(id => {
    const group = document.groups[id];
    if (group === undefined) throw new Error(`Missing group ${id}`);
    if (group.members !== undefined) return [];
    const layoutGroup: LayoutGroup = {
      id, owner: { kind: 'group', id }, layer: 'routed', nodes: [],
    };
    if (group.tier !== undefined) layoutGroup.tier = group.tier;
    if (group.frame !== undefined) layoutGroup.frame = group.frame;
    if (group.align !== undefined) layoutGroup.flank = { align: group.align, of: group.of };
    return [[id, layoutGroup]];
  }));
  const nodes = Object.fromEntries(orderedNodeIds(document).map(id => {
    const node = document.nodes[id];
    if (node === undefined) throw new Error(`Missing node ${id}`);
    const ports = node.ports.map(port => {
      const layoutPort: LayoutPort = {
        ref: portReference(id, port), owner: { kind: 'node', id }, layer: 'routed',
      };
      if (port.class !== undefined) layoutPort.class = port.class;
      if (port.side !== undefined) layoutPort.side = port.side;
      if (port.order !== undefined) layoutPort.authorOrder = port.order;
      return layoutPort;
    });
    const layoutNode: LayoutNode = { id, owner: { kind: 'group', id: node.group }, layer: 'routed', ports };
    if (node.size !== undefined) layoutNode.sizeFloor = { ...node.size };
    const group = groups[node.group];
    if (!Object.hasOwn(groups, node.group) || group === undefined) {
      throw new Error(`Node ${id} references missing group ${node.group}`);
    }
    group.nodes.push(id);
    return [id, layoutNode];
  }));
  const model: LayoutModel = {
    document, stage: 'normalised', groups, nodes,
    // `link-<n>` names a link by its place in `document.links`, which is the parser's canonical order (`canonicalLinkOrder`, ticket
    // DR-04), never the place the author wrote it in.
    links: document.links.map((link, sourceIndex) => ({
      id: `link-${sourceIndex + 1}`, sourceIndex,
      owner: { kind: 'link', id: `link-${sourceIndex + 1}` },
      from: { ...link.from }, to: { ...link.to },
    })),
    tierBands: [], regions: [], labels: [], lanes: [], bundles: [], junctions: [],
    labelBands: [], barDrops: [], groupLinks: [], obstacles: [], diagnostics: [],
    runtime: { stages: [] },
  };
  // Derived by `rebuildFrames` once cells have boxes; the key exists from the start so its place in the JSON is fixed.
  if (document.frames !== undefined) model.frames = [];
  return model;
}

export type SavedLayout = LayoutModel & {
  declarationOrder?: DeclarationOrder;
  document: SavedDocument;
};

/** Preserve declaration order even when a JSON writer sorts the object keys. */
export function serializeLayoutModel(model: LayoutModel): string {
  const { document } = model;
  const declarationOrder: DeclarationOrder = {
    groups: orderedGroupIds(document), nodes: orderedNodeIds(document), frames: orderedFrameIds(document),
  };
  // The document keeps its own witness. Restore checks the separate file record against it.
  return serialize({ ...model, document: { ...document, savedOrder: declarationOrder }, declarationOrder });
}

/** Snapshot only reproducible model data; timings remain available in full layout JSON. */
export function serializeLayoutSnapshot(model: LayoutModel): string {
  const { runtime: _runtime, ...snapshot } = model;
  void _runtime;
  return serialize(snapshot);
}
