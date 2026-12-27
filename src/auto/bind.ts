/**
 * The draw.io binding contract, schema 1 (docs/drawio-binding-contract.md), for a drawing of the automatic engine.
 * The identity of each cell (its `pg-*` keys, its meta and the stable link ids) comes from `src/drawio-binding.ts`,
 * which the writer of a hand layout also calls. This module maps the parts of a drawing to it. A drawing alone gives
 * a complete binding. The topology adds what a drawing does not hold: `meta:`, the exact port ordinals, the authored
 * link ids and the node names.
 */
import { legendClasses } from '../class-style.js';
import { onFrame } from '../attachment.js';
import { own } from '../validation.js';
import {
  authoredLinks, authoredPorts, bindingLinkIds, cellId, duoBinding, engineLinkIds, groupBinding, iconBinding,
  linkBinding, nodeBinding, nodeSymbols, portBinding, portId, rootBinding,
  type Binding, type BindingDocument, type LinkIdentity, type PortIdentity,
} from '../drawio-binding.js';
import { structureFault } from './drawing-structure.js';
import { isMeshTap } from './mesh.js';
import { checkGroupPortBindings } from './check-group-port-bindings.js';
import type { Cable, Drawing, Item, Pin, Terminal } from './types.js';

export {
  BINDING_SCHEMA, authoredPorts, bindingLinkIds, cellId, engineLinkIds, idPart, withTooltip,
  type Binding, type BindingDocument, type Meta, type PortIdentity,
} from '../drawio-binding.js';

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

export function drawingSource(d: Drawing) { return attached.get(d); }

/** The start of each export: refuse a drawing whose structure is damaged. An explicit source takes precedence over the
 * topology attached to the drawing. */
export function exportSource(d: Drawing, source?: BindingDocument): BindingDocument | undefined {
  const damaged = structureFault(d);
  if (damaged) throw new Error('Cannot render drawing: ' + damaged);
  const doc = source ?? drawingSource(d);
  if (doc) checkGroupPortBindings(doc, d);
  return doc;
}

export function drawingBindings(d: Drawing, source?: BindingDocument): Bindings {
  const doc = source ?? attached.get(d);
  const duoOf=(item?:Item)=>item?.parent ? items.get(item.parent)?.duoId : undefined;
  /** The duo of a link between the two members of one drawn duo. */
  const duoFor=(w:Cable):string|undefined=>{
    const a=duoOf(items.get(pins.get(w.from)!.owner)), b=duoOf(items.get(pins.get(w.to)!.owner));
    return a && a===b && pins.get(w.from)!.owner!==pins.get(w.to)!.owner ? a : undefined;
  };
  const items = new Map(d.items.map(item => [item.id, item]));
  const pins = new Map(d.pins.map(pin => [pin.id, pin]));

  const declared = authoredPorts(doc);
  /** A drawing without a topology: the engine names a port `<owner>.<port>` or `<owner>.<port>#<n>`. */
  const portOf = (pin: Pin): PortIdentity => {
    const ownerKind = onFrame(items.get(pin.owner)) ? 'group' : 'node';
    const authored = declared.get(pin.id);
    if (authored?.owner === pin.owner && authored.ownerKind === ownerKind) return authored;
    const text = pin.id.startsWith(`${pin.owner}.`) ? pin.id.slice(pin.owner.length + 1) : pin.id;
    const counted = /^(.+)#([1-9]\d*)$/.exec(text);
    return counted && Number(counted[2]) > 1 ? { owner: pin.owner, ownerKind, port: counted[1]!, ordinal: Number(counted[2]) }
      : { owner: pin.owner, ownerKind, port: text, ordinal: 1 };
  };
  const endOf = (pin: Pin): string => pin.kind === 'named' ? portId(portOf(pin)) : pin.owner;

  const linksById = authoredLinks(doc);
  /**
   * A drawing without a topology: a link id the engine derived from the ends (`<from>~<to>`, `@<n>` for a parallel
   * link) becomes the contract form; any other id is the author's.
   */
  const linkOf = (wire: Cable): LinkIdentity => {
    const authored = linksById.get(wire.id);
    if (authored) return authored;
    const from = pins.get(wire.from), to = pins.get(wire.to);
    if (!from || !to) return { id: wire.id, from: wire.from, to: wire.to };
    const engineEnd = (pin: Pin) => pin.kind === 'named' ? pin.id : pin.owner;
    const base = `${engineEnd(from)}~${engineEnd(to)}`, ends = { from: endOf(from), to: endOf(to) };
    const parallel = wire.id.startsWith(`${base}@`) && /^[1-9]\d*$/.test(wire.id.slice(base.length + 1)) ? wire.id.slice(base.length) : undefined;
    if (wire.id !== base && parallel === undefined) return { id: wire.id, ...ends };
    return { id: `${ends.from}->${ends.to}${parallel ?? ''}`, ...ends };
  };
  const isTap = (wire: Cable): boolean => isMeshTap(wire, pins, items);

  const shown = legendClasses(doc ?? {});
  const symbolOf = nodeSymbols(d.items.filter(item => item.kind === 'node').map(item => ({ id: item.id, class: shown(item.class), icon: item.icon })));
  return {
    root: rootBinding(doc),
    node: item => ({
      cell: cellId('node', item.id),
      attributes: nodeBinding(doc, { id: item.id, class: item.class, duo: duoOf(item), symbol: symbolOf.get(item.id) }),
    }),
    group: item => item.duoId
      ? { cell: cellId('duo', item.duoId), attributes: duoBinding(doc, item.duoId) }
      : { cell: cellId('group', item.id), attributes: groupBinding(doc, item.id) },
    icon: item => ({ cell: cellId('icon', item.id), attributes: iconBinding(item.id) }),
    port: pin => {
      const identity = portOf(pin);
      return { cell: cellId('port', identity.owner, identity.port, String(identity.ordinal)), attributes: portBinding(identity, pin.class, pin.side) };
    },
    link: wire => {
      if (isTap(wire)) return undefined;
      const identity = linkOf(wire);
      return { cell: cellId('link', identity.id), attributes: linkBinding(identity, wire.class, duoFor(wire)) };
    },
    linkId: id => linksById.get(id)?.id ?? id,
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
  const doc = exportSource(d, source);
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
