import type { InputDocument } from '../schema.js';
import { endpointKey, within } from '../layout-file/ends.js';
import type { ResolvedLayout, Side } from '../layout-file/types.js';
import { framePortBoxes } from '../geometry/port-box.js';
import { frameFaults } from './check-frame.js';
import type { Box } from '../geometry/types.js';
import { isDirect, routeChannels, simplify } from './channel.js';
import { endKey, linkEnds } from './frame-pins.js';
import { routeFallback } from './fallback.js';
import type { FixedPoint } from './fallback.js';
import { followsNodeBorder, overlaps, throughNodes } from './validate.js';
import { HAND_STROKE_WIDTH } from '../render/paint.js';
import { intersection, sides } from '../geometry/segments.js';
import type { PathInfo } from './validate.js';
import type { RouteIssue, RouteIssueCode, RouteOptions, RoutePoint, RouteResult, RoutedBus, RoutedLink } from './types.js';

export type * from './types.js';
export { assignLanes } from './lanes.js';
export type { LaneEnd, LaneItem } from './lanes.js';
export { FALLBACK_TIMEOUT_MS } from './fallback.js';

const fmt = (p: RoutePoint) => `(${Math.round(p[0] * 10) / 10}, ${Math.round(p[1] * 10) / 10})`;
/** Centreline distance in px at which the painted link and node border touch. */
const NODE_BORDER_CLEARANCE = (HAND_STROKE_WIDTH.link + HAND_STROKE_WIDTH.node) / 2;

/**
 * Route all links of a resolved layout (a layout file without errors).
 * Links with a coarse route go to the channel router; `auto` links go to the fallback router (libavoid, in a worker
 * thread with a deadline). The result holds the routes, the geometry that they fit, and the errors: a route that is
 * not possible is an error with the link ids and the reason. The router does not repair it.
 */
export async function routeLayout(input: InputDocument, layout: ResolvedLayout, options: RouteOptions = {}): Promise<RouteResult> {
  const errors: RouteIssue[] = [], warnings: RouteIssue[] = [];
  const error = (code: RouteIssueCode, links: string[], message: string, details?: Pick<RouteIssue, 'ids' | 'where' | 'end'>) =>
    errors.push({ severity: 'error', code, link: links[0]!, links, message, ...details });
  const { pass, channelLanes, plans, points, buses: busPlans } = routeChannels(input, layout, options);
  const geo = pass.geometry;
  for (const p of geo.portCapacity ?? []) errors.push({ severity: 'error', code: 'point-capacity', ...p, ids: [p.group], links: [] });
  for (const p of pass.problems) error(p.code ?? 'point-capacity', [p.link], p.message, { ids: [p.link, p.owner] });
  for (const p of geo.portAlign ?? []) error('port-align', [p.link], p.message, { ids: p.ids });

  const byId = new Map<string, RoutedLink>();
  const paths: PathInfo[] = [];
  const nodeBox = new Map(geo.nodes.map(n => [n.id, n.box]));
  for (const plan of plans) {
    const pts = pass.polylines.get(plan.id)!;
    const corner = pass.corners.get(plan.id);
    if (corner) {
      const { from, to } = plan.route;
      const [frame, member] = from.owner.kind === 'group' ? [from, to] : [to, from];
      // The measured legs apply to both a frame attachment point and a named port.
      if (frame.owner.kind === 'group' && member.owner.kind === 'node' &&
          within(input, frame.owner.id, member.owner.id)) {
        const why = simplify(corner).length < 3 ? 'the port lines meet at a port point, so the route has no corner'
          : followsNodeBorder(corner, nodeBox.get(member.owner.id)!, NODE_BORDER_CLEARANCE)
            ? `a leg of the corner runs along or too close to the border of node ${member.owner.id}` : undefined;
        if (why) {
          error('corner-sides', [plan.id], `link ${plan.id}: ${why}; give it other sides or a coarse route`);
          continue;
        }
      }
    }
    byId.set(plan.id, { id: plan.id, points: pts, fromSide: plan.route.from.side, toSide: plan.route.to.side, fallback: false, direct: isDirect(plan.route) });
    const owners = [plan.from.owner, plan.to.owner].filter(o => o.kind === 'node').map(o => o.id);
    paths.push({ id: plan.id, points: pts, from: plan.from.name, to: plan.to.name, owners });
  }

  // Buses: one trunk and one tap for each node. Their pieces take part in the line checks under the bus id.
  const buses: RoutedBus[] = [];
  const busIds = new Set<string>();
  for (const plan of busPlans) {
    const lines = pass.buses.get(plan.id)!;
    buses.push({ id: plan.id, links: plan.bus.links, label: plan.bus.label, short: plan.bus.short, legend: plan.bus.legend, labelPosition: plan.bus.labelPosition ?? 0.5, fullMesh: plan.bus.fullMesh, shape: plan.bus.shape,
      trunk: lines.trunk, taps: lines.taps.map(t => { const q = points.get(t.key); return { node: t.node, side: t.side, from: t.from, to: t.to, ...(q?.slot ? { port: q.name } : {}) }; }) });
    busIds.add(plan.id);
    lines.trunk.forEach((piece, i) => paths.push({ id: plan.id, points: piece, from: `${plan.id}:trunk:${i}`, to: `${plan.id}:trunk:${i}` }));
    // A tap on a declared port has the identity of that port, so a link on the same port may share its stub.
    for (const t of lines.taps) { const q = points.get(t.key), key = q?.slot ? q.name : t.key; paths.push({ id: plan.id, points: [t.from, t.to], from: key, to: key, owners: [t.node] }); }
  }

  // Fallback. The points that the channel router uses are kept clear; its named ports are reused.
  const used = new Map<string, number[]>();
  const fixed = new Map<string, FixedPoint>();
  for (const p of points.values()) {
    const at = pass.points.get(p.key)!;
    const key = `${p.owner.kind}:${p.owner.id}:${p.side}`;
    used.set(key, [...(used.get(key) ?? []), p.side === 'N' || p.side === 'S' ? at[0] : at[1]]);
    if (p.owner.kind === 'node' && !p.name.includes(':')) fixed.set(p.name, { at, side: p.side });
  }
  const auto = layout.links.filter(l => !l.route && !l.bus).map(l => ({ id: l.id, from: input.links[l.index]!.from, to: input.links[l.index]!.to }));
  const fallback = await routeFallback(input, geo, auto, used, fixed, pass.autoPins, paths, options.fallbackTimeoutMs);
  const timedOut = fallback.failed.filter(f => f.code === 'fallback-timeout');
  if (timedOut.length) {
    const ids = timedOut.map(f => f.id);
    error('fallback-timeout', ids, `${timedOut[0]!.reason}; links ${ids.join(', ')}; give these links a coarse route (sides and channels) in place of auto, or give more time (option fallbackTimeoutMs, CLI --fallback-timeout <ms>)`);
  }
  for (const f of fallback.failed) if (f.code !== 'fallback-timeout') {
    error(f.code, [f.id], `link ${f.id}: the fallback router cannot route it: ${f.reason}; give it a coarse route in place of auto`,
      f.ids ? { ids: [f.id, ...f.ids], ...(f.end && { end: f.end }) } : undefined);
  }
  const fallbackIds = new Set<string>();
  for (const r of fallback.routes) {
    byId.set(r.id, { id: r.id, points: r.points, fromSide: r.fromSide, toSide: r.toSide, fallback: true, direct: false });
    const io = input.links[layout.links.find(l => l.id === r.id)!.index]!;
    paths.push({ id: r.id, points: r.points, from: r.from, to: r.to, owners: [io.from, io.to].flatMap(e => 'node' in e ? [e.node] : []) });
    fallbackIds.add(r.id);
  }

  // Attachments: each route starts and ends on the box side of its ends, and a named port is one point on one side.
  const groupBox = new Map(geo.groups.map(g => [g.id, g.box]));
  const framePorts = framePortBoxes(geo);
  const identity = new Map<string, { at: RoutePoint; side: Side; link: string }>();
  for (const bus of buses) for (const t of bus.taps) {
    const box = nodeBox.get(t.node);
    if (!box || !onSide(box, t.side, t.from)) error('route-attachment', [bus.id], `bus ${bus.id}: the tap ${fmt(t.from)} is not on side ${t.side} of node ${t.node}`, { ids: [bus.id, t.node], where: t.from });
  }
  // Use the same reference link for a split port even when its declarations are shuffled.
  const attachmentOrder = pass.autoPins.size ? [...layout.links].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : layout.links;
  for (const l of attachmentOrder) {
    const r = byId.get(l.id);
    if (!r) continue;
    const io = input.links[l.index]!;
    const pts = r.points;
    const faults = l.route ? frameFaults(input, framePorts, io, r, 'authored') : [];
    const length = pts.slice(1).reduce((s, p, i) => s + Math.abs(p[0] - pts[i]![0]) + Math.abs(p[1] - pts[i]![1]), 0);
    for (const [e, which, side, at] of [[io.from, 'from', r.fromSide, pts[0]], [io.to, 'to', r.toSide, pts[pts.length - 1]]] as const) {
      const box = 'group' in e ? groupBox.get(e.group) : nodeBox.get(e.node);
      const owner = 'group' in e ? `group ${e.group}` : `node ${e.node}`;
      if (!at || !box || !onSide(box, side, at)) {
        error('route-attachment', [l.id], `link ${l.id}: the ${which} end ${at ? fmt(at) : ''} is not on side ${side} of ${owner}`, { ids: [l.id, 'group' in e ? e.group : e.node, endpointKey(e, l.id, which)], end: which, where: at });
        continue;
      }
      const key = endpointKey(e, l.id, which);
      const fault = faults.find(f => f.which === which);
      if (fault) error('route-attachment', [l.id], `link ${l.id}: ${fault.message}; change the side or channels`,
        { ids: [l.id, fault.group, key], end: which, where: at });
      if (key.includes(':')) continue;
      const prev = identity.get(key);
      if (!prev) identity.set(key, { at, side, link: l.id });
      else if (prev.side !== side || Math.abs(prev.at[0] - at[0]) > 1e-6 || Math.abs(prev.at[1] - at[1]) > 1e-6) {
        error('port-identity', [l.id, prev.link], `port ${key} is at ${fmt(prev.at)} on side ${prev.side} for link ${prev.link}, but at ${fmt(at)} on side ${side} for link ${l.id}; a named port is one point`, { ids: [l.id, prev.link, key], where: at });
      }
    }
    if (pts.length < 2 || length < 1e-6) error('route-attachment', [l.id], `link ${l.id}: the route has no length; its two ends are at one point`);
  }

  // Shared lines and nodes on the way.
  for (const o of overlaps(paths)) {
    const auto = [o.a, o.b].filter(id => fallbackIds.has(id));
    const where = `from ${fmt(o.from)} to ${fmt(o.to)}`;
    const ends = (id: string) => { if (busIds.has(id)) return `bus ${id}`; const r = byId.get(id)!; return `${id} ${fmt(r.points[0]!)} to ${fmt(r.points[r.points.length - 1]!)}`; };
    if (auto.length) {
      const cause = auto.some(id => linkEnds.some(which => pass.autoPins.has(endKey(id, which)))) ? 'could not get clear of the other line' : 'does not see other routes';
      error('fallback-overlap', [auto[0]!, auto[0] === o.a ? o.b : o.a], `links ${o.a} and ${o.b} share a line ${where} (${ends(o.a)}; ${ends(o.b)}); the fallback route of ${auto.join(' and ')} ${cause}, so replace auto with a coarse route (sides and channels)`, { where: o.from });
    } else {
      // Declared ports have fixed places (the port list), so the repair is in the port list or in the route.
      const fixed = [o.a, o.b].flatMap(id => { const r = layout.links.find(l => l.id === id)?.route; return r ? [r.from, r.to].filter(e => e.placed).map(e => e.point.replace(/#1$/, '')) : []; });
      const nodes = [...new Set(fixed.map(p => p.split('.')[0]!))];
      const repair = fixed.length
        ? `the declared ports ${[...new Set(fixed)].join(', ')} have fixed places from ${nodes.map(n => `ports.${n}`).join(' and ')}, so change their order, add a gap (-), or move a port to another side there, or give a link other sides or channels`
        : 'give the ports other positions, or use other sides or channels';
      error('route-overlap', [o.a, o.b], `links ${o.a} and ${o.b} share a line ${where} (${ends(o.a)}; ${ends(o.b)}), and no lane order separates them; ${repair}`, { where: o.from });
    }
  }
  for (const p of paths) {
    const hit = throughNodes(p, geo.nodes);
    if (hit.length && busIds.has(p.id)) error('route-through-node', [p.id], `bus ${p.id}: the trunk or a tap goes through node ${hit.join(', ')}; use another trunk channel or tap side, or move the node`, { ids: [p.id, ...hit] });
    else if (hit.length && byId.get(p.id)!.direct) error('direct-through-node', [p.id], `link ${p.id}: the direct line goes through node ${hit.join(', ')}; give the link a coarse route (sides and channels), or move the node`, { ids: [p.id, ...hit] });
    else if (hit.length) error('route-through-node', [p.id], `link ${p.id}: the route goes through node ${hit.join(', ')}${fallbackIds.has(p.id) ? '; replace auto with a coarse route' : ''}`, { ids: [p.id, ...hit] });
  }

  // A route along a group frame line: the same test as the objective check (a shared length; a crossing is valid).
  const frames = geo.groups.map(g => ({ id: g.id, sides: sides(g.box) }));
  const frameHits = new Set<string>();
  for (const p of paths) for (let i = 1; i < p.points.length; i++) {
    const piece = { a: p.points[i - 1]!, b: p.points[i]! };
    for (const f of frames) {
      if (frameHits.has(`${p.id}\0${f.id}`)) continue;
      const hit = f.sides.map(side => intersection(piece, side)).find(h => h?.kind === 'overlap');
      if (!hit) continue;
      frameHits.add(`${p.id}\0${f.id}`);
      const what = busIds.has(p.id) ? `bus ${p.id}` : `link ${p.id}`;
      error('frame-line-overlap', [p.id], `${what} runs along the frame line of group ${f.id} at ${fmt(hit.at)}; use another side, channel or route form, or change the rectangle of ${f.id}`, { ids: [p.id, f.id], where: hit.at });
    }
  }

  const links = layout.links.filter(l => byId.has(l.id)).map(l => byId.get(l.id)!);
  const portPoints = fallback.portPoints;
  for (const p of points.values()) if (p.ends.length) portPoints.set(p.name, [{ side: p.side, at: [...pass.points.get(p.key)!] }]);
  const ports = geo.ports?.map(p => {
    const owner = p.group === undefined ? 'node:' + p.node : 'group:' + p.group;
    const at = pass.points.get(`${owner}:${p.side}:${p.id}`)!;
    return { ...p, at: [...at] as RoutePoint };
  }) ?? [];
  return { portPoints: Object.fromEntries(portPoints), routes: { links, ...(buses.length ? { buses } : {}), ...(ports.length ? { ports } : {}) }, geometry: geo, channelLanes, errors, warnings };
}

export function onSide(box: Box, side: Side, p: RoutePoint): boolean {
  const e = 0.5;
  const inX = p[0] >= box.x - e && p[0] <= box.x + box.w + e, inY = p[1] >= box.y - e && p[1] <= box.y + box.h + e;
  switch (side) {
    case 'N': return Math.abs(p[1] - box.y) < e && inX;
    case 'S': return Math.abs(p[1] - box.y - box.h) < e && inX;
    case 'W': return Math.abs(p[0] - box.x) < e && inY;
    case 'E': return Math.abs(p[0] - box.x - box.w) < e && inY;
  }
}
