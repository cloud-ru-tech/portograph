import { measureNodeContent, placeNodeContent } from './node-content.js';
import { alignPorts } from './align.js';
import { portPill } from '../text/index.js';
import type { InputDocument } from '../schema.js';
import { HAND_GROUP_PORTS_UNSUPPORTED, requireSupportedGroupPorts } from '../group-port-guard.js';
import type { CellRect, ResolvedGroup, ResolvedLayout, Side, TrackRange } from '../layout-file/types.js';
import { channelName } from '../layout-file/route.js';
import { edgeSlots } from '../layout-file/edges.js';
import { estimateText } from './measure.js';
import type { TextMeasure } from './measure.js';
import { straightLabelSpace } from './label-space.js';
import { DEFAULT_STYLE } from './style.js';
import type { GeometryStyle } from './style.js';
import type { Box, ChannelGeometry, ChannelLanes, Geometry, GroupGeometry, LaneLevel, NodeGeometry, TrackGeometry } from './types.js';

export interface GeometryOptions {
  /** Lanes for each channel name (`h3`, `v0`). A channel that is not in the map has 0 lanes. Default: `estimateLanes`. */
  lanes?: Record<string, number>;
  /**
   * Lanes for each channel name by level (near frame slots, middle, far frame slots). It replaces `lanes` for the
   * channels that it names. The channel router gives it, so that lanes between nested frame lines get space.
   */
  channelLanes?: Record<string, ChannelLanes>;
  /** Text measurement. Default: `estimateText`. */
  measure?: TextMeasure;
  style?: Partial<GeometryStyle>;
}

/**
 * Lane estimate: one lane for each route segment that goes along a channel.
 * A channel that a jump only crosses gets no lane. `auto` links get no lane.
 */
export function estimateLanes(layout: ResolvedLayout): Record<string, number> {
  const lanes: Record<string, number> = {};
  for (const link of layout.links) for (const s of link.route?.segments ?? []) {
    const name = channelName(s.channel);
    lanes[name] = (lanes[name] ?? 0) + 1;
  }
  // A bus trunk takes one lane in each of its channels.
  for (const bus of layout.buses ?? []) for (const s of bus.segments) {
    const name = channelName(s.channel);
    lanes[name] = (lanes[name] ?? 0) + 1;
  }
  return lanes;
}

/**
 * Size of a channel band from its lanes and the frame lines in it.
 * This is the one place where the lane count changes the geometry.
 */
export function channelBandSize(lanes: number, nearFrames: number, farFrames: number, style: GeometryStyle): number {
  return Math.max(style.minChannel, nearFrames + farFrames + style.laneGap * (lanes + 1));
}

interface Need { range: TrackRange; size: number; order: number }

/**
 * Grow tracks until each need fits in its range (tracks plus the channels inside the range).
 * Order: smallest ranges first, then by the first track, then the larger need first. Declaration order has no effect.
 */
function trackSizes(count: number, needs: Need[], inner: (n: number) => number, start: (t: number) => number = () => 0): number[] {
  const sizes = Array.from({ length: count + 1 }, (_, t) => t === 0 ? 0 : start(t)); // index 0 is not used
  const sorted = [...needs].sort((a, b) => (a.range.end - a.range.start) - (b.range.end - b.range.start) || a.range.start - b.range.start || b.size - a.size);
  for (const need of sorted) {
    const { start, end } = need.range;
    let have = 0;
    for (let t = start; t <= end; t++) have += sizes[t]!;
    for (let c = start; c < end; c++) have += inner(c);
    const missing = need.size - have;
    if (missing <= 0) continue;
    const n = end - start + 1, part = Math.floor(missing / n);
    for (let t = start; t <= end; t++) sizes[t]! += part + (t - start < missing - part * n ? 1 : 0);
  }
  return sizes;
}

/** The geometry step: it measures the content and gives boxes and channel bands. It moves nothing. */
export function computeGeometry(input: InputDocument, layout: ResolvedLayout, options: GeometryOptions = {}): Geometry {
  requireSupportedGroupPorts(input, HAND_GROUP_PORTS_UNSUPPORTED);
  const style: GeometryStyle = { ...DEFAULT_STYLE, ...options.style };
  const measure = options.measure ?? estimateText;
  const lanes = options.lanes ?? estimateLanes(layout);
  const { rows, cols } = layout;

  // Attachment points on each side of each node.
  const points = new Map<string, Record<Side, Map<string, string | undefined>>>();
  for (const n of layout.nodes) points.set(n.id, { N: new Map(), E: new Map(), S: new Map(), W: new Map() });
  for (const link of layout.links) for (const end of link.route ? [link.route.from, link.route.to] : []) {
    if (end.owner.kind !== 'node') continue;
    const m = /^[^.]+\.([^#]+)#(\d+)$/.exec(end.point);
    let label: string | undefined;
    if (m) {
      const port = input.nodes[end.owner.id]!.ports.filter(p => p.name === m[1])[Number(m[2]) - 1];
      label = port?.label ?? port?.name;
    }
    points.get(end.owner.id)![end.side].set(end.point, label);
  }
  // A bus has one tap point on a side of a node, for all its member links there.
  for (const bus of layout.buses ?? []) for (const tap of bus.taps) points.get(tap.owner.id)![tap.side].set(tap.point, undefined);
  // Each slot of a port list is a point: a port with or without a link, or a gap (see "Ports" in the format).
  for (const slot of layout.ports ?? []) points.get(slot.owner.id)![slot.side].set(slot.point, undefined);

  // The measured pill is shared with the renderer, including its minimum size.
  const pillSizes = new Map<string, Record<string, { width: number; height: number }>>();
  for (const { id } of layout.nodes) {
    const ordinals = new Map<string, number>();
    pillSizes.set(id, Object.fromEntries(input.nodes[id]!.ports.map(port => {
      const ordinal = (ordinals.get(port.name) ?? 0) + 1;
      ordinals.set(port.name, ordinal);
      return [`${id}.${port.name}#${ordinal}`, portPill(port.label ?? port.name, style.portFont, measure)];
    })));
  }
  const sidePills = (id: string, side: Side) => [...points.get(id)![side].keys()].map(key => pillSizes.get(id)![key]).filter(p => p !== undefined);
  const labelSpace = straightLabelSpace(input, layout, style.portLabelGap, end => end.owner.kind === 'node' && end.placed ? (pillSizes.get(end.owner.id)?.[end.point]?.width ?? 0) / 2 : 0);
  const widest = (id: string, side: Side) => Math.max(0, ...sidePills(id, side).map(p => p.width));
  const tallest = (id: string, side: Side) => Math.max(0, ...sidePills(id, side).map(p => p.height));

  // A pill is centred on the box side: half of its length is inside the box, half is outside. On N and S it is turned,
  // so on each side the pill height is along the side and its length is across the side.
  const half = (id: string, side: Side) => widest(id, side) / 2;
  const contents = new Map(layout.nodes.map(({id}) => [id, measureNodeContent(input.nodes[id]!, id, style, measure, input.sheet?.nodeContent, input.sheet?.nodeLabelWrap)]));
  // Node sizes from the content, one port pitch for each point, and the inner halves of the pills.
  const nodeSize = new Map<string, { w: number; h: number; outer: { x: number; y: number } }>();
  for (const { id } of layout.nodes) {
    const measured = contents.get(id)!;
    const side = points.get(id)!;
    const pitch = (s: Side) => Math.max(style.portPitch, tallest(id, s) + style.portLabelGap);
    // At a corner, the end points of a side keep their pills clear of the inner halves of the pills on the two
    // adjacent sides: the space at each end of the side is at least that half, half a pill height and half a gap.
    const across = (s: Side) => s === 'N' || s === 'S' ? Math.max(half(id, 'W'), half(id, 'E')) : Math.max(half(id, 'N'), half(id, 'S'));
    const end = (s: Side) => across(s) > 0 && widest(id, s) > 0 ? across(s) + tallest(id, s) / 2 + style.portLabelGap / 2 : 0;
    const run = (s: Side) => side[s].size ? (side[s].size + 1) * Math.max(pitch(s), end(s)) : 0;
    const w = Math.ceil(Math.max(style.minNodeWidth, measured.width + 2 * style.nodePadX + half(id, 'W') + half(id, 'E'), run('N'), run('S')));
    const h = Math.ceil(Math.max(style.minNodeHeight, measured.height + 2 * style.nodePadY + half(id, 'N') + half(id, 'S'), run('E'), run('W')));
    // The outer halves stay in the track of the node, not in a channel.
    const outer = { x: Math.ceil(Math.max(half(id, 'W'), half(id, 'E'))), y: Math.ceil(Math.max(half(id, 'N'), half(id, 'S'))) };
    nodeSize.set(id, { w, h, outer });
  }
  // Size words: each node of a size set gets the largest content size of the set on that axis.
  for (const [axis, dim] of [['height', 'h'], ['width', 'w']] as const) {
    const most = new Map<string, number>();
    for (const n of layout.nodes) if (n[axis] !== undefined) most.set(n[axis]!, Math.max(most.get(n[axis]!) ?? 0, nodeSize.get(n.id)![dim]));
    for (const n of layout.nodes) if (n[axis] !== undefined) nodeSize.get(n.id)![dim] = most.get(n[axis]!)!;
  }

  // Channel bands from lanes and frame lines.
  const ancestors = new Map<string, Set<string>>();
  const drawn = new Map(layout.groups.map(g => [g.id, g]));
  for (const g of layout.groups) {
    const set = new Set<string>();
    for (let p = g.parent; p !== undefined; p = input.groups[p]!.parent) set.add(p);
    ancestors.set(g.id, set);
  }
  const isAncestor = (a: string, d: string) => ancestors.get(d)!.has(a);
  const groupLabel = new Map(layout.groups.map(g => [g.id, measure(input.groups[g.id]!.label ?? g.id, style.groupFont)]));
  // Nesting height of each frame line among the lines on the same side of one channel; an edge set takes its highest.
  const slot = {
    top: edgeSlots(layout.groups, g => g.rect.rows.start - 1, isAncestor, g => g.edges?.N).slots,
    bottom: edgeSlots(layout.groups, g => g.rect.rows.end, isAncestor, g => g.edges?.S).slots,
    left: edgeSlots(layout.groups, g => g.rect.cols.start - 1, isAncestor, g => g.edges?.W).slots,
    right: edgeSlots(layout.groups, g => g.rect.cols.end, isAncestor, g => g.edges?.E).slots,
  };
  interface Band {
    near: ResolvedGroup[]; far: ResolvedGroup[]; nearCount: number; farCount: number;
    /** Size of each near level and each far level, by slot. An `h` level reserves top titles on its far side and bottom titles on its near side. */
    nearSizes: number[]; farSizes: number[]; nearLabel: number; farLabel: number; middle: number;
    counts: ChannelLanes; size: number; lanes: number;
  }
  const band = (axis: 'h' | 'v', n: number): Band => {
    const near = layout.groups.filter(g => (axis === 'h' ? g.rect.rows.end : g.rect.cols.end) === n);
    const far = layout.groups.filter(g => (axis === 'h' ? g.rect.rows.start : g.rect.cols.start) - 1 === n);
    const nearMap = axis === 'h' ? slot.bottom : slot.right, farMap = axis === 'h' ? slot.top : slot.left;
    const nearCount = near.length ? Math.max(...near.map(g => nearMap.get(g.id)!)) + 1 : 0;
    const farCount = far.length ? Math.max(...far.map(g => farMap.get(g.id)!)) + 1 : 0;
    const nearLabel = axis === 'h' ? Math.max(0, ...near.filter(g => g.titleAnchor?.vertical === 'bottom').map(g => groupLabel.get(g.id)!.height)) : 0;
    const farLabel = axis === 'h' ? Math.max(0, ...far.filter(g => g.titleAnchor?.vertical !== 'bottom').map(g => groupLabel.get(g.id)!.height)) : 0;
    const name = `${axis}${n}`;
    const counts = options.channelLanes?.[name] ?? { near: [], middle: lanes[name] ?? 0, far: [] };
    const levelSize = (l: number) => l > 0 ? Math.max(style.framePad, style.laneGap * (l + 1)) : style.framePad;
    const nearSizes = Array.from({ length: nearCount }, (_, k) => nearLabel + levelSize(counts.near[k] ?? 0));
    const farSizes = Array.from({ length: farCount }, (_, k) => farLabel + levelSize(counts.far[k] ?? 0));
    const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
    const total = counts.middle + sum(counts.near.slice(0, nearCount)) + sum(counts.far.slice(0, farCount));
    const size = Math.max(style.minChannel, labelSpace.get(name) ?? 0, sum(nearSizes) + sum(farSizes) + style.laneGap * (counts.middle + 1));
    const middle = size - sum(nearSizes) - sum(farSizes);
    return { near, far, nearCount, farCount, nearSizes, farSizes, nearLabel, farLabel, middle, counts, lanes: total, size };
  };
  const hBands = Array.from({ length: rows + 1 }, (_, n) => band('h', n));
  const vBands = Array.from({ length: cols + 1 }, (_, n) => band('v', n));

  // Track sizes from the content. Spans and group labels grow the tracks they cover.
  const colNeeds: Need[] = [], rowNeeds: Need[] = [];
  layout.nodes.forEach(({ id, rect }, i) => {
    const s = nodeSize.get(id)!;
    colNeeds.push({ range: rect.cols, size: s.w + 2 * s.outer.x, order: i });
    rowNeeds.push({ range: rect.rows, size: s.h + 2 * s.outer.y, order: i });
  });
  layout.groups.forEach((g, i) => colNeeds.push({ range: g.rect.cols, size: groupLabel.get(g.id)!.width + 2 * style.framePad, order: layout.nodes.length + i }));
  // Attachment points on a group side need room on the tracks of the group, one port pitch each (router: src/route).
  const groupPoints = new Map<string, Set<string>>();
  for (const link of layout.links) for (const end of link.route ? [link.route.from, link.route.to] : []) {
    if (end.owner.kind !== 'group') continue;
    const key = `${end.owner.id} ${end.side}`;
    groupPoints.set(key, (groupPoints.get(key) ?? new Set()).add(end.point));
  }
  layout.groups.forEach((g, i) => {
    const count = (sides: Side[]) => Math.max(0, ...sides.map(s => groupPoints.get(`${g.id} ${s}`)?.size ?? 0));
    const ns = count(['N', 'S']), ew = count(['E', 'W']);
    if (ns) colNeeds.push({ range: g.rect.cols, size: (ns + 1) * style.portPitch, order: layout.nodes.length + i });
    if (ew) rowNeeds.push({ range: g.rect.rows, size: (ew + 1) * style.portPitch, order: layout.nodes.length + i });
  });
  // An empty track (no node cell in it) starts at the fixed unit `emptyTrack`: the author adds space with empty tracks.
  const used = (axis: 'rows' | 'cols', t: number) => layout.nodes.some(n => n.rect[axis].start <= t && t <= n.rect[axis].end);
  const colSize = trackSizes(cols, colNeeds, c => vBands[c]!.size, t => used('cols', t) ? 0 : style.emptyTrack);
  const rowSize = trackSizes(rows, rowNeeds, r => hBands[r]!.size, t => used('rows', t) ? 0 : style.emptyTrack);

  // Positions: channel 0, track 1, channel 1, ... along each axis.
  const place = (count: number, bands: Band[], sizes: number[]) => {
    const tracks: TrackGeometry[] = [], channelStart: number[] = [];
    let at = 0;
    for (let n = 0; n <= count; n++) {
      channelStart.push(at);
      at += bands[n]!.size;
      if (n < count) { tracks.push({ index: n + 1, start: at, size: sizes[n + 1]! }); at += sizes[n + 1]!; }
    }
    return { tracks, channelStart, total: at };
  };
  const ys = place(rows, hBands, rowSize), xs = place(cols, vBands, colSize);
  const width = xs.total, height = ys.total;
  const spanOf = (tracks: TrackGeometry[], r: TrackRange) => {
    const a = tracks[r.start - 1]!, b = tracks[r.end - 1]!;
    return { start: a.start, end: b.start + b.size };
  };

  // Channels and frame lines.
  const nearLine = (start: number, b: Band, s: number) => start + b.nearSizes.slice(0, s + 1).reduce((a, x) => a + x, 0);
  const farLine = (start: number, b: Band, s: number) => start + b.size - b.farSizes.slice(0, s + 1).reduce((a, x) => a + x, 0);
  const levels = (start: number, b: Band): LaneLevel[] => [
    ...b.nearSizes.map((_, k) => ({ side: 'near' as const, slot: k, start: nearLine(start, b, k - 1), end: nearLine(start, b, k) - b.nearLabel, lanes: b.counts.near[k] ?? 0 })),
    { side: 'middle', slot: 0, start: nearLine(start, b, b.nearCount - 1), end: farLine(start, b, b.farCount - 1), lanes: b.counts.middle },
    ...b.farSizes.map((_, k) => ({ side: 'far' as const, slot: k, start: farLine(start, b, k) + b.farLabel, end: farLine(start, b, k - 1), lanes: b.counts.far[k] ?? 0 })),
  ];
  const channels: ChannelGeometry[] = [];
  const addChannels = (axis: 'h' | 'v', bands: Band[], starts: number[]) => bands.forEach((b, n) => {
    const start = starts[n]!;
    const box: Box = axis === 'h' ? { x: 0, y: start, w: width, h: b.size } : { x: start, y: 0, w: b.size, h: height };
    const nearMap = axis === 'h' ? slot.bottom : slot.right, farMap = axis === 'h' ? slot.top : slot.left;
    channels.push({
      name: `${axis}${n}`, axis, index: n, start, size: b.size, box, lanes: b.lanes,
      laneRegion: { start: nearLine(start, b, b.nearCount - 1), end: farLine(start, b, b.farCount - 1) },
      frames: [
        ...b.near.map(g => ({ group: g.id, at: nearLine(start, b, nearMap.get(g.id)!), side: 'near' as const, slot: nearMap.get(g.id)! })),
        ...b.far.map(g => ({ group: g.id, at: farLine(start, b, farMap.get(g.id)!), side: 'far' as const, slot: farMap.get(g.id)! })),
      ],
      levels: levels(start, b),
    });
  });
  addChannels('h', hBands, ys.channelStart);
  addChannels('v', vBands, xs.channelStart);

  // Node boxes: centred in the cell or span.
  const nodes: NodeGeometry[] = layout.nodes.map(({ id, rect, fill }) => {
    const content = nodeSize.get(id)!;
    const x = spanOf(xs.tracks, rect.cols), y = spanOf(ys.tracks, rect.rows);
    // `fill`: on each axis where the node spans more than one track, the box fills the span.
    const s = !fill ? content : {
      ...content,
      w: rect.cols.end > rect.cols.start ? x.end - x.start - 2 * content.outer.x : content.w,
      h: rect.rows.end > rect.rows.start ? y.end - y.start - 2 * content.outer.y : content.h,
    };
    const box = { x: (x.start + x.end - s.w) / 2, y: (y.start + y.end - s.h) / 2, w: s.w, h: s.h };
    const node = input.nodes[id]!;
    const left = box.x + half(id, 'W') + style.nodePadX, right = box.x + box.w - half(id, 'E') - style.nodePadX;
    const top = box.y + half(id, 'N') + style.nodePadY, bottom = box.y + box.h - half(id, 'S') - style.nodePadY;
    const measured = contents.get(id)!;
    const placed = placeNodeContent(measured, { x:left, y:top, w:right-left, h:bottom-top }, style);
    const {icon, label:labelBox} = placed;
    const side = points.get(id)!;
    return { id, cell: copyRect(rect), box, label: { text: measured.label, box: labelBox }, ...(icon ? { icon, iconName: measured.iconName } : {}),
      ...(placed.description ? {description:{text:node.description!,box:placed.description}} : {}), textAlign:placed.textAlign, portPills: pillSizes.get(id), points: { N: side.N.size, E: side.E.size, S: side.S.size, W: side.W.size } };
  });

  // Group frames: the frame lines in the channels at the edges of the rectangle.
  const groups: GroupGeometry[] = layout.groups.map(g => {
    const { rows: r, cols: c } = g.rect;
    const left = farLine(xs.channelStart[c.start - 1]!, vBands[c.start - 1]!, slot.left.get(g.id)!);
    const right = nearLine(xs.channelStart[c.end]!, vBands[c.end]!, slot.right.get(g.id)!);
    const top = farLine(ys.channelStart[r.start - 1]!, hBands[r.start - 1]!, slot.top.get(g.id)!);
    const bottom = nearLine(ys.channelStart[r.end]!, hBands[r.end]!, slot.bottom.get(g.id)!);
    const label = groupLabel.get(g.id)!;
    const box = { x: left, y: top, w: right - left, h: bottom - top };
    const titleAnchor = g.titleAnchor ?? { vertical: 'top', horizontal: 'left' };
    const labelWidth = Math.min(label.width, box.w - 2 * style.framePad);
    const labelBox = {
      x: titleAnchor.horizontal === 'left' ? left + style.framePad : titleAnchor.horizontal === 'right' ? right - style.framePad - labelWidth : left + (box.w - labelWidth) / 2,
      y: titleAnchor.vertical === 'top' ? top + style.framePad / 2 : bottom - style.framePad / 2 - label.height,
      w: labelWidth, h: label.height,
    };
    return {
      id: g.id, cell: copyRect(g.rect), explicit: g.explicit, ...(g.parent !== undefined && drawn.has(g.parent) ? { parent: g.parent } : {}),
      depth: g.depth, titleAnchor, box, label: { text: input.groups[g.id]!.label ?? g.id, box: labelBox },
    };
  });

  // Declared ports: the even place of the slot order among all points of the side, or the aligned place on a side
  // with align (the router keeps both).
  const boxOf = new Map(nodes.map(n => [n.id, n.box]));
  const sidePitch = (id: string, s: Side) => Math.max(style.portPitch, tallest(id, s) + style.portLabelGap);
  const sideRoom = (id: string, s: Side) => {
    const across = s === 'N' || s === 'S' ? Math.max(half(id, 'W'), half(id, 'E')) : Math.max(half(id, 'N'), half(id, 'S'));
    return Math.max(sidePitch(id, s) / 2, across > 0 && widest(id, s) > 0 ? across + tallest(id, s) / 2 + style.portLabelGap / 2 : 0);
  };
  const aligned = alignPorts(layout, id => boxOf.get(id)!, (id, s) => points.get(id)![s].size, sidePitch, sideRoom);
  const ports = (layout.ports ?? []).flatMap(slot => {
    if (!slot.port) return [];
    const b = boxOf.get(slot.owner.id)!, k = points.get(slot.owner.id)![slot.side].size, horizontal = slot.side === 'N' || slot.side === 'S';
    const along = aligned.places.get(`node:${slot.owner.id}:${slot.side}:${slot.point}`) ?? (horizontal ? b.x + slot.order * b.w / (k + 1) : b.y + slot.order * b.h / (k + 1));
    const across = slot.side === 'N' ? b.y : slot.side === 'S' ? b.y + b.h : slot.side === 'W' ? b.x : b.x + b.w;
    return [{ id: slot.point, node: slot.owner.id, side: slot.side, at: (horizontal ? [along, across] : [across, along]) as [number, number] }];
  });
  return { ...(ports.length ? { ports } : {}), ...(aligned.places.size ? { fixedPoints: Object.fromEntries(aligned.places) } : {}),
    ...(aligned.problems.length ? { portAlign: aligned.problems } : {}), version: 1, linkLabels: Object.fromEntries(layout.links.map(l => [l.id, { position: l.labelPosition ?? 0.5, direct: l.route?.direct === true }])), style: { ...style, nodeFont: { ...style.nodeFont }, portFont: { ...style.portFont }, groupFont: { ...style.groupFont } }, width, height, rows: ys.tracks, cols: xs.tracks, channels, nodes, groups };
}

const copyRect = (r: CellRect): CellRect => ({ rows: { ...r.rows }, cols: { ...r.cols } });
