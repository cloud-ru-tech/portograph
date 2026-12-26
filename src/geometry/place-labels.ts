import type { Box, Geometry } from './types.js';
import { DEFAULT_STYLE } from './style.js';
import { pictureLabelCollisions } from './picture-collisions.js';
import type { Endpoint, InputDocument, Port } from '../schema.js';
import { checkFramePorts } from './frame-port-check.js';
import { clipWire, portBox } from './port-box.js';
import type { ResolvedLayout, Side } from '../layout-file/types.js';
import { checkTopology, endpointPort } from '../layout-file/ends.js';
import { linkIds } from '../link-id.js';
import { measureText, portPill, RENDER_FONTS } from '../text/index.js';
import { linkLabelBox, labelPosition } from './link-label.js';
import { boxBounds } from './rotated-box.js';

import type { RoutePoint as Point, Routes as RenderRoutes } from '../route/types.js';

export const ownerId = (end: Endpoint): string => 'node' in end ? end.node : end.group;
export { linkLabelBox } from './link-label.js';
export const longestSegment = labelPosition;
/**
 * A port pill, centred on the box side at its point. `box` is the drawn extent: on N and S the pill is turned
 * (`turned`), so `box.w` is the pill height and `box.h` its length. `ends` are the links and buses that end on it.
 */
export interface DrawnPort { id: string; owner: string; port: Port; point: Point; side: Side; box: Box; turned: boolean; fontSize?: number; ends: string[] }
export function placeLabels(input: InputDocument, geometry: Geometry, supplied?: RenderRoutes, options: { preview?: boolean | undefined; partial?: boolean; layout?: ResolvedLayout | Pick<ResolvedLayout, 'ports'> } = {}) {
  if (options.layout && 'links' in options.layout) checkTopology(input, options.layout);
  if (!options.partial) checkFramePorts(input, geometry, supplied, options.preview);
  const routes = supplied ?? { links: [] };
  const ids = linkIds(input);
  const contentIds = [...geometry.groups.map(g => g.id), ...geometry.nodes.map(n => n.id), ...ids];
  if (new Set(contentIds).size !== contentIds.length) throw new Error('Render requires distinct node, group and link ids for editable cells');
  const boxes = new Map([...geometry.groups, ...geometry.nodes].map(item => [item.id, item.box]));
  const owners = new Map([...geometry.nodes, ...geometry.groups].map(n => [n.id, n]));
  const style = geometry.style ?? DEFAULT_STYLE;
  const byRoute = new Map(routes.links.map(r => [r.id, r]));
  const ports = new Map<string, DrawnPort>();
  const declared = (node: string, pid: string): Port | undefined => {
    const m = /^[^.]+\.([^#]+)#(\d+)$/.exec(pid);
    return m ? (input.nodes[node]?.ports ?? input.groups[node]?.ports)?.filter(p => p.name === m[1])[Number(m[2]) - 1] : undefined;
  };
  const addPort = (node: string, pid: string, side: Side, point: Point, end?: string) => {
    const port = declared(node, pid);
    if (!port) return false;
    const old = ports.get(pid);
    if (old) { if (end && !old.ends.includes(end)) old.ends.push(end); return true; }
    const size: { width: number; height: number; fontSize?: number } =
      owners.get(node)?.portPills?.[pid] ?? portPill(port.label ?? port.name, style.portFont);
    const { fontSize } = size;
    ports.set(pid, { id: pid, owner: node, port, point, side, ...portBox(point, side, size),
      ...(fontSize === undefined ? {} : { fontSize }), ends: end ? [end] : [] });
    return true;
  };
  // Each declared port of a port list is drawn, with or without a link.
  // The geometry holds the places of the declared ports, so a render without routes still draws them all.
  for (const p of geometry.ports ?? routes.ports ?? []) addPort(p.node ?? p.group, p.id, p.side, p.at);
  // A member link of a routed bus is drawn by its bus, not on its own.
  const busOf = new Map((routes.buses ?? []).flatMap(b => b.links.map(id => [id, b] as const)));
  const links = input.links.flatMap((link, index) => {
    const id = ids[index]!, route = byRoute.get(id);
    if (busOf.has(id)) return [];
    if (!route && (options.partial || options.preview)) return [];
    if (!route) throw new Error(`Link ${id} has no route`);
    const from = boxes.get(ownerId(link.from)), to = boxes.get(ownerId(link.to));
    if ((!from || !to) && options.partial) return [];
    if (!from || !to) throw new Error(`Link ${id} has an endpoint without geometry`);
    const { points, fromSide, toSide, fallback } = route;
    if (options.preview && !points.some(p => p[0] !== points[0]![0] || p[1] !== points[0]![1])) return [];
    if (options.partial && (points.length < 2 || points.some(p => p.length !== 2 || !p.every(Number.isFinite)))) return [];
    if (points.length < 2 || points.some(p => p.length !== 2 || !p.every(Number.isFinite))) throw new Error(`Link ${id} has invalid route points`);
    for (const [which, side, point] of [['from', fromSide, points[0]!], ['to', toSide, points.at(-1)!]] as const) {
      const end = link[which];
      const pid = endpointPort(end);
      if (!pid) continue;
      if (!addPort(ownerId(end), pid, side, point, id)) throw new Error(`Link ${id} has an unknown port`);
    }
    const position = geometry.linkLabels?.[id]?.position ?? 0.5;
    const frame = (end: Endpoint) => 'group' in end && end.port !== undefined;
    const box = (end: Endpoint) => ports.get(endpointPort(end) ?? '')?.box;
    // The longest visible run can differ from the longest stored segment.
    // Keep an explicit fraction on its authored segment.
    const clipped = link.label && position === 0.5 && (frame(link.from) || frame(link.to))
      ? clipWire(points, box(link.from), box(link.to)) : undefined;
    const label = labelPosition(clipped?.visible ?? points, position);
    const direct = route.direct ?? geometry.linkLabels?.[id]?.direct ?? false;
    return { id, link, from, to, fromSide, toSide, points, label, fallback, direct, ...(clipped ? { labelPath: clipped } : {}),
      labelBox: link.label ? linkLabelBox(link.label, label.middle, label.angle) : undefined };
  });
  const labelBoxes = links.flatMap(link => link.labelBox ? [{ id: link.id, box: link.labelBox }] : []);
  // A pill is the end mark of a link on a port: no dot there.
  const onPill = (end: Endpoint) => 'node' in end && end.port !== undefined && ports.has(`${end.node}.${end.port}#${end.ordinal ?? 1}`);
  const dots = links.flatMap(link => ([['from',link.points[0]!],['to',link.points.at(-1)!]] as const)
    .filter(([end]) => 'node' in link.link[end] && !onPill(link.link[end]))
    .map(([end,point]) => ({id:`${link.id}:${end}`,link:link.id,owner:ownerId(link.link[end]),point,radius:style.dotRadius,
      box:{x:point[0]-style.dotRadius,y:point[1]-style.dotRadius,w:2*style.dotRadius,h:2*style.dotRadius}})));
  // Buses: one trunk and one tap for each node, one label on the longest trunk piece, one dot at each tap.
  const buses = (routes.buses ?? []).map(bus => {
    const link = input.links[ids.indexOf(bus.links[0]!)]!;
    const longest = bus.trunk.reduce((best, p) => Math.hypot(p[1][0] - p[0][0], p[1][1] - p[0][1]) > Math.hypot(best[1][0] - best[0][0], best[1][1] - best[0][1]) ? p : best, bus.trunk[0]!);
    const label = labelPosition([longest[0], longest[1]], bus.labelPosition);
    const pieces: [Point, Point][] = [...bus.trunk, ...bus.taps.map(t => [t.from, t.to] as [Point, Point])];
    for (const t of bus.taps) if (t.port) addPort(t.node, t.port, t.side, t.from, bus.id);
    const busDots = bus.taps.filter(t => !t.port).map(t => ({ id: `${bus.id}:${t.node}`, link: bus.id, owner: t.node, point: t.from, radius: style.dotRadius,
      box: { x: t.from[0] - style.dotRadius, y: t.from[1] - style.dotRadius, w: 2 * style.dotRadius, h: 2 * style.dotRadius } }));
    // `trunk` and `taps` stay apart for the exporters: a tap on a declared port has no dot, so the dots cannot tell them.
    // The trunk holds the short label; the full sentence goes to the legend, the SVG title and the draw.io tooltip.
    const text = bus.short ?? bus.label;
    return { id: bus.id, links: bus.links, link, text, full: bus.label, legend: bus.legend ?? bus.label, pieces, host: bus.trunk.indexOf(longest), trunk: bus.trunk, taps: bus.taps, label, labelBox: linkLabelBox(text, label.middle, 0), dots: busDots };
  });
  // Each bus piece is its own entry. Only the trunk piece that holds the caption may run under it; a tap is named by
  // its node, so a caption on a junction is reported with the tap node.
  const busEntries = buses.flatMap(b => {
    const host = b.host;
    return b.pieces.map((points, i) => ({ id: b.id, link: b.link, points: [...points], fallback: false, direct: false, bus: true,
      ...(i === 0 ? { labelBox: b.labelBox } : {}), ...(i === host ? { host: true } : {}),
      ...(i >= b.trunk.length ? { tap: b.taps[i - b.trunk.length]!.node, tapPort: b.taps[i - b.trunk.length]!.port } : {}) }));
  });
  const defects = pictureLabelCollisions(input, geometry, {links: [...links, ...busEntries],ports:[...ports.values()],dots: [...dots, ...buses.flatMap(b => b.dots)]});
  const title = input.title ? measureText(input.title, { ...RENDER_FONTS.title, weight: 700 }) : undefined;
  const offset: Point = [12, 12 + (title ? title.height + 16 : 0)];
  let left = 0, top = 0, right = geometry.width, bottom = geometry.height;
  for (const link of [...links, ...busEntries]) {
    for (const [x, y] of link.points) { left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x); bottom = Math.max(bottom, y); }
    if (link.labelBox) {
      const b = boxBounds(link.labelBox);
      left = Math.min(left, b.x); right = Math.max(right, b.x + b.w);
      top = Math.min(top, b.y); bottom = Math.max(bottom, b.y + b.h);
    }
  }
  offset[0] -= left; offset[1] -= top;
  const contentWidth = Math.ceil(Math.max(right - left, title?.width ?? 0) + 24);
  const contentHeight = Math.ceil(bottom + offset[1] + 12);

  return { dots, linkLabels: Object.fromEntries(links.filter(l=>l.labelBox).map(l=>[l.id,{...geometry.linkLabels?.[l.id],box:l.labelBox!,placement:l.label}])), links, ports: [...ports.values()], boxes, offset, style, labelBoxes, collisions: defects,
    width: contentWidth,
    height: contentHeight, title, buses };
}
export type PlacedLabels = ReturnType<typeof placeLabels>;
