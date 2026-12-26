/**
 * The channel router: it changes the coarse route of each link into exact orthogonal geometry.
 *
 * It does not choose a side, a channel or a cell. It gives:
 * - the order and the place of the attachment points on each side,
 * - the level of each segment in its channel (inside or outside the frame lines there),
 * - the lane of each segment in its level,
 * - the lane counts, which go back into the geometry step until the channels fit their lanes.
 */
import type { Endpoint, InputDocument } from '../schema.js';
import { endpointPort, exitSide, within } from '../layout-file/ends.js';
import { portSlotOwner } from '../layout-file/types.js';
import type { AttachEnd, Channel, ResolvedBus, ResolvedLayout, ResolvedLink, Segment, Side } from '../layout-file/types.js';
import { adjacentChannel, channelName } from '../layout-file/route.js';
import { computeGeometry } from '../geometry/geometry.js';
import { DEFAULT_STYLE } from '../geometry/style.js';
import type { GeometryStyle } from '../geometry/style.js';
import type { Box, ChannelGeometry, ChannelLanes, Geometry, LaneLevel } from '../geometry/types.js';
import { assignLanes } from './lanes.js';
import { ALIGN_TOLERANCE } from '../geometry/align.js';
import type { LaneEnd, LaneItem } from './lanes.js';
import type { RouteOptions, RoutePoint } from './types.js';
import { endKey, frameExit, linkEnds, otherEnd } from './frame-pins.js';
import type { FramePin, LinkEnd } from './frame-pins.js';

type Route = NonNullable<ResolvedLink['route']>;
/** A direct link (`S N direct`): one straight line, no channels. */
export const isDirect = (r: Route): boolean => r.direct === true;
type Level = { side: LaneLevel['side']; slot: number };

/** One attachment point: a named port, or one bare end or group end. */
export interface PointPlan {
  key: string;
  owner: AttachEnd['owner'];
  side: Side;
  name: string;
  /** The adjacent channel of the side. */
  channel: string;
  /** The final position on the side (1..k), from the layout check (`AttachEnd.order`). */
  order: number;
  /** The owner is a node with `fill` (its box fills its span). */
  fill?: boolean;
  /** A slot of a port list: a declared port (with or without a link) or a gap. */
  slot?: true;
  /** A bus tap: it has a stub to the trunk and no link ends. */
  tap?: true;
  /** A point with an authored place (a side with align, or the end that a slot lines up with); it never moves. */
  pinned?: true;
  /** The length of its port pill along the side (pixels), for a declared port; set when the points are placed. */
  pill?: number;
  ends: { link: LinkPlan; which: 'from' | 'to'; exit: Side }[];
}
export interface SegPlan { link: LinkPlan; index: number; channel: Channel; name: string; range: Segment['range']; level: Level }
export interface LinkPlan { id: string; index: number; route: Route; inside: Set<string>; from: PointPlan; to: PointPlan; segs: SegPlan[] }
/**
 * A bus: one trunk segment in each trunk channel, and one tap point on a node side for each node. `link` holds the
 * trunk segments for the lane order (its id is the bus id); it is not a link and has no polyline of its own.
 */
export interface BusPlan { id: string; bus: ResolvedBus; link: LinkPlan; segs: SegPlan[]; taps: PointPlan[]; tapSeg: number[] }
/** The pixel lines of a bus: trunk pieces in trunk order, and a tap from each tap point to the trunk. */
export interface BusLines { trunk: [RoutePoint, RoutePoint][]; taps: { key: string; node: string; side: Side; from: RoutePoint; to: RoutePoint }[] }

/** The result of one routing pass on one geometry. */
export interface ChannelPass {
  geometry: Geometry;
  /** Lanes that this pass needs, by channel. */
  needs: Record<string, ChannelLanes>;
  /** True when each level has enough lanes in `geometry`. */
  fits: boolean;
  points: Map<string, RoutePoint>;
  polylines: Map<string, RoutePoint[]>;
  /** The two measured legs of each corner, before adding any hidden fan lead. */
  corners: Map<string, RoutePoint[]>;
  autoPins: Map<string, FramePin>;
  /** Sides that have no room for their points. */
  problems: PointProblem[];
  /** The lines of each bus, by bus id. */
  buses: Map<string, BusLines>;
}

const NEAR_SIDES: ReadonlySet<Side> = new Set<Side>(['S', 'E']);
/** Two stubs closer than this are at one place. It does not grow with the lane gap: it is about points, not lanes. */
export const samePlace = (style: GeometryStyle) => Math.min(style.laneGap, style.portPitch) / 2;
const along = (c: Channel, p: RoutePoint) => c.axis === 'h' ? p[0] : p[1];

/** Plans in cell space: attachment points, segments, the groups that hold both ends of each link. */
export function planLinks(input: InputDocument, layout: ResolvedLayout, frames: Map<string, ChannelGeometry['frames']>): { links: LinkPlan[]; points: Map<string, PointPlan>; buses: BusPlan[] } {
  const drawn = new Map(layout.groups.map(g => [g.id, g]));
  const groupsOf = new Map<string, Set<string>>();
  const holders = (end: AttachEnd) => {
    const owner = end.owner.id;
    if (!groupsOf.has(owner)) groupsOf.set(owner, new Set([...drawn.keys()].filter(id => within(input, id, owner))));
    return groupsOf.get(owner)!;
  };
  const points = new Map<string, PointPlan>();
  const links: LinkPlan[] = [];
  const rects = new Map(layout.nodes.map(n => [n.id, n.rect]));
  const filled = new Set(layout.nodes.filter(n => n.fill).map(n => n.id));
  // A direct link has no channel: its points get the channel of another link at the same point, or none ('').
  const point = (end: AttachEnd, channel: Channel | undefined): PointPlan => {
    const key = `${end.owner.kind}:${end.owner.id}:${end.side}:${end.point}`;
    let p = points.get(key);
    if (!p) { p = { key, owner: end.owner, side: end.side, name: end.point, channel: channel ? channelName(channel) : '', order: end.order, ends: [] }; points.set(key, p); }
    // Fill counts only along the side: N and S need a span over columns, E and W a span over rows.
    if (end.owner.kind === 'node' && filled.has(end.owner.id)) {
      const r = rects.get(end.owner.id)!, along = end.side === 'N' || end.side === 'S' ? r.cols : r.rows;
      if (along.end > along.start) p.fill = true;
    }
    if (!p.channel && channel) p.channel = channelName(channel);
    p.order = end.order;
    return p;
  };
  for (const link of layout.links) {
    if (!link.route) continue;
    const route = link.route;
    const a = holders(route.from), b = holders(route.to);
    const plan: LinkPlan = {
      id: link.id, index: link.index, route, inside: new Set([...a].filter(g => b.has(g))),
      from: point(route.from, route.channels[0]), to: point(route.to, route.channels[route.channels.length - 1]), segs: [],
    };
    plan.from.ends.push({ link: plan, which: 'from', exit: exitSide(input, route.from, route.to) });
    plan.to.ends.push({ link: plan, which: 'to', exit: exitSide(input, route.to, route.from) });
    plan.segs = route.segments.map((s, index) => {
      const name = channelName(s.channel);
      return { link: plan, index, channel: s.channel, name, range: s.range, level: levelOf(plan, s, frames.get(name) ?? [], drawn) };
    });
    links.push(plan);
  }
  // Buses: the trunk is inside the groups that hold all its tap nodes.
  const buses: BusPlan[] = (layout.buses ?? []).map(bus => {
    const taps = bus.taps.map(t => point(t, adjacentChannel(rects.get(t.owner.id)!, t.side)));
    for (const t of taps) t.tap = true;
    const holderSets = bus.taps.map(holders);
    const inside = new Set([...holderSets[0]!].filter(g => holderSets.every(h => h.has(g))));
    const link = { id: bus.id, index: -1, route: { from: bus.taps[0]!, to: bus.taps[0]!, via: [], channels: bus.trunk, segments: bus.segments, jumps: [] }, inside, from: taps[0]!, to: taps[0]!, segs: [] } as LinkPlan;
    link.segs = bus.segments.map((s, index) => {
      const name = channelName(s.channel);
      return { link, index, channel: s.channel, name, range: s.range, level: levelOf(link, s, frames.get(name) ?? [], drawn) };
    });
    return { id: bus.id, bus, link, segs: link.segs, taps, tapSeg: bus.tapChannel };
  });
  // Slots of the port lists: each declared port has its point, also without a link; a gap holds one place.
  for (const slot of layout.ports ?? []) {
    const p = point({ owner: portSlotOwner(slot), point: slot.point, side: slot.side, position: slot.order, order: slot.order }, undefined);
    p.slot = true;
  }
  return { links, points, buses };
}

/**
 * The level of a segment. It is inside the frame of group G (a frame line in this channel) when both ends of the
 * link are in G and the segment stays in the span of G along the channel. The innermost such group wins.
 */
function levelOf(link: LinkPlan, s: Segment, frames: ChannelGeometry['frames'], drawn: Map<string, ResolvedLayout['groups'][number]>): Level {
  let best: Level | undefined;
  for (const f of frames) {
    if (!link.inside.has(f.group)) continue;
    const rect = drawn.get(f.group)!.rect;
    const span = s.channel.axis === 'h' ? rect.cols : rect.rows;
    if (s.range[0] < 2 * (span.start - 1) || s.range[1] > 2 * span.end) continue;
    if (!best || f.slot < best.slot) best = { side: f.side, slot: f.slot };
  }
  return best ?? { side: 'middle', slot: 0 };
}

const levelKey = (name: string, l: Level) => `${name}|${l.side}|${l.slot}`;

/** Coordinates of the attachment points: even spacing on the side, positions from the file, the free points by key. */
function placePoints(geo: Geometry, points: Map<string, PointPlan>, style: GeometryStyle, problems: PointProblem[]): Map<string, RoutePoint> {
  const nodeBox = new Map(geo.nodes.map(n => [n.id, n.box]));
  const groupBox = new Map(geo.groups.map(g => [g.id, g.box]));
  const channel = new Map(geo.channels.map(c => [c.name, c]));
  const boxOf = (o: AttachEnd['owner']) => (o.kind === 'node' ? nodeBox : groupBox).get(o.id)!;
  const centre = (b: Box, horizontal: boolean) => horizontal ? b.x + b.w / 2 : b.y + b.h / 2;
  const bandCentre = (c: Channel) => { const g = channel.get(channelName(c))!; return g.start + g.size / 2; };

  /** The same "toward" in pixels: only to move a point to the side where its links go. */
  const towardPx = (p: PointPlan): number => {
    const horizontal = p.side === 'N' || p.side === 'S';
    let sum = 0;
    for (const { link, which } of p.ends) {
      const segs = link.segs;
      sum += segs.length <= 1 ? centre(boxOf((which === 'from' ? link.to : link.from).owner), horizontal) : bandCentre((which === 'from' ? segs[1]! : segs[segs.length - 2]!).channel);
    }
    return sum / p.ends.length;
  };

  const bySide = new Map<string, PointPlan[]>();
  for (const p of points.values()) {
    const k = `${p.owner.kind}:${p.owner.id}:${p.side}`;
    bySide.set(k, [...(bySide.get(k) ?? []), p]);
  }
  const pills = new Map([...geo.nodes, ...geo.groups].map(n => [n.id, n.portPills ?? {}]));
  for (const p of points.values()) if (p.slot) { const pill = pills.get(p.owner.id)?.[p.name]; if (pill) p.pill = pill.height; }
  const result = new Map<string, RoutePoint>();
  const taken = new Map<string, number[]>(); // `<channel>:<side>` -> coordinates of the points placed so far
  const place = (owner: AttachEnd['owner'], side: Side, list: PointPlan[]) => {
    const k = list.length;
    const order = [...list].sort((x, y) => x.order - y.order);
    const box = boxOf(owner);
    const horizontal = side === 'N' || side === 'S';
    const fixed = side === 'N' ? box.y : side === 'S' ? box.y + box.h : side === 'W' ? box.x : box.x + box.w;
    // Stubs that come into the same channel band from the same side: a group point keeps clear of them. The band is
    // the adjacent channel of this side (from the cells of the owner); a point without a stub (direct, corner) has no
    // place in it and takes no room from other sides.
    const cell = (owner.kind === 'node' ? geo.nodes : geo.groups).find(x => x.id === owner.id)!.cell;
    const sideKey = `${channelName(adjacentChannel(cell, side))}:${side}`;
    const used = taken.get(sideKey) ?? [];
    taken.set(sideKey, used);
    let coords: number[];
    if (order.every(p => geo.fixedPoints?.[p.key] !== undefined) && owner.kind === 'group') {
      coords = order.map(p => geo.fixedPoints![p.key]!);
    } else if (owner.kind === 'node') {
      const start = horizontal ? box.x : box.y, len = horizontal ? box.w : box.h;
      coords = order.map((_, i) => start + (i + 1) * len / (k + 1));
    } else {
      const placed = groupCoords(geo, owner.id, horizontal, k, used, style);
      if (typeof placed === 'string') {
        problems.push({ link: order[0]!.ends[0]!.link.id, owner: owner.id, message: placed });
        const start = horizontal ? box.x : box.y, len = horizontal ? box.w : box.h;
        coords = order.map((_, i) => start + (i + 1) * len / (k + 1));
      } else coords = placed;
    }
    order.forEach((p, i) => {
      const c = coords[i]!;
      if (hasStub(p)) used.push(c);
      result.set(p.key, horizontal ? [c, fixed] : [fixed, c]);
    });
  };
  // Nodes first, so that group points can keep clear of node points on the same line.
  const namedFrames = geo.groups.some(g => g.portPills);
  const entries = [...bySide.entries()].sort(([a], [b]) => (a.startsWith('node') ? 0 : 1) - (b.startsWith('node') ? 0 : 1)
    || (namedFrames ? (a < b ? -1 : a > b ? 1 : 0) : 0));
  for (const [, list] of entries) place(list[0]!.owner, list[0]!.side, list);
  // Authored places (align) replace the even places; these points do not move after this.
  for (const p of points.values()) {
    const along = geo.fixedPoints?.[p.key];
    if (along === undefined) continue;
    const xy = result.get(p.key)!;
    result.set(p.key, p.side === 'N' || p.side === 'S' ? [along, xy[1]] : [xy[0], along]);
    p.pinned = true;
  }
  const moved = placeInline(points, result, nodeBox, new Set(Object.keys(geo.fixedPoints ?? {})), style, problems);
  alignFill(points, result, nodeBox, style);
  align(points, result, nodeBox, groupBox, style);
  separate(points, result, towardPx, boxOf, style, namedFrames);
  checkInline(moved, points, result, style, problems);
  return result;
}

const horizontalSide = (s: Side) => s === 'N' || s === 'S';
/** The distance that two points of one side keep: half a port pitch, or more for two pills. */
const pointRoom = (style: GeometryStyle, a: PointPlan, b?: PointPlan) => Math.max(style.portPitch / 2, ((a.pill ?? 0) + (b?.pill ?? 0)) / 2 + style.portLabelGap / 2);
const alongOf = (at: Map<string, RoutePoint>, p: PointPlan) => { const xy = at.get(p.key)!; return horizontalSide(p.side) ? xy[0] : xy[1]; };
const fmtPx = (v: number) => Number(v.toFixed(1));

/**
 * Inline links (see "Inline link" in the format): one end keeps its place and the other end moves into line with it.
 * A slot or an end that `align` places keeps its place; else the end on the shorter box side keeps its place, and on a
 * tie the `to` end moves. Both ends are then pinned: no later move changes them. A place off the box side is a
 * `link-inline` problem; the order of the side is checked after the other moves (`checkInline`).
 */
function placeInline(points: Map<string, PointPlan>, at: Map<string, RoutePoint>, nodeBox: Map<string, Box>, aligned: Set<string>, style: GeometryStyle, problems: PointProblem[]): Map<PointPlan, LinkPlan> {
  const links = new Map<string, LinkPlan>();
  for (const p of points.values()) for (const e of p.ends) if (e.link.route.inline) links.set(e.link.id, e.link);
  const moved = new Map<PointPlan, LinkPlan>();
  const length = (p: PointPlan) => { const b = nodeBox.get(p.owner.id)!; return horizontalSide(p.side) ? b.w : b.h; };
  for (const link of [...links.values()].sort((a, b) => a.index - b.index)) {
    const { from, to } = link;
    // `pinned` is not the test: this step pins the ends of each pass, and the plans are kept between passes.
    const fixed = (p: PointPlan) => p.slot === true || aligned.has(p.key);
    if (fixed(from) && fixed(to)) {
      if (Math.abs(alongOf(at, from) - alongOf(at, to)) > ALIGN_TOLERANCE) {
        problems.push({ code: 'link-inline', link: link.id, owner: to.owner.id, message: `link ${link.id} is inline, but both of its ends have a fixed place (a port slot or align): ${fmtPx(alongOf(at, from))} on ${from.owner.id} and ${fmtPx(alongOf(at, to))} on ${to.owner.id}; one end must be free to move, so use a bare end, change the port list, or use direct` });
      }
      continue;
    }
    const mover = fixed(from) ? to : fixed(to) ? from : length(from) > length(to) ? from : to;
    const keeper = mover === from ? to : from;
    const target = alongOf(at, keeper);
    const b = nodeBox.get(mover.owner.id)!, lo = horizontalSide(mover.side) ? b.x : b.y, hi = lo + length(mover), room = pointRoom(style, mover);
    keeper.pinned = true;
    if (target < lo + room - ALIGN_TOLERANCE || target > hi - room + ALIGN_TOLERANCE) {
      problems.push({ code: 'link-inline', link: link.id, owner: mover.owner.id, message: `link ${link.id} is inline: its end on side ${mover.side} of ${mover.owner.id} would be at ${fmtPx(target)}, in line with ${keeper.owner.id}, but that is off the box side (${fmtPx(lo + room)} to ${fmtPx(hi - room)}); give ${mover.owner.id} a longer side (a span with fill), move ${keeper.owner.id}, give the end on ${keeper.owner.id} another position number, or use direct` });
      mover.pinned = true;
      continue;
    }
    const xy = at.get(mover.key)!;
    at.set(mover.key, horizontalSide(mover.side) ? [target, xy[1]] : [xy[0], target]);
    mover.pinned = true;
    moved.set(mover, link);
  }
  return moved;
}

/** The moved end of an inline link keeps the order of its side and the distance to its neighbours, after all moves. */
function checkInline(moved: Map<PointPlan, LinkPlan>, points: Map<string, PointPlan>, at: Map<string, RoutePoint>, style: GeometryStyle, problems: PointProblem[]): void {
  if (!moved.size) return;
  const sides = bySides(points);
  for (const [p, link] of moved) {
    const list = sides.get(`${p.owner.kind}:${p.owner.id}:${p.side}`)!.sort((a, b) => a.order - b.order);
    const i = list.indexOf(p), c = alongOf(at, p);
    const what = (q: PointPlan) => q.slot ? `port ${q.name.replace(/#1$/, '')}` : q.tap ? `the tap of bus ${q.ends[0]?.link.id ?? q.name.replace(/:bus$/, '')}` : q.ends.length ? `the end of link ${q.ends.map(e => e.link.id).join(', ')}` : `point ${q.name}`;
    for (const [q, after] of [[list[i - 1], false], [list[i + 1], true]] as const) {
      if (!q) continue;
      const d = after ? alongOf(at, q) - c : c - alongOf(at, q), need = pointRoom(style, p, q);
      if (d >= need - ALIGN_TOLERANCE) continue;
      problems.push({ code: 'link-inline', link: link.id, owner: p.owner.id, message: `link ${link.id} is inline: its end on side ${p.side} of ${p.owner.id} is at ${fmtPx(c)}, but ${what(q)} on that side is at ${fmtPx(alongOf(at, q))}, and the order of the side puts it ${after ? 'after' : 'before'} the inline end with ${fmtPx(need)} px between them; give the inline end or that end a position number that puts them in the other order, move a node, or use direct` });
      break;
    }
  }
}

/**
 * Move points of one side into line with targets, in port order (see "Point places" in the format). The targets come
 * from a snapshot taken before any move, so the result does not depend on the order of the links in the input file.
 * A point moves when its target is on the side (half a port pitch from its ends) and the side keeps the order of its
 * points and half a port pitch between them.
 */
function projectSide(list: PointPlan[], targetOf: (q: PointPlan) => number | undefined, at: Map<string, RoutePoint>, box: Box, style: GeometryStyle): void {
  const horizontal = list[0]!.side === 'N' || list[0]!.side === 'S';
  const coordOf = (p: PointPlan) => { const xy = at.get(p.key)!; return horizontal ? xy[0] : xy[1]; };
  const lo = horizontal ? box.x : box.y, hi = lo + (horizontal ? box.w : box.h);
  // A port pill stays on the box and clear of the next pill.
  const room = (a: PointPlan, b?: PointPlan) => Math.max(style.portPitch / 2, ((a.pill ?? 0) + (b?.pill ?? 0)) / 2 + style.portLabelGap / 2);
  // A slot of a port list never moves: its place comes from the port list and the even places only.
  // All other points with a target move together. When two places break the order or the distance, each point of the
  // pair that moves goes back to its even place (both, when both move): no point wins over another. The test runs
  // again until no point goes back, so the result does not depend on the order of the points or of the links.
  const sorted = [...list].sort((a, b) => a.order - b.order);
  const now = new Map(sorted.map(p => [p, coordOf(p)]));
  const next = new Map(sorted.map(p => { const t = p.slot || p.pinned ? undefined : targetOf(p); return [p, t !== undefined && t >= lo + room(p) && t <= hi - room(p) ? t : now.get(p)!]; }));
  for (;;) {
    const back = new Set<PointPlan>();
    for (let i = 0; i < sorted.length; i++) for (let j = i + 1; j < sorted.length; j++) {
      const a = sorted[i]!, b = sorted[j]!, x = next.get(a)!, y = next.get(b)!;
      if (x < y && y - x >= room(a, b)) continue;
      for (const p of [a, b]) if (next.get(p) !== now.get(p)) back.add(p);
    }
    if (!back.size) break;
    for (const p of back) next.set(p, now.get(p)!);
  }
  for (const q of sorted) {
    if (next.get(q) === now.get(q)) continue;
    const xy = at.get(q.key)!;
    at.set(q.key, horizontal ? [next.get(q)!, xy[1]] : [xy[0], next.get(q)!]);
  }
}

/** The points of each side, by `<owner kind>:<owner id>:<side>`. */
function bySides(points: Map<string, PointPlan>): Map<string, PointPlan[]> {
  const sides = new Map<string, PointPlan[]>();
  for (const p of points.values()) {
    const k = `${p.owner.kind}:${p.owner.id}:${p.side}`;
    sides.set(k, [...(sides.get(k) ?? []), p]);
  }
  return sides;
}

/**
 * Fill projection. On a side along which a `fill` node spans more than one track, a point whose one link is direct or
 * goes through one channel, to a parallel side of a node without fill, moves into line with the other end.
 */
function alignFill(points: Map<string, PointPlan>, at: Map<string, RoutePoint>, nodeBox: Map<string, Box>, style: GeometryStyle): void {
  const snapshot = new Map(at);
  const horizontal = (s: Side) => s === 'N' || s === 'S';
  for (const list of bySides(points).values()) {
    if (!list[0]!.fill) continue;
    projectSide(list, q => {
      if (q.ends.length !== 1) return undefined;
      const link = q.ends[0]!.link;
      if (link.segs.length !== 1 && !isDirect(link.route)) return undefined;
      const p = link.from === q ? link.to : link.from;
      if (p.fill || horizontal(p.side) !== horizontal(q.side)) return undefined;
      const xy = snapshot.get(p.key)!;
      return horizontal(q.side) ? xy[0] : xy[1];
    }, at, nodeBox.get(list[0]!.owner.id)!, style);
  }
}

/**
 * Jog removal. A point on an N or W side whose one link goes through one channel to a point on the facing S or E side
 * of that channel, at most two lane gaps away, moves into line with it. "S N" then reads as one straight line when the
 * even places of the points differ only a little.
 */
function align(points: Map<string, PointPlan>, at: Map<string, RoutePoint>, nodeBox: Map<string, Box>, groupBox: Map<string, Box>, style: GeometryStyle): void {
  const snapshot = new Map(at);
  const coordOf = (p: PointPlan) => { const xy = snapshot.get(p.key)!; return p.side === 'N' || p.side === 'S' ? xy[0] : xy[1]; };
  for (const list of bySides(points).values()) {
    if (NEAR_SIDES.has(list[0]!.side)) continue;
    const owner = list[0]!.owner;
    projectSide(list, q => {
      if (q.ends.length !== 1) return undefined;
      const link = q.ends[0]!.link;
      if (link.segs.length !== 1) return undefined;
      const p = link.from === q ? link.to : link.from;
      if (!NEAR_SIDES.has(p.side) || p.channel !== q.channel) return undefined;
      const d = Math.abs(coordOf(p) - coordOf(q));
      return d < 1e-9 || d > 2 * style.laneGap ? undefined : coordOf(p);
    }, at, (owner.kind === 'node' ? nodeBox : groupBox).get(owner.id)!, style);
  }
}

/**
 * Two points that face each other across a channel at one place make the stubs of two links collinear.
 * A lane order can separate them only in one direction, and a crossing pair of links needs both. So a point on the
 * far side (N, W) that is at the place of a point on the near side (S, E) moves just out of that place, towards its
 * links, except when one link goes straight between the two points. The move must keep the point on its box side,
 * keep the order on the side, and keep the same distance to the other points on the side. If no such move exists,
 * the point stays; the lane order then reports the overlap.
 */
/** A point with a stub into its channel: it has a link that is not direct. */
const hasStub = (p: PointPlan) => p.tap === true || p.ends.some(e => !isDirect(e.link.route) && !e.link.route.corner) || (!p.ends.length && !p.slot);

function separate(points: Map<string, PointPlan>, at: Map<string, RoutePoint>, towardPx: (p: PointPlan) => number, boxOf: (o: AttachEnd['owner']) => Box, style: GeometryStyle, namedFrames: boolean): void {
  const sep = samePlace(style);
  const near = new Map<string, PointPlan[]>();
  const siblings = new Map<string, PointPlan[]>();
  for (const p of points.values()) {
    if (NEAR_SIDES.has(p.side)) near.set(p.channel, [...(near.get(p.channel) ?? []), p]);
    const k = `${p.owner.kind}:${p.owner.id}:${p.side}`;
    siblings.set(k, [...(siblings.get(k) ?? []), p]);
  }
  const coordOf = (p: PointPlan) => { const xy = at.get(p.key)!; return p.side === 'N' || p.side === 'S' ? xy[0] : xy[1]; };
  for (const q of points.values()) {
    // A bus tap (no ends) and a slot of a port list stay.
    if (NEAR_SIDES.has(q.side) || q.slot || q.pinned || !hasStub(q) || !q.ends.length) continue;
    const c = coordOf(q);
    // On the two faces of a passage, unrelated stubs can line up without
    // sharing a lane level. Moving the member would introduce a needless jog.
    const levels = (p: PointPlan) => p.ends.flatMap(({ link, which }) => {
      const seg = which === 'from' ? link.segs[0] : link.segs.at(-1);
      return seg ? [levelKey(seg.name, seg.level)] : [];
    });
    const clash = (near.get(q.channel) ?? []).filter(p => hasStub(p) && Math.abs(coordOf(p) - c) < sep
      && (!namedFrames || p.tap || levels(p).some(l => levels(q).includes(l))));
    if (!clash.length) continue;
    const straight = clash.some(p => q.ends.some(e => e.link.segs.length === 1 && (e.link.from === p || e.link.to === p)));
    if (straight) continue;
    const box = boxOf(q.owner);
    const lo = q.side === 'N' ? box.x : box.y, hi = lo + (q.side === 'N' ? box.w : box.h);
    const others = siblings.get(`${q.owner.kind}:${q.owner.id}:${q.side}`)!.filter(o => o !== q).map(coordOf);
    const gap = Math.min(sep, ...others.map(o => Math.abs(o - c)));
    const ok = (m: number) => m > lo && m < hi && others.every(o => (o < c) === (o < m) && Math.abs(o - m) >= gap)
      && clash.every(p => Math.abs(coordOf(p) - m) >= sep);
    const toward = towardPx(q) >= c ? 1 : -1;
    const candidates = [toward, -toward].map(dir => clash.reduce((m, p) => dir > 0 ? Math.max(m, coordOf(p) + sep) : Math.min(m, coordOf(p) - sep), c));
    const moved = candidates.find(ok);
    if (moved === undefined) continue;
    const xy = at.get(q.key)!;
    at.set(q.key, q.side === 'N' ? [moved, xy[1]] : [xy[0], moved]);
  }
}

/** A side that has no room for its points. */
export interface PointProblem { link: string; owner: string; message: string; code?: 'point-capacity' | 'link-inline' }

/**
 * Points on a group side, in their order. They go over the tracks of the group (not over the channels inside it,
 * where lanes go), outside the places of the points that are already on the same line (`used`), evenly over the
 * free length. The mapping keeps the order. When the free length cannot give each point `samePlace` of room,
 * the result is a message for a capacity error.
 */
function groupCoords(geo: Geometry, id: string, horizontal: boolean, k: number, used: number[], style: GeometryStyle): number[] | string {
  const g = geo.groups.find(x => x.id === id)!;
  const r = horizontal ? g.cell.cols : g.cell.rows;
  const sep = samePlace(style);
  let free: [number, number][] = (horizontal ? geo.cols : geo.rows)
    .filter(t => t.index >= r.start && t.index <= r.end && t.size > 0)
    .map(t => [t.start, t.start + t.size]);
  for (const u of used) {
    free = free.flatMap(([a, b]): [number, number][] => u + sep <= a || u - sep >= b ? [[a, b]] : [[a, Math.min(b, u - sep)], [Math.max(a, u + sep), b]])
      .filter(([a, b]) => b - a > 1e-6);
  }
  const total = free.reduce((sum, [a, b]) => sum + b - a, 0);
  if (total / (k + 1) < sep) {
    return `group ${id} has ${k} attachment point${k === 1 ? '' : 's'} on its ${horizontal ? 'N or S' : 'E or W'} side, but its tracks give only ${Math.floor(total)} px of free length for them (${Math.ceil((k + 1) * sep)} px needed); give the group a rectangle with more tracks that have content, or put some links on another side`;
  }
  const at = (d: number): number => {
    for (const [a, b] of free) { if (d <= b - a) return a + d; d -= b - a; }
    return free[free.length - 1]![1];
  };
  return Array.from({ length: k }, (_, i) => at((i + 1) * total / (k + 1)));
}

interface AutoEnd { id: string; which: LinkEnd; exit: Side; peer: Endpoint }

function planAutoEnds(input: InputDocument, layout: ResolvedLayout, points: Map<string, PointPlan>) {
  const ports = new Map([...points.values()].filter(p => p.slot && p.owner.kind === 'group').map(p => [p.name, p]));
  const auto = new Map<string, AutoEnd[]>();
  for (const link of layout.links) {
    if (link.route || link.bus) continue;
    const io = input.links[link.index]!;
    for (const which of linkEnds) {
      const end = io[which];
      if (!('group' in end) || end.port === undefined) continue;
      const port = endpointPort(end)!, p = ports.get(port);
      // A stale or missing slot is refused by computeGeometry before this stage.
      if (!p) continue;
      const peer = io[otherEnd[which]];
      const entry = { id: link.id, which, exit: frameExit(input, end, peer, p.side), peer };
      auto.set(port, [...auto.get(port) ?? [], entry]);
    }
  }
  return auto;
}

/** One set of places per face for channel and auto leads. The short diagonal from
 * the common centre to a lead is hidden inside the measured name box. */
function fanLeads(geo: Geometry, points: Map<string, PointPlan>, at: Map<string, RoutePoint>, gap: number, auto: Map<string, AutoEnd[]>) {
  const leads = new Map<AttachEnd, RoutePoint>(), autoPins = new Map<string, FramePin>();
  const frames = new Map(geo.groups.map(g => [g.id, g]));
  const boxes = new Map([...geo.nodes, ...geo.groups].map(o => [o.id, o.box]));
  const known = new Map([...points.values()].filter(p => p.slot).map(p => [p.name, at.get(p.key)!]));
  const autoPeer = (peer: Endpoint): RoutePoint => {
    const fixed = known.get(endpointPort(peer) ?? '');
    if (fixed) return fixed;
    const box = boxes.get('group' in peer ? peer.group : peer.node);
    // Fallback reports the missing box. Until then its end cannot influence the order by geometry.
    return box ? [box.x + box.w / 2, box.y + box.h / 2] : [0, 0];
  };
  for (const p of points.values()) {
    if (!p.slot || p.owner.kind !== 'group') continue;
    const pending = auto.get(p.name) ?? [];
    if (!pending.length && p.ends.length < 2) continue;
    const depth = frames.get(p.owner.id)!.portPills![p.name]!.width / 2;
    const centre = at.get(p.key)!;
    const [x, y] = centre;
    const ends = [
      ...p.ends.map(({ link, which, exit }) => ({ id: link.id, which, exit, peer: at.get(link[otherEnd[which]].key)!,
        channel: link.route[which], direct: isDirect(link.route) })),
      ...pending.map(e => ({ ...e, peer: autoPeer(e.peer), channel: undefined, direct: false })),
    ];
    for (const face of new Set(ends.map(e => e.exit))) {
      const sameFace = ends.filter(e => e.exit === face);
      const axis = horizontalSide(face) ? 0 : 1;
      // Peer coordinate, then link id, then the end of a self-link.
      sameFace.sort((a, b) => a.peer[axis] - b.peer[axis] || (a.id < b.id ? -1 : a.id > b.id ? 1
        : a.which === b.which ? 0 : a.which === 'from' ? -1 : 1));
      sameFace.forEach(({ id, which, channel, direct }, i) => {
        if (direct || (channel && sameFace.length < 2)) return;
        const d = NEAR_SIDES.has(face) ? depth : -depth, offset = (i - (sameFace.length - 1) / 2) * gap;
        const anchor: RoutePoint = axis === 0 ? [x + offset, y + d] : [x + d, y + offset];
        if (channel) leads.set(channel, anchor);
        else autoPins.set(endKey(id, which), { port: p.name, at: centre, anchor, side: p.side, exit: face });
      });
    }
  }
  return { leads, autoPins };
}

interface SegGeo {
  seg: SegPlan;
  lo: number; hi: number;
  ends: LaneEnd[];
  zero: boolean;
  lane: number;
}

/** One pass: points, segment intervals, levels, lanes and polylines on one geometry. */
export function channelPass(geo: Geometry, links: LinkPlan[], points: Map<string, PointPlan>, style: GeometryStyle, buses: BusPlan[] = [], auto = new Map<string, AutoEnd[]>()): ChannelPass {
  const problems: PointProblem[] = [];
  const at = placePoints(geo, points, style, problems);
  const channel = new Map(geo.channels.map(c => [c.name, c]));
  const band = (c: Channel) => { const g = channel.get(channelName(c))!; return [g.start, g.start + g.size] as const; };
  const mid = (c: Channel) => { const [a, b] = band(c); return (a + b) / 2; };
  const levelGeo = (name: string, l: Level) => channel.get(name)!.levels.find(x => x.side === l.side && x.slot === l.slot)!;

  const { leads, autoPins } = fanLeads(geo, points, at, style.laneGap, auto);
  const lead = (link: LinkPlan, which: 'from' | 'to') => leads.get(link.route[which]) ?? at.get(link[which].key)!;
  const segGeo: SegGeo[] = [];
  const bySeg = new Map<SegPlan, SegGeo>();
  for (const link of links) {
    const P = lead(link, 'from'), Q = lead(link, 'to');
    const segs = link.segs, m = segs.length;
    // The far end of segment j along its own channel, seen from segment `from` (a neighbour).
    const farEnd = (j: number, towards: 'in' | 'out'): number => {
      const s = segs[j]!;
      if (towards === 'in') return j === 0 ? along(s.channel, P) : mid(segs[j - 1]!.channel);
      return j === m - 1 ? along(s.channel, Q) : mid(segs[j + 1]!.channel);
    };
    for (let i = 0; i < m; i++) {
      const s = segs[i]!, c = s.channel;
      const ends: LaneEnd[] = [];
      let lo = Infinity, hi = -Infinity;
      // The stub comes from the side of the level where the point is. A node point is outside the band; a group
      // point is on a frame line in the band, so compare with the level.
      const lv = levelGeo(s.name, s.level), levelMid = (lv.start + lv.end) / 2;
      const portEnd = (p: RoutePoint, name: string) => {
        const x = along(c, p), cross = c.axis === 'h' ? p[1] : p[0];
        lo = Math.min(lo, x); hi = Math.max(hi, x);
        ends.push({ at: x, dir: cross < levelMid ? -1 : 1, point: name });
      };
      const turnEnd = (j: number, towards: 'in' | 'out') => {
        const [a, b] = band(segs[j]!.channel);
        lo = Math.min(lo, a); hi = Math.max(hi, b);
        ends.push({ at: (a + b) / 2, dir: farEnd(j, towards) < mid(c) ? -1 : 1 });
      };
      if (i === 0) portEnd(P, link.from.key); else turnEnd(i - 1, 'in');
      if (i === m - 1) portEnd(Q, link.to.key); else turnEnd(i + 1, 'out');
      const zero = m === 1 && Math.abs(along(c, P) - along(c, Q)) < 1e-6;
      const g: SegGeo = { seg: s, lo, hi, ends, zero, lane: 0 };
      segGeo.push(g);
      bySeg.set(s, g);
    }
  }

  // Bus trunks: a trunk segment goes over its taps and to its neighbour trunk channels.
  for (const bus of buses) {
    const m = bus.segs.length;
    // Along channel i: the tap coordinates of each trunk segment, for the turn direction at a neighbour.
    const tapsAt = (i: number) => bus.taps.filter((_, j) => bus.tapSeg[j] === i).map(t => along(bus.segs[i]!.channel, at.get(t.key)!));
    for (let i = 0; i < m; i++) {
      const s = bus.segs[i]!, c = s.channel;
      const lv = levelGeo(s.name, s.level), levelMid = (lv.start + lv.end) / 2;
      const ends: LaneEnd[] = [];
      let lo = Infinity, hi = -Infinity;
      bus.taps.forEach((t, j) => {
        if (bus.tapSeg[j] !== i) return;
        const p = at.get(t.key)!, x = along(c, p), cross = c.axis === 'h' ? p[1] : p[0];
        lo = Math.min(lo, x); hi = Math.max(hi, x);
        ends.push({ at: x, dir: cross < levelMid ? -1 : 1, point: t.key });
      });
      for (const j of [i - 1, i + 1]) {
        if (j < 0 || j >= m) continue;
        const [a, b] = band(bus.segs[j]!.channel);
        lo = Math.min(lo, a); hi = Math.max(hi, b);
        const far = [...tapsAt(j), ...[j - 1, j + 1].filter(k => k >= 0 && k < m && k !== i).map(k => mid(bus.segs[k]!.channel))];
        const mean = far.length ? far.reduce((x, y) => x + y, 0) / far.length : mid(c);
        ends.push({ at: (a + b) / 2, dir: mean < mid(c) ? -1 : 1 });
      }
      const g: SegGeo = { seg: s, lo, hi, ends, zero: false, lane: 0 };
      segGeo.push(g);
      bySeg.set(s, g);
    }
  }

  // Lanes by level.
  const groupsOf = new Map<string, SegGeo[]>();
  for (const g of segGeo) {
    if (g.zero) continue;
    const k = levelKey(g.seg.name, g.seg.level);
    groupsOf.set(k, [...(groupsOf.get(k) ?? []), g]);
  }
  const needs: Record<string, ChannelLanes> = {};
  for (const c of geo.channels) needs[c.name] = { near: c.frames.some(f => f.side === 'near') ? new Array(1 + Math.max(...c.frames.filter(f => f.side === 'near').map(f => f.slot))).fill(0) : [], middle: 0, far: c.frames.some(f => f.side === 'far') ? new Array(1 + Math.max(...c.frames.filter(f => f.side === 'far').map(f => f.slot))).fill(0) : [] };
  let fits = true;
  const namedFrames = geo.groups.some(g => g.portPills);
  for (const list of groupsOf.values()) {
    // Equal-cost lane orders inherit the subset indices in assignLanes. Give
    // sheets with frame ports stable indices, including the return of a loop.
    if (namedFrames) list.sort((a, b) => a.lo - b.lo || (a.seg.link.id < b.seg.link.id ? -1
      : a.seg.link.id > b.seg.link.id ? 1 : a.seg.index - b.seg.index));
    const items: LaneItem[] = list.map(({ lo, hi, ends, seg: { link } }) => {
      const loop = link.from === link.to && link.from.owner.kind === 'group' && link.from.slot;
      return { lo, hi, ends, tie: link.id, ...(loop ? { loop: link.id } : {}) };
    });
    const { lanes, count } = assignLanes(items, style.laneGap, samePlace(style));
    list.forEach((g, i) => { g.lane = lanes[i]!; });
    const { name, level } = list[0]!.seg;
    const need = needs[name]!;
    if (level.side === 'middle') need.middle = count; else need[level.side][level.slot] = count;
    if (count > levelGeo(name, level).lanes) fits = false;
  }

  // Polylines.
  const polylines = new Map<string, RoutePoint[]>();
  const corners = new Map<string, RoutePoint[]>();
  for (const link of links) {
    const P = lead(link, 'from'), Q = lead(link, 'to');
    if (isDirect(link.route)) { polylines.set(link.id, [P, Q]); continue; }
    // A corner link: one corner where the line out of the from side meets the line into the to side.
    if (link.route.corner) {
      const fromHorizontal = link.route.from.side === 'E' || link.route.from.side === 'W';
      const legs: RoutePoint[] = [P, fromHorizontal ? [Q[0], P[1]] : [P[0], Q[1]], Q];
      corners.set(link.id, legs);
      polylines.set(link.id, simplify([at.get(link.from.key)!, ...legs, at.get(link.to.key)!]));
      continue;
    }
    const coord = link.segs.map(s => {
      const g = bySeg.get(s)!;
      if (g.zero) return mid(s.channel);
      const l = levelGeo(s.name, s.level);
      const lanes = Math.max(l.lanes, g.lane);
      return l.start + g.lane * (l.end - l.start) / (lanes + 1);
    });
    const pts: RoutePoint[] = [at.get(link.from.key)!, P];
    link.segs.forEach((s, i) => {
      const c = coord[i]!;
      if (i === 0) pts.push(s.channel.axis === 'h' ? [P[0], c] : [c, P[1]]);
      else {
        const prev = coord[i - 1]!;
        pts.push(s.channel.axis === 'h' ? [prev, c] : [c, prev]);
      }
    });
    const last = link.segs[link.segs.length - 1]!, c = coord[coord.length - 1]!;
    pts.push(last.channel.axis === 'h' ? [Q[0], c] : [c, Q[1]]);
    pts.push(Q, at.get(link.to.key)!);
    polylines.set(link.id, simplify(pts));
  }
  const busLines = new Map<string, BusLines>();
  for (const bus of buses) {
    const coord = bus.segs.map(s => {
      const g = bySeg.get(s)!, l = levelGeo(s.name, s.level);
      return l.start + g.lane * (l.end - l.start) / (Math.max(l.lanes, g.lane) + 1);
    });
    const point = (c: Channel, x: number, y: number): RoutePoint => c.axis === 'h' ? [x, y] : [y, x];
    const trunk = bus.segs.map((s, i): [RoutePoint, RoutePoint] => {
      const xs = [...bus.taps.filter((_, j) => bus.tapSeg[j] === i).map(t => along(s.channel, at.get(t.key)!)),
        ...[i - 1, i + 1].filter(k => k >= 0 && k < bus.segs.length).map(k => coord[k]!)];
      return [point(s.channel, Math.min(...xs), coord[i]!), point(s.channel, Math.max(...xs), coord[i]!)];
    });
    const taps = bus.taps.map((t, j) => {
      const p = at.get(t.key)!, s = bus.segs[bus.tapSeg[j]!]!;
      return { key: t.key, node: t.owner.id, side: t.side, from: p, to: point(s.channel, along(s.channel, p), coord[bus.tapSeg[j]!]!) };
    });
    busLines.set(bus.id, { trunk, taps });
  }
  return { geometry: geo, needs, fits, points: at, polylines, corners, autoPins, problems, buses: busLines };
}

/** Remove repeated points and the middle point of three points on one line. */
export function simplify(points: RoutePoint[]): RoutePoint[] {
  const same = (a: RoutePoint, b: RoutePoint) => Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9;
  const result: RoutePoint[] = [];
  for (const p of points) {
    if (result.length && same(result[result.length - 1]!, p)) continue;
    if (result.length >= 2) {
      const a = result[result.length - 2]!, b = result[result.length - 1]!;
      const line = (Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(b[0] - p[0]) < 1e-9) || (Math.abs(a[1] - b[1]) < 1e-9 && Math.abs(b[1] - p[1]) < 1e-9);
      if (line) result.pop();
    }
    result.push(p);
  }
  return result;
}

const MAX_PASSES = 12;
const SHRINK_PASSES = 4;

/**
 * Route all links that have a coarse route. The lane counts go back into the geometry step until each level
 * of each channel has room for its lanes. Nothing moves to another cell: only tracks and channels grow or shrink.
 */
export function routeChannels(input: InputDocument, layout: ResolvedLayout, options: RouteOptions = {}): { pass: ChannelPass; channelLanes: Record<string, ChannelLanes>; plans: LinkPlan[]; points: Map<string, PointPlan>; buses: BusPlan[] } {
  const style: GeometryStyle = { ...DEFAULT_STYLE, ...options.style };
  const geoOptions = { ...(options.measure ? { measure: options.measure } : {}), ...(options.style ? { style: options.style } : {}) };
  // Frames do not depend on lanes: take them from a first geometry.
  const first = computeGeometry(input, layout, { ...geoOptions, lanes: {} });
  const { links, points, buses } = planLinks(input, layout, new Map(first.channels.map(c => [c.name, c.frames])));

  const auto = planAutoEnds(input, layout, points);

  // Start with one lane for each segment: always enough.
  let counts: Record<string, ChannelLanes> = {};
  for (const c of first.channels) {
    const near = c.frames.filter(f => f.side === 'near'), far = c.frames.filter(f => f.side === 'far');
    counts[c.name] = {
      near: near.length ? new Array(1 + Math.max(...near.map(f => f.slot))).fill(0) : [],
      middle: 0,
      far: far.length ? new Array(1 + Math.max(...far.map(f => f.slot))).fill(0) : [],
    };
  }
  for (const l of [...links, ...buses.map(b => b.link)]) for (const s of l.segs) {
    const c = counts[s.name]!;
    if (s.level.side === 'middle') c.middle++; else c[s.level.side][s.level.slot]!++;
  }

  let pass!: ChannelPass;
  for (let i = 0; i < MAX_PASSES; i++) {
    const geo = computeGeometry(input, layout, { ...geoOptions, channelLanes: counts });
    pass = channelPass(geo, links, points, style, buses, auto);
    if (sameCounts(pass.needs, counts)) break;
    const next = pass.fits && i < SHRINK_PASSES ? pass.needs : maxCounts(counts, pass.needs);
    if (pass.fits && i >= SHRINK_PASSES) break;
    counts = next;
  }
  if (!pass.fits) {
    // The last pass grew the counts; one more pass on the grown geometry with the same order always fits.
    const geo = computeGeometry(input, layout, { ...geoOptions, channelLanes: counts });
    pass = channelPass(geo, links, points, style, buses, auto);
    if (!pass.fits) throw new Error('channel router: lane counts do not converge');
  }
  return { pass, channelLanes: counts, plans: links, points, buses };
}

function sameCounts(a: Record<string, ChannelLanes>, b: Record<string, ChannelLanes>): boolean {
  for (const k of Object.keys(b)) {
    const x = a[k], y = b[k]!;
    if (!x || x.middle !== y.middle || x.near.join() !== y.near.join() || x.far.join() !== y.far.join()) return false;
  }
  return true;
}

function maxCounts(a: Record<string, ChannelLanes>, b: Record<string, ChannelLanes>): Record<string, ChannelLanes> {
  const result: Record<string, ChannelLanes> = {};
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[k] ?? { near: [], middle: 0, far: [] }, y = b[k] ?? { near: [], middle: 0, far: [] };
    const merge = (p: number[], q: number[]) => Array.from({ length: Math.max(p.length, q.length) }, (_, i) => Math.max(p[i] ?? 0, q[i] ?? 0));
    result[k] = { near: merge(x.near, y.near), middle: Math.max(x.middle, y.middle), far: merge(x.far, y.far) };
  }
  return result;
}
