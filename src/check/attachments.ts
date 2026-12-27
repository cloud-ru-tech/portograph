import type { Box, PortGeometry } from '../geometry/types.js';
import type { DrawnPort } from '../geometry/place-labels.js';
import { portSlotOwner } from '../layout-file/types.js';
import type { ResolvedLayout, Side } from '../layout-file/types.js';
import { onSide } from '../route/index.js';
import type { RouteResult, RoutePoint } from '../route/types.js';
import { cell, locationAt } from './diagnostics.js';
import type { Defect } from './diagnostics.js';

const near = (a: RoutePoint, b: RoutePoint) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= 0.5;
const fmt = (p: RoutePoint) => `(${p.map(v => Number(v.toFixed(2))).join(', ')})`;
/** The point is on the straight piece [a, b] (within 0.5 px). */
const onPiece = ([a, b]: [RoutePoint, RoutePoint], p: RoutePoint) => {
  const dx = b[0] - a[0], dy = b[1] - a[1], len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
  return near([a[0] + t * dx, a[1] + t * dy], p);
};
/** The unit direction away from a node side. */
const OUT: Record<Side, RoutePoint> = { N: [0, -1], S: [0, 1], W: [-1, 0], E: [1, 0] };
const overlaps = (a: Box, b: Box) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 1e-6 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 1e-6;

/**
 * The attachments that the file asks for against the records that the picture draws: each declared port of a port
 * list one time, on its side, at one place in the geometry and in the routes; each link end on a declared port at its
 * pill; each tap node of a bus one time, on its side, at its pill when it taps a declared port, and as one straight line
 * out from that side to a point on the trunk; no pill on a foreign node.
 */
export function checkAttachments(layout: ResolvedLayout, result: RouteResult, drawn: DrawnPort[]): Defect[] {
  const defects: Defect[] = [];
  const { geometry } = result;
  const nodes = new Map(geometry.nodes.map(n => [n.id, n]));
  const groups = new Map(geometry.groups.map(g => [g.id, g]));
  const slots = (layout.ports ?? []).filter(s => s.port);
  const expected = new Map(slots.map(s => [s.point, s]));
  const hint = (node: string) => `Edit ports.${node}.`;
  const sources: [string, PortGeometry[] | undefined][] = [['geometry', geometry.ports], ['routes', result.routes.ports]];
  const placeOf = new Map<string, RoutePoint>();
  for (const [name, list] of sources) {
    if (!slots.length && !list?.length) continue;
    if (!list) { defects.push({ code: 'port-place', ids: [...expected.keys()].slice(0, 6), location: '$.ports', message: `The ${name} have no port places.`, hint: 'Route the sheet again.' }); continue; }
    const seen = new Map<string, number>();
    for (const p of list) seen.set(p.id, (seen.get(p.id) ?? 0) + 1);
    for (const [id, slot] of expected) {
      const { id: owner, kind } = portSlotOwner(slot);
      const n = seen.get(id) ?? 0, node = (kind === 'node' ? nodes : groups).get(owner);
      const location = node ? cell(node.cell) : `$.ports.${owner}`;
      if (n !== 1) { defects.push({ code: 'port-place', ids: [id, owner], location, message: n ? `Port is drawn ${n} times in the ${name}.` : `Port is not drawn in the ${name}.`, hint: hint(owner) }); continue; }
      const p = list.find(x => x.id === id)!;
      if (p[kind] !== owner || p.side !== slot.side || !node || !onSide(node.box, slot.side, p.at)) {
        defects.push({ code: 'port-place', ids: [id, owner], location, message: `Port is at ${fmt(p.at)} in the ${name}, not on side ${slot.side} of ${kind} ${owner}.`, hint: hint(owner) });
        continue;
      }
      const other = placeOf.get(id);
      if (other && !near(other, p.at)) defects.push({ code: 'port-place', ids: [id, owner], location, message: `Port is at ${fmt(other)} in the geometry but at ${fmt(p.at)} in the routes.`, hint: hint(owner) });
      if (!other) placeOf.set(id, p.at);
    }
    for (const id of seen.keys()) if (!expected.has(id)) defects.push({ code: 'port-place', ids: [id], location: '$.ports', message: `A port ${id} is drawn in the ${name}, but no port list holds it.`, hint: 'Route the sheet again.' });
  }

  // Frame ports are checked against bodies with frame lines in pictureLabelCollisions.
  for (const p of drawn) if (nodes.has(p.owner)) for (const n of geometry.nodes) if (n.id !== p.owner && overlaps(p.box, n.box)) {
    defects.push({ code: 'label-collision', ids: [p.id, n.id], location: cell(n.cell), message: `Port ${p.id} overlaps node ${n.id}.`, hint: `Edit ports.${p.owner} (order or side) or nodes.${n.id}.` });
  }

  // Link ends on declared ports meet their pill.
  const pill = new Map(drawn.map(p => [p.id, p]));
  const routes = new Map(result.routes.links.map(r => [r.id, r]));
  for (const l of layout.links) {
    const r = routes.get(l.id);
    if (!r || !l.route) continue;
    for (const [end, at] of [[l.route.from, r.points[0]], [l.route.to, r.points.at(-1)]] as const) {
      if (!end.placed || !at) continue;
      const p = pill.get(end.point), place = placeOf.get(end.point);
      if (!p || !near(p.point, at) || (place && !near(place, at))) {
        defects.push({ code: 'route-attachment', ids: [l.id, end.owner.id, end.point], location: locationAt(geometry, at),
          message: `The end at ${fmt(at)} is not at the pill of port ${end.point}${p ? ` ${fmt(p.point)}` : ''}.`, hint: `Edit links.${l.id} or ports.${end.owner.id}.` });
      }
    }
  }

  // Each tap node of a bus has one tap, on its side, at its pill when it taps a declared port.
  const routed = new Map((result.routes.buses ?? []).map(b => [b.id, b]));
  for (const bus of layout.buses ?? []) {
    const r = routed.get(bus.id);
    if (!r) continue;
    for (const tap of bus.taps) {
      const node = nodes.get(tap.owner.id), list = r.taps.filter(t => t.node === tap.owner.id);
      const location = node ? cell(node.cell) : `$.buses.${bus.id}`, hintBus = `Edit buses.${bus.id} (trunk channels or tap sides).`;
      if (list.length !== 1) { defects.push({ code: 'route-attachment', ids: [bus.id, tap.owner.id], location, message: list.length ? `Bus has ${list.length} taps at node ${tap.owner.id}.` : `Bus has no tap at node ${tap.owner.id}.`, hint: hintBus }); continue; }
      const t = list[0]!;
      const p = tap.placed ? pill.get(tap.point) : undefined;
      if (t.side !== tap.side || !node || !onSide(node.box, tap.side, t.from) || (tap.placed && (!p || !near(p.point, t.from)))) {
        defects.push({ code: 'route-attachment', ids: [bus.id, tap.owner.id], location, message: `The tap at ${fmt(t.from)} is not on side ${tap.side} of node ${tap.owner.id}${tap.placed ? ` at the pill of port ${tap.point}` : ''}.`, hint: hintBus });
        continue;
      }
      // The other end: on a trunk piece, straight out from the side (a tap is one straight line).
      const [ox, oy] = OUT[t.side], dx = t.to[0] - t.from[0], dy = t.to[1] - t.from[1];
      const straightOut = Math.abs(dx * oy - dy * ox) <= 0.5 && dx * ox + dy * oy > 0;
      if (!straightOut || !r.trunk.some(piece => onPiece(piece, t.to))) {
        defects.push({ code: 'route-attachment', ids: [bus.id, tap.owner.id], location, message: `The tap of node ${tap.owner.id} ends at ${fmt(t.to)}, which is ${straightOut ? 'not on the trunk' : `not straight out from side ${t.side} at ${fmt(t.from)}`}.`, hint: hintBus });
      }
    }
    for (const t of r.taps) if (!bus.taps.some(x => x.owner.id === t.node)) defects.push({ code: 'route-attachment', ids: [bus.id, t.node], location: `$.buses.${bus.id}`, message: `Bus has a tap at node ${t.node}, which is not a tap node.`, hint: `Edit buses.${bus.id}.` });
  }
  return defects;
}
