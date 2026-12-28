/**
 * The identity part of the draw.io binding contract, schema 1 (docs/drawio-binding-contract.md). It decides every
 * `pg-*` value, the place of the author's `meta:` keys and the stable link ids from the topology alone, with no
 * drawing. Both draw.io writers call it: the automatic engine (`src/auto/bind.ts`, `src/auto/render.ts`) and the
 * writer of a hand layout (`src/render/drawio.ts`). So one object gets the same `pg-kind`, `pg-id` and meta in
 * both files.
 */
import type { Content, Endpoint, InputDocument, Port } from './schema.js';
import { metaKeyFault, metaValueFault, own, put } from './validation.js';
import { escapeText } from './render/xml.js';
import { endpointText, linkIds } from './link-id.js';
import { resolveNodeIcon } from './node-style.js';
import { authorClass } from './render/classes.js';
import { nodeClassStyle, washToken } from './render/network-theme.js';

/** The version of the binding contract the export writes. */
export const BINDING_SCHEMA = '1';

export type Meta = Record<string, string | number | boolean>;
/** The attributes of one cell: the `pg-*` keys first, then the author's `meta:` keys in sorted order. */
export type Binding = Readonly<Record<string, string>>;

/**
 * The part of a topology the binding reads. `InputDocument` fits it; a field the document does not have is absent.
 * Only a duo with a shared parent can own a frame.
 */
export interface BindingDocument {
  /** Present on a full normalized InputDocument. A binding-only source may omit it. */
  portograf?: InputDocument['portograf'];
  meta?: Meta;
  css?: string;
  /** The declared classes: the legend and `pg-symbol` leave out those that set only text. */
  classes?: InputDocument['classes'];
  groups: Readonly<Record<string, { meta?: Meta; ports?: readonly Port[] }>>;
  nodes: Readonly<Record<string, { label?: string; meta?: Meta; ports: readonly Pick<Port, 'name' | 'meta'>[] }>>;
  links: readonly (Content & { id?: string; from: Endpoint; to: Endpoint })[];
  duos?: Readonly<Record<string, { nodes: readonly [string, string]; label?: string; meta?: Meta }>>;
}

export interface PortIdentity { owner: string; ownerKind: 'node' | 'group'; port: string; ordinal: number; meta?: Meta | undefined }
export interface LinkIdentity { id: string; from: string; to: string; meta?: Meta | undefined }
/** The face of a node or group, in the letters of the engines. */
export type Face = 'N' | 'S' | 'W' | 'E';

/**
 * One component of a cell id, with the separator escaped so an author's identifier cannot produce it. draw.io drops
 * one of two cells with the same id and reports nothing, so the scheme is injective by construction.
 */
export const idPart = (value: string): string => value.replace(/[%~]/g, character => `%${character.charCodeAt(0).toString(16)}`);
export const cellId = (kind: string, ...parts: readonly string[]): string =>
  parts.length ? `pg-${kind}~${parts.map(idPart).join('~')}` : `pg-${kind}`;

const FACE = { N: 'top', S: 'bottom', W: 'left', E: 'right' } as const;

// Only formatting tags with no attributes are markup. Escape all other
// text, including entities, before XML attribute encoding.
function tooltipHtml(value: string) {
  return escapeText(value).replace(/&lt;(\/?(?:b|i|u|em|strong)|br\s*\/?)&gt;/gi, '<$1>');
}

/** The `pg-*` keys, then the meta keys in sorted order. A key that would break the XML or the contract is refused here. */
function binding(own: Binding, meta: Meta | undefined, owner: string): Binding {
  const result: Record<string, string> = { ...own };
  for (const key of Object.keys(meta ?? {}).sort()) {
    const value = meta![key];
    if (metaKeyFault(key)) throw new Error(`A draw.io export cannot write the meta key ${JSON.stringify(key)} of ${owner}`);
    const fault = metaValueFault(value, key);
    if (fault) throw new Error(`A draw.io export cannot write the meta value of ${key} of ${owner}: ${fault.message}`);
    const text = String(value);
    put(result, key, /^tooltip(?:_|$)/i.test(key) ? tooltipHtml(text) : text);
  }
  return result;
}

/** `pg-class`: the author's tokens in written order, each once, without the reserved `pg-` tokens; absent when none is left. */
function classBinding(value: string | undefined): Binding {
  const tokens = [...new Set((authorClass(value) ?? '').split(/\s+/).filter(Boolean))].join(' ');
  return tokens ? { 'pg-class': tokens } : {};
}

/** Adds generated text to `tooltip`. An author's own `meta.tooltip` stays first; the generated text follows on a new line. */
export function withTooltip(own: Binding, text: string | undefined): Binding {
  if (text === undefined || text === '') return own;
  const generated = escapeText(text);
  return { ...own, tooltip: own['tooltip'] === undefined ? generated : `${own['tooltip']}\n${generated}` };
}

/**
 * Adds `tags`, the words that the Tags dialog of draw.io lists, selects and hides: the class tokens of the cell, else
 * `none` when it is given. draw.io splits the value at each space. An author's `meta: tags` stays, in any letter case.
 */
export function withTags(own: Binding, none?: string): Binding {
  const tags = own['pg-class'] ?? none;
  return tags === undefined || Object.keys(own).some(key => key.toLowerCase() === 'tags') ? own : { ...own, tags };
}

/** The name of one link end that does not depend on link order (contract section 2.1, rule 2). */
export function endpointId(end: Endpoint): string {
  const owner = 'group' in end ? end.group : end.node;
  if (end.port === undefined) return owner;
  return portId({ owner, port: end.port, ordinal: end.ordinal ?? 1 });
}

/** One stable id per link, in document order (contract section 2.1). */
export function bindingLinkIds(doc: Pick<BindingDocument, 'links'>): string[] {
  const taken = new Set(doc.links.flatMap(link => link.id === undefined ? [] : [link.id]));
  return doc.links.map(link => {
    if (link.id !== undefined) return link.id;
    const base = `${endpointId(link.from)}->${endpointId(link.to)}`;
    let id = base;
    for (let k = 2; taken.has(id); k++) id = `${base}@${k}`;
    taken.add(id);
    return id;
  });
}

/** The ids of the engine, in link order. The reader of `linkIds` uses only `id`, `from` and `to`. */
export const engineLinkIds = (doc: BindingDocument): string[] => linkIds(doc as unknown as Parameters<typeof linkIds>[0]);

/** The identity of each link by its engine id (`src/link-id.ts`): the stable id, the two ends and the `meta:`. */
export function authoredLinks(doc: BindingDocument | undefined): Map<string, LinkIdentity> {
  const found = new Map<string, LinkIdentity>();
  if (!doc) return found;
  const engine = engineLinkIds(doc), stable = bindingLinkIds(doc);
  doc.links.forEach((link, i) => found.set(engine[i]!, {
    id: stable[i]!, from: endpointId(link.from), to: endpointId(link.to), meta: link.meta,
  }));
  return found;
}

/** Each declared port by pin id. Both exports find the `meta:` of a port here. */
export function authoredPorts(doc: Pick<BindingDocument, 'nodes' | 'groups'> | undefined): Map<string, PortIdentity> {
  const found = new Map<string, PortIdentity>();
  for (const [ownerKind, owners] of [['node', doc?.nodes], ['group', doc?.groups]] as const) {
    for (const [owner, entry] of Object.entries(owners ?? {})) {
      const seen = new Map<string, number>();
      for (const port of entry.ports ?? []) {
        const ordinal = (seen.get(port.name) ?? 0) + 1;
        seen.set(port.name, ordinal);
        const end = ownerKind === 'group' ? { group: owner } : { node: owner };
        found.set(endpointText({ ...end, port: port.name, ordinal }), { owner, ownerKind, port: port.name, ordinal, meta: port.meta });
      }
    }
  }
  return found;
}

/** The `pg-id` of a port (contract section 2). */
export const portId = ({ owner, port, ordinal }: Pick<PortIdentity, 'owner' | 'port' | 'ordinal'>): string =>
  `${owner}:${port}${ordinal > 1 ? `#${ordinal}` : ''}`;

/** The legend token of the old writer: `%` and `:` and every character XML cannot carry are spelled out. */
function symbolToken(value: string): string {
  let result = '';
  for (const character of value) {
    const code = character.codePointAt(0)!;
    const encode = character === '%' || character === ':'
      || code < 0x20 || code >= 0xd800 && code <= 0xdfff || code === 0xfffe || code === 0xffff;
    result += !encode ? character
      : code <= 0xff ? `%${code.toString(16).toUpperCase().padStart(2, '0')}`
        : `%u${code.toString(16).toUpperCase().padStart(4, '0')}`;
  }
  return result;
}

/** The legend key of a node class: the profile class that paints it, else the class as written. */
function symbolKey(value: string): string {
  const painted = washToken(value);
  return painted !== undefined && nodeClassStyle(painted) !== undefined ? painted : value;
}

/**
 * `pg-symbol` of each node that has a class. A class drawn with two icons needs two legend rows, so the icon qualifies
 * the value then. The set of nodes is the set the file draws: one icon more or less can change the value.
 */
export function nodeSymbols(drawn: Iterable<{ id: string; class?: string | undefined; icon?: string | undefined }>): Map<string, string> {
  const nodes = [...drawn].filter(node => node.class !== undefined && node.class !== '');
  const icons = new Map<string, Set<string>>();
  for (const node of nodes) {
    const key = symbolKey(node.class!);
    icons.set(key, (icons.get(key) ?? new Set<string>()).add(resolveNodeIcon(node) ?? ''));
  }
  return new Map(nodes.map(node => {
    const key = symbolKey(node.class!);
    const icon = icons.get(key)!.size > 1 ? `:${symbolToken(resolveNodeIcon(node) ?? '')}` : '';
    return [node.id, idPart(symbolToken(key) + icon)];
  }));
}

/** The root cell: `pg-schema`, then the root `meta:`. */
export const rootBinding = (doc: BindingDocument | undefined): Binding =>
  binding({ 'pg-schema': BINDING_SCHEMA }, doc?.meta, 'the document');

/** A node cell. `duo` and `symbol` are absent when the node has none. */
export function nodeBinding(doc: BindingDocument | undefined, node: { id: string; class?: string | undefined; duo?: string | undefined; symbol?: string | undefined }): Binding {
  return binding({
    'pg-kind': 'node', 'pg-id': node.id, ...classBinding(node.class), ...(node.duo ? { 'pg-duo': node.duo } : {}),
    ...(node.symbol !== undefined ? { 'pg-symbol': node.symbol } : {}),
  }, own(doc?.nodes, node.id)?.meta, `node ${node.id}`);
}

export const groupBinding = (doc: BindingDocument | undefined, id: string): Binding =>
  binding({ 'pg-kind': 'group', 'pg-id': id }, own(doc?.groups, id)?.meta, `group ${id}`);

export const duoBinding = (doc: BindingDocument | undefined, id: string): Binding =>
  binding({ 'pg-kind': 'duo', 'pg-id': id }, own(doc?.duos, id)?.meta, 'duo ' + id);

/** The icon cell of a node: no `pg-id` and no meta, only its owner. */
export const iconBinding = (node: string): Binding => ({ 'pg-kind': 'node-icon', 'pg-of': node });

/** A separate link label cell: no `pg-id` and no meta, only the `pg-id` of its link. */
export const linkLabelBinding = (link: string): Binding => ({ 'pg-kind': 'link-label', 'pg-of': link });

/** A named port cell, with the face that holds it. */
export function portBinding(identity: PortIdentity, portClass: string | undefined, side: Face): Binding {
  return binding({
    'pg-kind': 'port', 'pg-id': portId(identity), [`pg-${identity.ownerKind}`]: identity.owner, 'pg-port': identity.port,
    ...classBinding(portClass), 'pg-side': FACE[side],
  }, identity.meta, `port ${portId(identity)}`);
}

/** A link cell. `duo` is absent unless both ends are the two members of one drawn duo. */
export function linkBinding(identity: LinkIdentity, linkClass: string | undefined, duo?: string): Binding {
  return binding({
    'pg-kind': 'link', 'pg-id': identity.id, 'pg-from': identity.from, 'pg-to': identity.to, ...classBinding(linkClass),
    ...(duo ? { 'pg-duo': duo } : {}),
  }, identity.meta, `link ${identity.id}`);
}
