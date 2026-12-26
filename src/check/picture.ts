import { pillExit, portBox } from '../geometry/port-box.js';
import type { Box, Geometry } from '../geometry/types.js';
import { groupAncestors } from '../layout-file/check.js';
import type { ResolvedLayout } from '../layout-file/types.js';
import { framePortBoxes } from '../geometry/port-box.js';
import { autoFrameFaults } from '../route/check-frame.js';
import { leavesSide, onSide } from '../route/index.js';
import { endpointKey, exitSide } from '../layout-file/ends.js';
import type { RoutePoint, RouteResult, RoutedLink } from '../route/types.js';
import { ownerId } from '../geometry/place-labels.js';
import type { InputDocument } from '../schema.js';
import { cell, locationAt } from './diagnostics.js';
import type { Defect } from './diagnostics.js';
import { crossesAt, intersection, nodeHit, samePoint, sides } from './segments.js';
import type { Line } from './segments.js';

// Four pixels keep distinct node outlines visibly apart even if a track loses its normal 24 px channel.
const MIN_NODE_GAP = 4;
const contains = (outer: Box, b: Box) => outer.x <= b.x && outer.y <= b.y &&
  outer.x + outer.w >= b.x + b.w && outer.y + outer.h >= b.y + b.h;
const boxGap = (a: Box, b: Box) => Math.hypot(
  Math.max(0, b.x - a.x - a.w, a.x - b.x - b.w),
  Math.max(0, b.y - a.y - a.h, a.y - b.y - b.h));

export type PictureObjects = ReadonlyMap<string, Geometry['nodes'][number] | Geometry['groups'][number]>;

export function checkBoxes(input: InputDocument, geometry: Geometry, objects: PictureObjects): Defect[] {
  const defects: Defect[] = [];
  for (const [i, n] of geometry.nodes.entries()) {
    for (const m of geometry.nodes.slice(0, i)) {
      if (boxGap(n.box, m.box) >= MIN_NODE_GAP) continue;
      defects.push({ code: 'node-overlap', ids: [m.id, n.id], location: cell(n.cell),
        message: `Node boxes need a ${MIN_NODE_GAP} px gap.`, hint: `Move nodes.${m.id} or nodes.${n.id}.` });
    }
    const id = input.nodes[n.id]!.group, parent = objects.get(id);
    if (!parent || !contains(parent.box, n.box)) defects.push({ code: 'node-containment', ids: [n.id, id],
      location: cell(n.cell), message: 'Node is outside its group frame.', hint: `Edit nodes.${n.id} or groups.${id}.` });
  }
  const ancestry = new Map(geometry.groups.map(g => [g.id, new Set(groupAncestors(input, g.id))]));
  for (const [i, g] of geometry.groups.entries()) {
    const id = input.groups[g.id]!.parent;
    if (id !== undefined) {
      const parent = objects.get(id);
      if (!parent || !contains(parent.box, g.box)) defects.push({ code: 'group-containment', ids: [g.id, id],
        location: cell(g.cell), message: 'Child group is outside its parent frame.', hint: `Edit groups.${g.id} or groups.${id}.` });
    }
    for (const h of geometry.groups.slice(0, i)) {
      if (ancestry.get(g.id)!.has(h.id) || ancestry.get(h.id)!.has(g.id) || boxGap(g.box, h.box) > 0) continue;
      defects.push({ code: 'group-overlap', ids: [h.id, g.id], location: cell(g.cell),
        message: 'Group frames intersect.', hint: `Edit groups.${h.id}, groups.${g.id} or their member cells in nodes.` });
    }
  }
  return defects;
}

interface Piece extends Line { ports: string[] }
interface Path { route: RoutedLink; pieces: Piece[]; ends: string[]; bus?: boolean }

function routeHint(route: RoutedLink, bus = false): string {
  if (bus) return `Edit buses.${route.id} (trunk channels or tap sides).`;
  if (route.direct) return `Give links.${route.id} a coarse route (sides and channels).`;
  if (route.fallback) return `Replace auto in links.${route.id} with sides and channels.`;
  return `Edit links.${route.id} (sides or via).`;
}

/** Inspect every drawn link even when a fallback batch failed. */
export function checkLines(input: InputDocument, layout: ResolvedLayout, result: RouteResult, boxes: PictureObjects) {
  const defects: Defect[] = [];
  const { geometry } = result;
  const framePorts = framePortBoxes(geometry);
  const failed = new Set(result.errors.filter(e =>
    e.code === 'fallback-end' || e.code === 'fallback-failed' || e.code === 'fallback-timeout').flatMap(e => e.links));
  const routes = new Map(result.routes.links.map(r => [r.id, r]));
  const paths: Path[] = [];
  let bends = 0, crossings = 0, undrawn = 0;
  const routedBuses = new Set((result.routes.buses ?? []).map(b => b.id));
  for (const link of layout.links) {
    // A member link is drawn by its bus (below).
    if (link.bus && routedBuses.has(link.bus)) continue;
    const io = input.links[link.index]!, ends = [ownerId(io.from), ownerId(io.to)];
    const route = routes.get(link.id);
    const firstBox = boxes.get(ends[0]!);
    const location = firstBox ? cell(firstBox.cell) : `$.links.${link.id}`;
    if (!route) {
      undrawn++;
      if (failed.has(link.id)) continue;
      const hint = link.route ? `Edit links.${link.id} (sides and positions).` : `Replace auto in links.${link.id} with sides and channels.`;
      defects.push({ code: 'link-missing', ids: [link.id, ...ends], location, message: 'Link has no drawn route.', hint });
      continue;
    }
    if (!link.route) for (const fault of autoFrameFaults(input, framePorts, io, route)) {
      defects.push({ code: 'route-attachment', ids: [link.id, fault.group, fault.port], location,
        message: fault.message, hint: routeHint(route) });
    }
    const keys = [endpointKey(io.from, link.id, 'from'), endpointKey(io.to, link.id, 'to')];
    for (const [i, which] of (['from', 'to'] as const).entries()) {
      const side = which === 'from' ? route.fromSide : route.toSide;
      const at = which === 'from' ? route.points[0] : route.points.at(-1);
      const key = keys[i]!, box = boxes.get(ends[i]!);
      const expected = link.route?.[which].side ?? framePorts.get(key)?.side ?? side;
      const end = io[which];
      const named = end.port !== undefined;
      // libavoid nudges bare ends along their side. Named pins keep their identity, allowing the
      // same half pixel of numeric error as the router's box-side test (e.g. 167.99 for 168).
      const checkPin = named || !route.fallback;
      const next = which === 'from' ? route.points[1] : route.points.at(-2);
      if ('group' in end && named && link.route && at) {
        const exit = exitSide(input, link.route[which], link.route[which === 'from' ? 'to' : 'from']);
        const size = box?.portPills?.[key];
        const visible = size && pillExit(route.points, portBox(at, expected, size).box, which === 'from');
        const beyond = visible && route.points[visible.next];
        if (!next || !leavesSide(at, next, exit) || !visible || !leavesSide(at, visible.edge, exit)
            || !beyond || !leavesSide(visible.edge, beyond, exit)) {
          defects.push({ code: 'route-attachment', ids: [link.id, end.group, key], location,
            message: `The ${which} end leaves side ${side} of ${end.group} in the wrong direction.`, hint: routeHint(route) });
          continue;
        }
      }
      if (at && box && side === expected && onSide(box.box, expected, at) && (!checkPin ||
          result.portPoints[key]?.some(p => p.side === side && Math.hypot(p.at[0] - at[0], p.at[1] - at[1]) <= 0.5))) continue;
      defects.push({ code: 'route-attachment', ids: [...new Set([link.id, ends[i]!, key])], location: box ? cell(box.cell) : location,
        message: `The ${which} end misses its port point on side ${expected}.`, hint: routeHint(route) });
    }
    const pieces: Piece[] = [];
    for (let i = 1; i < route.points.length; i++) {
      const a = route.points[i - 1]!, b = route.points[i]!;
      if (samePoint(a, b)) continue;
      const ports: string[] = [];
      if (!pieces.length) ports.push(keys[0]!);
      pieces.push({ a, b, ports });
    }
    if (pieces.length) pieces.at(-1)!.ports.push(keys[1]!);
    for (let i = 1; i < pieces.length; i++) {
      const { a, b } = pieces[i - 1]!, c = pieces[i]!.b;
      if (Math.abs((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])) > 1e-8) bends++;
    }
    paths.push({ route, pieces, ends });
  }

  // A bus is one path: its trunk pieces and its taps. It has no bend at a tap; each trunk turn is a bend.
  for (const bus of result.routes.buses ?? []) {
    const pieces: Piece[] = [
      ...bus.trunk.filter(([a, b]) => !samePoint(a, b)).map(([a, b]) => ({ a, b, ports: [] as string[] })),
      ...bus.taps.filter(t => !samePoint(t.from, t.to)).map(t => ({ a: t.from, b: t.to, ports: [t.port ?? `${bus.id}:${t.node}`] })),
    ];
    bends += Math.max(0, bus.trunk.length - 1);
    const route: RoutedLink = { id: bus.id, points: [], fromSide: bus.taps[0]!.side, toSide: bus.taps[0]!.side, fallback: false, direct: false };
    paths.push({ route, pieces, ends: bus.taps.map(t => t.node), bus: true });
  }

  const frames = geometry.groups.map(g => ({ group: g, sides: sides(g.box) }));
  const nodes = geometry.nodes.map(n => ({ node: n, sides: sides(n.box) }));
  for (const [i, { pieces, ends, route, bus }] of paths.entries()) {
    const hint = routeHint(route, bus);
    for (const { node } of nodes) {
      // One rule with the router (nodeHit): any contact with a foreign node, the open interior of an own end node.
      for (const piece of pieces) {
        const at = nodeHit(piece, node.box, ends.includes(node.id));
        if (!at) continue;
        const point = at.map(v => Number(v.toFixed(2))).join(', ');
        defects.push({ code: route.direct ? 'direct-through-node' : 'route-through-node', ids: [route.id, node.id],
          location: cell(node.cell), message: `${route.direct ? 'Direct line' : bus ? 'Bus' : 'Link'} intersects node ${node.id} at (${point}) px.`,
          hint: `${hint} Or move nodes.${node.id}.` });
        break;
      }
    }
    for (const { group, sides } of frames) {
      for (const side of sides) for (const p of pieces) {
        const hit = intersection(p, side);
        if (hit?.kind === 'overlap') defects.push({ code: 'frame-line-overlap', ids: [route.id, group.id],
          location: locationAt(geometry, hit.at), message: 'Link follows a group frame line.', hint: `${hint} Or edit groups.${group.id}.` });
      }
    }
    for (const other of paths.slice(0, i)) {
      const contacts: { at: RoutePoint; left: Set<Line>; right: Set<Line> }[] = [];
      for (const p of pieces) for (const q of other.pieces) {
        const hit = intersection(p, q);
        if (!hit) continue;
        if (hit.kind === 'overlap') {
          // Pieces that start or end at the same port can share a line (see the layout schema).
          if (p.ports.some(k => q.ports.includes(k))) continue;
          defects.push({ code: route.fallback || other.route.fallback ? 'fallback-overlap' : 'route-overlap',
            ids: [other.route.id, route.id], location: locationAt(geometry, hit.at), message: 'Links share a line.',
            hint: `${routeHint(other.route, other.bus)} ${hint}` });
          continue;
        }
        let contact = contacts.find(c => samePoint(c.at, hit.at));
        if (!contact) {
          contact = { at: hit.at, left: new Set(), right: new Set() };
          contacts.push(contact);
        }
        contact.left.add(p);
        contact.right.add(q);
      }
      crossings += contacts.filter(c => crossesAt(c.at, c.left, c.right)).length;
    }
  }
  return { defects, bends, crossings, undrawn };
}
