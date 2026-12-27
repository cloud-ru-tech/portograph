import type { CompiledPlacement } from '../placement/compile.js';
/** Shared local layout model. All coordinates are pixels and boxes use the top-left corner. */
export interface Point { x: number; y: number }
export interface Size { w: number; h: number }
export interface Rect extends Point, Size {}
export type Face = 'N' | 'S' | 'E' | 'W'
export type Engine = 'free' | 'grid' | 'general'
export interface Caption extends Size {
  text: string;
  font: number;
  weight: 400 | 700;
  lineHeight: number;
}
/** w,h are minimum body dimensions, including room for port labels inside the border.
 * margin is the maximum outward projection of ports. For groups, reserve a title
 * strip of title.h + 16 at the top plus child margins and padding on all sides. */
export interface Item extends Size {
  id: string;
  kind: 'node' | 'group' | 'mesh';
  parent?: string;
  title: Caption;
  margin: number;
  /** A logical bus uses a measured placement box, never a device glyph. */
  mesh?: import('./mesh.js').MeshMember[];
  role?: string;
  class?: string;
  icon?: string;
  /** Present only when the title box reserves room for a card tile. */
  cardIcon?: string;
  stackedIcon?: string;
  description?: Caption;
  /** The title size reserves the complete measured content block. */
  contentStyle?: 'stacked' | 'card';
  duoId?: string;
  titleSide?: 'top' | 'bottom';
}
/** The size reserves routing clearance. For compact named ports the
 * caption holds the unrotated pill dimensions inside that clearance. */
export interface Pin extends Size {
  id: string;
  owner: string;
  class?: string;
  /** Placed boxes store the readable heading. Omitted on upright and legacy pins. */
  textRotation?: -90;
  /** Minimum span along the face for separate cable attachments, on the side of the frame with more of them. */
  fan?: number;
  label?: Caption;
  /** `compact`: the label is painted in a box of its own size inside this reservation.
   * Absent: a 9 px regular label is compact, and the 10 px bold label of an old layout fills
   * the reservation. Only `port-label.ts` reads and writes the field. */
  labelStyle?: 'compact';
  /** The label is always turned on a top or bottom side (`turn: always` of a class, ADR-0032).
   * Absent: `auto`, the port policy of the search decides. Only `sizeOnFace` (place.ts) acts on it. */
  turn?: 'always';
  active: boolean;
  kind: 'named' | 'anonymous' | 'frame';
}
export interface Cable {
  id: string;
  from: string; // Pin.id
  to: string;
  label?: Caption;
  primary: boolean;
  class?: string;
  dash?: string;
  /** Explicit class override. Earlier snapshots omitted this distinction. */
  solid?: boolean;
}
/** The inner room of frames, by group and by side, in px. */
export type Rooms = Readonly<Record<string, Readonly<Record<Face, number>>>>;
export interface Network {
  title?: Caption;
  items: Item[];
  pins: Pin[];
  links: Cable[];
  peers: string[][];
  flow?: 'TB' | 'BT' | 'LR' | 'RL';
  aspect?: number;
  /** Route a labelled self-link as a loop as deep as its label needs (`angular.ts`). Only the last search of a sheet
   * without a drawing sets it, so that no other sheet changes. `makeNetwork` never does. */
  labelLoops?: true;
  /** The authored placement relations and the terminals they measure. Absent on a sheet without them. */
  relations?: CompiledPlacement;
  /** The room inside a frame for the boxes of its own pins, on the sides that hold them (ADR-0033). A packer adds it
   * to the pad of that side. Only `placeScene` writes it, on its private copy of the network, and only packers read
   * it: no measured network and no drawing has it. Absent when no frame needs room. */
  room?: Rooms;
  /** The pairs of items that a pin on a frame joins as placement neighbours (`pullPairs`, `pull.ts`). The edge model of
   * each packer reads a pair as an attraction between the two items. A pair is no cable: it has no direction, no
   * label and no line, so it asks for no track in a gutter and for no place in the order of a flow, and the two ids
   * of a pair can stand either way. Only a start with the pull writes it, on its private copy of the network
   * (`placeScene`, `searchGeneral`): no measured network and no drawing has it. Absent when the start has no pull or
   * the sheet has no such pair. */
  pull?: readonly import('./pull.js').Pull[];
}
export type Placement = Record<string, Rect>
export interface Body extends Item, Rect {
  titleBox: Rect;
  /** A group title painted over chords. Absent keeps the title clear. */
  titleHalo?: true;
}
/** The parts of a body that a paint order reads. */
export type TreeBody = Rect & Pick<Body, 'id' | 'parent' | 'kind' | 'titleHalo' | 'titleBox'>;
export interface Terminal extends Pin, Rect { side: Face }
export interface Scene {
  items: Body[];
  pins: Terminal[];
}
export interface Wire extends Cable {
  /** Polyline from end to end: a terminal centre, or the outer midpoint of an outer end. */
  points: Point[];
  /** Axis-aligned extent of the painted label. */
  labelBox?: Rect;
  /** Start index of the straight run carrying a turned caption. */
  labelSegment?: number;
  /** Optional tracing colour assigned after checking actual crossings. */
  trace?: number;
  /** The outer ends of the wire: the ends that the end correction (`end-exit.ts`) moved
   * from the terminal centre to the middle of the outer edge of the painted name box. On a
   * frame that is the edge on the side of the link: the inner edge for an inward link
   * (`attachment.ts`). The direction decides the edge, so no record names it.
   * Absent: both ends at their terminal centres, as in every drawing through 0.7.x. */
  outerEnds?: 'from' | 'to' | 'both';
}
/** Drawing in world coordinates. Canvas encloses all geometry with padding. */
export interface Drawing extends Scene {
  canvas: Rect;
  title?: Caption;
  titleBox?: Rect;
  links: Wire[];
}
