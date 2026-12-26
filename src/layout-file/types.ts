/** Types of the layout file (`docs/schema-layout.md`). All values are plain data. */

export type Side = 'N' | 'E' | 'S' | 'W';
export const SIDES: readonly Side[] = ['N', 'E', 'S', 'W'];
export interface TitleAnchor { vertical: 'top' | 'bottom'; horizontal: 'left' | 'centre' | 'right' }

export type Axis = 'h' | 'v';

/** Inclusive track range. `start` <= `end`. */
export interface TrackRange { start: number; end: number }
/** A rectangle of cells: rows and columns, both inclusive. */
export interface CellRect { rows: TrackRange; cols: TrackRange }

/** `h<n>` is below row n. `v<n>` is right of column n. */
export interface Channel { axis: Axis; index: number }

/** `port`: the end is on a declared port (`P` in the link value); its side and order come from the port list. */
export interface LinkEnd { side: Side; position?: number; port?: true }
/** One slot of a port list: a port (`name`, `name#2`) or a gap (`-`). `ordinal` is 1 for `name`. */
export type PortSlot = { name: string; ordinal: number } | { gap: true };
/** The port list of one node or group: the slots of each side, in order (`sw: N up1 up2 S p1..p8 - p9..p12`). */
/** `align`: the slots of this side line up with the other ends of their links (see "Ports" in the format). */
export type PortsValue = { side: Side; slots: PortSlot[]; align?: true }[];
/** `direct`: one straight line from port point to port point, with no channels (`S N direct`). */
/** `inline`: a direct link whose two ends are in line (`S N inline`); `direct` is then also set. */
export interface CoarseRoute { from: LinkEnd; to: LinkEnd; via: Channel[]; direct?: true; inline?: true; labelPosition?: number; corner?: true }
export type LinkValue = CoarseRoute | 'auto' | { auto: true; labelPosition: number };

/** The layout file after the syntax step. Map order is file order. */
export interface LayoutFile {
  layout: 1;
  nodes: Map<string, CellRect>;
  groups: Map<string, CellRect>;
  /** Title anchors are independent of explicit group rectangles. */
  groupTitles?: Map<string, TitleAnchor>;
  /** Nodes with `fill` after the cell: the box fills its span. */
  nodeFill?: Set<string>;
  /** Size words after the cell (`height=<node>`, `width=<node>`), by node. */
  nodeSizes?: Map<string, SizeWords>;
  /** Edge words after a group value (`N=<group>` ...), by group. */
  groupEdges?: Map<string, EdgeWords>;
  links: Map<string, LinkValue>;
  /** `ports:` section in file order: the port list of each node or group. */
  ports?: Map<string, PortsValue>;
  /** `buses:` section in file order (see "Bus" in the format). */
  buses?: Map<string, BusValue>;
}

/** Size words of one node: the other node of each set. */
export interface SizeWords { height?: string; width?: string }
/** Edge words of one group: for each side, the other group whose frame line on that side is the same line. */
export type EdgeWords = Partial<Record<Side, string>>;

/**
 * One bus: `<trunk channels> <tap side> [<node>=<side> ...] class <class>` or `... links <link id> ...`, then an
 * optional `@fraction`. The member links are drawn as one trunk with one tap to each node at their ends.
 */
export interface BusValue {
  trunk: Channel[];
  side: Side;
  /** Tap sides that differ from `side`, by node, with an optional position (`n1=S2`). */
  taps: Map<string, LinkEnd>;
  members: { class: string } | { links: string[] };
  labelPosition?: number;
}

export type IssueCode =
  | 'yaml' | 'root-field' | 'version' | 'section'
  | 'node-missing' | 'node-unknown' | 'node-duplicate' | 'cell-syntax' | 'cell-overlap'
  | 'group-title' | 'group-unknown' | 'group-duplicate' | 'group-members' | 'group-foreign-node' | 'group-overlap' | 'group-empty'
  | 'group-ports-unsupported'
  | 'link-missing' | 'link-unknown' | 'link-duplicate' | 'link-syntax'
  | 'channel-range' | 'channel-repeat' | 'route-turn' | 'jump-blocked' | 'channel-blocked'
  | 'port-side' | 'port-position' | 'link-auto'
  | 'corner-sides' | 'corner-blocked' | 'link-inline' | 'node-size' | 'group-edge'
  | 'port-syntax' | 'port-align' | 'port-unplaced' | 'port-unknown' | 'port-repeat'
  /** The input has text sizes or placement relations. Only the automatic layout applies them. */
  | 'size-not-applied' | 'placement-not-applied'
  | 'bus-syntax' | 'bus-id' | 'bus-member' | 'bus-trunk' | 'bus-tap' | 'bus-blocked' | 'bus-shape' | 'bus-style' | 'bus-name';

/** One error or warning. `path` is a JSONPath-like position in the layout file, for example `$.links.rtr~x1`. */
export interface LayoutIssue {
  /** Objects named by this diagnostic when the path alone does not identify them. */
  ids?: string[];
  /** Cell or channel at which validation failed. */
  where?: string;
  severity: 'error' | 'warning';
  code: IssueCode;
  path: string;
  message: string;
}

/** A position along the axis of a channel, in half-track units: track t is at 2t-1, channel n is at 2n. */
export type Span2 = [number, number];

/** One part of a route that goes along one channel. */
export interface Segment { channel: Channel; range: Span2 }
/** A straight part across parallel channels at the start or the end of a route. */
export interface Jump { at: 'start' | 'end'; from: Channel; to: Channel }

/** An attachment point of a link end. Named ports are shared; each bare end is its own point. */
export interface AttachEnd {
  owner: { kind: 'node' | 'group'; id: string };
  /** `owner.port#n` for a named port, `<link id>:from` or `<link id>:to` for other ends. */
  point: string;
  side: Side;
  /** The position that the file gives (`N2`). */
  position?: number;
  /** The final position on the side, from 1 (left on N and S, top on E and W). See "Port order" in the format. */
  order: number;
  /** The end is on a declared port: its side and position come from the port list (`P` in the link value). */
  placed?: true;
}

/** One owner, shared by resolved slots, geometry and routes. */
export type PortOwner =
  | { node: string; group?: never }
  | { group: string; node?: never };

/** One slot after the check. `point` is the port key `owner.port#n` or a gap key. */
export type ResolvedPortSlot = PortOwner & {
  side: Side;
  /** Position on the side, from 1, counting the gaps. */
  order: number;
  point: string;
  /** Absent for a gap. */
  port?: { name: string; ordinal: number };
  /** The side has `align`. */
  align?: true;
};

export function portSlotOwner(slot: PortOwner): AttachEnd['owner'] {
  return slot.group === undefined ? { kind: 'node', id: slot.node } : { kind: 'group', id: slot.group };
}

export interface ResolvedLink {
  /** End identities for auto and bus links, which have no AttachEnd records. */
  ends?: { from: string; to: string };
  /** The id of the bus that draws this link. The link then has no `route`. */
  bus?: string;
  /** Label fraction on the longest segment, from its source end. Default 0.5. */
  labelPosition?: number;
  id: string;
  /** Index in the input `links` list. */
  index: number;
  /** Absent for an `auto` link. */
  route?: {
    from: AttachEnd;
    to: AttachEnd;
    /** Canonical via: the adjacent channels are removed. */
    via: Channel[];
    /** The full route: adjacent channel of `from`, via, adjacent channel of `to`. */
    channels: Channel[];
    segments: Segment[];
    jumps: Jump[];
    /** A direct link (`S N direct`): `channels`, `segments` and `jumps` are empty. */
    direct?: true;
    /** A corner link (`W N corner`): one corner where the from-port line meets the to-port line; no channels. */
    corner?: true;
    /** An inline link (`S N inline`): a direct link whose two ends are in line. `direct` is also set. */
    inline?: true;
  };
}

/** A bus of a layout file without errors. */
export interface ResolvedBus {
  id: string;
  /** Member link ids in input order. */
  links: string[];
  /** How the file names the members (the writer keeps it). */
  members: BusValue['members'];
  trunk: Channel[];
  /** Trunk parts in cell space, one for each trunk channel, in trunk order. */
  segments: Segment[];
  /** The default tap side from the file. */
  side: Side;
  /** One tap for each node at an end of a member link, in input order of the nodes. `point` is `<bus id>:bus`. */
  taps: AttachEnd[];
  /** Index into `trunk` of the channel that each tap goes to (same order as `taps`). */
  tapChannel: number[];
  /** The full sentence, made from the member links (see "Bus" in the format): legend, SVG title, draw.io tooltip. */
  label: string;
  /** The short label on the trunk, for example `sync mesh ×15` or `flow 4 × 3`. */
  short: string;
  /** The legend line of the bus: the short label and what it stands for. */
  legend: string;
  labelPosition?: number;
  /** True when the members join each pair of tap nodes: the picture then shows a full mesh. */
  fullMesh: boolean;
  /** The measured shape: a full mesh, or complete bipartite with sides `a` and `b` (tap nodes in input order). */
  shape: { kind: 'mesh'; nodes: string[] } | { kind: 'bipartite'; a: string[]; b: string[] };
}

/**
 * `edges`: for each side with an edge word, the first group (input order) of its edge set. All groups of the set have
 * their frame line on that side at one line.
 */
export interface ResolvedGroup { titleAnchor?: TitleAnchor; id: string; rect: CellRect; explicit: boolean; parent?: string; depth: number; edges?: EdgeWords }

export interface ResolvedNode { id: string; group?: string; rect: CellRect; fill?: true; height?: string; width?: string }

/** A layout file that has no errors, joined with its input file. Lists are in input order. */
export interface ResolvedLayout {
  rows: number;
  cols: number;
  /**
   * `fill`: the node box fills its span (`5 1-2 fill`). `height` and `width`: the first node (input order) of the size
   * set of the node on that axis; all nodes of a set get the largest content size. Absent for a node without a set.
   */
  nodes: ResolvedNode[];
  /** Only the groups that are drawn. */
  groups: ResolvedGroup[];
  links: ResolvedLink[];
  /** Each slot of each port list, nodes then groups in input order (absent when the file has no ports). */
  ports?: ResolvedPortSlot[];
  /** Buses (absent or empty when the file has none). A member link has no `route` and is not an `auto` link. */
  buses?: ResolvedBus[];
}
