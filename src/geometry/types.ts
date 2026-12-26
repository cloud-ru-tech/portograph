import type { LabelTurn } from '../schema.js';
import type { GeometryStyle } from './style.js';
import type { CellRect, PortOwner, Side, TitleAnchor } from '../layout-file/types.js';

/** A rectangle in pixels. `x`, `y` is the top-left corner. */
export interface Box { x: number; y: number; w: number; h: number; /** Degrees about the box centre; omitted for unrotated boxes. */ rotation?: number }

/** One row or one column. `start` is the top (row) or left (column) pixel. */
export interface TrackGeometry { index: number; start: number; size: number }

/**
 * One frame line in a channel band. `side` is `near` for a group that ends at the track before the channel,
 * `far` for a group that starts at the track after it. `slot` is the nesting height among the frame lines on that side:
 * slot 0 is nearest to the track.
 */
export interface FrameLine { group: string; at: number; side: 'near' | 'far'; slot: number }

/**
 * The band of one channel. For an `h` channel, `start` and `size` are along y; for a `v` channel, along x.
 * Inside the band, from `start`: the near frame lines (groups that end at the track before the channel),
 * the lane region, the far frame lines (groups that start at the track after the channel).
 */
/**
 * One band of lanes in a channel. `near` level `slot` k is between near frame line k-1 (or the track before the channel)
 * and near frame line k. `middle` is the lane region, outside all frame lines. `far` levels mirror the near levels.
 * `start` and `end` are along the same axis as the channel `start`. The lanes are evenly spaced between them:
 * lane i (from 1) is at `start + i * (end - start) / (lanes + 1)`.
 */
export interface LaneLevel { side: 'near' | 'middle' | 'far'; slot: number; start: number; end: number; lanes: number }

/** Lane counts of one channel by level. `near[k]` and `far[k]` are for the levels of frame slot k. */
export interface ChannelLanes { near: number[]; middle: number; far: number[] }

export interface ChannelGeometry {
  name: string;
  axis: 'h' | 'v';
  index: number;
  start: number;
  size: number;
  box: Box;
  /** The lane count that the size was calculated for (all levels). */
  lanes: number;
  /** The free part of the band between the frame lines, along the same axis as `start`. */
  laneRegion: { start: number; end: number };
  frames: FrameLine[];
  /** The lane bands: near levels from the start, the middle, then far levels from the inner frame line to the end. */
  levels: LaneLevel[];
}

export interface LabelGeometry { text: string; box: Box }

export interface NodeGeometry {
  id: string;
  cell: CellRect;
  box: Box;
  label: LabelGeometry;
  /** Icon decoration in pixels, if the node has one. */
  icon?: Box;
  iconName?: string;
  description?: LabelGeometry;
  textAlign?: 'start' | 'middle';
  /** Measured named port pills, keyed by node.port#ordinal. */
  portPills?: Record<string, { width: number; height: number }>;
  /** The number of attachment points on each side. Code (the router) gives their order and position. */
  points: Record<Side, number>;
}

export type PortGeometry = PortOwner & { id: string; side: Side; at: [number, number] };

export interface GroupGeometry {
  /** Measured before channel sizing. Width is across the frame, height along it. */
  portPills?: Record<string, { width: number; height: number; fontSize?: number; turn?: LabelTurn }>;
  titleAnchor?: TitleAnchor;
  id: string;
  cell: CellRect;
  explicit: boolean;
  parent?: string;
  /** The number of drawn ancestors. */
  depth: number;
  box: Box;
  label: LabelGeometry;
}

/** The output of the geometry step. Plain JSON data. All lists are in input order or track order. */
export interface Geometry {
  /** Authored link-label positions, retained through channel growth and routing. */
  linkLabels?: Record<string, { position: number; direct: boolean }>;
  version: 1;
  /** Effective font and padding sizes used by the geometry step. */
  style?: GeometryStyle;
  width: number;
  height: number;
  rows: TrackGeometry[];
  cols: TrackGeometry[];
  /** `h0`..`h<rows>`, then `v0`..`v<cols>`. */
  channels: ChannelGeometry[];
  nodes: NodeGeometry[];
  groups: GroupGeometry[];
  /**
   * The place of each declared port of the port lists, in list order (`id` is `owner.port#n`). A slot never moves:
   * its place comes from its side and order or align. Absent when the sheet has no port lists.
   */
  ports?: PortGeometry[];
  /** A frame side with too few whole places, even if all its ports are idle. */
  portCapacity?: { group: string; side: Side; message: string }[];
  /**
   * Fixed places on frame sides with slots, sides with `align` and the ends they line up with,
   * by router point key `<kind>:<id>:<side>:<point>`. The router keeps them.
   */
  fixedPoints?: Record<string, number>;
  /** `port-align` problems; the router reports them as errors. */
  portAlign?: { link: string; ids: string[]; message: string }[];
}
