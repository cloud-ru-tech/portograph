/**
 * The draw.io binding contract, schema 1 (docs/drawio-binding-contract.md), for a drawing of the automatic engine.
 * One module decides every `pg-*` attribute, every bound cell id and the place of the author's `meta:` keys, so the
 * writer in `render.ts` cannot drift from the contract. A drawing alone gives a complete binding. The topology
 * adds what a drawing does not hold: `meta:`, the exact port ordinals, the authored link ids and the node names.
 */
import { metaKeyFault, metaValueFault, put } from '../validation.js';
import { escapeText } from '../render/xml.js';
import { endpointText, linkIds } from '../link-id.js';
import { resolveNodeIcon } from '../node-style.js';
import { authorClass } from '../render/classes.js';
import { nodeClassStyle, washToken } from '../render/network-theme.js';
import type { Endpoint } from '../schema.js';
import type { Cable, Drawing, Item, Pin, Terminal } from './types.js';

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
  meta?: Meta;
  css?: string;
  groups: Readonly<Record<string, { meta?: Meta }>>;
  nodes: Readonly<Record<string, { label?: string; meta?: Meta; ports: readonly { name: string; meta?: Meta }[] }>>;
  links: readonly { id?: string; from: Endpoint; to: Endpoint; meta?: Meta }[];
  duos?: Readonly<Record<string, { nodes: readonly [string, string]; label?: string; meta?: Meta }>>;
}

export interface BindingDiagnostic { code: 'DRAWIO_BUS_MEMBER_DROPPED' | 'DRAWIO_DUO_DROPPED'; severity: 'warning'; message: string }

/** A bound cell: its id and its attributes. */
export interface BoundCell { cell: string; attributes: Binding }

export interface Bindings {
  /** The attributes of the root cell `id="0"`: `pg-schema`, then the root `meta:`. */
  root: Binding;
  node(item: Item): BoundCell;
  group(item: Item): BoundCell;
  /** The icon cell of a node. */
  icon(item: Item): BoundCell;
  /** The cell of a named port, with the face that holds it. */
  port(pin: Terminal): BoundCell;
  /** The cell of a link, or `undefined` for the tap of a mesh bus, which is not one link (contract section 5). */
  link(wire: Cable): BoundCell | undefined;
  /** The stable link id (contract section 2.1) of the engine's link id, for text that names a link. */
  linkId(id: string): string;
  /** How many leading lines of a node caption are its name, or `undefined` when no topology says. */
  nameLines(item: Item): number | undefined;
}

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

/** The name of one link end that does not depend on link order (contract section 2.1, rule 2). */
function endpointId(end: Endpoint): string {
  if ('group' in end) return end.group;
  if (end.port === undefined) return end.node;
  return `${end.node}:${end.port}${(end.ordinal ?? 1) > 1 ? `#${end.ordinal}` : ''}`;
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

/** `pg-symbol` of each node that has a class. A class drawn with two icons needs two legend rows, so the icon qualifies the value then. */
function symbols(d: Drawing): Map<string, string> {
  const nodes = d.items.filter(item => item.kind === 'node' && item.class !== undefined && item.class !== '');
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

export interface PortIdentity { node: string; port: string; ordinal: number; meta?: Meta | undefined }
interface LinkIdentity { id: string; from: string; to: string; meta?: Meta | undefined }

const attached = new WeakMap<Drawing, BindingDocument>();

/**
 * Remember the topology of a drawing, so that `renderAutoDrawio(drawing)` writes the author's `meta:` and ids without
 * a third argument. The drawing object is not changed: its JSON and its digest stay the same. A copy of the drawing
 * (JSON, a worker message) does not carry the record.
 */
export function bindDrawing<T extends Drawing>(drawing: T, doc: BindingDocument): T {
  attached.set(drawing, doc);
  return drawing;
}

const own = <T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined =>
  record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;

/** The ids of the engine, in link order. The reader of `linkIds` uses only `id`, `from` and `to`. */
export const engineLinkIds = (doc: BindingDocument): string[] => linkIds(doc as unknown as Parameters<typeof linkIds>[0]);

export function drawingSource(d: Drawing) { return attached.get(d); }

/** Each declared port by the id of its pin (`<node>.<port>`, `#<n>` for a repeated name). Both exports find the `meta:` of a port here. */
export function authoredPorts(doc: BindingDocument | undefined): Map<string, PortIdentity> {
  const found = new Map<string, PortIdentity>();
  for (const [node, entry] of Object.entries(doc?.nodes ?? {})) {
    const seen = new Map<string, number>();
    for (const port of entry.ports) {
      const ordinal = (seen.get(port.name) ?? 0) + 1;
      seen.set(port.name, ordinal);
      found.set(endpointText({ node, port: port.name, ordinal }), { node, port: port.name, ordinal, meta: port.meta });
    }
  }
  return found;
}

export function drawingBindings(d: Drawing, source?: BindingDocument): Bindings {
  const doc = source ?? attached.get(d);
  const duoOf=(item?:Item)=>item?.parent ? items.get(item.parent)?.duoId : undefined;
  const duoFor=(w:Cable):Binding=>{
    const a=duoOf(items.get(pins.get(w.from)!.owner)), b=duoOf(items.get(pins.get(w.to)!.owner));
    return a && a===b && pins.get(w.from)!.owner!==pins.get(w.to)!.owner ? {'pg-duo':a} : {};
  };
  const items = new Map(d.items.map(item => [item.id, item]));
  const pins = new Map(d.pins.map(pin => [pin.id, pin]));

  const declared = authoredPorts(doc);
  /** A drawing without a topology: the engine names a port `<node>.<port>` or `<node>.<port>#<n>`. */
  const portOf = (pin: Pin): PortIdentity => {
    const authored = declared.get(pin.id);
    if (authored?.node === pin.owner) return authored;
    const text = pin.id.startsWith(`${pin.owner}.`) ? pin.id.slice(pin.owner.length + 1) : pin.id;
    const counted = /^(.+)#([1-9]\d*)$/.exec(text);
    return counted && Number(counted[2]) > 1 ? { node: pin.owner, port: counted[1]!, ordinal: Number(counted[2]) }
      : { node: pin.owner, port: text, ordinal: 1 };
  };
  const portId = ({ node, port, ordinal }: PortIdentity): string => `${node}:${port}${ordinal > 1 ? `#${ordinal}` : ''}`;
  const endOf = (pin: Pin): string => pin.kind === 'named' ? portId(portOf(pin)) : pin.owner;

  const authoredLinks = new Map<string, LinkIdentity>();
  if (doc) {
    const engine = engineLinkIds(doc), stable = bindingLinkIds(doc);
    doc.links.forEach((link, i) => authoredLinks.set(engine[i]!, {
      id: stable[i]!, from: endpointId(link.from), to: endpointId(link.to), meta: link.meta,
    }));
  }
  /**
   * A drawing without a topology: a link id the engine derived from the ends (`<from>~<to>`, `@<n>` for a parallel
   * link) becomes the contract form; any other id is the author's.
   */
  const linkOf = (wire: Cable): LinkIdentity => {
    const authored = authoredLinks.get(wire.id);
    if (authored) return authored;
    const from = pins.get(wire.from), to = pins.get(wire.to);
    if (!from || !to) return { id: wire.id, from: wire.from, to: wire.to };
    const engineEnd = (pin: Pin) => pin.kind === 'named' ? pin.id : pin.owner;
    const base = `${engineEnd(from)}~${engineEnd(to)}`, ends = { from: endOf(from), to: endOf(to) };
    const parallel = wire.id.startsWith(`${base}@`) && /^[1-9]\d*$/.test(wire.id.slice(base.length + 1)) ? wire.id.slice(base.length) : undefined;
    if (wire.id !== base && parallel === undefined) return { id: wire.id, ...ends };
    return { id: `${ends.from}->${ends.to}${parallel ?? ''}`, ...ends };
  };
  const isTap = (wire: Cable): boolean =>
    [wire.from, wire.to].some(id => items.get(pins.get(id)?.owner ?? '')?.kind === 'mesh');

  const symbolOf = symbols(d);
  return {
    root: binding({ 'pg-schema': BINDING_SCHEMA }, doc?.meta, 'the document'),
    node: item => ({
      cell: cellId('node', item.id),
      attributes: binding({
        'pg-kind': 'node', 'pg-id': item.id, ...classBinding(item.class), ...(duoOf(item) ? {'pg-duo':duoOf(item)!} : {}),
        ...(symbolOf.has(item.id) ? { 'pg-symbol': symbolOf.get(item.id)! } : {}),
      }, own(doc?.nodes, item.id)?.meta, `node ${item.id}`),
    }),
    group: item => item.duoId ? {
      cell: cellId('duo',item.duoId),
      attributes:binding({'pg-kind':'duo','pg-id':item.duoId},own(doc?.duos,item.duoId)?.meta,'duo '+item.duoId),
    } : ({
      cell: cellId('group', item.id),
      attributes: binding({ 'pg-kind': 'group', 'pg-id': item.id }, own(doc?.groups, item.id)?.meta, `group ${item.id}`),
    }),
    icon: item => ({ cell: cellId('icon', item.id), attributes: { 'pg-kind': 'node-icon', 'pg-of': item.id } }),
    port: pin => {
      const identity = portOf(pin);
      return {
        cell: cellId('port', identity.node, identity.port, String(identity.ordinal)),
        attributes: binding({
          'pg-kind': 'port', 'pg-id': portId(identity), 'pg-node': identity.node, 'pg-port': identity.port,
          ...classBinding(pin.class), 'pg-side': FACE[pin.side],
        }, identity.meta, `port ${portId(identity)}`),
      };
    },
    link: wire => {
      if (isTap(wire)) return undefined;
      const identity = linkOf(wire);
      return {
        cell: cellId('link', identity.id),
        attributes: binding({
          'pg-kind': 'link', 'pg-id': identity.id, 'pg-from': identity.from, 'pg-to': identity.to, ...classBinding(wire.class), ...duoFor(wire),
        }, identity.meta, `link ${identity.id}`),
      };
    },
    linkId: id => authoredLinks.get(id)?.id ?? id,
    nameLines: item => {
      const node = own(doc?.nodes, item.id);
      if (node === undefined) return undefined;
      const name = node.label !== undefined && /\S/.test(node.label) ? node.label : item.id;
      return name.split(/\r\n|\r|\n/).length;
    },
  };
}

/**
 * What the topology holds and the draw.io file cannot carry. A mesh bus member has no link cell, so its `meta:`
 * reaches no cell. An automatic drawing has no duo frame, so a duo has no cell for its label and its `meta:`.
 */
export function autoDrawioDiagnostics(d: Drawing, source?: BindingDocument): BindingDiagnostic[] {
  const doc = source ?? attached.get(d);
  if (!doc) return [];
  const found: BindingDiagnostic[] = [];
  const engine = engineLinkIds(doc), stable = bindingLinkIds(doc);
  const members = new Set(d.items.flatMap(item => item.mesh?.map(member => member[0]) ?? []));
  const dropped = doc.links.flatMap((link, i) => members.has(engine[i]!) && Object.keys(link.meta ?? {}).length ? [stable[i]!] : []);
  if (dropped.length) {
    found.push({ code: 'DRAWIO_BUS_MEMBER_DROPPED', severity: 'warning',
      message: `a mesh bus member has no link cell, so its meta is not in the draw.io file; put binding meta on the member ports. Links: ${dropped.join('; ')}` });
  }
  const drawn = new Set(d.items.map(b=>b.duoId));
  const duos = Object.keys(doc.duos ?? {}).filter(id=>!drawn.has(id));
  if (duos.length) {
    found.push({ code: 'DRAWIO_DUO_DROPPED', severity: 'warning',
      message: `these pairs have no common frame, so each has no cell in the draw.io file and its label and meta are not written. Duos: ${duos.join('; ')}` });
  }
  return found;
}
