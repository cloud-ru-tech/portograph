import { duoFrames } from '../layout/duo-frame.js';
import type { Bundle, Junction, Layer, LayoutLabel, LayoutLink, LayoutModel, LayoutPort, MeshBus, PathSegment, PortRef, Rect } from '../model/index.js';
import { type Area, areaInside, areaOverlap, isOriented } from '../geometry/oriented.js';
import { frameSubtreeCells } from '../model/index.js';
import { readCache } from '../model/read-cache.js';
import { isRoutedChord } from '../layout/frame-paths.js';
import { pathEnd } from '../layout/path-end.js';
import { authoredChord, junctionBranch } from '../layout/authored-junction.js';
import { endPort } from '../layout/approach.js';
import { DEFAULT_STROKE_WIDTHS, linkStrokeWidth } from '../theme/geometry.js';
import { EPS, bottom, contains, horizontal, length, near, pointRect, right, samePoint, vertical } from './geometry.js';
import type { Point } from '../model/geometry.js';

export interface Segment { segment: PathSegment; link: LayoutLink; index: number; stroke: number }
export const refEqual = (a: PortRef, b: PortRef): boolean => a.node === b.node && a.ordinal === b.ordinal && a.name === b.name && a.anonymous === b.anonymous;
/** Exactly the identity `refEqual` compares, as one map key, so an index can replace a scan. */
export const refKey = (ref: PortRef): string => JSON.stringify([ref.node, ref.ordinal ?? null, ref.name ?? null, ref.anonymous ?? null]);
export const endpoints = (link: LayoutLink): { from: PortRef; to: PortRef } => {
  if (link.attachments) return link.attachments;
  if (link.from.node !== undefined && link.to.node !== undefined) return { from: link.from, to: link.to };
  throw new Error(`Link ${link.id} requires concrete port attachments`);
};
/**
 * The boxes that obstruct links (ADR-0013): every group that is not a rank cell, and every frame. A
 * frame is drawn in its cells' place, so a cell never is an obstacle (ranked-groups spec, section 2).
 * Ids are group ids and frame ids.
 */
export function groupBoxes(model: LayoutModel): { id: string; bounds: Rect }[] {
  const groups = Object.entries(model.groups).filter(([, group]) => group.frame === undefined && group.bounds && group.nodes.length)
    .map(([id, group]) => ({ id, bounds: group.bounds! }));
  return [...groups, ...(model.frames ?? []).map(frame => ({ id: frame.id, bounds: frame.box }))];
}
/** The painted borders used by labels only. A duo frame is not a routing obstacle. */
export function linkLabelBorders(model: LayoutModel): { id: string; bounds: Rect }[] {
  const boxes = groupBoxes(model);
  for (const frame of duoFrames(model)) boxes.push({ id: 'duo:' + frame.id, bounds: frame.bounds });
  return boxes;
}
/**
 * The area a label is tested by (architecture-2 ticket 20): the turned rectangle its text occupies when it records one
 * (`turnedSize`, a heading that is not 0 or ±90), turned by `textRotation` about the centre of its box; its stored box otherwise.
 * The border check, stage 9's collision test and G3 read this one area.
 */
export function labelArea(label: Pick<LayoutLabel, 'bounds' | 'turnedSize' | 'textRotation'>): Area {
  const box = label.bounds!;
  if (label.turnedSize === undefined) return box;
  return { centre: { x: box.x + box.width / 2, y: box.y + box.height / 2 }, ...label.turnedSize, degrees: label.textRotation ?? 0 };
}
/**
 * True when `label` lies across the drawn border of `box`: it touches the stroke of an edge, so it is
 * neither wholly inside the box nor wholly outside it. A link label stays in one region (stage 9);
 * placement (the windows of a diagonal run), stage 9 and the `labelBorderCrossings` counter read this
 * one predicate. A turned label is tested by its turned rectangle (`labelArea`, ticket 20); an upright
 * box gives the result it gave before.
 */
export function labelCrossesBorder(label: Area, box: Rect): boolean {
  const half = DEFAULT_STROKE_WIDTHS.group / 2;
  if (isOriented(label)) {
    const outer = { x: box.x - half, y: box.y - half, width: box.width + 2 * half, height: box.height + 2 * half };
    const inner = { x: box.x + half, y: box.y + half, width: box.width - 2 * half, height: box.height - 2 * half };
    return areaOverlap(label, outer) && !areaInside(label, inner);
  }
  const outside = label.x >= right(box) + half - EPS || right(label) <= box.x - half + EPS
    || label.y >= bottom(box) + half - EPS || bottom(label) <= box.y - half + EPS;
  const inside = label.x >= box.x + half - EPS && right(label) <= right(box) - half + EPS
    && label.y >= box.y + half - EPS && bottom(label) <= bottom(box) - half + EPS;
  return !outside && !inside;
}
/**
 * The group boxes the freeze recorded for each straight fan member (architecture-2 ticket 40), keyed by link: G2 excuses these and no other. Only a
 * member the record calls straight and the freeze holds (`frozenChords`) has an entry, so a record that says more than the geometry excuses nothing.
 */
export function fanCrossings(model: LayoutModel): Map<string, Set<string>> {
  const frozen = new Set(model.frozenChords ?? []);
  return new Map((model.fanAdmissions ?? []).filter(item => item.mode === 'straight' && frozen.has(item.link)).map(item => [item.link, new Set(item.crosses ?? [])] as const));
}
/** The salience of a fan member (CONTEXT.md, *salience*): its class draws faint. A crossing of two members of one family costs the product, 0.09. */
export const FAINT_SALIENCE = 0.3;
/** Whether a crossing of two links is faint: both are members of one fan family, straight or fallen back (user ruling Q126). */
export function faintPair(a: LayoutLink, b: LayoutLink): boolean {
  return a.solidBlock !== true && b.solidBlock !== true && a.fanFamily !== undefined && a.fanFamily === b.fanFamily;
}
/**
 * What one `groupConsumers` answer read (architecture-2 ticket 60): the arrays by identity and length (an append through an alias moves the
 * length), the document, and per group id the group objects of its cells (`model.groups` entries are replaced in place, so the record's
 * own identity is no key).
 */
interface ConsumerReads {
  document: LayoutModel['document'];
  links: readonly LayoutLink[]; linkCount: number;
  lanes: LayoutModel['lanes']; laneCount: number;
  barDrops: LayoutModel['barDrops']; dropCount: number;
  bundles: LayoutModel['bundles']; bundleCount: number;
  answers: Map<string, { ids: readonly string[]; groups: readonly (LayoutModel['groups'][string] | undefined)[]; result: readonly string[] }>;
}
const consumerReads = new WeakMap<LayoutModel, ConsumerReads>();
const consumerCache = readCache('groupConsumers');
/** Links a group's or frame's box does not obstruct: attached inside it, or owning a lane reserved in its margin. Frozen: callers share it. */
export function groupConsumers(model: LayoutModel, groupId: string): readonly string[] {
  let reads = consumerReads.get(model);
  if (reads === undefined || reads.document !== model.document || reads.links !== model.links || reads.linkCount !== model.links.length
    || reads.lanes !== model.lanes || reads.laneCount !== model.lanes.length || reads.barDrops !== model.barDrops || reads.dropCount !== model.barDrops.length
    || reads.bundles !== model.bundles || reads.bundleCount !== model.bundles.length) {
    reads = {
      document: model.document, links: model.links, linkCount: model.links.length, lanes: model.lanes, laneCount: model.lanes.length,
      barDrops: model.barDrops, dropCount: model.barDrops.length, bundles: model.bundles, bundleCount: model.bundles.length, answers: new Map(),
    };
    consumerReads.set(model, reads);
  }
  const known = reads.answers.get(groupId);
  if (known !== undefined && known.ids.every((id, index) => model.groups[id] === known.groups[index])) {
    return consumerCache.hit(model, known.result, () => computeGroupConsumers(model, groupId, consumerCells(model, groupId)));
  }
  consumerCache.miss();
  const ids = consumerCells(model, groupId);
  const result = computeGroupConsumers(model, groupId, ids);
  reads.answers.set(groupId, { ids, groups: ids.map(id => model.groups[id]), result });
  return result;
}
/** A frame owns its own cells and, for a parent, its child frames' cells; a group owns itself. */
function consumerCells(model: LayoutModel, groupId: string): readonly string[] {
  const frames = model.document.frames ?? {};
  return Object.hasOwn(frames, groupId) ? frameSubtreeCells(model.document, groupId) : [groupId];
}
function hasEndpointIn(link: LayoutLink, members: ReadonlySet<string>): boolean {
  const { from, to } = endpoints(link);
  return members.has(from.node) || members.has(to.node);
}
/** An endpoint consumes its cell and each of its frames, even before a box or a lane exists. */
export function groupHasEndpoint(model: LayoutModel, groupId: string, link: LayoutLink): boolean {
  return hasEndpointIn(link, new Set(consumerCells(model, groupId).flatMap(id => model.groups[id]?.nodes ?? [])));
}
function computeGroupConsumers(model: LayoutModel, groupId: string, ids: readonly string[]): readonly string[] {
  const frames = model.document.frames ?? {};
  const members = new Set(ids.flatMap(id => model.groups[id]?.nodes ?? [])), owned = new Set(ids), result = new Set<string>();
  for (const link of model.links) if (hasEndpointIn(link, members)) result.add(link.id);
  for (const drop of model.barDrops) if (drop.barCross.some(id => members.has(id))) result.add(drop.link);
  // A lane stands beside a cell for the link that owns it. For a plain group that link is a consumer of
  // the group. For a frame it is one only when the link ends in one of the frame's nodes (an own-frame
  // transit, ADR-0019): a foreign link's lane inside a frame stays an obstacle, so G2 sees it.
  const frame = Object.hasOwn(frames, groupId);
  let byId: Map<string, LayoutLink> | undefined;
  const consumes = (id: string): boolean => {
    if (!frame) return true;
    // The first link of an id, as `find` gave it.
    if (byId === undefined) { byId = new Map(); for (const link of model.links) if (!byId.has(link.id)) byId.set(link.id, link); }
    const link = byId.get(id);
    return link !== undefined && hasEndpointIn(link, members);
  };
  for (const lane of model.lanes) {
    // A span corridor stands in the band of the middle group, and its chord does not consume that group (architecture ticket 22).
    if (!owned.has(lane.group) || lane.kind === 'span') continue;
    const owner = lane.owner;
    if (owner.kind === 'link') { if (consumes(owner.id)) result.add(owner.id); }
    else if (owner.kind === 'bundle') for (const id of model.bundles.find(bundle => bundle.id === owner.id)?.members ?? []) if (consumes(id)) result.add(id);
  }
  return Object.freeze([...result]);
}

export function port(model: LayoutModel, ref: PortRef): LayoutPort | undefined { return model.nodes[ref.node]?.ports.find(candidate => refEqual(candidate.ref, ref)); }
/** The port an end of `link` meets: the port, or its virtual port when the link ends on an approach (ticket 15, phase 6). */
export function linkPort(model: LayoutModel, link: LayoutLink, end: 'from' | 'to'): LayoutPort | undefined {
  return link.approach?.[end] === undefined ? port(model, endpoints(link)[end]) : endPort(model, link, end);
}
export function effectiveLayer(link: LayoutLink): Layer {
  return link.layer ?? (link.technique !== undefined ? link.technique === 'overlay' ? 'overlay' : 'routed' : link.family ?? link.path?.layer ?? 'routed');
}
/**
 * Whether a link is drawn under the document's `overlays` visibility map and an optional layer filter
 * (shared by SVG, draw.io and the scene counters, R1). When `options.layers` is omitted, routed links
 * are always visible and an overlay link is visible unless its authored class is `hidden` in `document.overlays`.
 */
export function linkVisible(model: LayoutModel, link: LayoutLink, options: { layers?: readonly Layer[] } = {}): boolean {
  const layer = effectiveLayer(link);
  if (options.layers) return options.layers.includes(layer);
  if (layer !== 'overlay') return true;
  const authored = model.document.links[link.sourceIndex]?.class;
  const key = authored === '' ? undefined : authored;
  return key === undefined || model.document.overlays?.[key] !== 'hidden';
}
/**
 * Every drawn straight piece of a mesh bus: its bar, each member stub, its riser (when joined) and each
 * trunk piece between neighbouring bars (when trunk-joined). Shared by the SVG renderer and the scene counters (R1).
 */
export function meshBusRuns(bus: MeshBus): PathSegment[] {
  if (bus.bar === undefined || bus.stubs === undefined) return [];
  const owner = { ...bus.owner };
  const joins = bus.trunk?.joins ?? [];
  return [
    { from: bus.bar.from, to: bus.bar.to, owner },
    ...bus.stubs.map(stub => ({ from: stub.from, to: stub.to, owner })),
    ...(bus.riser?.from !== undefined && bus.riser.to !== undefined ? [{ from: bus.riser.from, to: bus.riser.to, owner }] : []),
    ...joins.slice(1).map((point, index) => ({ from: joins[index]!, to: point, owner })),
  ];
}
/** Merge runs of a bundle that really contain this member, as collinear intervals to remove. */
export function trunkIntervals(bundle: Bundle | undefined, link: LayoutLink): PathSegment[] {
  if (!bundle?.mergeRuns) return [];
  return bundle.mergeRuns.filter(run => run.members.includes(link.id)).flatMap(run => run.path.segments);
}

/**
 * A member of a counted merge run keeps the shared trunk in its logical path, but the trunk is
 * painted once by its bundle. Subtract exactly the covered collinear intervals, so the member's own
 * approach and departure still draw and nothing is emitted twice.
 */
export function withoutTrunks(link: LayoutLink, trunks: readonly PathSegment[]): PathSegment[] {
  if (!trunks.length) return [...(link.path?.segments ?? [])];
  const result: PathSegment[] = [];
  for (const segment of link.path?.segments ?? []) {
    const vertical = Math.abs(segment.to.x - segment.from.x) <= EPS;
    const horizontal = Math.abs(segment.to.y - segment.from.y) <= EPS;
    const at = (point: Point): number => vertical ? point.y : point.x;
    const fixed = (point: Point): number => vertical ? point.x : point.y;
    const covers = (!vertical && !horizontal) ? [] : trunks.filter(trunk =>
      (vertical ? Math.abs(trunk.to.x - trunk.from.x) <= EPS : Math.abs(trunk.to.y - trunk.from.y) <= EPS)
      && Math.abs(fixed(trunk.from) - fixed(segment.from)) <= EPS)
      .map(trunk => [Math.min(at(trunk.from), at(trunk.to)), Math.max(at(trunk.from), at(trunk.to))] as const)
      .sort((a, b) => a[0] - b[0]);
    if (!covers.length) { result.push(segment); continue; }
    const forward = at(segment.to) >= at(segment.from);
    const low = Math.min(at(segment.from), at(segment.to)), high = Math.max(at(segment.from), at(segment.to));
    const point = (value: number): Point => vertical ? { x: fixed(segment.from), y: value } : { x: value, y: fixed(segment.from) };
    let cursor = low;
    const keep: [number, number][] = [];
    for (const [start, end] of covers) {
      if (start > cursor + EPS) keep.push([cursor, Math.min(start, high)]);
      cursor = Math.max(cursor, end);
      if (cursor >= high - EPS) break;
    }
    if (cursor < high - EPS) keep.push([cursor, high]);
    for (const [start, end] of keep) {
      if (end - start <= EPS) continue;
      result.push({ ...segment, from: point(forward ? start : end), to: point(forward ? end : start) });
    }
  }
  return result;
}

/** A counted merge run of a bundle as the renderer paints it: once, for the members it carries. */
export interface DrawnTrunk { bundle: Bundle; run: NonNullable<Bundle['mergeRuns']>[number]; members: LayoutLink[] }

/**
 * The wires a sheet draws, as the SVG renderer paints them (field-2026-12 ticket 45, re-check 1; R1: the renderer and the room guard read this one
 * function). `visible` is the visibility of a link (`linkVisible`, with the layers a render asks for).
 * - `links`: each link that draws a line of its own: not a stub, with a path, no member of a mesh bus, and visible. A member of a merge run
 *   draws its path less the trunk (`withoutTrunks`).
 * - `buses`: each mesh bus with a bar and stubs and at least one visible member; it draws its pieces (`meshBusRuns`) in place of its members.
 * - `trunks`: each counted merge run with at least one visible member; it is painted once.
 * - `junctions`: each authored junction with a stem, a point and a stroke, of which a link that draws a line of its own is visible; it paints
 *   its stem and a dot.
 */
export function drawnWires(model: LayoutModel, visible: (link: LayoutLink) => boolean = link => linkVisible(model, link)): { links: LayoutLink[]; buses: MeshBus[]; trunks: DrawnTrunk[]; junctions: DrawnJunction[] } {
  const byId = new Map(model.links.map(link => [link.id, link]));
  const links = model.links.filter(link => link.technique !== 'stub' && link.path && link.meshBus === undefined && visible(link));
  const buses = (model.meshBuses ?? []).filter(bus => bus.bar !== undefined && bus.stubs !== undefined
    && bus.members.some(id => { const link = byId.get(id); return link !== undefined && visible(link); }));
  const trunks = model.bundles.flatMap(bundle => (bundle.mergeRuns ?? []).flatMap(run => {
    const members = run.members.map(id => byId.get(id)).filter((link): link is LayoutLink => link !== undefined);
    return members.length && members.some(visible) ? [{ bundle, run, members }] : [];
  }));
  const shown = new Set(links.map(link => link.id));
  const junctions = model.junctions.flatMap(junction => junction.authored === true && junction.stem && junction.point && junction.strokeWidth
    && junction.links.some(id => shown.has(id)) ? [junction as DrawnJunction] : []);
  return { links, buses, trunks, junctions };
}
/** An authored junction that paints its stem (`drawnWires`). */
export type DrawnJunction = Junction & Required<Pick<Junction, 'stem' | 'point' | 'strokeWidth'>>;

/** Paint the link's own pieces. A merge trunk or an authored stem paints separately. */
export function paintedLinkSegments(link: LayoutLink, bundle: Bundle | undefined): PathSegment[] {
  const branch = authoredChord(link);
  return branch === undefined ? withoutTrunks(link, trunkIntervals(bundle, link)) : [branch];
}

/** A painted wire and the identities that a crossing reader can name. */
export interface PaintedWire {
  id: string;
  key: string;
  layer: Layer;
  segments: PathSegment[];
  links: readonly string[];
  ports: readonly PortRef[];
}

/** The wires of `drawnWires` as painted pieces, each with its layer. */
export function paintedWires(model: LayoutModel, visible?: (link: LayoutLink) => boolean): PaintedWire[] {
  const { links, buses, trunks, junctions } = drawnWires(model, visible);
  const bundleOf = new Map(model.bundles.map(bundle => [bundle.id, bundle]));
  return [
    ...links.map(link => {
      const layer = effectiveLayer(link), { from, to } = endpoints(link);
      const bundle = layer === 'routed' && link.bundle ? bundleOf.get(link.bundle) : undefined;
      return { id: link.id, key: link.id, layer, segments: paintedLinkSegments(link, bundle), links: [link.id], ports: [from, to] };
    }),
    ...buses.map(bus => ({ id: bus.id, key: `bus:${bus.id}`, layer: 'overlay' as const, segments: meshBusRuns(bus), links: bus.members, ports: [] })),
    ...trunks.map(({ bundle, run, members }) => ({ id: run.id, key: `merge:${JSON.stringify([bundle.id, run.id])}`,
      layer: effectiveLayer(members[0]!), segments: [...run.path.segments], links: run.members, ports: [] })),
    ...junctions.map(junction => ({ id: junction.id, key: `junction:${junction.id}`, layer: 'routed' as const,
      segments: [junction.stem], links: junction.links, ports: [junction.port] })),
  ].filter(wire => wire.segments.length > 0);
}
export const routed = (link: LayoutLink): boolean => effectiveLayer(link) === 'routed' && link.technique !== 'stub' && link.removed !== true;
export function segments(model: LayoutModel): Segment[] {
  const stems = new Map(model.junctions.filter(item => item.authored === true).map(item => [item.id, item.strokeWidth]));
  return model.links.filter(routed).flatMap(link => link.path!.segments.map((segment, index) => ({
    segment, link, index, stroke: link.junctionEnd !== undefined && segment.owner.kind === 'shared-stem'
      ? stems.get(segment.owner.id) ?? linkStrokeWidth(link)
      : linkStrokeWidth(link),
  })));
}
export function validate(model: LayoutModel): void {
  const finite = (value: unknown, at: string): void => {
    if (typeof value === 'number' && !Number.isFinite(value)) throw new Error(`${at} must be finite`);
    if (Array.isArray(value)) value.forEach((item, i) => finite(item, `${at}[${i}]`));
    else if (value && typeof value === 'object') Object.entries(value).forEach(([key, item]) => { if (key !== 'runtime') finite(item, `${at}.${key}`); });
  };
  finite(model, 'layout');
  const rect = (value: Rect | undefined, at: string): void => {
    if (!value || !['x', 'y', 'width', 'height'].every(key => typeof value[key as keyof Rect] === 'number')) throw new Error(`${at} requires final bounds`);
    if (value.width < 0 || value.height < 0) throw new Error(`${at} bounds must have nonnegative size`);
    if (!Number.isFinite(value.x + value.width) || !Number.isFinite(value.y + value.height)) throw new Error(`${at} bounds must have finite extents`);
  };
  if (Object.keys(model.nodes).length || Object.keys(model.groups).length || model.links.length || model.labels.some(l => !l.omitted)) rect(model.canvas, 'canvas');
  if (model.canvas) rect(model.canvas, 'canvas');
  for (const node of Object.values(model.nodes)) {
    rect(node.bounds, `node ${node.id}`);
    if (node.strokeWidth !== undefined && node.strokeWidth < 0) throw new Error(`node ${node.id} strokeWidth must be nonnegative`);
    for (const p of node.ports) {
      if (!p.anchor || typeof p.anchor.x !== 'number' || typeof p.anchor.y !== 'number' || !p.side) throw new Error(`port on ${node.id} requires final anchor and side`);
      if (p.pill) rect(p.pill.bounds, `pill on ${node.id}`);
    }
  }
  for (const group of Object.values(model.groups)) { rect(group.bounds, `group ${group.id}`); if (!Number.isInteger(group.tier)) throw new Error(`group ${group.id} requires final tier`); }
  model.tierBands.forEach(band => rect(band.bounds, `tier ${band.tier}`));
  model.labels.filter(l => !l.omitted).forEach(label => rect(label.bounds, `label ${label.id}`));
  model.lanes.forEach(lane => rect(lane.bounds, `lane ${lane.id}`));
  for (const link of model.links) {
    endpoints(link);
    if (link.path && link.path.layer !== effectiveLayer(link)) throw new Error(`link ${link.id} path layer conflicts with its effective layer`);
    if (link.technique !== 'stub' && link.removed !== true && (!link.path || !link.path.segments.length)) throw new Error(`link ${link.id} requires final path`);
    if (link.path?.strokeWidth !== undefined && link.path.strokeWidth < 0) throw new Error(`link ${link.id} strokeWidth must be nonnegative`);
    for (const s of link.path?.segments ?? []) {
      if (!s.from || !s.to || ![s.from.x, s.from.y, s.to.x, s.to.y].every(n => typeof n === 'number')) throw new Error(`link ${link.id} requires finite segment endpoints`);
    }
  }
}
export function anchorOnBoundary(p: LayoutPort, rect: Rect): boolean {
  const a = p.anchor!;
  if (!contains(rect, pointRect(a))) return false;
  return p.side === 'top' ? near(a.y, rect.y) : p.side === 'bottom' ? near(a.y, bottom(rect)) : p.side === 'left' ? near(a.x, rect.x) : near(a.x, right(rect));
}
export function outward(p: LayoutPort, segment: PathSegment, first: boolean): boolean {
  const a = first ? segment.from : segment.to, b = first ? segment.to : segment.from;
  if (!samePoint(a, p.anchor!)) return false;
  return p.side === 'top' ? near(a.x, b.x) && b.y < a.y - EPS
    : p.side === 'bottom' ? near(a.x, b.x) && b.y > a.y + EPS
      : p.side === 'left' ? near(a.y, b.y) && b.x < a.x - EPS
        : near(a.y, b.y) && b.x > a.x + EPS;
}
export function incident(model: LayoutModel, s: Segment, node: string): boolean {
  const ends = endpoints(s.link);
  return ([['from', 0, true], ['to', s.link.path!.segments.length - 1, false]] as const).some(([end, index, first]) => {
    const p = linkPort(model, s.link, end);
    if (p !== undefined && ends[end].node === node && s.index === index
      && (isRoutedChord(model, s.link) || junctionBranch(model, s.link, s.segment))) {
      // A straight link inside one frame leaves the port's own face at any angle (ticket 34).
      const face = pathEnd(model, s.link, end);
      return face !== undefined && samePoint(first ? s.segment.from : s.segment.to, face);
    }
    return ends[end].node === node && s.index === index && p !== undefined && outward(p, s.segment, first);
  });
}
export function barContact(model: LayoutModel, s: Segment, nodeId: string): boolean {
  const ends = endpoints(s.link), node = model.nodes[nodeId];
  if (!node || ends.from.node === nodeId || ends.to.node === nodeId || !s.segment.barCross?.includes(nodeId) || !vertical(s.segment)) return false;
  if (node.owner.kind !== 'group' || model.document.groups[node.owner.id]?.shape !== 'bar') return false;
  const source = port(model, ends.from)?.anchor, target = port(model, ends.to)?.anchor;
  if (!source || !target) return false;
  const minY = Math.min(source.y, target.y), maxY = Math.max(source.y, target.y);
  return model.barDrops.some(drop => drop.link === s.link.id && drop.barCross.includes(nodeId)
    && drop.owner.kind === 'barCross' && drop.owner.node === nodeId && drop.owner.link === s.link.id
    && refEqual(drop.source, ends.from) && refEqual(drop.port, ends.to)
    && near(drop.slotX, s.segment.from.x) && drop.slotX >= drop.span.min - EPS && drop.slotX <= drop.span.max + EPS
    && Math.min(s.segment.from.y, s.segment.to.y) >= minY - EPS && Math.max(s.segment.from.y, s.segment.to.y) <= maxY + EPS);
}
function claimed(s: Segment, kind: 'bundle' | 'shared-stem', id: string): boolean { return s.segment.owner.kind === kind && s.segment.owner.id === id; }
/** Bundle exemptions cover only explicitly owned runs inside their reserved geometry. */
export function bundlePair(model: LayoutModel, a: Segment, b: Segment, extent?: PathSegment): boolean {
  if (a.link.id === b.link.id || !a.link.bundle || a.link.bundle !== b.link.bundle) return false;
  const bundle = model.bundles.find(item => item.id === a.link.bundle);
  if (!bundle || bundle.owner.kind !== 'bundle' || bundle.owner.id !== bundle.id || !bundle.members.includes(a.link.id) || !bundle.members.includes(b.link.id) || !claimed(a, 'bundle', bundle.id) || !claimed(b, 'bundle', bundle.id)) return false;
  const zone = bundle.envelope ?? bundle.rows;
  return zone !== undefined && (extent ? [extent.from, extent.to] : [a.segment.from, a.segment.to, b.segment.from, b.segment.to]).every(p => contains(zone, pointRect(p)));
}
/** The exact root-to-vertex chain, checked against each declared member's authored traversal. */
export function junctionChain(model: LayoutModel, junction: Junction): Junction[] | undefined {
  const chain: Junction[] = [], seen = new Set<string>();
  let current: Junction | undefined = junction;
  while (current) {
    if (seen.has(current.id) || model.junctions.filter(j => j.id === current!.id).length !== 1) return undefined;
    seen.add(current.id); chain.unshift(current);
    if (!current.stem || !current.point || current.owner.kind !== 'shared-stem' || current.owner.id !== current.id
      || current.stem.owner.kind !== 'shared-stem' || current.stem.owner.id !== current.id
      || current.layer !== 'routed' || current.links.length < 2 || new Set(current.links).size !== current.links.length
      || !samePoint(current.stem.to, current.point) || length(current.stem) <= EPS
      || !horizontal(current.stem) && !vertical(current.stem)) return undefined;
    if (!current.parent) break;
    const parent = model.junctions.find(j => j.id === current!.parent);
    if (!parent?.point || !refEqual(parent.port, current.port) || !samePoint(current.stem.from, parent.point)
      || current.links.length >= parent.links.length || current.links.some(id => !parent.links.includes(id))) return undefined;
    current = parent;
  }
  const root = chain[0]!, p = port(model, root.port);
  if (!p || !root.stem || !outward(p, root.stem, true) || length(root.stem) < 15 - EPS) return undefined;
  for (const [depth, j] of chain.entries()) {
    for (const id of j.links) {
      const link = model.links.find(l => l.id === id);
      if (!link) return undefined;
      const ends = endpoints(link), source = refEqual(ends.from, j.port), target = refEqual(ends.to, j.port);
      if (source === target) return undefined;
      for (let i = 0; i <= depth; i++) {
        const vertex = chain[i]!, partial = !link.path ? link.sharedRuns?.[source ? 'from' : 'to'] : undefined;
        const run = partial ? partial[i] : link.path?.segments[source ? i : link.path.segments.length - 1 - i];
        if (!run || run.owner.kind !== 'shared-stem' || run.owner.id !== vertex.id
          || !samePoint(source || partial ? run.from : run.to, vertex.stem!.from)
          || !samePoint(source || partial ? run.to : run.from, vertex.stem!.to)) return undefined;
      }
    }
    const children = model.junctions.filter(child => child.parent === j.id);
    for (let i = 0; i < children.length; i++) if (children.slice(i + 1).some(child => child.links.some(id => children[i]!.links.includes(id)))) return undefined;
  }
  return chain;
}
function junctionPosition(model: LayoutModel, j: Junction, s: Segment, depth: number): number | undefined {
  if (!j.links.includes(s.link.id)) return undefined;
  const ends = endpoints(s.link);
  if (refEqual(ends.from, j.port)) return s.index - depth;
  if (refEqual(ends.to, j.port)) return s.link.path!.segments.length - 1 - s.index - depth;
  return undefined;
}
export function sharedStem(model: LayoutModel, a: Segment, b: Segment, overlap: PathSegment): boolean {
  return model.junctions.some(j => {
    const chain = junctionChain(model, j);
    if (!chain || !claimed(a, 'shared-stem', j.id) || !claimed(b, 'shared-stem', j.id)
      || [a, b].some(s => junctionPosition(model, j, s, chain.length - 1) !== 0)) return false;
    const stem = j.stem!;
    return (horizontal(stem) ? horizontal(overlap) && near(overlap.from.y, stem.from.y)
      : vertical(overlap) && near(overlap.from.x, stem.from.x))
      && [overlap.from, overlap.to].every(p => contains({ x: Math.min(stem.from.x, stem.to.x), y: Math.min(stem.from.y, stem.to.y),
        width: Math.abs(stem.to.x - stem.from.x), height: Math.abs(stem.to.y - stem.from.y) }, pointRect(p)));
  });
}
/**
 * The copy that `own`'s link carries of the stem `shared` is. A junction's stem is one run that every
 * member of the junction carries in its own path (`junctionChain` verifies each copy), so a member's
 * segment paired with another member's copy is the same pair as with its own copy. Only the stem of a
 * verified junction that holds both links qualifies; any other shared-stem run is not a copy.
 */
export function stemCopy(model: LayoutModel, own: Segment, shared: Segment): Segment | undefined {
  if (own.link.id === shared.link.id || shared.segment.owner.kind !== 'shared-stem') return undefined;
  const j = model.junctions.find(item => claimed(shared, 'shared-stem', item.id));
  if (!j?.stem || !j.links.includes(own.link.id) || !j.links.includes(shared.link.id) || !junctionChain(model, j)) return undefined;
  const same = (s: PathSegment): boolean => samePoint(s.from, j.stem!.from) && samePoint(s.to, j.stem!.to)
    || samePoint(s.from, j.stem!.to) && samePoint(s.to, j.stem!.from);
  if (!same(shared.segment)) return undefined;
  const index = own.link.path?.segments.findIndex(s => s.owner.kind === 'shared-stem' && s.owner.id === j.id && same(s)) ?? -1;
  return index < 0 ? undefined : { segment: own.link.path!.segments[index]!, link: own.link, index, stroke: own.stroke };
}
/** Only the incident run and immediately outgoing branches at one verified tree vertex qualify. */
export function junctionFan(model: LayoutModel, a: Segment, b: Segment): boolean {
  return model.junctions.some(j => {
    const chain = junctionChain(model, j);
    if (!chain) return false;
    return [a, b].every(s => {
      const position = junctionPosition(model, j, s, chain.length - 1);
      if (position === 0) return claimed(s, 'shared-stem', j.id);
      if (position !== 1) return false;
      const ends = endpoints(s.link), start = refEqual(ends.from, j.port) ? s.segment.from : s.segment.to;
      if (!samePoint(start, j.point!)) return false;
      if (j.authored === true) return junctionBranch(model, s.link, s.segment);
      if (claimed(s, 'shared-stem', j.id)) return true;
      return model.junctions.some(child => child.parent === j.id && child.links.includes(s.link.id)
        && claimed(s, 'shared-stem', child.id) && junctionChain(model, child) !== undefined);
    });
  });
}

/** A merged overlap must be covered by actual, counted runs for the exact selected members. */
export function mergedRun(model: LayoutModel, a: Segment, b: Segment, overlap: PathSegment): boolean {
  if (!bundlePair(model, a, b, overlap) || a.link.technique !== 'merge' || b.link.technique !== 'merge') return false;
  const bundle = model.bundles.find(item => item.id === a.link.bundle)!;
  const h = horizontal(overlap), at = (p: { x: number; y: number }): number => h ? p.x : p.y;
  const low = Math.min(at(overlap.from), at(overlap.to)), high = Math.max(at(overlap.from), at(overlap.to));
  const intervals: [number, number][] = [];
  for (const run of bundle.mergeRuns ?? []) {
    if (run.count < 2 || run.count !== run.members.length || new Set(run.members).size !== run.count
      || !run.members.includes(a.link.id) || !run.members.includes(b.link.id)
      || run.path.owner.kind !== 'bundle' || run.path.owner.id !== bundle.id || run.path.layer !== 'routed') continue;
    for (const segment of run.path.segments) {
      if (segment.owner.kind !== 'bundle' || segment.owner.id !== bundle.id
        || !(h ? horizontal(segment) && near(segment.from.y, overlap.from.y) : vertical(segment) && near(segment.from.x, overlap.from.x))) continue;
      const lo = Math.min(at(segment.from), at(segment.to)), hi = Math.max(at(segment.from), at(segment.to));
      if (!run.members.every(id => {
        const link = model.links.find(link => link.id === id);
        return link?.technique === 'merge' && link.bundle === bundle.id && link.path?.segments.some(s => s.owner.kind === 'bundle' && s.owner.id === bundle.id
          && (h ? horizontal(s) && near(s.from.y, segment.from.y) : vertical(s) && near(s.from.x, segment.from.x))
          && Math.min(at(s.from), at(s.to)) <= lo + EPS && Math.max(at(s.from), at(s.to)) >= hi - EPS);
      })) continue;
      intervals.push([lo, hi]);
    }
  }
  let covered = low;
  for (const [lo, hi] of intervals.sort((a, b) => a[0] - b[0])) {
    if (lo > covered + EPS) return false;
    if (hi > covered) covered = hi;
    if (covered >= high - EPS) return true;
  }
  return false;
}
