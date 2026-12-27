import { endpointPort } from '../layout-file/ends.js';
import { pillExit } from '../geometry/port-box.js';
import { LEGEND_STYLE as LS } from '../geometry/style.js';
/** Adapted from portograph drawio.ts: editable cells, relative children and pinned link ends. */
import type { Box, Geometry } from '../geometry/types.js';
import type { InputDocument } from '../schema.js';
import { FONT_FAMILY, measureText, RENDER_FONTS } from '../text/index.js';
import { element, escapeText } from './xml.js';
import { makeScene, ownerId } from './scene.js';
import { HAND_STROKE_WIDTH, PAINT, sheetPaint } from './paint.js';
import { drawioColour } from './drawio-colour.js';
import { iconPath } from './icons.js';
import { profileIconStyle } from './icon-stencil.js';
import { boxBaselines, namePlace, titleBottom, titleTop } from './port-text.js';
import { anchoredGeometry, connectionPoints, EDITOR, endMark, fraction, frame, NODE, object, PART, pinned, portAnchor, portTarget, type Place } from './drawio-cells.js';
import { drawioTree } from '../auto/link-parents.js';
import type { TreeBody } from '../auto/types.js';
import {
  BINDING_SCHEMA, authoredLinks, authoredPorts, groupBinding, iconBinding, linkBinding, linkLabelBinding, nodeBinding, nodeSymbols,
  portBinding, rootBinding, withTags,
} from '../drawio-binding.js';
import { legendClasses } from '../class-style.js';
import type { Point, RenderOptions, RenderRoutes } from './types.js';

/** The form of the cells that this writer writes, in `pg-form` on the root when the file carries its layout. A file without it has
 * the form of 0.8.1 and earlier, which `src/drawio-import/form-one.ts` still writes for the import. */
export const HAND_FORM = '2';
const ROOT = 'pg:root', LAYER = 'pg:sheet';
const NODE_WHITE_SPACE = 'nowrap';
// Every colour key gets a pair (drawioColour), so draw.io does not invert the light sheet in a dark UI.
const style = (values: Record<string, string | number | undefined>) => Object.entries(values).filter(([, value]) => value !== undefined)
  .map(([key, value]) => `${key}=${key.endsWith('Color') && typeof value === 'string' ? drawioColour(value) : value}`).join(';') + ';';
const font = { fontFamily: FONT_FAMILY.split(',')[0]!, fontSize: 12, html: 0, whiteSpace: NODE_WHITE_SPACE, spacing: 0 };
const boxGeometry = (box: Box, origin: Point = [0, 0]) => element('mxGeometry', { x: box.x - origin[0], y: box.y - origin[1], width: box.w, height: box.h, as: 'geometry' });
/** The group of a node. The reader gives a node without one an empty group id. */
const groupOf = (input: InputDocument, node: string) => input.nodes[node]!.group || undefined;
/** The cells of the frames and the nodes in their paint order, and the parent of each link (`drawioTree`), from the drawn lines
 * and labels of the scene. */
function linkTree(input: InputDocument, geometry: Geometry, scene: ReturnType<typeof makeScene>) {
  const at = ([x, y]: Point) => ({ x, y }), lines = new Map(scene.links.map(l => [l.id, l.visible.map(at)]));
  const body = (kind: 'group' | 'node', b: Geometry['groups'][number] | Geometry['nodes'][number], parent: string | undefined): TreeBody =>
    ({ id: b.id, kind, ...(parent === undefined ? {} : { parent }), ...b.box, titleBox: b.label.box });
  return drawioTree({
    items: [...geometry.groups.map(g => body('group', g, g.parent)), ...geometry.nodes.map(n => body('node', n, groupOf(input, n.id)))],
    pins: scene.links.flatMap(l => (['from', 'to'] as const).map(end => ({ id: `${l.id}:${end}`, owner: ownerId(l.link[end]) }))),
    links: scene.links.map(l => ({ id: l.id, from: `${l.id}:from`, to: `${l.id}:to`, points: lines.get(l.id)!, box: l.labelBox })),
  }, lines, l => l.box);
}
export function renderDrawio(input: InputDocument, geometry: Geometry, routes?: RenderRoutes, options: RenderOptions = {}): string {
  const scene = makeScene(input, geometry, routes, options), paint = sheetPaint(input);
  // The root cell carries the layout file text, so that `import-drawio` can match the cells by id and keep what
  // the owner did not change, and the export options (`pg-legend`). drawio keeps the attributes of a UserObject when it
  // saves the file.
  // The root always carries the binding schema and the root `meta:`; the `pg-` keys come first, then the meta keys.
  const carried = options.layout === undefined ? {} : { 'pg-form': HAND_FORM, 'pg-layout': options.layout, 'pg-node-whitespace': NODE_WHITE_SPACE, 'pg-legend': options.legend === false ? 0 : 1 };
  const root = element('UserObject', { id: ROOT, label: '', 'pg-schema': BINDING_SCHEMA, ...carried, ...rootBinding(input) }, element('mxCell', {}));
  const shown = legendClasses(input);
  const bindings = authoredLinks(input), symbols = nodeSymbols(geometry.nodes.map(node => ({ id: node.id, class: shown(input.nodes[node.id]!.class), icon: input.nodes[node.id]!.icon })));
  const cells = [root, element('mxCell', { id: LAYER, parent: ROOT })];
  const origin = (parent?: string): Point => parent ? [scene.boxes.get(parent)!.x, scene.boxes.get(parent)!.y] : [-scene.offset[0], -scene.offset[1]];
  const pills = new Map(scene.ports.map(p => [p.id, p]));
  const links = scene.links.map(link => {
    /** The cell that an end attaches to, a pill or the owner of the end, with the place of the end on it. */
    const attach = (which: 'from' | 'to', point: Point) => {
      const end = link.link[which], port = endpointPort(end), pill = port === undefined ? undefined : pills.get(port);
      const box = pill?.box ?? link[which], place: Place = [fraction(point[0], box.x, box.w), fraction(point[1], box.y, box.h)];
      return { cell: pill ? `pg:port:${pill.id}` : ownerId(end), owner: ownerId(end), pill, place };
    };
    return { link, from: attach('from', link.visible[0]!), to: attach('to', link.visible.at(-1)!) };
  });
  const pointsOf = connectionPoints(links.flatMap(({ from, to }) => [from, to].flatMap(end => end.pill ? [] : [[end.owner, end.place] as const])));
  const tree = linkTree(input, geometry, scene);

  const group = (group: Geometry['groups'][number]) => {
    // The import reads the authored anchor from `align` and `verticalAlign`, so they come from the layout file and not from the place.
    const anchor = group.titleAnchor ?? { vertical: 'top', horizontal: 'left' }, { fontSize, weight = 400 } = scene.style.groupFont, title = group.label.box;
    const line = boxBaselines(measureText(group.label.text, { fontSize, weight }), title);
    cells.push(object(group.id, group.label.text, groupBinding(input, group.id), { vertex: 1, parent: group.parent ?? LAYER,
      style: style({ ...font, fontSize, fontStyle: weight === 700 ? 1 : 0, fontColor: PAINT.group.text,
        align: anchor.horizontal === 'centre' ? 'center' : anchor.horizontal, verticalAlign: anchor.vertical,
        spacingLeft: anchor.horizontal === 'left' ? title.x - group.box.x : 0,
        spacingRight: anchor.horizontal === 'right' ? group.box.x + group.box.w - title.x - title.w : 0,
        spacingTop: anchor.vertical === 'top' ? titleTop(fontSize, line.first, group.box.y) : 0,
        spacingBottom: anchor.vertical === 'bottom' ? titleBottom(line.last, group.box.y + group.box.h) : 0,
        rounded: 1, absoluteArcSize: 1, arcSize: 8, ...frame(true),
        fillColor: PAINT.group.fill, fillOpacity: 55, strokeColor: PAINT.group.stroke, strokeWidth: 1 }) }, boxGeometry(group.box, origin(group.parent))));
  };
  const node = (node: Geometry['nodes'][number]) => {
    const content = input.nodes[node.id]!, np = paint.node(content.class), { fontSize, weight = 400 } = scene.style.nodeFont, { box, label } = node;
    const start = node.textAlign === 'start', align = start ? 'left' : 'center';
    // The node owns the editable name, on the line that the SVG has for it. The description and the icon hang from the middle
    // of the node, or from its left side in a card.
    const line = boxBaselines(measureText(label.text, { fontSize, weight }), label.box), hang = { x: start ? 0 : 0.5, y: 0.5 };
    const { spacing } = namePlace(fontSize, (line.first + line.last) / 2 - box.y - box.h / 2,
      start ? { left: label.box.x - box.x } : { aside: label.box.x + label.box.w / 2 - box.x - box.w / 2 }, [0, 0]);
    cells.push(object(node.id, label.text, withTags(nodeBinding(input, { id: node.id, class: content.class, symbol: symbols.get(node.id) })), { vertex: 1, parent: groupOf(input, node.id) ?? LAYER,
      style: style({ ...font, fontSize, fontStyle: weight === 700 ? 1 : 0, rounded: 1, absoluteArcSize: 1, arcSize: 8, fillColor: np.fill, strokeColor: np.stroke, strokeWidth: HAND_STROKE_WIDTH.node,
        fontColor: np.text, align, verticalAlign: 'middle', ...spacing, ...NODE, points: pointsOf(node.id) }) }, boxGeometry(box, origin(groupOf(input, node.id)))));
    if (node.description) cells.push(element('mxCell', { id: `pg:description:${node.id}`, value: node.description.text, vertex: 1, parent: node.id,
      style: style({ ...font, fontSize: scene.style.descriptionFont.fontSize, fontStyle: scene.style.descriptionFont.weight === 700 ? 1 : 0, fillColor: 'none', strokeColor: 'none', fontColor: PAINT.node.description,
        align, verticalAlign: 'middle', ...PART }) }, anchoredGeometry(node.description.box, box, hang)));
    if (node.icon) cells.push(object(`pg:icon:${node.id}`, '', iconBinding(node.id), { vertex: 1, parent: node.id,
      style: style({ ...profileIconStyle(node.iconName ?? content.icon!, np.tile.fill, np.glyph, 'hand'), ...PART }) }, anchoredGeometry(node.icon, box, hang)));
  };
  const groups = new Map(geometry.groups.map(g => [g.id, g])), nodes = new Map(geometry.nodes.map(n => [n.id, n]));
  for (const { id, kind } of tree.order) if (kind === 'group') group(groups.get(id)!); else node(nodes.get(id)!);

  const identities = authoredPorts(input);
  for (const p of scene.ports) {
    const onGroup = input.groups[p.owner] !== undefined, pp = paint.port((input.groups[p.owner] ?? input.nodes[p.owner])!.class, p.port.class);
    const identity = identities.get(p.id.replace(/#1$/, ''));
    if (!identity) throw new Error(`A draw.io export found no binding for port ${p.id}`);
    const owner = scene.boxes.get(p.owner)!;
    cells.push(object(`pg:port:${p.id}`, p.port.label ?? p.port.name, portBinding(identity, p.port.class, p.side), { vertex: 1, parent: p.owner,
      style: style({ ...font, fontSize: p.fontSize ?? scene.style.portFont.fontSize, rounded: 1, absoluteArcSize: 1, arcSize: 4, fillColor: pp.fill, strokeColor: pp.stroke,
        fontColor: pp.text, opacity: pp.opacity * 100, dashed: pp.dash === 'none' ? 0 : 1, dashPattern: pp.dash, ...portTarget(p.side, onGroup), ...(p.turned ? { horizontal: 0 } : {}) }) },
      anchoredGeometry(p.box, owner, portAnchor({ ...p.box, side: p.side }, owner))));
  }
  const distance = (a: Point, b: Point) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  for (const { link, from, to } of links) {
    const lp = paint.link(link.link.class), rotated = link.labelBox?.rotation;
    // draw.io places the label at a fraction of the drawn edge; the clipped ends make it shorter, so the fraction is
    // measured again for the same checked label point.
    const total = link.points.slice(1).reduce((sum, p, i) => sum + distance(link.points[i]!, p), 0);
    const cut = link.startCut, drawn = total - cut - link.endCut;
    const relative = !link.labelPath && link.link.label && drawn > 0 ? 2 * ((link.label.relative + 1) / 2 * total - cut) / drawn - 1 : link.label.relative;
    // A square line with a corner is a connector whose runs a person drags as a whole, and draw.io draws it on its waypoints.
    // The router of draw.io gives a line with no corner or with a slanted run another path, so these are drawn as written.
    const runs = link.visible.slice(1).map((b, i) => [link.visible[i]!, b] as const), along = (axis: 0 | 1) => runs.every(([a, b]) => a[axis] === b[axis]);
    const square = !along(0) && !along(1) && runs.every(([a, b]) => a[0] === b[0] || a[1] === b[1]);
    const holder = tree.parents.get(link.id), corner = origin(holder);
    const waypoints = element('Array', { as: 'points' }, link.visible.slice(1, -1).map(([x, y]) => element('mxPoint', { x: x - corner[0], y: y - corner[1] })).join(''));
    const identity = bindings.get(link.id);
    // The scene takes its link ids from the same document, so a miss is a defect of the writer, not of the input.
    if (!identity) throw new Error(`A draw.io export found no binding for link ${link.id}`);
    // A pill marks the end of its link. At any other end of a node the connector paints the dot, in its own colour.
    const dot = (which: 'from' | 'to') => { const mark = scene.dots.find(d => d.id === `${link.id}:${which}`); return mark && 2 * mark.radius; };
    // A link with no class has the tag `default`, so a person can select and hide these links as one set.
    cells.push(object(link.id, rotated ? '' : link.link.label ?? '', withTags(linkBinding(identity, link.link.class), 'default'), { edge: 1, parent: holder ?? LAYER,
      source: from.cell, target: to.cell,
      // An edge label has no width in draw.io; with wrap it breaks after each word. Geometry measured one line.
      style: style({ ...font, whiteSpace: undefined, fontSize: RENDER_FONTS.link.fontSize, edgeStyle: square ? 'orthogonalEdgeStyle' : 'none', jettySize: square ? 0 : undefined,
        rounded: 0, ...endMark(dot('from'), 'start'), ...endMark(dot('to'), 'end'), strokeColor: lp.stroke, strokeWidth: HAND_STROKE_WIDTH.link, opacity: lp.opacity * 100,
        dashed: lp.dash ? 1 : 0, dashPattern: lp.dash, fixDash: 1, fontColor: PAINT.link.label, labelBackgroundColor: PAINT.background,
        ...pinned('exit', from.place), ...pinned('entry', to.place) }) },
      element('mxGeometry', { x: relative, y: 0, relative: 1, as: 'geometry' }, waypoints)));
    if (link.labelBox && rotated) {
      const box = link.labelBox;
      // drawio ignores rotation on an edge's own label; an editable edge-label child accepts it.
      cells.push(object(`pg:label:${link.id}`, link.link.label!, linkLabelBinding(identity.id), { vertex: 1, parent: link.id, connectable: 0,
        style: style({ ...font, fontSize: RENDER_FONTS.link.fontSize, shape: 'label', fillColor: 'none', strokeColor: 'none',
          fontColor: PAINT.link.label, labelBackgroundColor: PAINT.background, rotation: rotated, align: 'center', verticalAlign: 'middle' }) },
        element('mxGeometry', { x: relative, y: 0, width: box.w, height: box.h, relative: 1, as: 'geometry' },
          element('mxPoint', { x: -box.w / 2, y: -box.h / 2, as: 'offset' }))));
    }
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
      element('mxGraphModel', { ...EDITOR, page: 0, pageScale: 1, pageWidth: scene.width, pageHeight: scene.height, background: drawioColour(PAINT.background), grid: 0 },
        element('root', {}, cells.join(''))))) + '\n';
}
