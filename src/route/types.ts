import type { Side } from '../layout-file/types.js';
import type { ChannelLanes, Geometry, PortGeometry, GeometryStyle, TextMeasure } from '../geometry/index.js';

/** A point in the pixel space of `Geometry`: `[x, y]`. */
export type RoutePoint = [number, number];

/**
 * The exact route of one link: an orthogonal polyline from the `from` port point to the `to` port point.
 * `fallback` is true when the fallback router (libavoid) made the route (`auto` links).
 */
export interface RoutedLink {
  id: string; points: RoutePoint[]; fromSide: Side; toSide: Side; fallback: boolean;
  /** True for a direct link (`S N direct`): two points, one straight line that can be diagonal. The router always sets it. */
  direct?: boolean;
}

/**
 * A bus: its member links are drawn together as one trunk and one tap from each node to the trunk.
 * The member links are not in `Routes.links`.
 */
export interface RoutedBus {
  id: string;
  /** Member link ids in input order. */
  links: string[];
  /** The full sentence (legend, SVG title, draw.io tooltip). */
  label: string;
  /** The short label on the trunk. */
  short: string;
  /** The legend line. */
  legend: string;
  /** Label fraction on the longest trunk piece. */
  labelPosition: number;
  /** True when the members join each pair of tap nodes. */
  fullMesh: boolean;
  /** The measured shape of the member links: full mesh, or complete bipartite with its two sides. */
  shape: { kind: 'mesh'; nodes: string[] } | { kind: 'bipartite'; a: string[]; b: string[] };
  /** Straight trunk pieces, in trunk order. */
  trunk: [RoutePoint, RoutePoint][];
  /** One tap for each node: from the point on the node side to the trunk. */
  taps: { node: string; side: Side; from: RoutePoint; to: RoutePoint; /** The declared port of the tap (`node.port#n`), when the member links name one. */ port?: string }[];
}

/** The place of a declared port: a point on its box side (`id` is `owner.port#n`). Each declared port has one. */
export type RoutedPort = PortGeometry;

/** The router output. Links are in input order. `ports` holds the declared ports of the port lists, in list order. */
export interface Routes { links: RoutedLink[]; buses?: RoutedBus[]; ports?: RoutedPort[] }

export type RouteIssueCode =
  /** Two links share a part of a line, and lanes cannot separate them. */
  | 'route-overlap'
  /** A route goes through the box of a node. */
  | 'route-through-node'
  /** A direct line goes through the box of a node. */
  | 'direct-through-node'
  /** An inward corner at a group end has no turn or runs too close along its own node border. */
  | 'corner-sides'
  /** An inline link cannot have its two ends in line (off the box side, or against the order of a side). */
  | 'link-inline'
  /** An `auto` link ends at something that has no box. */
  | 'fallback-end'
  /** libavoid gave no usable route. */
  | 'fallback-failed'
  /** A fallback route shares a part of a line with another link. */
  | 'fallback-overlap'
  /** libavoid did not finish before the deadline (`fallbackTimeoutMs`). */
  | 'fallback-timeout'
  /** A route runs along a group frame line (a shared length, not a crossing). */
  | 'frame-line-overlap'
  /** A side has no room for its attachment points. */
  | 'point-capacity'
  /** The slots of a side with align cannot take their places (order, pitch, off the side, two targets). */
  | 'port-align'
  /** A route does not start or end on the box side of its end, or has no length. */
  | 'route-attachment'
  /** The links at one named port do not start at one point on one side. */
  | 'port-identity';

interface RouteIssueDetails {
  /** All affected objects when links alone do not identify the cause. */
  ids?: string[];
  where?: RoutePoint;
  end?: 'from' | 'to';
  severity: 'error' | 'warning';
  code: RouteIssueCode;
  /** All links that the problem names (for example both links of an overlap). The first is `link`. */
  links: string[];
  message: string;
}

/** A frame capacity issue belongs to the group side itself. Its links list is empty. */
export type RouteIssue = RouteIssueDetails & (
  | { link: string; group?: never }
  | { code: 'point-capacity'; group: string; side: Side; link?: never }
);

export interface RouteOptions {
  /** Text measurement for the geometry step. Default: `estimateText`. */
  measure?: TextMeasure;
  style?: Partial<GeometryStyle>;
  /**
   * Deadline in ms for the fallback router (libavoid in a worker thread). Default 10000.
   * At the deadline the worker ends, and one `fallback-timeout` error names all `auto` links.
   */
  fallbackTimeoutMs?: number;
}

export interface RouteResult {
  /** Allowed attachment points by endpointKey, before the polylines are drawn. */
  portPoints: Readonly<Record<string, readonly { side: Side; at: RoutePoint }[]>>;
  routes: Routes;
  /** The geometry with the channel sizes that fit the lanes. Draw with this geometry, not with a new one. */
  geometry: Geometry;
  /** The lane counts that `geometry` was made with: `computeGeometry(input, layout, { channelLanes })` gives it again. */
  channelLanes: Record<string, ChannelLanes>;
  errors: RouteIssue[];
  warnings: RouteIssue[];
}
