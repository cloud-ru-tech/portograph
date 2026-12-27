import { frameEnds, onFrame } from '../attachment.js';
import { authoredPorts, engineLinkIds, type BindingDocument } from '../drawio-binding.js';
import { endpointText } from '../link-id.js';
import type { Endpoint, InputDocument } from '../schema.js';
import { displayText } from '../text/index.js';
import { fail } from '../validation.js';
import { makeNetwork, portNames } from './network.js';
import { cableField, pinField } from './network-match.js';
import type { Drawing, Terminal } from './types.js';

export const GROUP_PORT_DRAWING_MISMATCH = 'GROUP_PORT_DRAWING_MISMATCH';

const isGroupPort = (end: Endpoint) => 'group' in end && end.port !== undefined;
const usesGroupPort = (link: BindingDocument['links'][number]) => isGroupPort(link.from) || isGroupPort(link.to);
function mismatch(path: string, reason: string): never {
  fail(path, `${reason}. Lay out the supplied topology again before exporting`, GROUP_PORT_DRAWING_MISMATCH);
}

/** A normalized InputDocument marks its version and carries a group field even on root nodes. */
const measurable = (doc: BindingDocument): doc is InputDocument =>
  doc.portograf === 1 && Object.values(doc.nodes).every(node => 'group' in node && typeof node.group === 'string');

function matchesCaption(text: string | undefined, names: ReturnType<typeof portNames>[number], partial: boolean,
  earlier: ReadonlySet<string>): boolean {
  if (text === undefined) return false;
  let actual = displayText(text);
  if (!partial) return actual === displayText(names.text);
  // An omitted label may affect qualification. Each bracket suffix, however, requires
  // a collision with the displayed caption of an earlier port of this same owner.
  const suffix = `[${names.reference}]`;
  const stated = new Set([displayText(names.simple), displayText(names.qualified)]);
  while (!stated.has(actual)) {
    if (!actual.endsWith(` ${suffix}`) && !actual.endsWith(`\n${suffix}`)) return false;
    actual = displayText(actual.slice(0, -suffix.length));
    if (!earlier.has(actual)) return false;
  }
  return true;
}

function checkStatedPorts(doc: BindingDocument, drawn: ReadonlyMap<string, Terminal>): void {
  for (const [group, entry] of Object.entries(doc.groups)) {
    const ports = entry.ports ?? [];
    const partial = ports.some(port => port.label === undefined);
    const earlier = new Set<string>();
    for (const [i, names] of portNames(ports).entries()) {
      const { name, class: portClass, label } = ports[i]!;
      const id = endpointText({ group, port: name, ordinal: names.ordinal }), pin = drawn.get(id)!;
      const path = `$.groups.${group}.ports[${i}]`;
      if (portClass !== undefined && portClass !== pin.class) mismatch(`${path}.class`, `Group port ${id} has a different class`);
      if (label !== undefined && !matchesCaption(pin.label?.text, names, partial, earlier))
        mismatch(`${path}.label`, `Group port ${id} has a different label`);
      if (partial && pin.label) earlier.add(displayText(pin.label.text));
    }
  }
}

/** Match group ports and the links that use them (R6, R11). With a normalized topology, use the same
 * measurement as layout and compute direction from both trees. A binding-only source gives identities
 * and any labels and classes it states. Metadata and CSS may change in either form. */
export function checkGroupPortBindings(doc: BindingDocument, drawing: Drawing): void {
  const frames = new Set(drawing.items.filter(onFrame).map(item => item.id));
  const declared = authoredPorts({ nodes: {}, groups: doc.groups });
  const drawn = new Map(drawing.pins.filter(pin => pin.kind === 'named' && frames.has(pin.owner)).map(pin => [pin.id, pin]));
  for (const [id, port] of declared) {
    if (drawn.get(id)?.owner !== port.owner)
      mismatch(`$.groups.${port.owner}.ports`, `Group port ${id} is missing from the drawing`);
  }
  for (const [id, pin] of drawn) {
    if (declared.get(id)?.owner !== pin.owner)
      mismatch(`$.groups.${pin.owner}.ports`, `Drawn group port ${id} is missing from the topology`);
  }
  if (!drawn.size && !doc.links.some(usesGroupPort)) return;

  const pins = new Map(drawing.pins.map(pin => [pin.id, pin]));
  const wires = new Map(drawing.links.map(wire => [wire.id, wire]));
  const affected = new Map<string, number>();
  const ids = engineLinkIds(doc);
  const matches = (pin: Terminal | undefined, end: Endpoint): boolean => {
    const group = 'group' in end;
    const owner = group ? end.group : end.node;
    if (!pin || pin.owner !== owner || frames.has(owner) !== group) return false;
    if (end.port === undefined) return pin.kind === (group ? 'frame' : 'anonymous');
    return pin.kind === 'named' && pin.id === endpointText(end);
  };
  for (const [i, link] of doc.links.entries()) {
    if (!usesGroupPort(link)) continue;
    const id = ids[i]!, wire = wires.get(id);
    affected.set(id, i);
    for (const side of ['from', 'to'] as const) {
      const end = link[side], text = endpointText(end);
      if (isGroupPort(end) && !declared.has(text))
        mismatch(`$.links[${i}].${side}`, `Link ${id} refers to undeclared group port ${text}`);
      if (!wire || !matches(pins.get(wire[side]), end))
        mismatch(`$.links[${i}].${side}`, `Drawing has no matching ${side} end ${text} for link ${id}`);
    }
  }
  for (const wire of drawing.links) {
    if (affected.has(wire.id)) continue;
    const pin = drawn.get(wire.from) ?? drawn.get(wire.to);
    if (pin) mismatch('$.links', `Drawn link ${wire.id} at group port ${pin.id} is missing or changed in the topology`);
  }
  if (!measurable(doc)) {
    checkStatedPorts(doc, drawn);
    for (const [id, i] of affected) {
      const link = doc.links[i]!, wire = wires.get(id)!;
      if (link.class !== undefined && link.class !== wire.class) mismatch(`$.links[${i}].class`, `Link ${id} has a different class`);
      if (link.label !== undefined && displayText(link.label) !== displayText(wire.label?.text ?? ''))
        mismatch(`$.links[${i}].label`, `Link ${id} has a different label`);
    }
    return;
  }

  const network = makeNetwork(doc, { expandMeshes: true });
  const measurePins = new Map(network.pins.map(pin => [pin.id, pin]));
  const measureLinks = new Map(network.links.map(link => [link.id, link]));
  const authoredEnds = frameEnds(network.items), drawnEnds = frameEnds(drawing.items);
  for (const [id, i] of affected) {
    const path = `$.links[${i}]`, wire = wires.get(id)!, link = measureLinks.get(id)!;
    const from = pins.get(wire.from)!, to = pins.get(wire.to)!;
    const expectedFrom = measurePins.get(link.from)!, expectedTo = measurePins.get(link.to)!;
    for (const [side, pin, other, expected, expectedOther] of [
      ['from', from, to, expectedFrom, expectedTo], ['to', to, from, expectedTo, expectedFrom],
    ] as const) {
      if (authoredEnds.inward(expected, expectedOther) !== drawnEnds.inward(pin, other))
        mismatch(`${path}.${side}`, `Link ${id} has a different direction at frame ${pin.owner}`);
    }
    const field = cableField(link, wire);
    if (field) mismatch(`${path}.${field}`, `Link ${id} has a different ${field}`);
  }
  for (const [id, terminal] of drawn) {
    const field = pinField(measurePins.get(id)!, terminal);
    if (field) mismatch(`$.groups.${terminal.owner}.ports`, `Group port ${id} has a different ${field}`);
  }
}
