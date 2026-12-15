/**
 * The opt-in export of the author's `meta:` in the native SVG (docs/svg-binding-contract.md, section 5).
 * The caller selects the keys. A selected key of an object becomes `data-meta-<key>` on the element of that object.
 * With no key selected this module adds nothing, and the SVG is the same as without the option.
 */
import { metaKeyFault } from '../validation.js';
import { authoredPorts, drawingSource, engineLinkIds, type BindingDocument, type Meta } from './bind.js';
import type { Body, Drawing, Terminal, Wire } from './types.js';

/** The prefix of a metadata attribute. No identity attribute of the contract starts with it, so a key cannot replace one. */
export const META_ATTRIBUTE_PREFIX = 'data-meta-';
/** The attribute of a bus that holds the selected metadata of its member links, as JSON. */
export const MEMBER_META_ATTRIBUTE = 'data-member-meta';

export type MetaAttributes = Readonly<Record<string, string>>;

export interface SvgMeta {
  /** The root `meta:`, for the `<svg>` element. */
  root: MetaAttributes;
  /** A node, a group or a duo frame. A mesh bus gets the metadata of its member links. */
  body(body: Body): MetaAttributes;
  /** A named port. An unnamed port and a group endpoint have no `meta:`. */
  port(pin: Terminal): MetaAttributes;
  /** A link. A bus tap is not one link and gets nothing. */
  link(wire: Wire): MetaAttributes;
}

export interface SvgDiagnostic { code: 'SVG_DUO_META_DROPPED'; severity: 'warning'; message: string }

/**
 * The selected keys, each once, in sorted order. A key that the input format does not accept as a `meta:` key cannot
 * be in a topology and cannot make a safe attribute name, so the export refuses it.
 */
export function metaSelection(keys: readonly string[] | undefined): string[] {
  for (const key of keys ?? []) {
    const fault = typeof key === 'string' ? metaKeyFault(key) : { message: 'Expected a string' };
    if (fault) throw new Error(`The SVG export cannot write the meta key ${JSON.stringify(key)}: ${fault.message}`);
  }
  return [...new Set(keys)].sort();
}

const own = <T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined =>
  record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;

/** The selected entries of one `meta:` map, as strings. */
function selected(meta: Meta | undefined, keys: readonly string[], owner: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const key of keys) {
    if (meta === undefined || !Object.hasOwn(meta, key)) continue;
    const value: unknown = meta[key];
    if (typeof value !== 'string' && typeof value !== 'boolean' && !(typeof value === 'number' && Number.isFinite(value)))
      throw new Error(`The SVG export cannot write the meta value of ${key} of ${owner}: Expected a string, a finite number or a boolean`);
    result[key] = String(value);
  }
  return result;
}

const NONE: MetaAttributes = {};

/**
 * The metadata attributes of a drawing, or `undefined` when no key is selected. The topology is `source`, else the
 * record of `bindDrawing`. With keys and no topology the export refuses: it cannot know the metadata.
 */
export function svgMeta(d: Drawing, keys: readonly string[] | undefined, source?: BindingDocument): SvgMeta | undefined {
  const wanted = metaSelection(keys);
  if (!wanted.length) return undefined;
  const doc = source ?? drawingSource(d);
  if (!doc) throw new Error('The SVG export needs the topology of the drawing to write meta. Use render(model, options), or give the document to renderAutoSvg');
  const attributes = (meta: Meta | undefined, owner: string): MetaAttributes =>
    Object.fromEntries(Object.entries(selected(meta, wanted, owner)).map(([key, value]) => [META_ATTRIBUTE_PREFIX + key, value]));
  const ports = authoredPorts(doc);
  const links = new Map(engineLinkIds(doc).map((id, i) => [id, doc.links[i]!.meta]));
  const taps = new Set(d.items.filter(item => item.mesh).map(item => item.id));
  const owner = new Map(d.pins.map(pin => [pin.id, pin.owner]));
  return {
    root: attributes(doc.meta, 'the document'),
    body: body => {
      if (body.mesh) {
        const members: Record<string, Record<string, string>> = {};
        for (const [id] of body.mesh) {
          const entries = selected(links.get(id), wanted, `link ${id}`);
          if (Object.keys(entries).length) members[id] = entries;
        }
        return Object.keys(members).length ? { [MEMBER_META_ATTRIBUTE]: JSON.stringify(members) } : NONE;
      }
      if (body.duoId !== undefined) return attributes(own(doc.duos, body.duoId)?.meta, `duo ${body.duoId}`);
      return body.kind === 'group' ? attributes(own(doc.groups, body.id)?.meta, `group ${body.id}`)
        : attributes(own(doc.nodes, body.id)?.meta, `node ${body.id}`);
    },
    port: pin => {
      const port = pin.kind === 'named' ? ports.get(pin.id) : undefined;
      return port?.node === pin.owner ? attributes(port.meta, `port ${pin.id}`) : NONE;
    },
    link: wire => [wire.from, wire.to].some(id => taps.has(owner.get(id)!)) ? NONE : attributes(links.get(wire.id), `link ${wire.id}`),
  };
}

/**
 * What the caller selected and the SVG cannot carry. A duo whose two nodes have different parents has no frame, so
 * no element holds its `meta:`.
 */
export function autoSvgDiagnostics(d: Drawing, keys: readonly string[] | undefined, source?: BindingDocument): SvgDiagnostic[] {
  const wanted = metaSelection(keys), doc = source ?? drawingSource(d);
  if (!wanted.length || !doc) return [];
  const drawn = new Set(d.items.map(item => item.duoId));
  const dropped = Object.entries(doc.duos ?? {})
    .filter(([id, duo]) => !drawn.has(id) && wanted.some(key => duo.meta !== undefined && Object.hasOwn(duo.meta, key)))
    .map(([id]) => id);
  return dropped.length ? [{ code: 'SVG_DUO_META_DROPPED', severity: 'warning',
    message: `these pairs have no common frame, so each has no element in the SVG and its selected meta is not written. Duos: ${dropped.join('; ')}` }] : [];
}
