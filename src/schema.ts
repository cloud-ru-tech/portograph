/** Content and intent only. No field fixes an object's position or size. */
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
export interface ClassStyle { line: LineStyle }
export interface Sheet { flow?: 'TB' | 'BT' | 'LR' | 'RL'; aspect?: string; nodeContent?: NodeContentStyle; nodeLabelWrap?: number }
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
}
