import { authoredPorts } from '../drawio-binding.js';
import { endpointPort, portPoint } from '../layout-file/ends.js';
import { linkIds } from '../link-id.js';
import { onSide } from '../route/index.js';
import type { Routes } from '../route/types.js';
import type { InputDocument } from '../schema.js';
import { fail } from '../validation.js';
import { samePoint } from './segments.js';
import type { Geometry, PortGeometry } from './types.js';

/** The export API has no resolved layout. Check both records independently:
 * a missing idle port must not be reconstructed from the other list. */
export function checkFramePorts(input: InputDocument, geometry: Geometry, routes?: Routes, preview = false) {
  const stale = (id: string) => fail(`$.ports.${id}`, 'Group ports do not match this topology. Route the layout again.', 'layout-topology');
  const expected = new Map<string, string>();
  for (const p of authoredPorts({ nodes: {}, groups: input.groups }).values()) {
    expected.set(portPoint(p.owner, p.port, p.ordinal), p.owner);
  }
  const places = new Map<string, PortGeometry>();
  const frames = new Map(geometry.groups.map(g => [g.id, g]));
  for (const g of geometry.groups) for (const id of Object.keys(g.portPills ?? {})) {
    if (expected.get(id) !== g.id) stale(g.id);
  }
  for (const list of routes ? [geometry.ports, routes.ports] : [geometry.ports]) {
    const missing = new Map(expected);
    for (const p of list ?? []) {
      if (p.group === undefined) continue;
      const frame = frames.get(p.group);
      if (p.node !== undefined || missing.get(p.id) !== p.group || !frame?.portPills?.[p.id]
        || !onSide(frame.box, p.side, p.at)) stale(p.group);
      missing.delete(p.id);
      const other = places.get(p.id);
      if (other && (other.side !== p.side || !samePoint(other.at, p.at))) stale(p.group);
      places.set(p.id, p);
    }
    for (const id of missing.values()) stale(id);
  }
  if (!expected.size && !preview) return;
  const ids = linkIds(input), wires = new Map(routes?.links.map(r => [r.id, r]));
  for (const [i, link] of input.links.entries()) for (const which of ['from', 'to'] as const) {
    const end = link[which];
    if (!('group' in end) || end.port === undefined) continue;
    const port = places.get(endpointPort(end)!), route = wires.get(ids[i]!);
    if (preview && port && !route) continue;
    const point = route?.points.at(which === 'from' ? 0 : -1);
    if (!port || !route || !point || !samePoint(port.at, point)
        || port.side !== (which === 'from' ? route.fromSide : route.toSide)) stale(end.group);
  }
}
