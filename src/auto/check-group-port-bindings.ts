import { onFrame } from '../attachment.js';
import { authoredPorts, engineLinkIds, type BindingDocument } from '../drawio-binding.js';
import { endpointText } from '../link-id.js';
import type { Endpoint } from '../schema.js';
import { fail } from '../validation.js';
import type { Drawing, Terminal } from './types.js';

export const GROUP_PORT_DRAWING_MISMATCH = 'GROUP_PORT_DRAWING_MISMATCH';

const isGroupPort = (end: Endpoint) => 'group' in end && end.port !== undefined;
const usesGroupPort = (link: BindingDocument['links'][number]) => isGroupPort(link.from) || isGroupPort(link.to);
const mismatch = (path: string, reason: string): never =>
  fail(path, `${reason}. Lay out the supplied topology again before exporting`, GROUP_PORT_DRAWING_MISMATCH);

/** Match the group ports and the complete links that use them in either version (R6, R11).
 * Export callers can bind a drawing to updated metadata and CSS. Keep the existing rules for node-only bindings. */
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
  const expected = new Set<string>();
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
    expected.add(id);
    for (const side of ['from', 'to'] as const) {
      const end = link[side], text = endpointText(end);
      if (isGroupPort(end) && !declared.has(text))
        mismatch(`$.links[${i}].${side}`, `Link ${id} refers to undeclared group port ${text}`);
      if (!wire || !matches(pins.get(wire[side]), end))
        mismatch(`$.links[${i}].${side}`, `Drawing has no matching ${side} end ${text} for link ${id}`);
    }
  }
  for (const wire of drawing.links) {
    if (expected.has(wire.id)) continue;
    const pin = drawn.get(wire.from) ?? drawn.get(wire.to);
    if (pin) mismatch('$.links', `Drawn link ${wire.id} at group port ${pin.id} is missing or changed in the topology`);
  }
}
