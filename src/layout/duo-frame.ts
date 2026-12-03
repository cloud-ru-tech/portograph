import { contains, rectOverlap } from '../geometry/planar.js';
import type { Rect, Side } from '../model/geometry.js';
import { equal } from '../model/json-equality.js';
import type { LayoutDuo, LayoutGroup, LayoutModel, PlacedDuoFrame, LabelBand } from '../model/layout.js';
import { keptDuoEntries } from '../resolve/duos.js';
import { DUO_FRAME_PADDING, GROUP_PADDING } from './group-padding.js';
import { duoTitlePorts } from './read/title-edge.js';
import { pillProtrusion } from './row-gap-floor.js';
import { nodeGap } from './skeleton-graph.js';
import { GROUP_LABEL_GEOMETRY, measureTitle, titleRoom } from './title-room.js';

type Duo = Pick<LayoutDuo, 'left' | 'right' | 'label' | 'titleSide'>;
export type DuoFrames = ReadonlyMap<string, PlacedDuoFrame>;

const right = (box: Rect): number => box.x + box.width;
const bottom = (box: Rect): number => box.y + box.height;

/** The one stage-5 frame reservation rule. Restore checks its record without packing a row. */
export function duoFrameReservation(model: LayoutModel, duo: Duo): PlacedDuoFrame {
  const pills = (node: string): Record<Side, number> => ({
    left: pillProtrusion(model, node, 'left'), right: pillProtrusion(model, node, 'right'),
    top: pillProtrusion(model, node, 'top'), bottom: pillProtrusion(model, node, 'bottom'),
  });
  const label = duo.label;
  const box = { padding: DUO_FRAME_PADDING, minWidth: label === undefined ? 0 : titleRoom(label),
    leftPills: pills(duo.left), rightPills: pills(duo.right) };
  if (label === undefined) return { box };
  const ports = duoTitlePorts(model, new Set([duo.left, duo.right]));
  const votes = { top: 0, bottom: 0 };
  for (const { port } of ports.values()) {
    const side = port.naturalSide ?? port.side;
    if (side === 'top' || side === 'bottom') votes[side]++;
  }
  const side = duo.titleSide ?? (votes.top > votes.bottom ? 'bottom' : 'top');
  // The actual faces hold the feed legs. The natural sides cast the title vote (ADR-0011).
  const edge = [...ports].filter(([, { port }]) => port.side === side);
  const feeds = edge.map(([id]) => id).sort();
  const fed = new Set(edge.map(([, { node }]) => node));
  const fans = new Set(edge.filter(([, { count }]) => count > 1).map(([, { node }]) => node));
  // Hold a title-wide span beside a fan or several ports on one member, or beside both
  // members on an authored edge. Use the fan's outer side first. A tie takes the left.
  const shoulder = fans.has(duo.left) ? 'left' : fans.has(duo.right) ? 'right'
    : edge.length > 1 && (fed.size === 1 || duo.titleSide !== undefined)
      ? fed.has(duo.left) ? 'left' : 'right' : undefined;
  return { box, title: { side, feeds, height: measureTitle(label).height + GROUP_LABEL_GEOMETRY.bandExtra,
    ...(shoulder === undefined ? {} : { shoulder }) } };
}

/**
 * The visible outside reach. The strip centre holds the width floor; trimming one member does
 * not take room from the row neighbour on the other side of the duo.
 */
export function duoFrameSides(frame: PlacedDuoFrame, leftWidth: number, strip: number, rightWidth: number): { left: number; right: number } {
  const { box, title } = frame, half = (box.minWidth - strip) / 2;
  const pad = (side: 'left' | 'right', pills: number) => pills + box.padding + (title?.shoulder === side ? box.minWidth : 0);
  return { left: Math.max(pad('left', box.leftPills.left), half - leftWidth),
    right: Math.max(pad('right', box.rightPills.right), half - rightWidth) };
}

/** Project the reserved box onto the live faces. This is a translation/extent read, not another seat or title choice. */
function frameBounds(frame: PlacedDuoFrame, a: Rect, b: Rect): Rect {
  const sides = duoFrameSides(frame, a.width, b.x - right(a), b.width), { box, title } = frame;
  const x = a.x - sides.left;
  const y = Math.min(a.y - box.leftPills.top, b.y - box.rightPills.top) - box.padding - (title?.side === 'top' ? title.height : 0);
  const end = Math.max(bottom(a) + box.leftPills.bottom, bottom(b) + box.rightPills.bottom) + box.padding
    + (title?.side === 'bottom' ? title.height : 0);
  return { x, y, width: right(b) + sides.right - x, height: end - y };
}

function frameBand(id: string, title: NonNullable<PlacedDuoFrame['title']>, bounds: Rect): LabelBand {
  const { side, height } = title;
  return { id: `label-band:duo:${id}`, group: id, owner: { kind: 'duo', id }, layer: 'routed', side, clearance: 0,
    bounds: { x: bounds.x, y: side === 'top' ? bounds.y : bottom(bounds) - height, width: bounds.width, height } };
}

function frameRecords(model: LayoutModel, pending?: DuoFrames) {
  return pending ?? new Map(model.freeze?.placedDuos?.map(record => [record.id, record.frame]));
}

/** Empty before stage 5 and for a declined duo. Every reader joins the record by id. */
export function duoFrames(model: LayoutModel, pending?: DuoFrames, group?: LayoutGroup) {
  if (pending === undefined && model.freeze?.placedDuos === undefined) return [];
  const records = frameRecords(model, pending);
  return keptDuoEntries(model).flatMap(([id, duo]) => {
    const frame = records.get(id), holder = model.document.nodes[duo.left]!.group;
    if (frame === undefined || (group !== undefined && group.id !== holder)) return [];
    const bounds = frameBounds(frame, model.nodes[duo.left]!.bounds!, model.nodes[duo.right]!.bounds!);
    return [{ id, duo, group: holder, bounds, title: frame.title, band: frame.title === undefined ? undefined : frameBand(id, frame.title, bounds) }];
  });
}

/** The stage-5 containing row holds the frame and the usual parent padding, not the pill reach twice. */
export function duoFrameGroupRoom(model: LayoutModel, group: LayoutGroup, inset: Record<Side, number>,
  ordinary: Record<Side, number>, pending?: DuoFrames): Rect[] {
  return duoFrames(model, pending, group).map(({ bounds }) => {
    const sidePad = (side: Side): number => {
      const outerEdge = group.frame === undefined || side === 'left' || side === 'right' || ordinary[side] > 0;
      const base = outerEdge ? GROUP_PADDING : 0;
      return base + Math.max(0, inset[side] - ordinary[side]);
    };
    const left = sidePad('left'), top = sidePad('top');
    return { x: bounds.x - left, y: bounds.y - top,
      width: bounds.width + left + sidePad('right'), height: bounds.height + top + sidePad('bottom') };
  });
}

/** The body-gap floor at the outer edge of a framed row unit, and the extra reach a link label must clear. */
export function duoFrameGap(model: LayoutModel, a: string, b: string, stripWidth: (left: string, right: string) => number,
  pending?: DuoFrames): { floor: number; labelExtra: number } {
  if (pending === undefined && model.freeze?.placedDuos === undefined) return { floor: 0, labelExtra: 0 };
  const records = frameRecords(model, pending);
  const width = (node: string) => pending === undefined ? model.nodes[node]!.bounds!.width : model.nodes[node]!.size!.width;
  let left: number | undefined, right: number | undefined;
  for (const [id, duo] of keptDuoEntries(model)) {
    if (duo.right !== a && duo.left !== b) continue;
    const frame = records.get(id);
    if (frame === undefined) continue;
    const sides = duoFrameSides(frame, width(duo.left), stripWidth(duo.left, duo.right), width(duo.right));
    if (duo.right === a) left = sides.right;
    if (duo.left === b) right = sides.left;
  }
  if (left === undefined && right === undefined) return { floor: 0, labelExtra: 0 };
  const pillA = pillProtrusion(model, a, 'right'), pillB = pillProtrusion(model, b, 'left');
  return { floor: nodeGap(model, a, b) + (left ?? pillA) + (right ?? pillB),
    labelExtra: (left === undefined ? 0 : left - pillA) + (right === undefined ? 0 : right - pillB) };
}

/** Rule 7. Check the reserved box, band and witnesses on the geometry this stage publishes. */
export function duoFrameFault(model: LayoutModel, duo: Duo, group: LayoutGroup, frame: PlacedDuoFrame, id: string, links: ReadonlySet<string>): string | undefined {
  const expected = duoFrameReservation(model, duo);
  if (!equal(frame?.box, expected.box)) return 'frame box differs from its stage-5 reservation';
  if (frame.title?.side !== expected.title?.side) return 'title side differs from its stage-5 reservation';
  if (!equal(frame.title, expected.title)) return 'title band differs from its stage-5 reservation';
  if (!equal(frame, expected)) return 'unexpected field in the frame reservation';
  const a = model.nodes[duo.left]!, b = model.nodes[duo.right]!;
  const bounds = frameBounds(frame, a.bounds!, b.bounds!);
  if (!group.bounds || !contains(group.bounds, bounds)) return 'frame box stands outside its row';
  const foreign = group.nodes.find(node => node !== duo.left && node !== duo.right && rectOverlap(bounds, model.nodes[node]!.bounds!));
  if (foreign !== undefined) return `frame box contains foreign node ${foreign}`;
  const pill = group.nodes.find(node => node !== duo.left && node !== duo.right
    && model.nodes[node]!.ports.some(port => port.pill !== undefined && rectOverlap(bounds, port.pill.bounds)));
  if (pill !== undefined) return `foreign pill on ${pill} meets the frame border`;
  if ([a, b].some(node => node.ports.some(port => port.pill !== undefined && !contains(bounds, port.pill.bounds)))) return 'frame box does not hold its pills';
  const escaped = model.labels.find(label => label.role === 'link' && label.owner.kind === 'link'
    && links.has(label.owner.id) && label.bounds !== undefined && !contains(bounds, label.bounds));
  if (escaped !== undefined) return `frame box does not hold ${escaped.id}`;
  const title = model.labels.find(label => label.owner.kind === 'duo' && label.owner.id === id);
  if (title?.bounds !== undefined && (frame.title === undefined || !contains(frameBand(id, frame.title, bounds).bounds, title.bounds))) {
    return 'drawn title stands outside its reserved title band';
  }
}
