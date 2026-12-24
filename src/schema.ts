/** Content and intent. No field fixes a coordinate. Only a `placement` relation fixes a position, and only relative
 * to another item (ADR-0031). A class can set the text size of names (ADR-0032). */
export const ROLES = ['core', 'aggregation', 'access', 'external'] as const;
export type Role = typeof ROLES[number];
export const TITLE_SIDES = ['top', 'bottom'] as const;
export type TitleSide = typeof TITLE_SIDES[number];
export type Meta = Record<string, string | number | boolean>;
export interface Content { label?: string; class?: string; meta?: Meta }
export interface Group extends Content { parent?: string; role?: Role; titleSide?: TitleSide }
export interface Port extends Content { name: string }
export interface Node extends Content {
  group: string;
  role?: Role;
  description?: string;
  icon?: string;
  ports: Port[];
}
export interface Duo {
  nodes: [string, string];
  label?: string;
  titleSide?: TitleSide;
  meta?: Meta;
}
export type Endpoint = { group: string } | { node: string; port?: string; ordinal?: number };
export interface Link extends Content { id?: string; from: Endpoint; to: Endpoint }
export type NodeContentStyle = 'stacked' | 'card';
export const LINE_STYLES = ['solid', 'dotted', 'dashed', 'short-dashed', 'long-dashed'] as const;
export type LineStyle = typeof LINE_STYLES[number];
export interface TextStyle { fontSize: number }
export const LABEL_TURNS = ['auto', 'always'] as const;
/** How a port label on a top or bottom side is turned: as the layout decides (`auto`), or by 90 degrees (`always`). */
export type LabelTurn = typeof LABEL_TURNS[number];
/** At least one field is present. An absent `turn` means `auto`. */
export interface PortLabelStyle { fontSize?: number; turn?: LabelTurn }
/** Each field is optional, and each reader takes only the classes that set its own field. */
export interface ClassStyle {
  /** The pattern of a link. */
  line?: LineStyle;
  /** The name of a node. */
  title?: TextStyle;
  /** The label of a port, from its own class or from the class of its node. */
  portLabel?: PortLabelStyle;
}
export interface Sheet { flow?: 'TB' | 'BT' | 'LR' | 'RL'; aspect?: string; nodeContent?: NodeContentStyle; nodeLabelWrap?: number }
export const PLACEMENT_STRENGTHS = ['required', 'preferred'] as const;
export type PlacementStrength = typeof PLACEMENT_STRENGTHS[number];
/** One relative position. An absent `strength` means `required`. */
export type PlacementRelation =
  | { sameRow: string[]; strength?: PlacementStrength }
  | { above: [string, string]; strength?: PlacementStrength };
export interface InputDocument {
  portograf: 1;
  title?: string;
  css?: string;
  meta?: Meta;
  sheet?: Sheet;
  classes?: Record<string, ClassStyle>;
  groups: Record<string, Group>;
  nodes: Record<string, Node>;
  duos?: Record<string, Duo>;
  links: Link[];
  peers?: string[][];
  primaryPath?: string[];
  /** Absent and empty mean the same: no relation. The readers and writers omit an empty list. */
  placement?: PlacementRelation[];
}
