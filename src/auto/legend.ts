import {ciscoBadge} from './cisco.js';
import {wirePath, pinPath, type SvgAppearance, type cellAppearance} from './appearance.js';
/**
 * The generated legend of an automatic drawing: a measured strip below the drawing that names the node symbols, the
 * port roles and the line styles the drawing really uses. It moves nothing. The caller draws the strip and uses the
 * returned canvas, which is the canvas of the drawing grown over the strip.
 */
import { authorClass } from '../render/classes.js';
import { iconPath } from '../render/icons.js';
import { NETWORK_LINK_CLASSES, NETWORK_NODE_CLASSES, NETWORK_PORT_ROLES, linkStyleClass, nodeClassStyle, washToken } from '../render/network-theme.js';
import { element, escapeText, num } from '../render/xml.js';
import { FONT_FAMILY, measureText } from '../text/index.js';
import { legendClasses } from '../class-style.js';
import { cellId, drawingBindings, drawingSource, type BindingDocument } from './bind.js';
import type { Paint } from './snack.js';
import type { Body, Drawing, Rect, Terminal, Wire } from './types.js';

/** Typography and spacing of the strip, as release 0.5.1 drew it. */
export const LEGEND = {
  fontSize: 9, fontWeight: 400 as const,
  /** Space between the lowest thing the drawing paints and the first legend row. */
  gap: 20,
  /** A symbol swatch is a small icon tile. */
  symbol: 12,
  /** A line swatch is a horizontal sample of the stroke. */
  line: 24,
  /** A port swatch is a sample port box. */
  portWidth: 26, portHeight: 10,
  swatchGap: 6, columnGap: 18, rowGap: 6,
} as const;

type Kind = 'symbol' | 'port' | 'line';
interface Ink { fill?: string; stroke: string; width: number; dash?: string | undefined; radius?: number; opacity?: number | undefined }
interface Entry {
  /** `symbol:<pg-symbol>`, `port:<role>` or `line:<class>`: the part of the cell ids after the cell kind. */
  id: string;
  kind: Kind;
  key: string;
  label: string;
  path?: string[];
  icon?: string | undefined;
  /** The colours of the icon tile and its glyph. */
  tile?: { fill: string; glyph: string };
  ink: Ink;
  swatch: { w: number; h: number };
  text: ReturnType<typeof measureText>;
  width: number;
  height: number;
  order: number;
}
interface Placed extends Entry { row: Rect; mark: Rect; caption: Rect }

const NAMES: Readonly<Record<Kind, Readonly<Record<string, string>>>> = {
  symbol: { provider: 'Provider', router: 'Router', tbr: 'Transit border router', rr: 'Route reflector' },
  line: { default: 'Default link', dotted: 'Dotted link', dashed: 'Dashed link', signal: 'Signal link' },
  port: { uplink: 'Uplink', downlink: 'Downlink', peer: 'Peer', mgmt: 'Mgmt', lag: 'Lag', loopback: 'Loopback' },
};
const TABLES: Readonly<Record<Kind, ReadonlyArray<readonly [string, unknown]>>> =
  { symbol: NETWORK_NODE_CLASSES, line: NETWORK_LINK_CLASSES, port: NETWORK_PORT_ROLES };
const DEFAULT_LINE = 'default';

/** The key of a node class in the legend: the profile class that paints the node, else the class as written. */
function symbolKey(value: string): string {
  const painted = washToken(value);
  return painted !== undefined && nodeClassStyle(painted) !== undefined ? painted : value;
}

/** One part of a legend id: `%`, `:` and every character XML cannot carry are spelled out. */
function token(value: string): string {
  let result = '';
  for (const character of value) {
    const code = character.codePointAt(0)!;
    const encode = character === '%' || character === ':'
      || code < 0x20 || code >= 0xd800 && code <= 0xdfff || code === 0xfffe || code === 0xffff;
    result += !encode ? character
      : code <= 0xff ? `%${code.toString(16).toUpperCase().padStart(2, '0')}`
        : `%u${code.toString(16).toUpperCase().padStart(4, '0')}`;
  }
  return result;
}

/** One line of text: a line break in a class name becomes a space. */
const oneLine = (text: string): string => text.replace(/\s*[\r\n]+\s*/g, ' ');
/** An embedded image has one colour for each mode: the light value of a `light-dark()` pair. */
const lightOf = (colour: string): string => /^light-dark\(([^,]+),/.exec(colour)?.[1] ?? colour;
/** An SVG dash list as draw.io and SVG both read it, or `undefined` for a solid line. */
const dashes = (value: string | undefined): string | undefined =>
  value === undefined || value.trim() === 'none' ? undefined : value.trim().split(/[\s,]+/).filter(Boolean).join(' ');
const style = (values: Record<string, string | number | undefined>): string =>
  Object.entries(values).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${typeof v === 'number' ? num(v) : v}`).join(';') + ';';
const FIXED = { movable: 0, resizable: 0, rotatable: 0, editable: 0, connectable: 0 } as const;

/** The icon a node shows: in a card tile, or above a stacked caption. */
const shownIcon = (b: Body): string | undefined => b.cardIcon ?? b.stackedIcon;

/**
 * The symbol, port-role and line variants the drawing really draws: profile classes in profile order, then the
 * other classes by first use. A node without a class gives no symbol. A link without a class gives the default line.
 * A named port gives one variant for each profile role of its class; a status or an unknown token paints no role.
 * The tap of a mesh bus is a link of the class of the bus, so the bus has its line.
 */
function variants(d: Drawing, palette: Paint, doc: BindingDocument | undefined): Entry[] {
  const found: Entry[] = [], seen = new Set<string>();
  const add = (kind: Kind, id: string, key: string, rest: Pick<Entry, 'ink' | 'swatch' | 'path'> & Partial<Pick<Entry, 'icon' | 'tile'>>): void => {
    if (seen.has(id)) return;
    seen.add(id);
    const label = oneLine(Object.hasOwn(NAMES[kind],key) ? NAMES[kind][key]! : key);
    const text = measureText(label, { fontSize: LEGEND.fontSize, weight: LEGEND.fontWeight });
    found.push({ id, kind, key, label, text, ...rest, order: found.length,
      width: rest.swatch.w + LEGEND.swatchGap + text.width, height: Math.max(rest.swatch.h, text.height) });
  };
  /** A sample port of a role on a node with no class, so the swatch has the paint of the role alone. */
  const samplePort = (role: string | undefined, owner: Body): Ink => {
    const pin = { id: '', owner: owner.id, kind: 'named', active: true, class: role, side: 'N', x: 0, y: 0, w: LEGEND.portWidth, h: LEGEND.portHeight } as Terminal;
    const ink = palette.pin(pin, owner);
    return { fill: ink.fill, stroke: ink.stroke, width: 1, dash: ink.dash, radius: ink.radius, opacity: ink.opacity };
  };
  const bound = drawingBindings(d, doc), shown = legendClasses(doc ?? {});
  for (const b of d.items) {
    if (b.kind !== 'node') continue;
    const symbol = bound.node(b).attributes['pg-symbol'];
    if (symbol === undefined) continue;
    const icon = shownIcon(b);
    // A node with an icon shows its class in the tile. A node with no icon shows it in the wash of its ports.
    add('symbol', `symbol:${symbol}`, symbolKey(shown(b.class)!), {
      swatch: { w: LEGEND.symbol, h: LEGEND.symbol }, icon,
      ...(icon === undefined ? { ink: samplePort(undefined, b) } : { ink: { stroke: 'none', width: 0 }, tile: { fill: palette.tile(b), glyph: palette.glyph } }),
    });
  }
  const plain = { id: '', kind: 'node', title: { text: '', font: 12, weight: 700, lineHeight: 0, w: 0, h: 0 }, margin: 0,
    x: 0, y: 0, w: 0, h: 0, titleBox: { x: 0, y: 0, w: 0, h: 0 } } as Body;
  const tokens = (t: Terminal) => new Set((t.class ?? '').split(/\s+/));
  const nodes = new Set(d.items.filter(b => b.kind === 'node').map(b => b.id));
  // One row stands for a role on every owner. Its sample takes the paint path of a node when a node uses the role, else
  // of a group, so the order of the ports does not matter.
  const onNode = new Set(d.pins.flatMap(t => t.kind === 'named' && nodes.has(t.owner) ? [...tokens(t)] : []));
  for (const t of d.pins) {
    if (t.kind !== 'named') continue;
    for (const role of tokens(t)) {
      if (!Object.hasOwn(NAMES.port, role)) continue;
      add('port', `port:${token(role)}`, role, { swatch: { w: LEGEND.portWidth, h: LEGEND.portHeight }, ink: samplePort(role, plain), path:pinPath({...t,class:role},onNode.has(role) ? plain : {...plain,kind:'group'}) });
    }
  }
  for (const w of d.links) {
    const text = shown(w.class);
    const key = linkStyleClass(authorClass(text)) ?? (text !== undefined && /\S/.test(text) ? text : DEFAULT_LINE);
    // The sample has the paint of the class: not the heavier primary stroke and not a tracing colour of one link.
    const sample: Wire = { ...w, primary: false };
    delete sample.trace;
    const ink = palette.cable(sample);
    add('line', `line:${token(key)}`, key, {
      path:wirePath(sample),swatch: { w: LEGEND.line, h: Math.max(ink.width, 2) }, ink: { stroke: ink.stroke, width: ink.width, dash: dashes(ink.dash) },
    });
  }
  const rank = (entry: Entry): number => {
    const index = TABLES[entry.kind].findIndex(([name]) => name === entry.key);
    return index < 0 ? Infinity : index;
  };
  const group: Kind[] = ['symbol', 'port', 'line'];
  return found.sort((a, b) => group.indexOf(a.kind) - group.indexOf(b.kind) || rank(a) - rank(b) || a.order - b.order);
}

/**
 * A legend exists when it says something the drawing does not: more than one symbol, more than one line style,
 * more than one port role, or one port role beside any other variant.
 */
function required(entries: readonly Entry[]): boolean {
  const count = (kind: Kind) => entries.filter(entry => entry.kind === kind).length;
  const symbols = count('symbol'), lines = count('line'), ports = count('port');
  return symbols > 1 || lines > 1 || ports > 1 || (ports === 1 && symbols + lines > 0);
}

/** The box of everything the drawing paints, without the padding of the canvas. */
function painted(d: Drawing): Rect | undefined {
  const boxes: Rect[] = [...d.items, ...d.pins, ...(d.titleBox ? [d.titleBox] : []),
    ...d.links.flatMap(w => [...(w.labelBox ? [w.labelBox] : []), ...w.points.map(p => ({ x: p.x, y: p.y, w: 0, h: 0 }))])];
  if (!boxes.length) return undefined;
  const x = Math.min(...boxes.map(b => b.x)), y = Math.min(...boxes.map(b => b.y));
  return { x, y, w: Math.max(...boxes.map(b => b.x + b.w)) - x, h: Math.max(...boxes.map(b => b.y + b.h)) - y };
}

/** Rows of entries, left to right, wrapped at the width of the drawing. One entry that is wider has its own row. */
function place(entries: readonly Entry[], content: Rect): Placed[] {
  const limit = Math.max(content.w, ...entries.map(entry => entry.width));
  const rows: Entry[][] = [];
  let row: Entry[] = [], used = 0;
  for (const entry of entries) {
    const advance = row.length ? LEGEND.columnGap + entry.width : entry.width;
    if (row.length && used + advance > limit + 1e-6) { rows.push(row); row = [entry]; used = entry.width; continue; }
    row.push(entry);
    used += advance;
  }
  if (row.length) rows.push(row);
  const placed: Placed[] = [];
  let y = content.y + content.h + LEGEND.gap;
  for (const current of rows) {
    const height = Math.max(...current.map(entry => entry.height));
    let x = content.x;
    for (const entry of current) {
      placed.push({ ...entry,
        row: { x, y, w: entry.width, h: height },
        mark: { x, y: y + (height - entry.swatch.h) / 2, w: entry.swatch.w, h: entry.swatch.h },
        caption: { x: x + entry.swatch.w + LEGEND.swatchGap, y: y + (height - entry.text.height) / 2, w: entry.text.width, h: entry.text.height } });
      x += entry.width + LEGEND.columnGap;
    }
    y += height + LEGEND.rowGap;
  }
  return placed;
}

const glyphPath = (icon: string, stroke: string): string => element('path', { d: iconPath(icon), fill: 'none', stroke,
  'stroke-width': 1.7, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });

function svgEntry(entry: Placed, palette: Paint, css?:SvgAppearance): string {
  const custom=entry.path && css?.attrs(entry.path);
  const { mark, caption, ink } = entry;
  let swatch: string;
  if (entry.kind === 'line') {
    const y = mark.y + mark.h / 2;
    // The class of a cable, so the print rules of the sheet reach the sample too.
    swatch = element('line', { class: 'pg-legend-swatch pg-cable', 'data-class': entry.key, x1: mark.x, y1: y, x2: mark.x + mark.w, y2: y,
      fill: 'none', stroke: ink.stroke, 'stroke-width': ink.width, 'stroke-dasharray': ink.dash, ...custom });
  } else if (entry.tile) {
    swatch = element('g', { class: 'pg-legend-swatch', transform: `translate(${num(mark.x)} ${num(mark.y)}) scale(${num(mark.w / 24)})` },
      element('rect', { width: 24, height: 24, rx: 4, fill: entry.tile.fill })
      + element('g', { transform: 'translate(3 3) scale(0.75)' }, glyphPath(entry.icon!, entry.tile.glyph)));
  } else {
    const box = element('rect', { x: mark.x, y: mark.y, width: mark.w, height: mark.h, rx: ink.radius || undefined,
      fill: ink.fill, stroke: ink.stroke, 'stroke-width': ink.width, 'stroke-dasharray': ink.dash, ...custom });
    // The class of a port, so the print rules of the sheet reach a role sample too.
    swatch = entry.kind === 'port'
      ? element('g', { class: 'pg-legend-swatch pg-port', 'data-active': 'true', 'data-class': entry.key, opacity: ink.opacity }, box)
      : element('g', { class: 'pg-legend-swatch' }, box);
  }
  const inset = (entry.text.lineHeight - (entry.text.ascent + entry.text.descent)) / 2 + entry.text.ascent;
  const text = element('text', { x: caption.x, y: caption.y + inset, 'font-family': FONT_FAMILY, 'font-size': LEGEND.fontSize,
    'font-weight': LEGEND.fontWeight, fill: palette.title, 'xml:space': 'preserve' }, escapeText(entry.label));
  return element('g', { class: 'pg-legend-row', 'data-id': entry.id, 'data-kind': entry.kind }, swatch + text);
}

function drawioEntry(entry: Placed, legend: Rect, palette: Paint, icons?:string, css?:ReturnType<typeof cellAppearance>): string {
  const custom=entry.path && css?.(entry.path);
  const { row, mark, ink } = entry;
  // The id of a symbol row ends with the `pg-symbol` of its nodes, which is escaped for a cell id already.
  const id = (kind: string): string => entry.kind === 'symbol' ? `pg-${kind}~${entry.id}` : cellId(kind, entry.id);
  const relative = (r: Rect, origin: Rect) => element('mxGeometry', { x: r.x - origin.x, y: r.y - origin.y, width: r.w, height: r.h, as: 'geometry' });
  // A row is one cell: the name is its label and the swatch is inside it, so the row moves and reads as a row.
  const cells = [element('mxCell', { id: id('legendRow'), value: entry.label, vertex: 1, parent: cellId('legend'), connectable: 0,
    style: style({ fillColor: 'none', strokeColor: 'none', points: '[]', align: 'left', verticalAlign: 'middle', whiteSpace: 'nowrap',
      overflow: 'visible', html: 0, spacing: 0, spacingLeft: mark.w + LEGEND.swatchGap,
      fontFamily: FONT_FAMILY.split(',')[0]!, fontSize: LEGEND.fontSize, fontStyle: 0, fontColor: palette.title }) }, relative(row, legend))];
  const swatch = (values: Record<string, string | number | undefined>) => cells.push(element('mxCell', {
    id: id('legendSwatch'), vertex: 1, parent: id('legendRow'), style: style({ ...values, ...custom, points: '[]', ...FIXED }) }, relative(mark, row)));
  const dashed = ink.dash === undefined ? {} : { dashed: 1, dashPattern: ink.dash, fixDash: 1 };
  if (entry.kind === 'line') swatch({ shape: 'line', strokeColor: ink.stroke, strokeWidth: ink.width, ...dashed });
  else if (entry.tile) {
    const native=icons==='cisco19' && ciscoBadge(entry.icon!,mark,entry.tile.fill,entry.tile.glyph);
    if(native) {
      if(native.backdrop) cells.push(element('mxCell',{id:id('legendTile'),vertex:1,parent:id('legendRow'),
        style:style({...native.backdrop,...FIXED})},relative(mark,row)));
      cells.push(element('mxCell',{id:id('legendSwatch'),vertex:1,parent:id('legendRow'),
        style:style({...native.shape,...FIXED})},relative(native.box,row)));
      return cells.join('');
    }
    // One image for the tile and its glyph, in the light colours, as the node tiles of the file are.
    const image = element('svg', { xmlns: 'http://www.w3.org/2000/svg', width: 24, height: 24, viewBox: '0 0 24 24' },
      element('rect', { width: 24, height: 24, rx: 4, fill: lightOf(entry.tile.fill) })
      + element('g', { transform: 'translate(3 3) scale(0.75)' }, glyphPath(entry.icon!, lightOf(entry.tile.glyph))));
    swatch({ shape: 'image', image: 'data:image/svg+xml,' + encodeURIComponent(image), imageAspect: 0 });
  } else {
    swatch({ ...(ink.radius ? { rounded: 1, absoluteArcSize: 1, arcSize: 2 * ink.radius } : { rounded: 0 }),
      fillColor: ink.fill, strokeColor: ink.stroke, strokeWidth: ink.width, ...dashed,
      opacity: ink.opacity === undefined ? undefined : ink.opacity * 100 });
  }
  return cells.join('');
}

/**
 * The legend of a drawing in the colours of `palette`. `svg` is in the coordinates of the drawing. `drawio` is a
 * list of cells for the diagram layer, measured from the top-left corner of `d.canvas`. `canvas` is the canvas of
 * the drawing grown over the strip, with the padding the drawing has. A drawing that needs no legend gives its own
 * canvas and two empty strings.
 */
export function legend(d: Drawing, palette: Paint, icons?:string, css?:SvgAppearance|ReturnType<typeof cellAppearance>, doc:BindingDocument|undefined=drawingSource(d)): { canvas: Rect; svg: string; drawio: string } {
  const none = { canvas: d.canvas, svg: '', drawio: '' };
  const entries = variants(d, palette, doc), content = painted(d);
  if (!content || !required(entries)) return none;
  const placed = place(entries, content);
  const x = content.x, y = Math.min(...placed.map(entry => entry.row.y));
  const box: Rect = { x, y, w: Math.max(...placed.map(entry => entry.row.x + entry.row.w)) - x,
    h: Math.max(...placed.map(entry => entry.row.y + entry.row.h)) - y };
  // The strip keeps the padding the canvas has below and right of the drawing.
  const right = Math.max(0, d.canvas.x + d.canvas.w - (content.x + content.w));
  const below = Math.max(0, d.canvas.y + d.canvas.h - (content.y + content.h));
  const canvas: Rect = { x: d.canvas.x, y: d.canvas.y,
    w: Math.max(d.canvas.w, box.x + box.w + right - d.canvas.x), h: Math.max(d.canvas.h, box.y + box.h + below - d.canvas.y) };
  const svg = element('g', { class: 'pg-legend' }, placed.map(entry => svgEntry(entry, palette,typeof css==='function'?undefined:css)).join(''));
  const drawio = element('mxCell', { id: cellId('legend'), vertex: 1, parent: cellId('layer', 'diagram'), connectable: 0,
    style: style({ fillColor: 'none', strokeColor: 'none', container: 1, collapsible: 0, recursiveResize: 0, points: '[]' }) },
    element('mxGeometry', { x: box.x - d.canvas.x, y: box.y - d.canvas.y, width: box.w, height: box.h, as: 'geometry' }))
    + placed.map(entry => drawioEntry(entry, box, palette,icons,typeof css==='function'?css:undefined)).join('');
  return { canvas, svg, drawio };
}
