/**
 * The opt-in export of the author's `meta:` in the native SVG (docs/svg-binding-contract.md, section 5).
 * The caller selects the keys. A selected key of an object becomes `data-meta-<key>` on the element of that object.
 * With no key selected this module adds nothing, and the SVG is the same as without the option.
 */
import { xmlSafe } from '../render/xml.js';
import { isMetaScalar, META_SCALAR, metaKeyFault, own } from '../validation.js';
import { refuseGroupPortExport } from '../group-port-guard.js';
import { authoredPorts, drawingSource, engineLinkIds, type BindingDocument, type Meta } from './bind.js';
import { isMeshTap } from './mesh.js';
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

export interface SvgDiagnostic { code: 'SVG_DUO_META_DROPPED' | 'SVG_META_KEY_UNUSED'; severity: 'warning'; message: string }

/**
 * The selected keys, each once, in sorted order. The selection is an array of strings: a single string is refused,
 * because its characters would each select a key. A key that the input format does not accept as a `meta:` key cannot
 * be in a topology and cannot make a safe attribute name, so the export refuses it.
 */
export function metaSelection(keys: readonly string[] | undefined): string[] {
  if (keys === undefined) return [];
  if (!Array.isArray(keys)) throw new Error(`The SVG export needs the meta selection as an array of keys, not ${typeof keys === 'string' ? 'one string' : `a value of type ${typeof keys}`}`);
  for (const key of keys as readonly unknown[]) {
    const fault = typeof key === 'string' ? metaKeyFault(key) : { message: 'Expected a string' };
    if (fault) throw new Error(`The SVG export cannot write the meta key ${JSON.stringify(key)}: ${fault.message}`);
  }
  return [...new Set(keys)].sort();
}

/** An export that cannot carry a selection refuses one that is not empty. A bad selection is refused as in the SVG export. */
export function refuseMetaSelection(keys: readonly string[] | undefined, format: 'draw.io' | 'PNG'): void {
  if (metaSelection(keys).length) throw new Error(`The meta option selects keys for the SVG export only. The ${format} export cannot use it`);
}

/**
 * The selected entries of one `meta:` map, as strings. The record has no prototype, so a key such as `__proto__` is an
 * entry like any other. A character that XML cannot carry becomes U+FFFD here, so an attribute and the JSON of a bus
 * give the same text.
 */
function selected(meta: Meta | undefined, keys: readonly string[], owner: string): Record<string, string> {
  const result = Object.create(null) as Record<string, string>;
  for (const key of keys) {
    if (meta === undefined || !Object.hasOwn(meta, key)) continue;
    const value: unknown = meta[key];
    if (!isMetaScalar(value)) throw new Error(`The SVG export cannot write the meta value of ${key} of ${owner}: ${META_SCALAR}`);
    result[key] = xmlSafe(String(value));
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
  refuseGroupPortExport('metadata selection of the SVG export', doc, d);
  const attributes = (meta: Meta | undefined, owner: string): MetaAttributes =>
    Object.fromEntries(Object.entries(selected(meta, wanted, owner)).map(([key, value]) => [META_ATTRIBUTE_PREFIX + key, value]));
  const ports = authoredPorts(doc);
  const links = new Map(engineLinkIds(doc).map((id, i) => [id, doc.links[i]!.meta]));
  const items = new Map(d.items.map(item => [item.id, item])), pins = new Map(d.pins.map(pin => [pin.id, pin]));
  return {
    root: attributes(doc.meta, 'the document'),
    body: body => {
      if (body.mesh) {
        const members = Object.create(null) as Record<string, Record<string, string>>;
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
    link: wire => isMeshTap(wire, pins, items) ? NONE : attributes(links.get(wire.id), `link ${wire.id}`),
  };
}

/**
 * What the caller selected and the SVG does not carry. A duo whose two nodes have different parents has no frame, so
 * no element holds its `meta:`. A selected key that no object of the topology has is probably a spelling error. The
 * messages name duo IDs and selected keys only: never a value, and never a key that the caller did not select.
 */
export function autoSvgDiagnostics(d: Drawing, keys: readonly string[] | undefined, source?: BindingDocument): SvgDiagnostic[] {
  const wanted = metaSelection(keys), doc = source ?? drawingSource(d);
  if (!wanted.length) return [];
  refuseGroupPortExport('metadata selection of the SVG export', doc, d);
  if (!doc) return [];
  const found: SvgDiagnostic[] = [];
  const drawn = new Set(d.items.map(item => item.duoId));
  const has = (meta: Meta | undefined, key: string) => meta !== undefined && Object.hasOwn(meta, key);
  const dropped = Object.entries(doc.duos ?? {})
    .filter(([id, duo]) => !drawn.has(id) && wanted.some(key => has(duo.meta, key)))
    .map(([id]) => id);
  if (dropped.length) {
    found.push({ code: 'SVG_DUO_META_DROPPED', severity: 'warning',
      message: `these pairs have no common frame, so each has no element in the SVG and its selected meta is not written. Duos: ${dropped.join('; ')}` });
  }
  const maps = [doc.meta, ...Object.values(doc.groups).map(group => group.meta), ...Object.values(doc.duos ?? {}).map(duo => duo.meta),
    ...Object.values(doc.nodes).flatMap(node => [node.meta, ...node.ports.map(port => port.meta)]), ...doc.links.map(link => link.meta)];
  const unused = wanted.filter(key => !maps.some(meta => has(meta, key)));
  if (unused.length) {
    found.push({ code: 'SVG_META_KEY_UNUSED', severity: 'warning',
      message: `no object of the topology has these selected meta keys, so the SVG has no attribute for them. A key is case-sensitive. Keys: ${unused.join(', ')}` });
  }
  return found;
}
