/**
 * FROZEN. This is the draw.io writer of hand layouts as it was before 0.8.1 (`src/render/drawio.ts` at 248eb272). Do not improve it.
 *
 * Only `import-drawio` uses it. The import compares an edited file with the export that a person started from. A file with no
 * `pg-form` on its root came from this writer or from an earlier one, back to 0.6.0, and the import reads them all as this form.
 * Compared with an export of the present writer, such a file gives false reports for most cells, and links lose their routes.
 *
 * It still reads the scene, the paint, the icons and the text measurement that all exports share. When one of these changes
 * what this file writes, the exports of 248eb272 in `test/fixtures/drawio-import/form-1/` fail in `drawio-import-forms.test.ts`.
 * Then keep the old values here.
 */
import { endpointPort } from '../layout-file/ends.js';
import { pillExit } from '../geometry/port-box.js';
import { LEGEND_STYLE as LS } from '../geometry/style.js';
import type { Box, Geometry } from '../geometry/types.js';
import type { InputDocument } from '../schema.js';
import { FONT_FAMILY, RENDER_FONTS } from '../text/index.js';
import { element, escapeText } from '../render/xml.js';
import { makeScene, ownerId } from '../render/scene.js';
import { HAND_STROKE_WIDTH, PAINT, sheetPaint } from '../render/paint.js';
import { drawioColour } from '../render/drawio-colour.js';
import { iconPath } from '../render/icons.js';
import {
  BINDING_SCHEMA, authoredLinks, authoredPorts, groupBinding, iconBinding, linkBinding, linkLabelBinding, nodeBinding, nodeSymbols,
  portBinding, rootBinding, type Binding,
} from '../drawio-binding.js';
import { legendClasses } from '../class-style.js';
import type { Point, RenderOptions, RenderRoutes } from '../render/types.js';

const ROOT = 'pg:root', LAYER = 'pg:sheet';
const NODE_WHITE_SPACE = 'nowrap';
// Every colour key gets a pair (drawioColour), so draw.io does not invert the light sheet in a dark UI.
const style = (values: Record<string, string | number | undefined>) => Object.entries(values).filter(([, value]) => value !== undefined)
  .map(([key, value]) => `${key}=${key.endsWith('Color') && typeof value === 'string' ? drawioColour(value) : value}`).join(';') + ';';
const font = { fontFamily: FONT_FAMILY, fontSize: 12, html: 0, whiteSpace: 'wrap', spacing: 0 };
const boxGeometry = (box: Box, origin: Point = [0, 0]) => element('mxGeometry', { x: box.x - origin[0], y: box.y - origin[1], width: box.w, height: box.h, as: 'geometry' });
/**
 * A bound cell (docs/drawio-binding-contract.md, section 1): an `<object>` holds the id, the label and the binding
 * attributes, around an `<mxCell>` that holds the rest. `import-drawio` reads the `label` of the wrapper.
 */
const bound = (id: string, label: string | undefined, attributes: Binding, cell: Record<string, string | number | undefined>, geometry: string) =>
  element('object', { id, label: label ?? '', ...attributes }, element('mxCell', cell, geometry));
export function renderFormOne(input: InputDocument, geometry: Geometry, routes?: RenderRoutes, options: RenderOptions = {}): string {
  const scene = makeScene(input, geometry, routes, options), paint = sheetPaint(input);
  // The root cell carries the layout file text, so that `import-drawio` can match the cells by id and keep what
  // the owner did not change, and the export options (`pg-legend`). drawio keeps the attributes of a UserObject when it
  // saves the file.
  // The root always carries the binding schema and the root `meta:`; the `pg-` keys come first, then the meta keys.
  const carried = options.layout === undefined ? {} : { 'pg-layout': options.layout, 'pg-node-whitespace': NODE_WHITE_SPACE, 'pg-legend': options.legend === false ? 0 : 1 };
  const root = element('UserObject', { id: ROOT, label: '', 'pg-schema': BINDING_SCHEMA, ...carried, ...rootBinding(input) }, element('mxCell', {}));
  const shown = legendClasses(input);
  const links = authoredLinks(input), symbols = nodeSymbols(geometry.nodes.map(node => ({ id: node.id, class: shown(input.nodes[node.id]!.class), icon: input.nodes[node.id]!.icon })));
  const cells = [root, element('mxCell', { id: LAYER, parent: ROOT })];
  const origin = (parent?: string): Point => parent ? [scene.boxes.get(parent)!.x, scene.boxes.get(parent)!.y] : [-scene.offset[0], -scene.offset[1]];
  for (const group of [...geometry.groups].sort((a, b) => a.depth - b.depth)) {
    const anchor = group.titleAnchor ?? { vertical: 'top', horizontal: 'left' };
    cells.push(bound(group.id, group.label.text, groupBinding(input, group.id), { vertex: 1, parent: group.parent ?? LAYER,
      style: style({ ...font, fontSize: scene.style.groupFont.fontSize, fontStyle: scene.style.groupFont.weight === 700 ? 1 : 0, fontColor: PAINT.group.text,
        align: anchor.horizontal === 'centre' ? 'center' : anchor.horizontal, verticalAlign: anchor.vertical,
        spacingLeft: anchor.horizontal === 'left' ? group.label.box.x - group.box.x : 0,
        spacingRight: anchor.horizontal === 'right' ? group.box.x + group.box.w - group.label.box.x - group.label.box.w : 0,
        spacingTop: anchor.vertical === 'top' ? group.label.box.y - group.box.y - 5 : 0,
        spacingBottom: anchor.vertical === 'bottom' ? group.box.y + group.box.h - group.label.box.y - group.label.box.h - 5 : 0,
        rounded: 1, absoluteArcSize: 1, arcSize: 8, container: 1, recursiveResize: 0, collapsible: 0,
        fillColor: PAINT.group.fill, fillOpacity: 55, strokeColor: PAINT.group.stroke, strokeWidth: 1 }) }, boxGeometry(group.box, origin(group.parent))));

  }
  for (const node of geometry.nodes) {
    const content = input.nodes[node.id]!, np = paint.node(content.class), placed = { label: node.label.box, icon: node.icon };
    // The node owns the editable name. Explicit spacing places it in the same band as the SVG name.
    const middle = placed.label.y + placed.label.h / 2 - (node.box.y + node.box.h / 2);
    cells.push(bound(node.id, node.label.text, nodeBinding(input, { id: node.id, class: content.class, symbol: symbols.get(node.id) }), { vertex: 1, parent: content.group,
      style: style({ ...font, whiteSpace: NODE_WHITE_SPACE, fontSize: scene.style.nodeFont.fontSize, fontStyle: scene.style.nodeFont.weight === 700 ? 1 : 0, rounded: 1, absoluteArcSize: 1, arcSize: 8, fillColor: np.fill, strokeColor: np.stroke, strokeWidth: HAND_STROKE_WIDTH.node,
        fontColor: np.text, align: node.textAlign === 'start' ? 'left' : 'center', verticalAlign: 'middle', spacingTop: 2 * middle,
        spacingLeft: node.textAlign === 'start' ? placed.label.x - node.box.x : 2 * (placed.label.x + placed.label.w / 2 - node.box.x - node.box.w / 2) }) }, boxGeometry(node.box, origin(content.group))));
    if (node.description) cells.push(element('mxCell', { id: `pg:description:${node.id}`, value: node.description.text, vertex: 1, parent: node.id, connectable: 0,
      style: style({ ...font, fontSize: scene.style.descriptionFont.fontSize, fontStyle: scene.style.descriptionFont.weight === 700 ? 1 : 0, fillColor: 'none', strokeColor: 'none', fontColor: PAINT.node.description,
        align: node.textAlign === 'start' ? 'left' : 'center', verticalAlign: 'middle' }) }, boxGeometry(node.description.box, origin(node.id))));
    if (placed.icon) {
      // The glyph is a decoration. Node, group and link cells remain native editable shapes.
      const svg = element('svg', { xmlns: 'http://www.w3.org/2000/svg', width: 24, height: 24, viewBox: '0 0 24 24' },
        element('rect', { width: 24, height: 24, rx: 2, fill: np.tile.fill, stroke: np.tile.stroke })
        + element('path', { d: iconPath(node.iconName ?? content.icon!), transform: 'translate(2 2) scale(0.8333333333333334)', fill: 'none', stroke: np.glyph, 'stroke-width': 1.5 }));
      cells.push(bound(`pg:icon:${node.id}`, '', iconBinding(node.id), { vertex: 1, parent: node.id,
        style: style({ shape: 'image', image: `data:image/svg+xml,${encodeURIComponent(svg)}`, imageAspect: 0, connectable: 0 }) }, boxGeometry(placed.icon, origin(node.id))));
    }
  }
  const identities = authoredPorts(input);
  for (const p of scene.ports) {
    const pp = paint.port((input.groups[p.owner] ?? input.nodes[p.owner])!.class, p.port.class);
    const identity = identities.get(p.id.replace(/#1$/, ''));
    if (!identity) throw new Error(`A draw.io export found no binding for port ${p.id}`);
    const binding = portBinding(identity, p.port.class, p.side);
    cells.push(bound(`pg:port:${p.id}`, p.port.label ?? p.port.name, binding, { vertex: 1, parent: p.owner,
      style: style({ ...font, whiteSpace: input.groups[p.owner] ? NODE_WHITE_SPACE : font.whiteSpace, fontSize: p.fontSize ?? scene.style.portFont.fontSize, rounded: 1, absoluteArcSize: 1, arcSize: 4, fillColor: pp.fill, strokeColor: pp.stroke,
        fontColor: pp.text, opacity: pp.opacity * 100, dashed: pp.dash === 'none' ? 0 : 1, dashPattern: pp.dash, connectable: 0, ...(p.turned ? { horizontal: 0 } : {}) }) }, boxGeometry(p.box, origin(p.owner))));
  }
  // Edges paint above vertices. Pin a frame wire to the edge of its own
  // port cell, including both ends of a loop. Retain the old node pins.
  const pills = new Map(scene.ports.map(p => [p.id, p]));
  const distance = (a: Point, b: Point) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  for (const link of scene.links) {
    const lp = paint.link(link.link.class), first = link.visible[0]!, last = link.visible.at(-1)!;
    const anchor = (which: 'from' | 'to') => {
      const end = link.link[which];
      const id = endpointPort(end);
      if (id && 'group' in end) return { id: `pg:port:${id}`, box: pills.get(id)!.box };
      return { id: ownerId(end), box: link[which] };
    };
    const source = anchor('from'), target = anchor('to');
    // draw.io places the label at a fraction of the drawn edge; the clipped ends make it shorter, so the fraction is
    // measured again for the same checked label point.
    const total = link.points.slice(1).reduce((sum, p, i) => sum + distance(link.points[i]!, p), 0);
    const cut = link.startCut, drawn = total - cut - link.endCut;
    const relative = !link.labelPath && link.link.label && drawn > 0 ? 2 * ((link.label.relative + 1) / 2 * total - cut) / drawn - 1 : link.label.relative;
    const pinned = (point: Point, box: Box, prefix: string) => ({ [`${prefix}X`]: (point[0] - box.x) / box.w, [`${prefix}Y`]: (point[1] - box.y) / box.h, [`${prefix}Perimeter`]: 0 });
    const square = !scene.groupPorts.length && link.points.length > 2 && link.points.slice(1).every((p, i) => p[0] === link.points[i]![0] || p[1] === link.points[i]![1]);
    const waypoints = element('Array', { as: 'points' }, link.visible.slice(1, -1).map(([x, y]) => element('mxPoint', { x: x + scene.offset[0], y: y + scene.offset[1] })).join(''));
    const identity = links.get(link.id);
    // The scene takes its link ids from the same document, so a miss is a defect of the writer, not of the input.
    if (!identity) throw new Error(`A draw.io export found no binding for link ${link.id}`);
    cells.push(bound(link.id, link.direct || link.labelBox?.rotation ? '' : link.link.label ?? '', linkBinding(identity, link.link.class), { edge: 1, parent: LAYER,
      source: source.id, target: target.id,
      // An edge label has no width in draw.io; with wrap it breaks after each word. Geometry measured one line.
      style: style({ ...font, whiteSpace: undefined, fontSize: RENDER_FONTS.link.fontSize, edgeStyle: square ? 'orthogonalEdgeStyle' : 'none', jettySize: square ? 0 : undefined,
        rounded: 0, startArrow: 'none', endArrow: 'none', strokeColor: lp.stroke, strokeWidth: HAND_STROKE_WIDTH.link, opacity: lp.opacity * 100,
        dashed: lp.dash ? 1 : 0, dashPattern: lp.dash, fixDash: 1, fontColor: PAINT.link.label, labelBackgroundColor: PAINT.background,
        ...pinned(first, source.box, 'exit'), ...pinned(last, target.box, 'entry') }) },
      element('mxGeometry', { x: relative, y: 0, relative: 1, as: 'geometry' }, waypoints)));
    if (link.labelBox && (link.direct || link.labelBox.rotation)) {
      const box=link.labelBox;
      // drawio ignores rotation on an edge's own label; an editable edge-label child accepts it.
      cells.push(bound(`pg:label:${link.id}`, link.link.label, linkLabelBinding(identity.id), { vertex: 1, parent: link.id, connectable: 0,
        style: style({...font, fontSize: RENDER_FONTS.link.fontSize, shape: 'label', fillColor: 'none', strokeColor: 'none',
          fontColor: PAINT.link.label, labelBackgroundColor: PAINT.background, rotation: box.rotation ?? 0, align: 'center', verticalAlign: 'middle'}) },
        element('mxGeometry', {x:relative,y:0,width:box.w,height:box.h,relative:1,as:'geometry'},
          element('mxPoint',{x:-box.w/2,y:-box.h/2,as:'offset'}))));
    }
    for(const dot of scene.dots.filter(d=>d.link===link.id))cells.push(element('mxCell',{id:`pg:dot:${dot.id}`,vertex:1,parent:dot.owner,connectable:0,
      style:style({shape:'ellipse',fillColor:lp.stroke,strokeColor:'none',opacity:lp.opacity*100})},boxGeometry(dot.box,origin(dot.owner))));
  }
  // A bus: the longest trunk piece is the bus object (its id, label and member link ids); the other trunk pieces and the
  // taps are plain edges. A tap starts at its node, so it moves with the node.
  for (const bus of scene.buses) {
    const lp = paint.link(bus.link.class);
    const line = { ...font, whiteSpace: undefined, fontSize: RENDER_FONTS.link.fontSize, edgeStyle: 'none', rounded: 0, startArrow: 'none', endArrow: 'none', strokeColor: lp.stroke, strokeWidth: HAND_STROKE_WIDTH.link,
      opacity: lp.opacity * 100, dashed: lp.dash ? 1 : 0, dashPattern: lp.dash, fixDash: 1, fontColor: PAINT.link.label, labelBackgroundColor: PAINT.background };
    const at = ([x, y]: Point, as: string) => element('mxPoint', { x: x + scene.offset[0], y: y + scene.offset[1], as });
    const ends = (a: Point, b: Point, relative = 0) => element('mxGeometry', { x: relative, y: 0, relative: 1, as: 'geometry' }, at(a, 'sourcePoint') + at(b, 'targetPoint'));
    const length = (p: [Point, Point]) => Math.hypot(p[1][0] - p[0][0], p[1][1] - p[0][1]);
    const trunk = bus.trunk as [Point, Point][];
    const main = trunk.reduce((best, p, i) => length(p) > length(trunk[best]!) ? i : best, 0);
    trunk.forEach((p, i) => {
      if (i === main) cells.push(element('UserObject', { id: bus.id, label: bus.text, tooltip: escapeText(bus.full), links: bus.links.join(' '), 'pg-kind': 'bus' },
        element('mxCell', { edge: 1, parent: LAYER, style: style(line) }, ends(p[0], p[1], bus.label.relative))));
      else cells.push(element('mxCell', { id: `pg:bus:${bus.id}:trunk:${i}`, value: '', edge: 1, parent: LAYER, style: style(line) }, ends(p[0], p[1])));
    });
    // Each tap one time, from its node (at its port point, or at its bare point) to the trunk.
    for (const tap of bus.taps) {
      const box = scene.boxes.get(tap.node)!, from = tap.port ? pillExit([tap.from, tap.to], pills.get(tap.port)!.box, true)?.edge ?? tap.to : tap.from;
      cells.push(element('mxCell', { id: `pg:bus:${bus.id}:tap:${tap.node}`, value: '', edge: 1, parent: LAYER, source: tap.node,
        ...(tap.port ? { 'pg-port': tap.port } : {}),
        style: style({ ...line, exitX: (from[0] - box.x) / box.w, exitY: (from[1] - box.y) / box.h, exitPerimeter: 0 }) },
        element('mxGeometry', { relative: 1, as: 'geometry' }, at(tap.to, 'targetPoint'))));
    }
    for (const dot of bus.dots) cells.push(element('mxCell', { id: `pg:dot:${dot.id}`, vertex: 1, parent: dot.owner, connectable: 0,
      style: style({ shape: 'ellipse', fillColor: lp.stroke, strokeColor: 'none', opacity: lp.opacity * 100 }) }, boxGeometry(dot.box, origin(dot.owner))));
  }
  for(const entry of scene.legend?.entries??[]){
    const box={x:entry.x,y:entry.y,w:LS.swatch,h:LS.swatch},key=`pg:legend:${entry.key}`;
    if(entry.kind==='node'){
      const np=paint.node(entry.value);
      cells.push(element('mxCell',{id:`${key}:swatch`,vertex:1,parent:LAYER,style:style({rounded:1,fillColor:np.fill,strokeColor:np.stroke})},boxGeometry(box)));
      if (entry.icon) {
      const icon=element('svg',{xmlns:'http://www.w3.org/2000/svg',width:24,height:24,viewBox:'0 0 24 24'},
        element('rect',{x:3,y:3,width:18,height:18,rx:2,fill:np.tile.fill,stroke:np.tile.stroke})+
        element('path',{d:iconPath(entry.icon!),transform:'translate(5 5) scale(0.5833333333333334)',fill:'none',stroke:np.glyph,'stroke-width':1.5}));
      cells.push(element('mxCell',{id:`${key}:icon`,vertex:1,parent:LAYER,style:style({shape:'image',image:`data:image/svg+xml,${encodeURIComponent(icon)}`,imageAspect:0})},boxGeometry(box)));
      }
    } else if(entry.kind==='port'){
      const pp=paint.port(undefined,entry.value);
      cells.push(element('mxCell',{id:`${key}:swatch`,vertex:1,parent:LAYER,style:style({rounded:1,absoluteArcSize:1,arcSize:4,fillColor:pp.fill,strokeColor:pp.stroke,opacity:pp.opacity*100,dashed:pp.dash==='none'?0:1,dashPattern:pp.dash})},boxGeometry({x:box.x,y:box.y+LS.swatch/2-5,w:LS.swatch,h:10})));
    } else {
      const lp=paint.link(entry.value);
      cells.push(element('mxCell',{id:`${key}:swatch`,vertex:1,parent:LAYER,style:style({shape:'line',strokeColor:lp.stroke,opacity:lp.opacity*100,dashed:lp.dash?1:0,dashPattern:lp.dash,fixDash:1,strokeWidth:HAND_STROKE_WIDTH.link})},boxGeometry(box)));
    }
    cells.push(element('mxCell',{id:`${key}:label`,value:entry.label,vertex:1,parent:LAYER,
      style:style({...font,fontSize:LS.fontSize,fillColor:'none',strokeColor:'none',align:'left',fontColor:PAINT.legend.text})},
      boxGeometry({x:entry.x+LS.swatch+LS.labelGap,y:entry.y,w:entry.w-LS.swatch-LS.labelGap,h:LS.swatch})));
  }
  if (input.title && scene.title) cells.push(element('mxCell', { id: 'pg:title', value: input.title, vertex: 1, parent: LAYER,
    style: style({ ...font, fontSize: RENDER_FONTS.title.fontSize, fontStyle: 1, fillColor: 'none', strokeColor: 'none', fontColor: PAINT.node.text, align: 'left' }) },
    boxGeometry({ x: 12, y: 12, w: scene.width - 24, h: scene.title.height })));
  return '<?xml version="1.0" encoding="UTF-8"?>\n' + element('mxfile', { host: 'app.diagrams.net' },
    element('diagram', { id: 'pg:diagram', name: input.title ?? 'Sheet' },
      // No page: the document background fills the whole canvas, as in the automatic export.
      element('mxGraphModel', { page: 0, pageScale: 1, pageWidth: scene.width, pageHeight: scene.height, background: drawioColour(PAINT.background), grid: 0 },
        element('root', {}, cells.join(''))))) + '\n';
}
