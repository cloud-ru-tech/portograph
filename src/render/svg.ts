import { svgPort, SVG_BINDING_SCHEMA } from './svg-port.js';
import { endpointText } from '../link-id.js';
import { LEGEND_STYLE as LS } from '../geometry/style.js';
/** Adapted from portograph render/index.ts: network paint over Geometry and Routes. */
import type { Geometry, Box } from '../geometry/types.js';
import type { InputDocument } from '../schema.js';
import { FONT_FAMILY, measureText, RENDER_FONTS } from '../text/index.js';
import { authorClass, classes, element, escapeText, num } from './xml.js';
import { handIconTile, iconPath } from './icons.js';
import { boxBaselines } from './port-text.js';
import { HAND_STROKE_WIDTH, PAINT, RADII, sheetPaint } from './paint.js';
import { backdropColour } from './network-theme.js';
import { makeScene } from './scene.js';
import type { DrawnPort, Scene } from './scene.js';
import type { RenderOptions, RenderRoutes } from './types.js';

const rect = (box: Box, attributes: Parameters<typeof element>[1]) => element('rect', { x: box.x, y: box.y, width: box.w, height: box.h, ...attributes });
function text(value: string, box: Box, size: number, fill: string, align: 'start' | 'middle' | 'end' = 'middle', weight: 400 | 700 = 400, klass?: string): string {
  const measured = measureText(value, { fontSize: size, weight });
  const x = align === 'start' ? box.x : align === 'end' ? box.x + box.w : box.x + box.w / 2;
  const y = boxBaselines(measured, box).first;
  return element('text', { class: klass, fill, 'font-size': size, 'font-weight': weight, 'text-anchor': align },
    measured.lines.map((line, i) => element('tspan', { x, y: y + i * measured.lineHeight }, escapeText(line))).join(''));
}
/** The label of a pill; on N and S the pill is turned, and the text reads from the bottom up. */
function portText(p: DrawnPort, size: number, fill: string): string {
  const value = p.port.label ?? p.port.name;
  if (!p.turned) return text(value, p.box, size, fill, 'middle', 400, 'port-label');
  const cx = p.box.x + p.box.w / 2, cy = p.box.y + p.box.h / 2;
  const flat = { x: cx - p.box.h / 2, y: cy - p.box.w / 2, w: p.box.h, h: p.box.w };
  return element('g', { transform: `rotate(-90 ${num(cx)} ${num(cy)})` }, text(value, flat, size, fill, 'middle', 400, 'port-label'));
}
export function renderSvg(input: InputDocument, geometry: Geometry, routes?: RenderRoutes, options: RenderOptions = {}): string {
  return renderSvgScene(input, geometry, makeScene(input, geometry, routes, options));
}

/** The measured scene already includes the legend and final canvas. */
export function renderSvgScene(input: InputDocument, geometry: Geometry, scene: Scene): string {
  const paint = sheetPaint(input);
  const bind = scene.groupPorts.length > 0;
  const port = (p: DrawnPort) => {
    const pp = paint.port((input.groups[p.owner] ?? input.nodes[p.owner])!.class, p.port.class);
    const data = bind ? { ...svgPort({ ...p, kind: 'named', id: p.id.replace(/#1$/, ''), active: !!p.ends.length }), 'data-class': p.port.class } : {};
    return element('g', { id: `pg:port:${p.id}`, class: classes('port', authorClass(p.port.class)), opacity: pp.opacity, ...data },
      rect(p.box, { class: 'pill', rx: RADII.pill, fill: pp.fill, stroke: pp.stroke, 'stroke-width': 1, 'stroke-dasharray': pp.dash })
      + portText(p, p.fontSize ?? scene.style.portFont.fontSize, pp.text));
  };
  const groups = [...geometry.groups].sort((a, b) => a.depth - b.depth).map(group => element('g', {
    id: group.id, class: classes('group', authorClass(input.groups[group.id]!.class)), 'data-kind': 'group',
    ...(bind ? { 'data-pg-kind': 'group', 'data-id': group.id, 'data-parent': group.parent, 'data-role': input.groups[group.id]!.role, 'data-class': input.groups[group.id]!.class } : {}),
  }, rect(group.box, { class: 'group-box', rx: RADII.group, fill: PAINT.group.fill, 'fill-opacity': PAINT.group.fillOpacity, stroke: PAINT.group.stroke, 'stroke-width': 1 }))).join('');
  const groupLabels = geometry.groups.map(group => element('g', { 'data-owner': group.id, ...(bind ? { 'data-pg-kind': 'group-title', 'data-of': group.id } : {}) },
    rect({ x: group.label.box.x - 2, y: group.label.box.y, w: group.label.box.w + 4, h: group.label.box.h }, { fill: backdropColour(PAINT, group.depth + 1), rx: 2 })
    + text(group.label.text, group.label.box, scene.style.groupFont.fontSize, PAINT.group.text, group.titleAnchor?.horizontal === 'right' ? 'end' : group.titleAnchor?.horizontal === 'centre' ? 'middle' : 'start', scene.style.groupFont.weight ?? 400, 'group-label'))).join('');
  const bare: string[] = [];
  const links = scene.links.map(link => {
    const pin = (which: 'from' | 'to') => {
      const end = link.link[which];
      if (end.port !== undefined) return endpointText(end);
      const id = `:${link.id}:${which}`;
      const side = which === 'from' ? link.fromSide : link.toSide;
      bare.push(element('g', svgPort({ id, owner: 'group' in end ? end.group : end.node, side,
        kind: 'group' in end ? 'frame' : 'anonymous', active: true })));
      return id;
    };
    const style = paint.link(link.link.class);
    return element('g', { id: link.id, class: classes('link', authorClass(link.link.class)), 'data-kind': 'link', 'data-fallback': String(link.fallback),
      ...(bind ? { 'data-pg-kind': 'link', 'data-id': link.id, 'data-from': pin('from'), 'data-to': pin('to'), 'data-class': link.link.class } : {}) },
      element('path', { class: 'link-line', d: (bind ? link.visible : link.points).map(([x, y], i) => `${i ? 'L' : 'M'}${num(x)} ${num(y)}`).join(' '),
        fill: 'none', stroke: style.stroke, 'stroke-width': HAND_STROKE_WIDTH.link, 'stroke-dasharray': style.dash, 'stroke-linecap': style.cap, opacity: style.opacity }));
  }).join('');
  const nodes = geometry.nodes.map(node => {
    const content = input.nodes[node.id]!, style = paint.node(content.class), placed = { label: node.label.box, icon: node.icon };
    let children = rect(node.box, { class: 'node-body', rx: RADII.node, fill: style.fill, stroke: style.stroke, 'stroke-width': HAND_STROKE_WIDTH.node });
    if (placed.icon) {
      const tile = handIconTile(placed.icon.w);
      children += rect(placed.icon, { class: 'icon-tile', rx: tile.radius, fill: style.tile.fill, stroke: style.tile.stroke });
      children += element('path', { class: 'node-icon', d: iconPath(node.iconName ?? content.icon!), transform: `translate(${num(placed.icon.x + tile.inset)} ${num(placed.icon.y + tile.inset)}) scale(${tile.scale})`, fill: 'none', stroke: style.glyph, 'stroke-width': tile.strokeWidth });
    }
    children += text(node.label.text, placed.label, scene.style.nodeFont.fontSize, style.text, node.textAlign ?? 'middle', scene.style.nodeFont.weight ?? 400, 'node-label');
    if (node.description) children += text(node.description.text, node.description.box, scene.style.descriptionFont.fontSize, PAINT.node.description, node.textAlign ?? 'middle', scene.style.descriptionFont.weight ?? 400, 'node-description');
    for (const p of scene.ports) if (p.owner === node.id) children += port(p);
    return element('g', { id: node.id, class: classes('node', authorClass(content.class)), 'data-kind': 'node',
      ...(bind ? { 'data-pg-kind': 'node', 'data-id': node.id, 'data-parent': content.group, 'data-class': content.class, 'data-role': content.role, 'data-icon': content.icon } : {}) }, children);
  }).join('');
  const dots = scene.dots.map(dot => {
    const style = paint.link(scene.links.find(l => l.id === dot.link)!.link.class);
    return element('circle', {class:'link-end',cx:dot.point[0],cy:dot.point[1],r:dot.radius,fill:style.stroke,opacity:style.opacity});
  }).join('');
  // A bus: one path for the trunk and its taps, a dot at each tap, one label. `data-links` keeps the member link ids.
  const buses = scene.buses.map(bus => {
    const style = paint.link(bus.link.class);
    return element('g', { id: bus.id, class: classes('bus', authorClass(bus.link.class)), 'data-kind': 'bus', 'data-links': bus.links.join(' ') },
      element('title', {}, escapeText(bus.full)) + element('path', { class: 'bus-line', d: bus.pieces.map(([[x1, y1], [x2, y2]]) => `M${num(x1)} ${num(y1)} L${num(x2)} ${num(y2)}`).join(' '),
        fill: 'none', stroke: style.stroke, 'stroke-width': HAND_STROKE_WIDTH.link, 'stroke-dasharray': style.dash, 'stroke-linecap': style.cap, opacity: style.opacity }));
  }).join('');
  const busTop = scene.buses.map(bus => {
    const style = paint.link(bus.link.class);
    return bus.dots.map(dot => element('circle', { class: 'link-end', cx: dot.point[0], cy: dot.point[1], r: dot.radius, fill: style.stroke, opacity: style.opacity })).join('')
      + element('g', { class: 'link-label', 'data-owner': bus.id }, rect(bus.labelBox, { fill: PAINT.background, rx: 2 }) + text(bus.text, bus.labelBox, RENDER_FONTS.link.fontSize, PAINT.link.label));
  }).join('');
  const labels = scene.links.map(link => {
    if (!link.link.label) return '';
    const box = link.labelBox!;
    return element('g', { class: 'link-label', 'data-owner': link.id, ...(bind ? { 'data-pg-kind': 'link-label', 'data-cable': link.id } : {}),
      transform: link.direct || box.rotation ? `rotate(${box.rotation ?? 0} ${link.label.middle.join(' ')})` : undefined,
      ...(link.direct ? { stroke: PAINT.background, 'stroke-width': 3, 'stroke-linejoin': 'round', 'paint-order': 'stroke fill' } : {}) },
      (link.direct ? '' : rect(box, { fill: PAINT.background, rx: 2 })) + text(link.link.label, box, RENDER_FONTS.link.fontSize, PAINT.link.label));
  }).join('');
  const legend = scene.legend ? element('g', {class:'legend'}, scene.legend.entries.map(entry => {
    const np=paint.node(entry.value),lp=paint.link(entry.value),tile=handIconTile(LS.swatch-6);
    const swatch=entry.kind==='node'
      ? rect({x:entry.x,y:entry.y,w:LS.swatch,h:LS.swatch},{rx:3,fill:np.fill,stroke:np.stroke})
        + (entry.icon ? rect({x:entry.x+3,y:entry.y+3,w:tile.size,h:tile.size},{rx:tile.radius,fill:np.tile.fill,stroke:np.tile.stroke})
        + element('path',{class:'legend-icon',d:iconPath(entry.icon!),transform:`translate(${entry.x+3+tile.inset} ${entry.y+3+tile.inset}) scale(${tile.scale})`,fill:'none',stroke:np.glyph,'stroke-width':tile.strokeWidth}) : '')
      : entry.kind==='port'
      ? (pp=>rect({x:entry.x,y:entry.y+LS.swatch/2-5,w:LS.swatch,h:10},{class:'pill',rx:RADII.pill,fill:pp.fill,stroke:pp.stroke,'stroke-width':1,'stroke-dasharray':pp.dash,opacity:pp.opacity}))(paint.port(undefined,entry.value))
      : element('line',{x1:entry.x,y1:entry.y+LS.swatch/2,x2:entry.x+LS.swatch,y2:entry.y+LS.swatch/2,stroke:lp.stroke,'stroke-width':HAND_STROKE_WIDTH.link,'stroke-dasharray':lp.dash,'stroke-linecap':lp.cap,opacity:lp.opacity});
    return element('g',{'data-kind':entry.kind,'data-class':entry.value??'default'},swatch+text(entry.label,{x:entry.x+LS.swatch+LS.labelGap,y:entry.y,w:entry.w-LS.swatch-LS.labelGap,h:LS.swatch},LS.fontSize,PAINT.legend.text,'start'));
  }).join('')) : '';
  const title = input.title && scene.title ? text(input.title, { x: 12, y: 12, w: scene.width - 24, h: scene.title.height }, RENDER_FONTS.title.fontSize, PAINT.node.text, 'start', 700, 'sheet-title') : '';
  return '<?xml version="1.0" encoding="UTF-8"?>\n' + element('svg', {
    xmlns: 'http://www.w3.org/2000/svg', width: scene.width, height: scene.height, viewBox: `0 0 ${scene.width} ${scene.height}`,
    class: 'portograf', 'data-pg-schema': bind ? SVG_BINDING_SCHEMA : undefined, 'font-family': FONT_FAMILY, 'font-kerning': 'none', style: 'font-variant-ligatures:none;background:' + PAINT.background,
  }, element('title', {}, escapeText(input.title ?? 'Network sheet'))
    + title
    + element('g', { transform: `translate(${scene.offset.join(' ')})` }, groups + links + buses + nodes + dots + bare.join('') + scene.groupPorts.map(port).join('') + groupLabels + labels + busTop) + legend) + '\n';
}
