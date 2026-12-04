import { GROUP_EDGE_LINK_CLEARANCE } from '../theme/geometry.js';
import type { BarMemberDrop, LayoutLink, LayoutModel, LayoutNode, LayoutPort, PathSegment, Point, Rect } from '../model/index.js';
import { stageReached } from '../model/layout.js';
import { orderedGroupIds, orderedNodeIds } from '../model/model.js';
import { equal } from '../model/json-equality.js';
import { DEFAULT_STROKE_WIDTHS, linkStrokeWidth, pathStrokeWidth } from '../theme/geometry.js';
import { compareId, nodeGap, portId } from './skeleton-graph.js';
import { splitUnderJunctions, treeCohorts } from './bundle-geometry.js';
import { bandHeldBy, groupInsets, placementWarning } from './regions.js';
import { findPort } from './row-paths.js';
import { withStageMutation } from './mutation.js';
import { PLACEMENT_EPS } from './tolerance.js';
import { BAR_PADDING, barLabelFloor } from './bar-width.js';
import { portEndInsets, portSideCapacity } from './port-insets.js';
import { neighbourPitch } from './pair-pitch.js';
import { inSelectedWrap } from './read/lines.js';
import { nodeTierIfAny } from './read/tier.js';
import { measureNodeContent, placeNodeContent } from './size.js';

const MIN_STEM = 15;
const FOREIGN_NODE_CLEARANCE = 10;
const right = (box: Rect): number => box.x + box.width;
const bottom = (box: Rect): number => box.y + box.height;
const horizontalCapacity = (node: LayoutNode): number => Math.max(...(['top', 'bottom'] as const).map(side =>
  portSideCapacity(node, side, node.ports.filter(port => port.side === side).length)));
const samePoint = (a: Point, b: Point): boolean => Math.abs(a.x - b.x) <= PLACEMENT_EPS && Math.abs(a.y - b.y) <= PLACEMENT_EPS;

interface BarLink {
  link: LayoutLink;
  bar: LayoutNode;
  port: LayoutPort;
  external: LayoutPort;
  barAt: 'from' | 'to';
}

interface PortSlot {
  port: LayoutPort;
  desired: number;
  sourceIndex: number;
  documentIndex: number;
  pitch: number;
  links: BarLink[];
  wrapped: boolean;
  slot: number;
}

function isBarNode(model: LayoutModel, id: string): boolean {
  const node = model.document.nodes[id];
  return node !== undefined && model.document.groups[node.group]?.shape === 'bar';
}

/** A routed link with exactly one endpoint on a bar, whatever its group-link decides. */
function candidateBarLink(model: LayoutModel, link: LayoutLink): BarLink | undefined {
  if (link.layer !== 'routed' || !link.attachments || link.technique === 'stub') return undefined;
  const fromBar = isBarNode(model, link.attachments.from.node), toBar = isBarNode(model, link.attachments.to.node);
  if (fromBar === toBar) return undefined;
  const barRef = fromBar ? link.attachments.from : link.attachments.to;
  const externalRef = fromBar ? link.attachments.to : link.attachments.from;
  const port = findPort(model, barRef), external = findPort(model, externalRef);
  if (!port?.anchor || !external?.anchor || (port.side !== 'top' && port.side !== 'bottom')) return undefined;
  return { link, bar: model.nodes[barRef.node]!, port, external, barAt: fromBar ? 'from' : 'to' };
}

/**
 * A routed link with exactly one endpoint on a bar. A member of a recorded group-link takes its drop only when 7d admitted that
 * group-link (`LayoutModel.barMemberDrops`, field ticket 61); otherwise it keeps the routed fallback of its group-link.
 */
export function barLink(model: LayoutModel, link: LayoutLink): BarLink | undefined {
  if (link.groupLink !== undefined && !memberDropsTaken(model, link.groupLink)) return undefined;
  return candidateBarLink(model, link);
}

/** The one reader of the 7d decision (R1). See `LayoutModel.barMemberDrops` for absent before and after 7d. */
function memberDropsTaken(model: LayoutModel, groupLink: string): boolean {
  const record = model.barMemberDrops;
  if (record !== undefined) return record.some(entry => entry.groupLink === groupLink && entry.declined === undefined);
  if (stageReached(model.stage, 'bars')) return false;
  const group = model.groupLinks.find(item => item.id === groupLink);
  return group !== undefined && barGroupOf(model, group) !== undefined && topologicalDecline(model, group) === undefined;
}

/** The one bar end group of a routed group-link, or `undefined` when it has none, two, or is not routed. */
function barGroupOf(model: LayoutModel, group: LayoutModel['groupLinks'][number]): string | undefined {
  if (group.layer !== 'routed') return undefined;
  const bars = group.groups.filter(id => model.document.groups[id]?.shape === 'bar');
  return bars.length === 1 ? bars[0] : undefined;
}

/**
 * Why a member of this group-link cannot take a straight bar drop, read from the frozen topology alone: tiers, flanks, the author's
 * labels and the port faces (field ticket 61). The first failing member by link id is named (R3). `undefined`: every member can.
 * - `flank`: an end stands in a flank; its x is the flank's, not a column a drop can hold.
 * - `same-sub-tier`: both ends share a sub-tier; the tier order gives no approach side.
 * - `labelled`: a fixed drop reserves no room for the member's label.
 * - `opposite-face`: the bar port faces away from the peer; a bypass would need its own reserved run.
 * - `lateral-end`: the peer port does not face the bar; a vertical drop has no stem on it.
 */
function topologicalDecline(model: LayoutModel, group: LayoutModel['groupLinks'][number]): BarMemberDrop['declined'] {
  const members = group.members.map(id => model.links.find(link => link.id === id)!).sort((a, b) => compareId(a.id, b.id));
  for (const link of members) {
    const reason = memberDecline(model, link);
    if (reason !== undefined) return { reason, link: link.id };
  }
  return undefined;
}

function memberDecline(model: LayoutModel, link: LayoutLink): NonNullable<BarMemberDrop['declined']>['reason'] | undefined {
  // The record's members carry attachments from stage 1; a member without them is refused, never admitted (R6).
  if (!link.attachments) return 'lateral-end';
  const fromBar = isBarNode(model, link.attachments.from.node);
  const barRef = fromBar ? link.attachments.from : link.attachments.to, peerRef = fromBar ? link.attachments.to : link.attachments.from;
  const barGroup = model.document.nodes[barRef.node]!.group, peerGroup = model.document.nodes[peerRef.node]!.group;
  if (model.groups[barGroup]?.flank !== undefined || model.groups[peerGroup]?.flank !== undefined) return 'flank';
  const barTier = nodeTierIfAny(model, barRef.node), peerTier = nodeTierIfAny(model, peerRef.node);
  if (barTier === undefined || peerTier === undefined || barTier === peerTier) return 'same-sub-tier';
  const label = model.document.links[link.sourceIndex]!.label;
  if (label !== undefined && label.trim() !== '') return 'labelled';
  const toward = peerTier < barTier ? 'top' : 'bottom';
  if (findPort(model, barRef)?.side !== toward) return 'opposite-face';
  if (findPort(model, peerRef)?.side !== (toward === 'top' ? 'bottom' : 'top')) return 'lateral-end';
  return undefined;
}

/** The planned box of a bar from its span plan: the box `shapeBars` installs, but in the bar's current y. */
function plannedBarBox(node: LayoutNode, span: { min: number; max: number }, floor: number): Rect {
  return { x: span.min, y: node.bounds!.y, width: Math.max(node.sizeFloor!.width, horizontalCapacity(node), floor, span.max - span.min),
    height: Math.max(node.sizeFloor!.height, node.bounds!.height) };
}

/** The x extent of a bar's content (icon, name, description) when the bar stands in `box`, or `undefined` for a bar without content. */
function contentReach(model: LayoutModel, node: LayoutNode, box: Rect): { min: number; max: number } | undefined {
  const placed = placeNodeContent(measureNodeContent(model.document.nodes[node.id]!, model.document, node.contentInsets!), box, node.contentInsets!);
  if (!placed.length) return undefined;
  return { min: Math.min(...placed.map(item => item.bounds.x)), max: Math.max(...placed.map(item => right(item.bounds))) };
}

/**
 * The first member drop of an admitted group-link that would run through the content of a bar it crosses, on the plan 7d installs.
 * A drop may cross a bar body (`barCross`); it must keep its painted stroke off the bar's icon and name (field ticket 61). Ordered by
 * member link id, then crossed bar id (R3).
 */
function nameContact(model: LayoutModel, groupId: string, group: LayoutModel['groupLinks'][number], allLinks: BarLink[]): BarMemberDrop['declined'] {
  const bars = model.groups[groupId]!, { slots, spans, floors } = barSpanPlan(model, bars, allLinks, false);
  const reach = new Map(bars.nodes.map(id => { const node = model.nodes[id]!;
    return [id, contentReach(model, node, plannedBarBox(node, spans.get(id)!, floors.get(id)!))] as const; }));
  const members = new Set(group.members);
  const contacts = allLinks.filter(item => members.has(item.link.id)).flatMap(item => {
    const slot = slots.get(item.bar.id)!.find(entry => entry.port === item.port)!.slot, half = linkStrokeWidth(item.link) / 2;
    const index = bars.nodes.indexOf(item.bar.id), below = peerSide(model, item) === 'bottom';
    const crossed = below ? bars.nodes.slice(index + 1) : bars.nodes.slice(0, index);
    return crossed.filter(id => { const box = reach.get(id); return box !== undefined && slot + half > box.min && slot - half < box.max; })
      .map(bar => ({ link: item.link.id, bar }));
  }).sort((a, b) => compareId(a.link, b.link) || compareId(a.bar, b.bar));
  return contacts.length ? { reason: 'bar-name', ...contacts[0]! } : undefined;
}

/**
 * Stage 7d decides once which group-links that end on a bar group take bar drops for their members (field ticket 61, R1). A group-link
 * is declined whole, so its members keep the routed fallback they had before the ticket: by the topological rule first, then by a name
 * contact on the plan the admitted drops give. A declined group-link changes the plan of the others, so the check runs again until no
 * new contact appears (at most one round per group-link).
 */
function decideMemberDrops(model: LayoutModel): void {
  const groups = model.groupLinks.filter(group => barGroupOf(model, group) !== undefined).sort((a, b) => compareId(a.id, b.id));
  if (!groups.length) return;
  const declined = new Map<string, NonNullable<BarMemberDrop['declined']>>();
  for (const group of groups) { const decline = topologicalDecline(model, group); if (decline !== undefined) declined.set(group.id, decline); }
  for (let round = 0; round < groups.length; round++) {
    const admitted = (id: string): boolean => !declined.has(id);
    const allLinks = model.links.filter(link => link.groupLink === undefined || admitted(link.groupLink))
      .map(link => candidateBarLink(model, link)).filter((item): item is BarLink => item !== undefined);
    let changed = false;
    for (const group of groups.filter(item => admitted(item.id))) {
      const contact = nameContact(model, barGroupOf(model, group)!, group, allLinks);
      if (contact !== undefined) { declined.set(group.id, contact); changed = true; }
    }
    if (!changed) break;
  }
  model.barMemberDrops = groups.map(group => declined.has(group.id) ? { groupLink: group.id, declined: declined.get(group.id)! } : { groupLink: group.id });
}

/**
 * The stored 7d decision holds (R5): one entry per routed group-link with one bar end group, in id order, and each topological fact it
 * names is the one the frozen topology gives. A `bar-name` entry names a member and a bar that member's drop crosses; the plan it read is
 * gone after 7d, and the decline relaxes no check: its members are judged as any routed link.
 */
export function barMemberDropsFault(model: LayoutModel): string | undefined {
  const record = model.barMemberDrops;
  if (record === undefined) return undefined;
  if (!stageReached(model.stage, 'bars')) return `a ${model.stage} model holds the 7d record of group-link bar drops`;
  const groups = model.groupLinks.filter(group => barGroupOf(model, group) !== undefined).sort((a, b) => compareId(a.id, b.id));
  if (!equal(record.map(entry => entry.groupLink), groups.map(group => group.id))) return 'the entries are not the group-links that end on one bar group';
  for (const [index, entry] of record.entries()) {
    const group = groups[index]!, topological = topologicalDecline(model, group);
    if (entry.declined === undefined || entry.declined.reason !== 'bar-name') {
      if (!equal(entry.declined, topological)) return `${entry.groupLink} records ${entry.declined?.reason ?? 'its drops'}, but its topology gives ${topological?.reason ?? 'drops'}`;
      continue;
    }
    if (topological !== undefined) return `${entry.groupLink} records a name contact, but its topology declines it (${topological.reason})`;
    const { link, bar } = entry.declined;
    const item = group.members.includes(link) ? candidateBarLink(model, model.links.find(candidate => candidate.id === link)!) : undefined;
    const nodes = model.groups[barGroupOf(model, group)!]!.nodes;
    const index2 = item === undefined ? -1 : nodes.indexOf(item.bar.id);
    const crossed = item === undefined ? [] : peerSide(model, item) === 'bottom' ? nodes.slice(index2 + 1) : nodes.slice(0, index2);
    if (bar === undefined || !crossed.includes(bar)) return `${entry.groupLink} names a name contact of ${link} on ${bar ?? 'no bar'}, which that drop does not cross`;
  }
  return undefined;
}

function adjacentLaneX(model: LayoutModel, item: BarLink): number | undefined {
  const tier = model.groups[model.document.nodes[item.bar.id]!.group]!.tier!;
  const lanes = model.lanes.filter(lane => lane.owner.kind === 'link' && lane.owner.id === item.link.id)
    .sort((a, b) => Math.abs(a.tier - tier) - Math.abs(b.tier - tier) || a.tier - b.tier);
  return lanes[0]?.x;
}

function desiredX(model: LayoutModel, links: BarLink[], port: LayoutPort, servesWrap: boolean): number {
  if (!links.length) return port.anchor!.x;
  const positions = links.map(item => adjacentLaneX(model, item) ?? item.external.anchor!.x);
  // A shared unwrapped slot on this bar must offer the same mean after a reversal (R3).
  if (servesWrap) positions.sort((a, b) => a - b);
  return positions.reduce((sum, x) => sum + x, 0) / positions.length;
}

function authorConstrainedOrder(items: PortSlot[]): PortSlot[] {
  const servesWrap = items.some(item => item.wrapped);
  const outgoing = new Map<PortSlot, PortSlot[]>(), indegree = new Map(items.map(item => [item, 0]));
  for (const side of ['top', 'bottom'] as const) {
    const authored = items.filter(item => item.port.side === side && item.port.authorOrder !== undefined)
      .sort((a, b) => a.port.authorOrder! - b.port.authorOrder! || a.documentIndex - b.documentIndex);
    for (let index = 1; index < authored.length; index++) {
      const before = authored[index - 1]!, after = authored[index]!;
      const list = outgoing.get(before) ?? [];
      list.push(after); outgoing.set(before, list); indegree.set(after, indegree.get(after)! + 1);
    }
  }
  const result: PortSlot[] = [], pending = new Set(items);
  // A wrapped slot loses a tie to a slot outside the wrap; stable port id is the last key on that bar (R3).
  const compare = (a: PortSlot, b: PortSlot): number => a.desired - b.desired || (servesWrap
    ? Number(a.wrapped) - Number(b.wrapped) || compareId(portId(a.port.ref), portId(b.port.ref))
    : a.sourceIndex - b.sourceIndex || a.documentIndex - b.documentIndex);
  while (pending.size) {
    const next = [...pending].filter(item => indegree.get(item) === 0).sort(compare)[0];
    if (!next) throw new Error('Bar author order contains a cycle');
    pending.delete(next); result.push(next);
    for (const after of outgoing.get(next) ?? []) indegree.set(after, indegree.get(after)! - 1);
  }
  return result;
}

export function slotsForNode(model: LayoutModel, node: LayoutNode, links: BarLink[]): PortSlot[] {
  const byPort = new Map<string, BarLink[]>();
  for (const item of links) {
    const key = portId(item.port.ref), list = byPort.get(key) ?? [];
    list.push(item); byPort.set(key, list);
  }
  const servesWrap = model.wrapRequests !== undefined && links.some(item => inSelectedWrap(model, item.external.ref.node));
  const items = node.ports.flatMap((port, documentIndex) => {
    if (port.side !== 'top' && port.side !== 'bottom') return [];
    const peers = byPort.get(portId(port.ref)) ?? [];
    return [{
      port,
      desired: desiredX(model, peers, port, servesWrap),
      sourceIndex: Math.min(...peers.map(item => item.link.sourceIndex), Number.MAX_SAFE_INTEGER),
      documentIndex,
      pitch: node.sidePitch![port.side]!,
      links: peers,
      wrapped: servesWrap && peers.some(item => inSelectedWrap(model, item.external.ref.node)),
      slot: 0,
    }];
  });
  let prior: PortSlot | undefined;
  const ordered = authorConstrainedOrder(items);
  for (const item of ordered) {
    // Two ports of one face keep their neighbour pitch (`neighbourPitch`: the face pitch, or a pair pitch above it).
    const gap = prior !== undefined && prior.port.side === item.port.side ? Math.max(prior.pitch, item.pitch, neighbourPitch(node, item.port.side!, prior.port.ref, item.port.ref)) : 12;
    item.slot = prior === undefined ? item.desired : Math.max(item.desired, prior.slot + gap);
    prior = item;
  }
  return ordered;
}

/** Report only slots the installer actually fans out, never a speculative slot read. */
function reportFannedSlots(model: LayoutModel, items: readonly PortSlot[]): void {
  for (const item of items) {
    if (item.links.length && item.slot > item.desired + PLACEMENT_EPS) {
      const owners = item.links.map(link => link.link.owner);
      if (!model.diagnostics.some(diagnostic => diagnostic.code === 'BAR_SOURCE_FAN'
        && equal(diagnostic.owners, owners))) model.diagnostics.push({
        stage: 'placement', severity: 'warning', code: 'BAR_SOURCE_FAN', owners,
        message: `Fanned ${item.port.ref.node}.${item.port.ref.name ?? 'anonymous'}#${item.port.ref.ordinal} from x=${item.desired} to pitch-safe x=${item.slot}.`,
      });
    }
  }
}

function overlapMoreThanHalf(a: { min: number; max: number }, b: { min: number; max: number }): boolean {
  const overlap = Math.min(a.max, b.max) - Math.max(a.min, b.min);
  return overlap > Math.min(a.max - a.min, b.max - b.min) / 2 + PLACEMENT_EPS;
}

function mergedSpans(spans: Map<string, { min: number; max: number }>): void {
  const ids = [...spans.keys()], parent = new Map(ids.map(id => [id, id]));
  const root = (id: string): string => {
    let value = id;
    while (parent.get(value)! !== value) value = parent.get(value)!;
    return value;
  };
  const join = (a: string, b: string): void => { const ra = root(a), rb = root(b); if (ra !== rb) parent.set(rb, ra); };
  for (let i = 0; i < ids.length; i++) for (const other of ids.slice(i + 1)) {
    if (overlapMoreThanHalf(spans.get(ids[i]!)!, spans.get(other)!)) join(ids[i]!, other);
  }
  const unions = new Map<string, { min: number; max: number }>();
  for (const id of ids) {
    const key = root(id), span = spans.get(id)!, current = unions.get(key);
    unions.set(key, current ? { min: Math.min(current.min, span.min), max: Math.max(current.max, span.max) } : { ...span });
  }
  for (const id of ids) spans.set(id, { ...unions.get(root(id))! });
}

function peerSide(model: LayoutModel, item: BarLink): 'top' | 'bottom' {
  const peer = nodeTierIfAny(model, item.external.ref.node), bar = nodeTierIfAny(model, item.bar.id);
  // During shaping the stack can reach past a later tier before that tier moves down.
  if (peer !== undefined && bar !== undefined && peer !== bar) return peer < bar ? 'top' : 'bottom';
  return item.external.anchor!.y < item.port.anchor!.y ? 'top' : 'bottom';
}

function oppositeApproach(model: LayoutModel, item: BarLink): boolean {
  return peerSide(model, item) !== item.port.side;
}

function barGap(model: LayoutModel, upper: LayoutNode, lower: LayoutNode, links: BarLink[]): number {
  let gap = nodeGap(model, upper.id, lower.id);
  // The drop that has to pass between these bars carries its own resolved width.
  const pathStroke = Math.max(DEFAULT_STROKE_WIDTHS.path, ...links.map(item => linkStrokeWidth(item.link)));
  if (links.some(item => item.bar.id === upper.id && item.port.side === 'bottom' && oppositeApproach(model, item))) {
    gap = Math.max(gap, MIN_STEM + FOREIGN_NODE_CLEARANCE
      + (pathStroke + (lower.strokeWidth ?? DEFAULT_STROKE_WIDTHS.node)) / 2);
  }
  if (links.some(item => item.bar.id === lower.id && item.port.side === 'top' && oppositeApproach(model, item))) {
    gap = Math.max(gap, MIN_STEM + FOREIGN_NODE_CLEARANCE
      + (pathStroke + (upper.strokeWidth ?? DEFAULT_STROKE_WIDTHS.node)) / 2);
  }
  return gap;
}

/** The slots, merged spans and width floors of the bars of one group, from the source anchors as they stand. The one place a bar's span is decided (7d shapes with it, `barReach` reserves with it). */
function barSpanPlan(model: LayoutModel, group: LayoutModel['groups'][string], allLinks: BarLink[], report: boolean): { slots: Map<string, PortSlot[]>; spans: Map<string, { min: number; max: number }>; floors: Map<string, number> } {
  const nodes = group.nodes.map(id => model.nodes[id]!);
  const slots = new Map<string, PortSlot[]>(), spans = new Map<string, { min: number; max: number }>(), floors = new Map<string, number>();
  for (const node of nodes) {
    const nodeSlots = slotsForNode(model, node, allLinks.filter(item => item.bar.id === node.id));
    if (report) reportFannedSlots(model, nodeSlots);
    slots.set(node.id, nodeSlots);
    const xs = nodeSlots.map(item => item.slot);
    const labelText = node.ports.length ? model.document.nodes[node.id]!.label : model.document.groups[group.id]!.label ?? '';
    const capacity = horizontalCapacity(node);
    const floor = Math.max(node.sizeFloor!.width, barLabelFloor(labelText), capacity);
    const centre = xs.length ? (Math.min(...xs) + Math.max(...xs)) / 2 : node.bounds!.x + node.bounds!.width / 2;
    const margin = Math.max(BAR_PADDING, ...(['top', 'bottom'] as const).flatMap(side => {
      const inset = portEndInsets(node, side); return [inset.low, inset.high];
    }));
    const width = Math.max(floor, xs.length ? Math.max(...xs) - Math.min(...xs) + 2 * margin : 0);
    // Keep the exact floor: `max - min` of a centred span can lose a bit and fall under it.
    floors.set(node.id, floor);
    spans.set(node.id, { min: centre - width / 2, max: centre + width / 2 });
  }
  mergedSpans(spans);
  return { slots, spans, floors };
}

/**
 * The extent 7d will give a bar group, read without moving anything: its stacked bars at their spans, and the group's insets beyond. Centring seats the groups
 * after the bar a band gap from it (`packClear`), so 7d, which may move no other group, finds the room held (ticket 19). `undefined` for a group with no node.
 */
export function barReach(model: LayoutModel, groupId: string): { x: number; width: number } | undefined {
  const group = model.groups[groupId];
  if (group === undefined || group.nodes.length === 0 || model.document.groups[groupId]?.shape !== 'bar') return undefined;
  const allLinks = model.links.map(link => barLink(model, link)).filter((item): item is BarLink => item !== undefined);
  // Keep the legacy bar-reach notes unless this bar group serves a routed wrap.
  const legacyNotes = model.wrapRequests === undefined || !allLinks.some(item =>
    model.document.nodes[item.bar.id]!.group === groupId && inSelectedWrap(model, item.external.ref.node));
  const { spans, floors } = barSpanPlan(model, group, allLinks, legacyNotes), inset = groupInsets(model, group);
  const boxes = group.nodes.map(id => { const node = model.nodes[id]!, span = spans.get(id)!;
    return { x: span.min, width: Math.max(node.sizeFloor!.width, horizontalCapacity(node), floors.get(id)!, span.max - span.min) }; });
  const minX = Math.min(...boxes.map(box => box.x)), maxX = Math.max(...boxes.map(box => box.x + box.width));
  const held = bandHeldBy(model, groupId) !== undefined, original = group.bounds!;
  const x = held ? Math.min(original.x, minX - inset.left) : minX - inset.left;
  const far = held ? Math.max(right(original), maxX + inset.right) : maxX + inset.right;
  return { x, width: far - x };
}

/** Shape bar nodes from current source anchors. This producer changes geometry but creates no paths or claims. */
export function shapeBars(model: LayoutModel): void {
  // 7d writes its decision before the first shape; every later shape and replay reads it (R1).
  if (model.barMemberDrops === undefined && !stageReached(model.stage, 'bars')) decideMemberDrops(model);
  const allLinks = model.links.map(link => barLink(model, link)).filter((item): item is BarLink => item !== undefined);
  for (const groupId of orderedGroupIds(model.document)) {
    if (model.document.groups[groupId]!.shape !== 'bar') continue;
    const group = model.groups[groupId]!, nodes = group.nodes.map(id => model.nodes[id]!);
    const { slots, spans, floors } = barSpanPlan(model, group, allLinks, true);
    const gaps = nodes.slice(0, -1).map((node, index) => barGap(model, node, nodes[index + 1]!, allLinks));
    const originalGroup = { ...group.bounds! }, inset = groupInsets(model, group);
    let y = group.bounds!.y + inset.top;
    for (const [index, node] of nodes.entries()) {
      const old = node.bounds!, span = spans.get(node.id)!, height = Math.max(node.sizeFloor!.height, old.height);
      const capacity = horizontalCapacity(node);
      const next = { x: span.min, y, width: Math.max(node.sizeFloor!.width, capacity, floors.get(node.id)!, span.max - span.min), height };
      const dx = next.x - old.x, dy = next.y - old.y, dw = next.width - old.width, dh = next.height - old.height;
      node.bounds = next; node.size = { width: next.width, height: next.height };
      const nodeSlots = slots.get(node.id)!;
      for (const port of node.ports) {
        const assigned = nodeSlots.find(item => item.port === port);
        if (assigned) port.anchor = { x: assigned.slot, y: port.side === 'top' ? next.y : bottom(next) };
        else if (port.anchor) port.anchor = {
          x: port.anchor.x + dx + (port.side === 'right' ? dw : 0),
          y: port.anchor.y + dy + (port.side === 'bottom' ? dh : 0),
        };
      }
      for (const side of ['top', 'bottom'] as const) node.ports.filter(port => port.side === side)
        .sort((a, b) => a.anchor!.x - b.anchor!.x || a.ref.ordinal - b.ref.ordinal)
        .forEach((port, engineOrder) => { port.engineOrder = engineOrder; });
      y = bottom(next) + (gaps[index] ?? 0);
    }
    if (nodes.length) {
      const minX = Math.min(...nodes.map(node => node.bounds!.x)), maxX = Math.max(...nodes.map(node => right(node.bounds!)));
      const x = bandHeldBy(model, group.id) !== undefined
        ? Math.min(originalGroup.x, minX - inset.left) : minX - inset.left;
      const far = bandHeldBy(model, group.id) !== undefined
        ? Math.max(right(originalGroup), maxX + inset.right) : maxX + inset.right;
      group.bounds = { x, y: nodes[0]!.bounds!.y - inset.top, width: far - x,
        height: bottom(nodes.at(-1)!.bounds!) - nodes[0]!.bounds!.y + inset.top + inset.bottom };
    }
  }
}

function outward(anchor: Point, side: LayoutPort['side'], length: number): Point {
  return side === 'top' ? { x: anchor.x, y: anchor.y - length }
    : side === 'bottom' ? { x: anchor.x, y: anchor.y + length }
      : side === 'left' ? { x: anchor.x - length, y: anchor.y }
        : { x: anchor.x + length, y: anchor.y };
}

function orientedLaneRuns(model: LayoutModel, item: BarLink): PathSegment[] {
  const fixed = item.link.fixedSegments ?? [];
  if (item.barAt === 'to') return fixed.map(segment => ({ ...segment, from: { ...segment.from }, to: { ...segment.to }, owner: { ...segment.owner } }));
  return [...fixed].reverse().map(segment => ({ ...segment, from: { ...segment.to }, to: { ...segment.from }, owner: { ...segment.owner } }));
}

function hintLaneRuns(model: LayoutModel, item: BarLink): PathSegment[] {
  if (!item.link.bundle) return orientedLaneRuns(model, item);
  const fromTier = model.groups[model.document.nodes[item.external.ref.node]!.group]!.tier!;
  const targetTier = model.groups[model.document.nodes[item.bar.id]!.group]!.tier!;
  const downward = fromTier < targetTier;
  return model.lanes.filter(lane => lane.owner.kind === 'link' && lane.owner.id === item.link.id)
    .sort((a, b) => downward ? a.tier - b.tier : b.tier - a.tier)
    .map(lane => {
      const top = { x: lane.x, y: lane.bounds.y }, low = { x: lane.x, y: bottom(lane.bounds) };
      return { from: downward ? top : low, to: downward ? low : top, owner: item.link.owner, lane: lane.id };
    });
}

function appendConnector(segments: PathSegment[], from: Point, to: Point, owner: LayoutLink['owner']): void {
  if (samePoint(from, to)) return;
  const push = (segment: PathSegment): void => {
    const prior = segments.at(-1);
    const vertical = Math.abs(segment.from.x - segment.to.x) <= PLACEMENT_EPS;
    const collinear = prior && prior.lane === undefined && segment.lane === undefined && samePoint(prior.to, segment.from)
      && (vertical ? Math.abs(prior.from.x - prior.to.x) <= PLACEMENT_EPS && Math.abs(prior.from.x - segment.from.x) <= PLACEMENT_EPS
        : Math.abs(prior.from.y - prior.to.y) <= PLACEMENT_EPS && Math.abs(prior.from.y - segment.from.y) <= PLACEMENT_EPS);
    if (collinear) prior.to = { ...segment.to };
    else segments.push(segment);
  };
  if (Math.abs(from.x - to.x) <= PLACEMENT_EPS || Math.abs(from.y - to.y) <= PLACEMENT_EPS) {
    push({ from: { ...from }, to: { ...to }, owner: { ...owner } });
    return;
  }
  const elbow = { x: to.x, y: from.y };
  push({ from: { ...from }, to: elbow, owner: { ...owner } });
  push({ from: elbow, to: { ...to }, owner: { ...owner } });
}

function crossesBar(segment: PathSegment, box: Rect): boolean {
  return Math.abs(segment.from.x - segment.to.x) <= PLACEMENT_EPS
    && segment.from.x >= box.x - PLACEMENT_EPS && segment.from.x <= right(box) + PLACEMENT_EPS
    && Math.max(segment.from.y, segment.to.y) > box.y + PLACEMENT_EPS
    && Math.min(segment.from.y, segment.to.y) < bottom(box) - PLACEMENT_EPS;
}

function crosses(model: LayoutModel, segments: PathSegment[], endpoint: string): string[] {
  return orderedGroupIds(model.document).flatMap(groupId => model.document.groups[groupId]!.shape === 'bar'
    ? model.groups[groupId]!.nodes : []).filter(id => {
    if (id === endpoint) return false;
    return segments.some(segment => crossesBar(segment, model.nodes[id]!.bounds!));
  });
}

/**
 * Node bodies a drop's reserved run really reaches into, outside the bars `crosses` already counts.
 *
 * `crosses` asks the question of bar nodes alone, because between an external port and its bar there
 * was never anything else: a `row` group has nothing below its nodes, so the column under a bottom
 * port is empty by construction. A `grid` group breaks that, and the rule wrote its `fixed` path and
 * an empty `barCross` through whatever stood there, with no diagnostic (stress ticket 26). The row
 * ranks of `grid.ts` keep a downward exit in the last row wherever they can; where they cannot —
 * more downward exits than one row holds, or a node that leaves both ways — this says so.
 *
 * It is a report, not a claim: nothing downstream reads it, and the drop keeps the geometry it had.
 * The bounding-box test is exact, because every drop segment is axis-aligned.
 *
 * It reports **penetration only, never clearance**. A drop threaded 10.75 px between two last-row
 * bodies says nothing here and fails G4 and G6 instead. The gates are the complete signal; this is a
 * hint that names the link and the node at the place the reservation was made, which is what the
 * silent case lacked (stress ticket 26 re-check).
 */
function obstructedBodies(model: LayoutModel, segments: PathSegment[], item: BarLink): string[] {
  const ends = new Set([item.link.attachments!.from.node, item.link.attachments!.to.node]);
  return orderedNodeIds(model.document).filter(id => {
    if (ends.has(id) || model.document.groups[model.document.nodes[id]!.group]!.shape === 'bar') return false;
    const box = model.nodes[id]!.bounds;
    return box !== undefined && segments.some(segment =>
      Math.max(segment.from.x, segment.to.x) > box.x + PLACEMENT_EPS && Math.min(segment.from.x, segment.to.x) < right(box) - PLACEMENT_EPS
      && Math.max(segment.from.y, segment.to.y) > box.y + PLACEMENT_EPS && Math.min(segment.from.y, segment.to.y) < bottom(box) - PLACEMENT_EPS);
  });
}

function sourceStemLength(model: LayoutModel, item: BarLink, slotX: number): number {
  if (item.external.side !== 'top' && item.external.side !== 'bottom') return MIN_STEM;
  const x = item.external.anchor!.x, destination = adjacentLaneX(model, item) ?? slotX;
  const direction = Math.sign(destination - x);
  if (!direction) return MIN_STEM;
  const peers = model.links.map(link => barLink(model, link)).filter((other): other is BarLink => other !== undefined
    && other.external.ref.node === item.external.ref.node && other.external.side === item.external.side
    && Math.sign((adjacentLaneX(model, other) ?? other.port.anchor!.x) - other.external.anchor!.x) === direction
    && direction * (other.external.anchor!.x - x) > PLACEMENT_EPS);
  // Staggered drops run parallel to each other, so the pitch carries the widest resolved stroke of
  // this drop and the peers it is staggered against, not the theme default.
  const stroke = Math.max(linkStrokeWidth(item.link), ...peers.map(peer => linkStrokeWidth(peer.link)));
  const spacing = (item.link.bundle || peers.some(peer => peer.link.bundle) ? 16 : 10) + stroke;
  return MIN_STEM + new Set(peers.map(peer => portId(peer.external.ref))).size * spacing;
}

function physicalPath(model: LayoutModel, item: BarLink, slotX: number, useHints: boolean): PathSegment[] {
  const external = item.external.anchor!, target = item.port.anchor!;
  const barNodes = Object.values(model.nodes).filter(node => isBarNode(model, node.id));
  // Approach rows and bypass tracks sit one stem outside the bars — and, if that lands within the
  // edge margin of the bar group's box, outside the box by the margin instead (ADR-0013).
  const groupBox = model.groups[model.document.nodes[item.bar.id]!.group]!.bounds!;
  const margin = GROUP_EDGE_LINK_CLEARANCE + linkStrokeWidth(item.link) / 2;
  const offEdge = (value: number, edge: number, outward: 1 | -1): number =>
    Math.abs(value - edge) < margin ? edge + outward * margin : value;
  const topY = offEdge(Math.min(...barNodes.map(node => node.bounds!.y)) - MIN_STEM, groupBox.y, -1);
  const bottomY = offEdge(Math.max(...barNodes.map(node => bottom(node.bounds!))) + MIN_STEM, bottom(groupBox), 1);
  const externalSide = peerSide(model, item);
  const targetSide = item.port.side as 'top' | 'bottom';
  const peerY = externalSide === 'top' ? topY : bottomY;
  const targetOut = outward(target, targetSide, MIN_STEM);
  const mandatory = useHints ? hintLaneRuns(model, item) : orientedLaneRuns(model, item);
  const segments: PathSegment[] = [];
  const startStem = outward(external, item.external.side, sourceStemLength(model, item, slotX));
  appendConnector(segments, external, startStem, item.link.owner);
  let cursor = startStem;
  for (const run of mandatory) {
    appendConnector(segments, cursor, run.from, item.link.owner);
    segments.push(run); cursor = run.to;
  }
  if (externalSide === targetSide) {
    const targetY = targetSide === 'top' ? topY : bottomY;
    appendConnector(segments, cursor, { x: slotX, y: targetY }, item.link.owner);
    appendConnector(segments, { x: slotX, y: targetY }, targetOut, item.link.owner);
  } else {
    const minX = offEdge(Math.min(...barNodes.map(node => node.bounds!.x)) - MIN_STEM, groupBox.x, -1);
    const maxX = offEdge(Math.max(...barNodes.map(node => right(node.bounds!))) + MIN_STEM, right(groupBox), 1);
    const bypassX = Math.abs(cursor.x - minX) <= Math.abs(cursor.x - maxX) ? minX : maxX;
    appendConnector(segments, cursor, { x: bypassX, y: peerY }, item.link.owner);
    appendConnector(segments, { x: bypassX, y: peerY }, { x: bypassX, y: targetOut.y }, item.link.owner);
    appendConnector(segments, { x: bypassX, y: targetOut.y }, targetOut, item.link.owner);
  }
  appendConnector(segments, targetOut, target, item.link.owner);
  // Preserve the exact fixed run; its collinear approaches also touch the closed lane rectangle.
  for (const run of mandatory) for (const segment of segments) {
    if (segment === run || segment.lane !== undefined || segment.from.x !== run.from.x || segment.to.x !== run.from.x) continue;
    if ([segment.from, segment.to].some(point => samePoint(point, run.from) || samePoint(point, run.to))) segment.lane = run.lane!;
  }
  return segments;
}

function annotateCrossings(model: LayoutModel, segments: PathSegment[], crossed: string[]): void {
  for (const segment of segments) {
    if (segment.lane !== undefined) {
      const lane = model.lanes.find(lane => lane.id === segment.lane)!;
      if (Math.min(segment.from.y, segment.to.y) === lane.bounds.y && Math.max(segment.from.y, segment.to.y) === bottom(lane.bounds)) continue;
    }
    const actual = crossed.filter(id => crossesBar(segment, model.nodes[id]!.bounds!));
    if (actual.length) segment.barCross = actual;
  }
}

function traversalPath(item: BarLink, physical: PathSegment[]): PathSegment[] {
  if (item.barAt === 'to') return physical;
  return [...physical].reverse().map(segment => ({ ...segment, from: { ...segment.to }, to: { ...segment.from }, owner: { ...segment.owner },
    ...(segment.barCross ? { barCross: [...segment.barCross] } : {}) }));
}

function points(segments: PathSegment[]): Point[] {
  return segments.length ? [{ ...segments[0]!.from }, ...segments.map(segment => ({ ...segment.to }))] : [];
}

function dropId(link: LayoutLink, crossed?: string): string {
  return crossed === undefined ? `bar-drop:${link.id}` : `bar-drop:${link.id}:cross:${crossed}`;
}

/** Replace every bar-owned path and drop reservation from final anchors and fixed lane corridors. */
export function rebuildBarDrops(model: LayoutModel): void {
  const candidates = model.links.map(link => barLink(model, link)).filter((item): item is BarLink => item !== undefined);
  for (const item of candidates) delete item.link.path;
  model.barDrops = [];
  // Every drop's traversal first: a drop that leaves a port shared with other routed links is split
  // under the fan tree's junction ids (ADR-0016), and the cohort that decides the rows needs every
  // drop's path at once.
  const built = new Map<string, { item: BarLink; slotX: number; physical: PathSegment[]; crossed: string[]; traversed: PathSegment[] }>();
  for (const item of candidates) {
    const slotX = item.port.anchor!.x;
    const physical = physicalPath(model, item, slotX, item.link.bundle !== undefined);
    const crossed = crosses(model, physical, item.bar.id);
    annotateCrossings(model, physical, crossed);
    built.set(item.link.id, { item, slotX, physical, crossed, traversed: traversalPath(item, physical) });
  }
  const pending = new Map([...built.values()].filter(entry => !entry.item.link.bundle)
    .map(entry => [entry.item.link.id, { ports: [portId(entry.item.external.ref)], segments: entry.traversed }] as const));
  const cohorts = treeCohorts(model, pending);
  for (const entry of built.values()) {
    const { item, slotX, crossed } = entry;
    let traversed = entry.traversed;
    if (!item.link.bundle) {
      const cohort = cohorts.find(c => portId(c.port.ref) === portId(item.external.ref) && c.links.includes(item.link));
      if (cohort) traversed = splitUnderJunctions(model, cohort.port, cohort.links, item.link, traversed, pending);
    }
    const span = { min: item.bar.bounds!.x, max: right(item.bar.bounds!) };
    const hint = points(traversed);
    const base = {
      layer: 'routed' as const, link: item.link.id,
      source: { ...item.link.attachments!.from }, port: { ...item.link.attachments!.to },
      slotX, span, hint, barCross: crossed,
    };
    const obstructed = obstructedBodies(model, traversed, item);
    if (obstructed.length) placementWarning(model, 'BAR_DROP_OBSTRUCTED',
      `Reserved drop of ${item.link.id} runs through ${obstructed.join(', ')}; the drop keeps its slot and the final gates judge the result.`,
      [item.link.id]);
    if (crossed.length) for (const node of crossed) model.barDrops.push({
      ...base, id: dropId(item.link, node), owner: { kind: 'barCross', node, link: item.link.id },
    });
    else model.barDrops.push({ ...base, id: dropId(item.link), owner: { ...item.link.owner } });
    if (!item.link.bundle) item.link.path = { owner: { ...item.link.owner }, layer: 'routed', fixed: true, ...pathStrokeWidth(item.link), segments: traversed };
    if (model.document.links[item.link.sourceIndex]!.route === undefined && !item.link.bundle) item.link.technique = 'orthogonal';
  }
}

/** Stage 7d. Geometry is edited in the callback; the transaction rebuilds all derived paths. */
export function bars(model: LayoutModel): LayoutModel {
  return withStageMutation(model, 'bars', shapeBars);
}

export { BAR_PADDING };
