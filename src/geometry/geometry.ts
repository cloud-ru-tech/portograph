import { measureNodeContent, placeNodeContent } from './node-content.js';
import { alignPorts } from './align.js';
import { textSizes } from '../class-style.js';
import { portPill } from '../text/index.js';
import type { InputDocument } from '../schema.js';
import { checkTopology, endpointPort, within, portPoint } from '../layout-file/ends.js';
import { portSlotOwner, SIDES } from '../layout-file/types.js';
import { framePlaces, growFrameTracks, type FrameRun, type FramePlaces } from './frame-slots.js';
import type { CellRect, ResolvedGroup, ResolvedLayout, Side, TrackRange } from '../layout-file/types.js';
import { channelName } from '../layout-file/route.js';
import { edgeSlots } from '../layout-file/edges.js';
import { estimateText } from './measure.js';
import type { TextMeasure } from './measure.js';
import { straightLabelSpace } from './label-space.js';
import { DEFAULT_STYLE } from './style.js';
import type { GeometryStyle } from './style.js';
import type { Box, ChannelGeometry, ChannelLanes, Geometry, GroupGeometry, LaneLevel, NodeGeometry, PortGeometry, TrackGeometry } from './types.js';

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
  checkTopology(input, layout);
  const style: GeometryStyle = { ...DEFAULT_STYLE, ...options.style };
  const measure = options.measure ?? estimateText;
  const lanes = options.lanes ?? estimateLanes(layout);
  const { rows, cols } = layout;

  // One entry per point, including gaps and idle ports. Each face has its own fan.
  const points = new Map<string, Record<Side, Set<string>>>();
  for (const { id } of [...layout.nodes, ...layout.groups]) points.set(id, { N: new Set(), E: new Set(), S: new Set(), W: new Set() });
  for (const link of layout.links) for (const end of link.route ? [link.route.from, link.route.to] : []) {
    points.get(end.owner.id)![end.side].add(end.point);
  }
  for (const bus of layout.buses ?? []) for (const tap of bus.taps) points.get(tap.owner.id)![tap.side].add(tap.point);
  for (const slot of layout.ports ?? []) points.get(portSlotOwner(slot).id)![slot.side].add(slot.point);

  // Count both ends of a self-link and include ends without a coarse route.
  const fans = new Map<string, { inward: number; outward: number }>();
  for (const { from, to } of input.links) for (const [end, other] of [[from, to], [to, from]] as const) {
    if (!('group' in end) || end.port === undefined) continue;
    const key = endpointPort(end)!;
    const fan = fans.get(key) ?? { inward: 0, outward: 0 };
    if (within(input, end.group, 'group' in other ? other.group : other.node)) fan.inward++;
    else fan.outward++;
    fans.set(key, fan);
  }

  // The measured pill is shared with the renderer, including its minimum size.
  const sizes = textSizes(input);
  const pillSizes = new Map<string, NonNullable<GroupGeometry['portPills']>>();
  for (const { id } of [...layout.nodes, ...layout.groups]) {
    const ordinals = new Map<string, number>();
    const ports = input.nodes[id]?.ports ?? input.groups[id]?.ports ?? [];
    pillSizes.set(id, Object.fromEntries(ports.map(port => {
      const ordinal = (ordinals.get(port.name) ?? 0) + 1;
      ordinals.set(port.name, ordinal);
      const key = portPoint(id, port.name, ordinal);
      const group = input.groups[id];
      const fontSize = group && sizes.port(group, port), turn = group && sizes.turn(group, port);
      const text = port.label ?? port.name;
      const pill = portPill(text, style.portFont, measure);
      if (fontSize !== undefined) {
        const sized = portPill(text, { ...style.portFont, fontSize }, measure);
        pill.width = Math.max(pill.width, sized.width);
        pill.height = Math.max(pill.height, sized.height);
      }
      const fan = fans.get(key), k = fan ? Math.max(fan.inward, fan.outward) : 0;
      if (k > 1) pill.height = Math.max(pill.height, k * style.laneGap);
      // Preserve the authored turn even though the hand default already
      // turns every label on a top or bottom side.
      return [key, { ...pill, ...(fontSize === undefined ? {} : { fontSize }), ...(turn ? { turn } : {}) }];
    })));
  }
  const sidePills = (id: string, side: Side) => [...points.get(id)![side].keys()].map(key => pillSizes.get(id)![key]).filter(p => p !== undefined);
  const labelSpace = straightLabelSpace(input, layout, style.portLabelGap, end => end.placed ? (pillSizes.get(end.owner.id)?.[end.point]?.width ?? 0) / 2 : 0);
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
  interface LineRoom { depth: number; title: number; size: number }
  interface Band {
    near: ResolvedGroup[]; far: ResolvedGroup[]; nearCount: number; farCount: number;
    /** Size of each near level and each far level, by slot. An `h` level reserves top titles on its far side and bottom titles on its near side. */
    nearRoom: LineRoom[]; farRoom: LineRoom[];
    counts: ChannelLanes; size: number; lanes: number;
  }
  const band = (axis: 'h' | 'v', n: number): Band => {
    const near = layout.groups.filter(g => (axis === 'h' ? g.rect.rows.end : g.rect.cols.end) === n);
    const far = layout.groups.filter(g => (axis === 'h' ? g.rect.rows.start : g.rect.cols.start) - 1 === n);
    const nearMap = axis === 'h' ? slot.bottom : slot.right, farMap = axis === 'h' ? slot.top : slot.left;
    const nearCount = near.length ? Math.max(...near.map(g => nearMap.get(g.id)!)) + 1 : 0;
    const farCount = far.length ? Math.max(...far.map(g => farMap.get(g.id)!)) + 1 : 0;
    const name = `${axis}${n}`;
    const counts = options.channelLanes?.[name] ?? { near: [], middle: lanes[name] ?? 0, far: [] };
    const levelSize = (l: number) => l > 0 ? Math.max(style.framePad, style.laneGap * (l + 1)) : style.framePad;
    // Each line separates two levels. Reserve the largest half-depth at its slot
    // in both of them, including the outermost halves in the middle level.
    const room = (groups: ResolvedGroup[], slots: Map<string, number>, side: Side, length: number, lanes: number[]) => {
      const lines = Array.from({ length }, () => ({ depth: 0, title: 0, size: 0 }));
      for (const g of groups) {
        const line = lines[slots.get(g.id)!]!;
        line.depth = Math.max(line.depth, half(g.id, side));
        line.size = Math.max(line.size, labelSpace.inside.get(`${g.id} ${side}`) ?? 0);
        if (side === 'N' && g.titleAnchor?.vertical !== 'bottom' || side === 'S' && g.titleAnchor?.vertical === 'bottom') {
          line.title = Math.max(line.title, groupLabel.get(g.id)!.height);
        }
      }
      // Preserve the established shared title allowance on sides without ports.
      const shared = lines.some(l => l.depth) ? undefined : Math.max(0, ...lines.map(l => l.title));
      for (const [k, line] of lines.entries()) {
        line.title = shared ?? (line.title ? line.title + style.framePad / 2 : 0);
        line.size = (lines[k - 1]?.depth ?? 0) + Math.max(line.size, levelSize(lanes[k] ?? 0)) + line.title + line.depth;
      }
      return lines;
    };
    const nearRoom = room(near, nearMap, axis === 'h' ? 'S' : 'E', nearCount, counts.near);
    const farRoom = room(far, farMap, axis === 'h' ? 'N' : 'W', farCount, counts.far);
    const extent = (lines: LineRoom[]) => lines.reduce((n, l) => n + l.size, 0) + (lines.at(-1)?.depth ?? 0);
    const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
    const total = counts.middle + sum(counts.near.slice(0, nearCount)) + sum(counts.far.slice(0, farCount));
    const size = Math.max(style.minChannel, labelSpace.band.get(name) ?? 0, extent(nearRoom) + extent(farRoom)
      + Math.max(labelSpace.middle.get(name) ?? 0, style.laneGap * (counts.middle + 1)));
    return { near, far, nearCount, farCount, nearRoom, farRoom, counts, lanes: total, size };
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
  const sidePitch = (id: string, s: Side) => Math.max(style.portPitch, tallest(id, s) + style.portLabelGap);
  const runs: FrameRun[] = [];
  layout.groups.forEach((g, i) => {
    const side = points.get(g.id)!;
    for (const s of SIDES) {
      if (!widest(g.id, s)) continue;
      const horizontal = s === 'N' || s === 'S';
      const titleSide = g.titleAnchor?.vertical === 'bottom' ? 'S' : 'N';
      runs.push({ id: g.id, side: s, range: horizontal ? g.rect.cols : g.rect.rows,
        count: side[s].size, pitch: sidePitch(g.id, s), title: s === titleSide ? groupLabel.get(g.id)!.width + 2 * style.portLabelGap : 0 });
    }
    const count = (sides: Side[]) => Math.max(...sides.map(s => side[s].size));
    const ns = count(['N', 'S']), ew = count(['E', 'W']);
    if (ns) colNeeds.push({ range: g.rect.cols, size: (ns + 1) * style.portPitch, order: layout.nodes.length + i });
    if (ew) rowNeeds.push({ range: g.rect.rows, size: (ew + 1) * style.portPitch, order: layout.nodes.length + i });
  });
  // An empty track (no node cell in it) starts at the fixed unit `emptyTrack`: the author adds space with empty tracks.
  const used = (axis: 'rows' | 'cols', t: number) => layout.nodes.some(n => n.rect[axis].start <= t && t <= n.rect[axis].end);
  const colSize = trackSizes(cols, colNeeds, c => vBands[c]!.size, t => used('cols', t) ? 0 : style.emptyTrack);
  const rowSize = trackSizes(rows, rowNeeds, r => hBands[r]!.size, t => used('rows', t) ? 0 : style.emptyTrack);

  growFrameTracks(colSize, runs.filter(r => r.side === 'N' || r.side === 'S'));
  growFrameTracks(rowSize, runs.filter(r => r.side === 'E' || r.side === 'W'));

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
  const nearLine = (start: number, b: Band, s: number) => start + b.nearRoom.slice(0, s + 1).reduce((a, x) => a + x.size, 0);
  const farLine = (start: number, b: Band, s: number) => start + b.size - b.farRoom.slice(0, s + 1).reduce((a, x) => a + x.size, 0);
  const middle = (start: number, b: Band) => ({
    start: nearLine(start, b, b.nearCount - 1) + (b.nearRoom.at(-1)?.depth ?? 0),
    end: farLine(start, b, b.farCount - 1) - (b.farRoom.at(-1)?.depth ?? 0),
  });
  const levels = (start: number, b: Band): LaneLevel[] => [
    ...b.nearRoom.map((line, k) => ({ side: 'near' as const, slot: k,
      start: nearLine(start, b, k - 1) + (b.nearRoom[k - 1]?.depth ?? 0),
      end: nearLine(start, b, k) - line.depth - line.title, lanes: b.counts.near[k] ?? 0 })),
    { side: 'middle', slot: 0, ...middle(start, b), lanes: b.counts.middle },
    ...b.farRoom.map((line, k) => ({ side: 'far' as const, slot: k,
      start: farLine(start, b, k) + line.depth + line.title,
      end: farLine(start, b, k - 1) - (b.farRoom[k - 1]?.depth ?? 0), lanes: b.counts.far[k] ?? 0 })),
  ];
  const channels: ChannelGeometry[] = [];
  const addChannels = (axis: 'h' | 'v', bands: Band[], starts: number[]) => bands.forEach((b, n) => {
    const start = starts[n]!;
    const box: Box = axis === 'h' ? { x: 0, y: start, w: width, h: b.size } : { x: start, y: 0, w: b.size, h: height };
    const nearMap = axis === 'h' ? slot.bottom : slot.right, farMap = axis === 'h' ? slot.top : slot.left;
    channels.push({
      name: `${axis}${n}`, axis, index: n, start, size: b.size, box, lanes: b.lanes,
      laneRegion: middle(start, b),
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
    const inset = style.framePad / 2 + (titleAnchor.vertical === 'top'
      ? hBands[r.start - 1]!.farRoom[slot.top.get(g.id)!]!.depth
      : hBands[r.end]!.nearRoom[slot.bottom.get(g.id)!]!.depth);
    const labelBox = {
      x: titleAnchor.horizontal === 'left' ? left + style.framePad : titleAnchor.horizontal === 'right' ? right - style.framePad - labelWidth : left + (box.w - labelWidth) / 2,
      y: titleAnchor.vertical === 'top' ? top + inset : bottom - inset - label.height,
      w: labelWidth, h: label.height,
    };
    return {
      id: g.id, cell: copyRect(g.rect), explicit: g.explicit, ...(g.parent !== undefined && drawn.has(g.parent) ? { parent: g.parent } : {}),
      ...(input.groups[g.id]!.ports?.length ? { portPills: pillSizes.get(g.id) } : {}),
      depth: g.depth, titleAnchor, box, label: { text: input.groups[g.id]!.label ?? g.id, box: labelBox },
    };
  });

  // Declared ports: the even place of the slot order among all points of the side, or the aligned place on a side
  // with align (the router keeps both).
  const boxOf = new Map([...nodes, ...groups].map(n => [n.id, n.box]));
  const frame = new Map<string, FramePlaces>();
  const portCapacity: NonNullable<Geometry['portCapacity']> = [];
  for (const run of runs) {
    const { id, side, count } = run;
    const group = groups.find(g => g.id === id)!;
    const tracks = side === 'N' || side === 'S' ? xs.tracks : ys.tracks;
    const places = framePlaces(run, group, tracks, style.portLabelGap);
    if (!places.even.length) {
      portCapacity.push({ group: id, side, message: `side ${side} of group ${id} has no room for ${count} place${count === 1 ? '' : 's'} on its tracks clear of the title; move the title or give the group more tracks` });
    }
    frame.set(`${id} ${side}`, places);
  }
  const sideRoom = (id: string, s: Side) => {
    const across = s === 'N' || s === 'S' ? Math.max(half(id, 'W'), half(id, 'E')) : Math.max(half(id, 'N'), half(id, 'S'));
    return Math.max(sidePitch(id, s) / 2, across > 0 && widest(id, s) > 0 ? across + tallest(id, s) / 2 + style.portLabelGap / 2 : 0);
  };
  const aligned = alignPorts(input, layout, id => boxOf.get(id)!, (id, s) => points.get(id)![s].size, sidePitch, sideRoom, frame);
  const ports: PortGeometry[] = [];
  for (const slot of layout.ports ?? []) {
    if (!slot.port) continue;
    const { kind, id } = portSlotOwner(slot), side = slot.side;
    const b = boxOf.get(id)!, k = points.get(id)![side].size, horizontal = side === 'N' || side === 'S';
    const along = aligned.places.get(`${kind}:${id}:${side}:${slot.point}`) ?? (horizontal ? b.x + slot.order * b.w / (k + 1) : b.y + slot.order * b.h / (k + 1));
    const across = side === 'N' ? b.y : side === 'S' ? b.y + b.h : side === 'W' ? b.x : b.x + b.w;
    ports.push({ id: slot.point, ...(kind === 'node' ? { node: id } : { group: id }), side, at: horizontal ? [along, across] : [across, along] });
  }
  return { ...(portCapacity.length ? { portCapacity } : {}), ...(ports.length ? { ports } : {}), ...(aligned.places.size ? { fixedPoints: Object.fromEntries(aligned.places) } : {}),
    ...(aligned.problems.length ? { portAlign: aligned.problems } : {}), version: 1, linkLabels: Object.fromEntries(layout.links.map(l => [l.id, { position: l.labelPosition ?? 0.5, direct: l.route?.direct === true }])), style: { ...style, nodeFont: { ...style.nodeFont }, portFont: { ...style.portFont }, groupFont: { ...style.groupFont } }, width, height, rows: ys.tracks, cols: xs.tracks, channels, nodes, groups };
}

const copyRect = (r: CellRect): CellRect => ({ rows: { ...r.rows }, cols: { ...r.cols } });
