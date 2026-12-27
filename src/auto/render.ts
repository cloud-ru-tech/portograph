import { svgPort, SVG_BINDING_SCHEMA } from '../render/svg-port.js';
import { frameEnds, laneCounts, onFrame } from '../attachment.js';
import { labelArea, validLabelRun } from './link-labels.js';
import { endPoint, isDot, isOuterEnd, knownOuterEnds, nameOutline, onLinkSide, outerEndFaults, takesOuterEnd, turnedLabel, visiblePath, visibleTerminal, withoutMidpoints } from './terminal.js';
import {ciscoBadge} from './cisco.js';
import {bodyPath,pinPath,wirePath,svgAppearance,cellAppearance,type SvgAppearance} from './appearance.js';
/**
 * All local layout methods share this renderer. Objects keep their measured
 * positions. SVG and PNG draw clearance-checked bends. draw.io gets the corners
 * and rounds them with the same clearance.
 */
import { edgeText, namePlace, portSpacing, portTextStyle } from '../render/port-text.js';
import { checkRasterSize } from '../render/raster.js';
import { svgBackground } from '../render/svg-background.js';
import { Resvg } from '@resvg/resvg-js';
import { FONT_FAMILY, measureText } from '../text/index.js';
import { element, escapeText, num } from '../render/xml.js';
import type { Body, Caption, Drawing, Point, Rect, Terminal, Wire } from './types.js';

import { paint, mediaStyles, type Paint, type AutoTheme } from './snack.js';
import { ICON_TILE, iconPath } from '../render/icons.js';
import { profileIconStyle } from '../render/icon-stencil.js';
import { legend } from './legend.js';
import { content, sizedName, startInset, textLines } from './name-box.js';
import { NOTE_FONT } from './network.js';
import { compactLabel, knownLabelStyle } from './port-label.js';
import { cableWidth } from './strokes.js';
import { keepsTurn, onFace } from './place.js';
import { drawioTree } from './link-parents.js';
import { fadedColour } from '../render/drawio-colour.js';
import { drawioCorners, smoothCables, type SmoothPath } from './smooth.js';
import { refuseMetaSelection, svgMeta, type MetaAttributes } from './svg-meta.js';
import { isMeshTap } from './mesh.js';
import { cellId, drawingBindings, exportSource, withTooltip, type Binding, type BindingDocument } from './bind.js';
import { linkLabelBinding, withTags } from '../drawio-binding.js';

/** Tolerance in pixels for the geometric contract checks. */
const EPSILON = 0.5;

/** The version of the native SVG binding contract (docs/svg-binding-contract.md) that the SVG export writes. */
export { SVG_BINDING_SCHEMA };

export interface ExportOptions {
  legend?: boolean;
  title?: boolean;
  icons?: 'profile' | 'cisco19';
  /**
   * SVG only. The user `meta:` keys that the export writes as `data-meta-<key>` (docs/svg-binding-contract.md,
   * section 5). Absent or empty: the export writes no metadata. It is an array of strings; any other value, and a key
   * that is not a valid meta key, is refused with an error. The draw.io export always writes all `meta:`, and a PNG
   * holds no attributes: `renderAutoDrawio`, `drawio` and `renderAutoPng` refuse a selection that is not empty.
   */
  meta?: readonly string[];
}

function footer(d:Drawing,palette:Paint,options:ExportOptions,css?:SvgAppearance|ReturnType<typeof cellAppearance>,doc?:BindingDocument) {
  return options.legend===false ? {canvas:d.canvas,svg:'',drawio:''} : legend(d,palette,options.icons,css,doc);
}

/** The canvas of the SVG export: its root `width` and `height`, legend and title included. */
export const svgCanvas = (d: Drawing, theme: AutoTheme = 'auto', options: ExportOptions = {}, doc?: BindingDocument): Rect =>
  footer(d, paint(theme, 'svg'), options, undefined, doc).canvas;

interface Index {
  items: Map<string, Body>;
  pins: Map<string, Terminal>;
  depth: Map<string, number>;
}

const center = (r: Rect): Point => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
const near = (a: number, b: number) => Math.abs(a - b) <= EPSILON;

/** Contract violations that make a drawing unsafe to render. Empty when the drawing is consistent. */
export function drawingProblems(d: Drawing): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  const claim = (id: string, what: string) => {
    const key = what + ':' + id;
    if (seen.has(key)) problems.push(`duplicate ${what} id ${id}`);
    seen.add(key);
  };
  for (const item of d.items) claim(item.id, 'item');
  for (const pin of d.pins) claim(pin.id, 'terminal');
  for (const wire of d.links) claim(wire.id, 'cable');
  const items = new Map(d.items.map(i => [i.id, i]));
  const pins = new Map(d.pins.map(p => [p.id, p]));
  for (const item of d.items) {
    if (item.titleHalo !== undefined && (item.titleHalo !== true || item.kind !== 'group'))
      problems.push(`item ${item.id} has a title halo but is not a group`);
    if (item.parent === undefined) continue;
    const parent = items.get(item.parent);
    if (!parent) problems.push(`item ${item.id} has unknown parent ${item.parent}`);
    else if (parent.kind !== 'group') problems.push(`item ${item.id} has parent ${item.parent} that is not a group`);
  }
  let cycle = false;
  for (const item of d.items) {
    const path = new Set<string>([item.id]);
    for (let p = item.parent; p !== undefined; p = items.get(p)?.parent) {
      if (path.has(p)) { problems.push(`item ${item.id} is in a parent cycle`); cycle = true; break; }
      path.add(p);
    }
  }
  for (const pin of d.pins) {
    const owner = items.get(pin.owner);
    if (pin.textRotation !== undefined && (pin.textRotation !== -90 || pin.kind !== 'named'))
      problems.push(`invalid rotation for terminal ${pin.id}`);
    if (pin.turn !== undefined && (pin.turn !== 'always' || pin.kind !== 'named' || !keepsTurn(pin, pin.side)))
      problems.push(`terminal ${pin.id} does not keep the turn of its class`);
    if (!knownLabelStyle(pin.labelStyle)) problems.push(`unknown label style for terminal ${pin.id}`);
    if (!owner) { problems.push(`terminal ${pin.id} has unknown owner ${pin.owner}`); continue; }
    if (pin.kind === 'frame' && !onFrame(owner)) problems.push(`frame terminal ${pin.id} is not on a group`);
    if (!onFace(pin, owner, EPSILON)) problems.push(`terminal ${pin.id} is not on the ${pin.side} edge of ${pin.owner}`);
  }
  // No link has a direction in a loop of groups, so nothing can say where its ends stand.
  if (cycle) return problems;
  // The lanes of each terminal, counted from the cables themselves: an outer end needs a
  // named port with at most one link on each side, whatever its `fan` says (R5).
  const lanes = laneCounts(d.items, d.pins, d.links), ends = frameEnds(d.items);
  for (const wire of d.links) {
    if (wire.points.length < 2) { problems.push(`cable ${wire.id} has fewer than two points`); continue; }
    if (!knownOuterEnds(wire.outerEnds)) problems.push(`cable ${wire.id} has unknown outer ends`);
    for (const [end, id, far, k] of [[wire.points[0]!, wire.from, wire.to, 0], [wire.points.at(-1)!, wire.to, wire.from, 1]] as const) {
      const pin = pins.get(id);
      if (!pin) { problems.push(`cable ${wire.id} has unknown terminal ${id}`); continue; }
      const other = pins.get(far);
      const t = onLinkSide(pin, !!other && ends.inward(pin, other)), outer = isOuterEnd(wire, k), c = endPoint(t, wire, k);
      if (outer && !(takesOuterEnd(pin) && lanes.get(id) === 1)) problems.push(`cable ${wire.id} has an outer end on terminal ${id}, which is not a named port with at most one link on each side`);
      if (!near(end.x, c.x) || !near(end.y, c.y)) problems.push(`cable ${wire.id} does not end at the ${outer ? 'outer midpoint' : 'centre'} of terminal ${id}`);
      else if (outer) for (const fault of outerEndFaults(t, k ? [...wire.points].reverse() : wire.points))
        problems.push(`cable ${wire.id} ${{ departure: 'does not leave the outer edge of', reversal: 'reverses within its lead from', name: 'enters the name of' }[fault]} terminal ${id}`);
    }
    if (wire.labelSegment!==undefined) {
      const area=labelArea(wire);
      if (!area || !validLabelRun(wire,area)) problems.push(`invalid label segment for cable ${wire.id}`);
    }
    if (wire.dash !== undefined && dashList(wire.dash) === undefined) problems.push(`cable ${wire.id} has an invalid dash list`);
  }
  return problems;
}

function index(d: Drawing): Index {
  const problems = drawingProblems(d);
  if (problems.length) throw new Error(`Cannot render drawing: ${problems.join('; ')}`);
  const items = new Map(d.items.map(i => [i.id, i]));
  const depth = new Map<string, number>();
  const level = (id: string): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    const parent = items.get(id)!.parent;
    const value = parent === undefined ? 0 : level(parent) + 1;
    depth.set(id, value);
    return value;
  };
  for (const item of d.items) level(item.id);
  return { items, pins: new Map(d.pins.map(p => [p.id, visibleTerminal(p)])), depth };
}

/** An SVG dash list (`4 2`, `4,2`) as space-separated non-negative numbers, or undefined if malformed. */
function dashList(value: string): string | undefined {
  const trimmed = value.trim();
  if (trimmed === 'none') return 'none';
  const parts = trimmed.split(/[\s,]+/).filter(Boolean);
  if (!parts.length) return undefined;
  const numbers = parts.map(Number);
  if (numbers.some(n => !Number.isFinite(n) || n < 0) || numbers.every(n => n === 0)) return undefined;
  return numbers.map(num).join(' ');
}

/** Parents before children, nodes after groups, so that every frame sits behind its content. */
function paintOrder(d: Drawing, ix: Index): Body[] {
  return [...d.items].sort((a, b) =>
    (Number(b.kind === 'group') - Number(a.kind === 'group')) || ix.depth.get(a.id)! - ix.depth.get(b.id)!);
}

/** A dot is the circle inscribed in the terminal box, around the same centre. */
function dotBox(t: Terminal): Rect {
  const c = center(t), d = Math.min(t.w, t.h);
  return { x: c.x - d / 2, y: c.y - d / 2, w: d, h: d };
}
// ---------------------------------------------------------------- SVG

/** Whether a description or a link label has the present font. The 11 px link label of an old layout has not. */
const isNote = (c: Caption) => c.font === NOTE_FONT.size && c.weight === NOTE_FONT.weight;

/** Multiline text centred in a box, with the lines of `textLines`. */
function textBlock(caption: Caption, box: Rect, fill: string, extra: Record<string, string | number | undefined> = {}, tight = false): string {
  const c = center(box), { lines, baselines } = textLines(caption, c.y, tight);
  const x = extra['text-anchor']==='start' ? box.x+startInset : c.x;
  const spans = lines.map((line, i) => element('tspan', { x, y: baselines[i]! }, escapeText(line))).join('');
  return element('text', {
    'font-family': FONT_FAMILY, 'font-size': caption.font, 'font-weight': caption.weight,
    'text-anchor': 'middle', fill, 'xml:space': 'preserve', ...extra,
  }, spans);
}

const tooltip = (text: string | undefined) => text === undefined ? '' : element('title', {}, escapeText(text));

function glyph(b:Body,ink:Paint) {
  return element('rect',{width:ICON_TILE.size,height:ICON_TILE.size,rx:ICON_TILE.radius,fill:ink.tile(b)})+
    element('path',{d:iconPath((b.cardIcon??b.stackedIcon)!),transform:`translate(${ICON_TILE.inset} ${ICON_TILE.inset}) scale(${ICON_TILE.scale})`,
      fill:'none',stroke:ink.glyph,'stroke-width':ICON_TILE.strokeWidth,'stroke-linejoin':'round'});
}

/** The reserved strip keeps unrelated cables clear of the label and bar.
 * The editable joints on its edges connect to the bar with short stems. */
function meshParts(b: Body, pins: Terminal[]): Rect[] {
  const y = center(b).y, left = b.titleBox.x + b.titleBox.w + 6;
  return [
    {x:left, y:y-1.5, w:b.x+b.w-left, h:3},
    ...pins.filter(p => p.owner === b.id).map(p => ({
      x:center(p).x-0.8, y:Math.min(y,center(p).y), w:1.6, h:b.h/2,
    })),
  ];
}

function svgBody(b: Body, depth: number, pins: Terminal[], palette: Paint, css:SvgAppearance, meta: MetaAttributes): string {
  if (b.mesh) {
    const bar = meshParts(b,pins).map(r => element('rect', {
      x:r.x, y:r.y, width:r.w, height:r.h, fill:palette.mesh,
    })).join('');
    return element('g', {class:'pg-mesh', 'data-pg-kind':'bus', 'data-id':b.id, 'data-parent':b.parent, 'data-class':b.class,
      'data-members':JSON.stringify(b.mesh), ...meta}, bar + textBlock(b.title,b.titleBox,palette.mesh));
  }
  const group = b.kind === 'group';
  const {box,tile,subtitle}=content(b);
  const alignment=b.contentStyle==='card' ? {'text-anchor':'start'} : {};
  const icon=tile?element('g',{class:'pg-tile',transform:'translate('+tile.x+' '+tile.y+') scale('+num(tile.w/ICON_TILE.size)+')'},glyph(b,palette)):'';
  const face=palette.box(group,depth);
  const shape = element('rect', {
    x: b.x, y: b.y, width: b.w, height: b.h, rx: face.radius,
    'stroke-dasharray':b.duoId?'5 3':undefined,
    fill:face.fill, stroke:face.stroke, 'stroke-width':face.width, ...css.attrs(bodyPath(b)),
  });
  return element('g', {
    class: b.duoId ? 'pg-duo' : group ? 'pg-group' : 'pg-node',
    'data-pg-kind': b.duoId ? 'duo' : group ? 'group' : 'node', 'data-id': b.duoId??b.id, 'data-parent': b.parent,
    'data-role': b.role, 'data-class': b.class, 'data-icon': b.icon, ...meta,
  }, shape + icon + (b.title.text && !b.titleHalo ? textBlock(b.title, box, palette.title,{...alignment,...css.attrs(bodyPath(b,true))}) : '')
    + (b.description && subtitle ? textBlock(b.description,subtitle,palette.secondary,{class:'pg-description',...alignment,...css.attrs([...bodyPath(b).slice(0,2),'node-description'])},isNote(b.description)) : ''));
}

function svgTerminal(t: Terminal, owner: Body, palette: Paint, css:SvgAppearance, meta: MetaAttributes): string {
  const ink = palette.pin(t,owner), c = center(t);
  const data = { ...svgPort(t), ...meta };
  if (isDot(t)) {
    return element('g', { class: 'pg-terminal pg-dot', ...data },
      element('circle', { cx: c.x, cy: c.y, r: Math.min(t.w, t.h) / 2, fill: ink.fill, stroke: ink.stroke, 'stroke-width': 1 })
      + tooltip(t.label?.text));
  }
  const box = element('rect', { x: t.x, y: t.y, width: t.w, height: t.h, rx: ink.radius || undefined,
    'stroke-dasharray':ink.dash, fill: ink.fill, stroke: ink.stroke, 'stroke-width': nameOutline, ...css.attrs(pinPath(t,owner)) });
  const label = t.label === undefined ? '' : turnedLabel(t)
    ? textBlock(t.label, { x: c.x - t.h / 2, y: c.y - t.w / 2, w: t.h, h: t.w }, ink.text, { ...css.attrs(pinPath(t,owner,true)), transform: `rotate(-90 ${num(c.x)} ${num(c.y)})` }, compactLabel(t))
    : textBlock(t.label, t, ink.text,css.attrs(pinPath(t,owner,true)), compactLabel(t));
  return element('g', { class: 'pg-terminal pg-port', 'data-class':t.class, opacity:css.attrs(pinPath(t,owner)).opacity===undefined ? ink.opacity : undefined, ...data }, box + label);
}

/** `tap` marks a piece of a mesh bus: it stands for no single link, so its kind is not `link`. */
function svgWire(w: Wire, tap: boolean, palette: Paint, css:SvgAppearance, meta: MetaAttributes, path?: SmoothPath): string {
  const ink = palette.cable(w), dash = ink.dash === undefined ? undefined : dashList(ink.dash);
  const xy = (p: Point) => num(p.x)+','+num(p.y);
  const geometry = path
    ? {d:path.steps.map(({to,via,arc},i)=>{
        if (arc) return 'A'+num(arc.radius)+','+num(arc.radius)+' 0 0 '+arc.sweep+' '+xy(to);
        if (via) return 'C'+xy(via)+' '+xy(via)+' '+xy(to);
        return (i?'L':'M')+xy(to);
      }).join(' ')}
    : {points:w.points.map(xy).join(' ')};
  return element(path ? 'path' : 'polyline', {
    class: w.primary ? 'pg-cable pg-primary' : 'pg-cable', 'data-pg-kind': tap ? 'bus-tap' : 'link', 'data-id': w.id, 'data-from': w.from, 'data-to': w.to, 'data-class': w.class,
    ...geometry,
    fill: 'none', stroke: ink.stroke, 'stroke-width': ink.width, 'stroke-linejoin': 'round',
    // An explicit "none" also excludes the cable from the print CSS fallback.
    'stroke-dasharray': dash, ...css.attrs(wirePath(w)), ...meta,
  }, tooltip(w.label?.text));
}

function svgWireLabel(w: Wire, palette: Paint, css:SvgAppearance): string {
  if (!w.label || !w.labelBox) return '';
  const box=labelArea(w)!, c=center(box);
  return element('g', { class: 'pg-cable-label', 'data-pg-kind': 'link-label', 'data-cable': w.id,
    transform: box.rotation ? `rotate(${num(box.rotation)} ${num(c.x)} ${num(c.y)})` : undefined },
    element('rect', { class: 'pg-cable-chip', x: box.x, y: box.y, width: box.w, height: box.h, rx: 2, fill: palette.chip })
    + textBlock(w.label, box, w.primary ? palette.title : palette.label,css.attrs(wirePath(w,true)),isNote(w.label)));
}

/**
 * The SVG file, with the native binding contract of schema 1 (docs/svg-binding-contract.md). `doc` is the topology of
 * the drawing. The `meta` option and the legend read it, and without it the record of `bindDrawing` is used.
 */
export function renderAutoSvg(d: Drawing, theme: AutoTheme='auto', options:ExportOptions={}, source?: BindingDocument): string {
  const doc=exportSource(d,source);
  const palette=paint(theme,'svg');
  const meta=svgMeta(d,options.meta,doc), none:MetaAttributes={};
  const css=svgAppearance(doc?.css,theme);
  const ix = index(d), strip=footer(d,palette,options,css,doc), c=strip.canvas;
  // The root carries the document background: no element is drawn only to be a background (see mediaStyles).
  const parts: string[] = theme==='auto' ? [element('style',{},mediaStyles(d.pins.some(compactLabel)))] : [];
  if (options.title!==false && d.title && d.titleBox) parts.push(element('g', { class: 'pg-title' }, textBlock(d.title, d.titleBox, palette.title)));
  for (const b of paintOrder(d, ix)) parts.push(svgBody(b, ix.depth.get(b.id)!, d.pins, palette,css,meta?.body(b)??none));
  // Ordinary cables first, so that primary paths stay on top where they cross.
  const wires = [...d.links].sort((a, b) => Number(a.primary) - Number(b.primary));
  const curves = palette.classic ? undefined : smoothCables(d);
  const tap = (w: Wire) => isMeshTap(w, ix.pins, ix.items);
  parts.push(element('g', { class: 'pg-cables' }, wires.map(w=>svgWire(w,tap(w),palette,css,meta?.link(w)??none,curves?.get(w))).join('')));
  parts.push(element('g', { class: 'pg-terminals' }, Array.from(ix.pins.values(),t=>svgTerminal(t,ix.items.get(t.owner)!,palette,css,meta?.port(t)??none)).join('')));
  parts.push(element('g', { class: 'pg-cable-labels' }, wires.map(w=>svgWireLabel(w,palette,css)).join('')));
  // A haloed title paints last, bound to its group. The halo is the fill the
  // group box gets (author style included) and covers the width of the widest
  // cable, a primary one, on either side of the glyphs.
  for(const b of paintOrder(d, ix)) if(b.titleHalo && b.title.text) {
    const fill={fill:palette.box(true,ix.depth.get(b.id)!).fill,...css.attrs(bodyPath(b))}.fill;
    parts.push(element('g',{class:'pg-group-title','data-pg-kind':b.duoId?'duo-title':'group-title','data-of':b.duoId??b.id},
      textBlock(b.title,b.titleBox,palette.title,{...css.attrs(bodyPath(b,true)),
        stroke:fill,'stroke-width':2*cableWidth(true),'stroke-linejoin':'round','paint-order':'stroke'})));
  }
  parts.push(strip.svg);
  if(css.styles.length) parts.push(element('style',{},escapeText(css.styles.join(''))));
  return element('svg', {
    class: theme==='auto' ? 'pg-snack' : undefined, 'data-pg-schema': SVG_BINDING_SCHEMA,
    xmlns: 'http://www.w3.org/2000/svg', width: c.w, height: c.h,
    viewBox: `${num(c.x)} ${num(c.y)} ${num(c.w)} ${num(c.h)}`,
    'font-kerning': 'none', 'font-variant-ligatures': 'none', style: 'background:' + palette.background, ...meta?.root,
  }, parts.join('')) + '\n';
}

// ---------------------------------------------------------------- PNG

export function renderAutoPng(d: Drawing, scale = 2, theme: AutoTheme = 'auto', options:ExportOptions={}, source?: BindingDocument): Buffer {
  refuseMetaSelection(options.meta,'PNG');
  const {canvas}=footer(d,paint(theme,'png'),options,undefined,exportSource(d,source));
  checkRasterSize(canvas.w,canvas.h,scale);
  const svg = renderAutoSvg(d,theme==='auto'?'light':theme,options,source);
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'zoom', value: scale },
    background: svgBackground(svg),
    font: { loadSystemFonts: true, defaultFontFamily: 'Verdana' },
  });
  return resvg.render().asPng();
}

// ---------------------------------------------------------------- draw.io
// The binding (ids, `pg-*` attributes, author meta) is `bind.ts`; this part writes cells and geometry.

const ROOT = '0', LAYER = cellId('layer', 'diagram');
const style = (values: Record<string, string | number | undefined>) =>
  Object.entries(values).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${typeof v === 'number' ? num(v) : v}`).join(';') + ';';
const fontStyle = (c: Caption) => ({ fontFamily: FONT_FAMILY.split(',')[0]!, fontSize: c.font, fontStyle: c.weight === 700 ? 1 : 0, html: 0, whiteSpace: 'nowrap' });
/** A generated part belongs to its owner: it does not move, resize, rotate, take text or take a connector on its own. */
const FIXED = { movable: 0, resizable: 0, rotatable: 0, editable: 0, connectable: 0 } as const;
/** An icon or a description of a node: `part` makes a drag on it move the node. A person can edit and recolour it. */
const PART = { ...FIXED, editable: undefined, part: 1 } as const;

/**
 * A cell with attributes: an `<object>` holds the id, the label and the attributes, around an `<mxCell>` that holds the
 * rest. draw.io keeps the attributes through an edit and shows them in *Edit Data*.
 */
function object(id: string, label: string, attributes: Binding, attrs: Record<string, string | number | undefined>, geometry?: string): string {
  return element('object', { id, label, ...attributes }, element('mxCell', attrs, geometry));
}

function rectGeometry(r: Rect, origin: Point, textOffset?: Point): string {
  return element('mxGeometry', { x: r.x - origin.x, y: r.y - origin.y, width: r.w, height: r.h, as: 'geometry' },
    textOffset === undefined ? undefined : element('mxPoint', { ...textOffset, as: 'offset' }));
}

/**
 * The geometry of a part of a node: `x` and `y` are a fraction of the owner's size and the offset is in px, so the
 * part keeps its place on the owner when a user resizes the owner.
 */
function anchoredGeometry(r: Rect, owner: Rect, at: Point): string {
  return element('mxGeometry', { x: at.x, y: at.y, width: r.w, height: r.h, relative: 1, as: 'geometry' },
    element('mxPoint', { x: r.x - owner.x - at.x * owner.w, y: r.y - owner.y - at.y * owner.h, as: 'offset' }));
}

/**
 * The anchor of a port box. Across its face the box follows the face. Along the face a box that is centred keeps the
 * centre, and any other box keeps its px distance from the nearer corner.
 */
function portAnchor(t: Terminal, owner: Rect): Point {
  const along = (value: number, start: number, size: number) => {
    const offset = value - (start + size / 2);
    return Math.abs(offset) < 1e-6 ? 0.5 : offset < 0 ? 0 : 1;
  };
  const c = center(t);
  return t.side === 'N' || t.side === 'S'
    ? { x: along(c.x, owner.x, owner.w), y: t.side === 'N' ? 0 : 1 }
    : { x: t.side === 'W' ? 0 : 1, y: along(c.y, owner.y, owner.h) };
}

/** The mean of the baselines of a text: the middle of its lines. */
const meanLine = (baselines: number[]) => (baselines[0]! + baselines.at(-1)!) / 2;

/** What the pills of the left and the right face of a node take inside it, and a 2 px gap; 4 px on a side with none. */
function pillRoom(b: Body, pins: Iterable<Terminal>): [left: number, right: number] {
  let left = 4, right = 4;
  for (const t of pins) {
    if (t.owner !== b.id || isDot(t)) continue;
    if (t.side === 'W') left = Math.max(left, Math.ceil(t.x + t.w - b.x + 2));
    if (t.side === 'E') right = Math.max(right, Math.ceil(b.x + b.w - t.x + 2));
  }
  return [left, right];
}

/** The name of a node, the first `named` lines of its caption: middle-aligned, so that it stays with its icon and
 * description on a resize. A name with an authored size also has an offset, so that its middle is exact. */
function nodePlace(b: Body, named: number, pins: Iterable<Terminal>): { spacing: Record<string, string | number>; offset?: Point } {
  const {box}=content(b), card = b.contentStyle==='card';
  const { baselines } = textLines(b.title, center(box).y, false);
  // An empty name has no measured line and one baseline.
  const place = namePlace(b.title.font, meanLine(baselines.slice(0, named || 1)) - center(b).y,
    card ? { left: box.x - b.x + startInset } : { aside: center(box).x - center(b).x }, pillRoom(b, pins));
  return { spacing: { align: card?'left':'center', verticalAlign: 'middle', spacing: 0, ...place.spacing },
    offset: sizedName(b) && b.title.text ? place.offset : undefined };
}

/** The caption of a mesh bus: middle-aligned, as the bar beside it is, with each line centred as in the SVG. draw.io puts a
 * text box of `labelWidth` at the left of the cell, and the offset moves the box in. So the box holds on to the left end, and
 * a wider bus does not push the caption into the bar. */
function busTitlePlace(b: Body): { spacing: Record<string, string | number>; offset: Point } {
  const c = center(b.titleBox), { baselines } = textLines(b.title, c.y, false);
  const width = Math.ceil(measureText(b.title.text, { fontSize: b.title.font, weight: b.title.weight }).width);
  return { spacing: { align: 'center', verticalAlign: 'middle', spacing: 0, labelPosition: 'left', labelWidth: width,
    ...namePlace(b.title.font, meanLine(baselines) - center(b).y, { aside: 0 }, [0, 0]).spacing },
    offset: { x: c.x - b.x + width / 2, y: 0 } };
}

/**
 * What the title of a frame holds on to when a person changes the width of the frame: 0.5 for the middle, 0 or 1 for the
 * left or the right corner. It is the nearest of the three. A title beside a group port can stand at an end of its ledge,
 * and a revision of the frame can leave a centred title a few px off the middle.
 */
function titleHold(b: Body, box: Rect): 0 | 0.5 | 1 {
  const left = box.x - b.x, right = b.x + b.w - box.x - box.w;
  return Math.abs(left - right) / 2 <= Math.min(left, right) ? 0.5 : left < right ? 0 : 1;
}
/** The offset that keeps the title of a frame in its place when `editorBox` moves the frame to `now`. */
function titleOffset(b: Body, now: Rect): Point | undefined {
  const { box } = content(b), x = (b.x - now.x) * (1 - titleHold(b, box)), y = center(box).y > b.y + b.h / 2 ? 0 : b.y - now.y;
  return x || y ? { x, y } : undefined;
}
/** The margin in px of a centred frame title at each side: the room that the layout keeps at the ends of its ledge. */
const titleMargin = 6;

/**
 * The spacing of a frame title, which is the label of the frame. It hangs on the top or the bottom of the frame and on
 * its middle or a corner (`titleHold`), so it stays in place when a person resizes the frame. draw.io cuts a spacing to
 * whole px.
 */
function frameTitlePlace(b: Body): Record<string, string | number> {
  const { box } = content(b), c = center(box), { baselines } = textLines(b.title, c.y, false);
  const half = measureText(b.title.text, { fontSize: b.title.font, weight: b.title.weight }).width / 2, off = c.x - b.x - b.w / 2;
  const vertical: Record<string, string | number> = c.y > b.y + b.h / 2
    ? { verticalAlign: 'bottom', spacing: 0, spacingBottom: Math.round(b.y + b.h - baselines.at(-1)! - edgeText.bottom - edgeText.drop) }
    : { verticalAlign: 'top', spacing: 0, spacingTop: Math.round(baselines[0]! - b.y - edgeText.top - edgeText.rise(b.title.font)) };
  switch (titleHold(b, box)) {
    case 0: return { align: 'left', ...vertical, spacingLeft: Math.round(c.x - half - b.x) };
    case 1: return { align: 'right', ...vertical, spacingRight: Math.round(b.x + b.w - c.x - half) };
    default: return { align: 'center', ...vertical, spacingLeft: titleMargin + Math.round(Math.max(0, 2 * off)), spacingRight: titleMargin + Math.round(Math.max(0, -2 * off)) };
  }
}

/** Position along a box side as a 0..1 fraction; float noise at the ends is removed. */
function fraction(value: number, start: number, size: number): number {
  if (!size) return 0.5;
  const f = (value - start) / size;
  return Math.abs(f) < 1e-9 ? 0 : Math.abs(f - 1) < 1e-9 ? 1 : f;
}

/** The line that each link stores in draw.io, by id: its drawn path with its true corners only. A corner is a change of
 * direction (`withoutMidpoints`), however short its runs are, so a redundant point beside a corner does not remove it. */
function storedLines(d: Drawing, pins: ReadonlyMap<string, Terminal>): Map<string, Point[]> {
  return new Map(d.links.map(w => [w.id, visiblePath(withoutMidpoints(w.points), pins.get(w.from)!, pins.get(w.to)!, w)]));
}

/**
 * The drawn part of each wire of `d`, by id: the stored points clipped at the visible box of each terminal, with the
 * routine the exporters draw with (`visibleTerminal`, `visiblePath`). Curves are paint at the turns: they are left out.
 */
export function drawnPaths(d: Drawing): Map<string, Point[]> {
  const pins = new Map(d.pins.map(p => [p.id, visibleTerminal(p)]));
  return new Map(d.links.map(w => [w.id, visiblePath(w.points, pins.get(w.from)!, pins.get(w.to)!, w)]));
}

/** The pin of an outer end (`Wire.outerEnds`): the middle of the edge of the port cell on the face through which the
 * link leaves (`onLinkSide`), read from the stored decision and the direction, never from the path (R1). */
const outerPin = { N: [0.5, 0], S: [0.5, 1], W: [0, 0.5], E: [1, 0.5] } as const;

/** Arc-length position (-1..1) and offset of a point relative to the nearest place on a path. */
function labelAnchor(path: Point[], target: Point): { relative: number; offset: Point } {
  let total = 0, best = { distance: Infinity, along: 0, at: path[0]! };
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!, b = path[i]!, dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy);
    const t = length ? Math.max(0, Math.min(1, ((target.x - a.x) * dx + (target.y - a.y) * dy) / (length * length))) : 0;
    const at = { x: a.x + t * dx, y: a.y + t * dy }, distance = Math.hypot(target.x - at.x, target.y - at.y);
    if (distance < best.distance) best = { distance, along: total + t * length, at };
    total += length;
  }
  return { relative: total ? 2 * best.along / total - 1 : 0, offset: { x: target.x - best.at.x, y: target.y - best.at.y } };
}

/** Whether draw.io folds a body: a group, and not a duo, whose title is a child cell that a fold would hide. */
const folds = (b: Body) => b.kind === 'group' && !b.duoId;

/**
 * The box of a body in draw.io. The top left corner of a frame that folds is on a whole pixel of the sheet, whose corner is
 * `world`: at 0.5 px or more beside one, a corner handle of the editor covers the middle of the fold icon. The other two sides
 * stay, so the sides of two frames that line up still do. All that stands in or on the frame keeps its place.
 */
function editorBox(b: Body, world: Point): Body {
  if (!folds(b)) return b;
  const whole = (value: number, from: number) => { const by = Math.round(value - from) - (value - from); return Math.abs(by) < 1e-6 ? 0 : by; };
  const x = whole(b.x, world.x), y = whole(b.y, world.y);
  return x || y ? { ...b, x: b.x + x, y: b.y + y, w: b.w - x, h: b.h - y } : b;
}

/**
 * The editable draw.io file, with the binding contract of schema 1 (docs/drawio-binding-contract.md).
 * `doc` is the topology of the drawing: it gives the author's `meta:`, link ids and node names. Without it the
 * record of `bindDrawing` is used, and without that the binding comes from the drawing alone.
 */
export function renderAutoDrawio(d: Drawing, theme: AutoTheme='auto', source?: BindingDocument, options:ExportOptions={}): string {
  const doc=exportSource(d,source);
  refuseMetaSelection(options.meta,'draw.io');
  const palette=paint(theme,'drawio');
  const ix = index(d);
  const bound = drawingBindings(d, doc);
  const css=cellAppearance(doc?.css,theme);
  const strip=footer(d,palette,options,css,doc);
  const world = { x: d.canvas.x, y: d.canvas.y };
  const boxes = new Map(d.items.map(b => [b.id, editorBox(b, world)]));
  const claimed = new Set<string>();
  /** draw.io keeps one of two cells with the same id and reports nothing, so a collision is refused here. */
  const claim = (id: string): string => {
    if (claimed.has(id)) throw new Error(`A draw.io export cannot reuse the cell id ${id}`);
    claimed.add(id);
    return id;
  };
  const itemCell = (b: Body): string => b.mesh ? cellId('bus', b.id) : b.kind === 'group' ? bound.group(b).cell : bound.node(b).cell;
  const originOf = (owner: string | undefined): Point => owner === undefined ? world : boxes.get(owner)!;
  const parentOf = (owner: string | undefined) => owner === undefined ? LAYER : itemCell(ix.items.get(owner)!);
  const cells: string[] = [
    object(claim(ROOT), '', bound.root, {}),
    element('mxCell', { id: claim(LAYER), value: 'Diagram', parent: ROOT }),
  ];

  if (options.title!==false && d.title && d.titleBox) {
    cells.push(element('mxCell', {
      id: claim(cellId('title')), value: d.title.text, vertex: 1, parent: LAYER, connectable: 0,
      style: style({ ...fontStyle(d.title), text: 1, align: 'center', verticalAlign: 'middle', fillColor: 'none', strokeColor: 'none', fontColor: palette.title }),
    }, rectGeometry(d.titleBox, world)));
  }

  /** The generated text of each mesh bus, for every piece of it: its caption and its member links. */
  const busText = new Map(d.items.filter(b => b.mesh).map(b => [b.id,
    [b.title.text, ...b.mesh!.map(([id, from, to]) => `${bound.linkId(id)}: ${from} – ${to}`)].join('\n')]));

  const paths = storedLines(d, ix.pins), { order, parents } = drawioTree(d, paths), ends = frameEnds(d.items);
  /** The place of end `k` of a link, as fractions of the box of the cell that it attaches to: the port, or the owner of a dot. */
  const endPlace = (w: Wire, k: 0 | 1): readonly [number, number] => {
    const [pin, far] = (k ? [w.to, w.from] : [w.from, w.to]).map(id => ix.pins.get(id)!) as [Terminal, Terminal];
    if (isOuterEnd(w, k)) return outerPin[onLinkSide(pin, ends.inward(pin, far)).side];
    const p = paths.get(w.id)!.at(-k)!, box: Rect = isDot(pin) ? boxes.get(pin.owner)! : pin;
    return [fraction(p.x, box.x, box.w), fraction(p.y, box.y, box.h)];
  };
  /** The places on each body where a link attaches, each one time, from the top to the bottom and from the left to the right. */
  const attached = new Map<string, (readonly [number, number])[]>();
  for (const w of d.links) for (const k of [0, 1] as const) {
    const pin = ix.pins.get(k ? w.to : w.from)!, [x, y] = endPlace(w, k), places = attached.get(pin.owner) ?? [];
    if (isDot(pin) && !places.some(q => q[0] === x && q[1] === y)) attached.set(pin.owner, [...places, [x, y] as const].sort((a, b) => a[1] - b[1] || a[0] - b[0]));
  }
  for (const b of order) {
    const group = b.kind === 'group';
    if (b.mesh) {
      const parent = claim(itemCell(b)), tip = withTooltip({}, busText.get(b.id)), caption = busTitlePlace(b);
      cells.push(object(parent, b.title.text, tip, {
        vertex:1, parent:parentOf(b.parent),
        style:style({...fontStyle(b.title),...caption.spacing,fontColor:palette.mesh,fillColor:'none',
          strokeColor:'none',dropTarget:0,collapsible:0,points:'[]'}),
      },rectGeometry(b,originOf(b.parent),caption.offset)));
      meshParts(b,d.pins).forEach((r,i) => {
        // The bar hangs on the middle line, and a tooth on the fraction of the bus where its tap ends. When a person
        // changes the size of the bus, draw.io scales only the length of a piece: `resizeWidth` or `resizeHeight` names it.
        const c = center(r), [at, along] = i === 0 ? [{ x: r.x, y: c.y }, 'resizeWidth'] : [{ x: c.x, y: r.y }, 'resizeHeight'];
        cells.push(object(claim(cellId('bus',b.id,String(i))), '', tip, {vertex:1,parent,
          style:style({fillColor:palette.mesh,strokeColor:'none',...FIXED,part:1,resizable:undefined,[along]:1})},
          anchoredGeometry(r,b,{x:fraction(at.x,b.x,b.w),y:fraction(at.y,b.y,b.h)})));
      });
      continue;
    }
    const face=palette.box(group,ix.depth.get(b.id)!);
    const { cell: id, attributes } = group ? bound.group(b) : bound.node(b);
    // A node's label is its name. The further lines of its caption are a text cell of their own, as the contract says.
    const lines = measureText(b.title.text, { fontSize: b.title.font, weight: b.title.weight }).lines;
    const named = group || b.contentStyle ? lines.length : Math.min(lines.length, bound.nameLines(b) ?? lines.length);
    const now = boxes.get(b.id)!, origin = originOf(b.parent);
    const title: ReturnType<typeof nodePlace> = group ? { spacing: frameTitlePlace(b), offset: titleOffset(b, now) } : nodePlace(b, named, ix.pins.values());
    cells.push(object(claim(id), b.duoId ? '' : lines.slice(0, named).join('\n'), group ? attributes : withTags(attributes), {
      vertex: 1, parent: parentOf(b.parent),
      style: style({
        ...fontStyle(b.title), ...title.spacing, fontColor: palette.title,
        rounded: 1, absoluteArcSize: 1, arcSize: 2*face.radius,
        fillColor:face.fill,strokeColor:face.stroke,strokeWidth:face.width,
        ...(b.duoId ? {dashed:1,dashPattern:'5 3',fixDash:1} : {}),
        ...css(bodyPath(b)), ...css(bodyPath(b,true),true),
        // A group folds, and draw.io sizes the folded frame to its title. A duo does not: its title is a child cell, which a
        // fold would hide. A frame has no connection points: near its title they would start a link. A node has one
        // where each of its links attaches, so a moved end snaps back, and the hover arrows start a link elsewhere. It takes
        // no drop, so a node or a shape dropped on it goes into the frame. Its `shape` is what a pill names in `targetShapes`: a pill that a person drags inside
        // its node stays there.
        ...(group ? { container: 1, recursiveResize: 0, collapsible: b.duoId ? 0 : 1, points: '[]' } : { dropTarget: 0, shape: 'rectangle', points: JSON.stringify((attached.get(b.id) ?? []).map(at => [...at, 0])) }),
      }),
      // A frame that folds is a whole number of px from the frame around it, without the float noise of the subtraction.
    }, folds(b) ? rectGeometry({ ...now, x: Math.round(now.x - origin.x), y: Math.round(now.y - origin.y) }, { x: 0, y: 0 }, title.offset) : rectGeometry(now, origin, title.offset)));
    const {box,tile,subtitle}=content(b);
    // Icon and description hang from the middle of the node, as the name does; a card hangs them from the left side.
    const hang={x:b.contentStyle==='card'?0:0.5,y:0.5};
    if(b.duoId && b.title.text) {
      const at={x:titleHold(b,box),y:center(box).y>b.y+b.h/2?1:0};
      cells.push(object(claim(cellId('duoTitle',b.duoId)),b.title.text,{'pg-kind':'duo-title','pg-of':b.duoId},
        {parent:id,vertex:1,style:style({...fontStyle(b.title),text:1,align:'center',verticalAlign:'middle',
          spacing:0,strokeColor:'none',fontColor:palette.title,fillColor:'none',...css(bodyPath(b,true),true),...FIXED,editable:undefined,part:1})},anchoredGeometry(box,b,at)));
    }
    if(b.description && subtitle) {
      cells.push(element('mxCell',{id:claim(cellId('nodeDescription',b.id)),value:b.description.text,vertex:1,parent:id,
        style:style({...fontStyle(b.description),text:1,align:b.contentStyle==='card'?'left':'center',verticalAlign:'middle',spacing:0,
          spacingLeft:b.contentStyle==='card'?startInset:0,
          fillColor:'none',strokeColor:'none',fontColor:palette.secondary,...css([...bodyPath(b).slice(0,2),'node-description'],true),...PART})},
        anchoredGeometry(subtitle,b,hang)));
    } else if (named < lines.length) {
      // A drawing from before `contentStyle` has name and description in one caption. The rest of it is centred on the
      // middle of its SVG lines, as the name is, so the two keep their distance.
      const rest = textLines(b.title, center(box).y, false).baselines.slice(named);
      const h = (lines.length - named) * b.title.lineHeight;
      cells.push(element('mxCell', {
        id: claim(cellId('nodeDescription', b.id)), value: lines.slice(named).join('\n'), vertex: 1, parent: id,
        style: style({ ...fontStyle(b.title), text: 1, align: 'center', verticalAlign: 'middle', spacing: 0,
          fillColor: 'none', strokeColor: 'none', fontColor: palette.title, ...PART }),
      }, anchoredGeometry({ x: box.x, y: meanLine(rest) - edgeText.centred(b.title.font) - h / 2, w: box.w, h }, b, hang)));
    }
    if(tile){
      const key=b.cardIcon??b.stackedIcon!;
      const native=options.icons==='cisco19' && ciscoBadge(key,tile,palette.tile(b),palette.glyph);
      if (native) {
        if(native.backdrop) cells.push(element('mxCell',{id:claim(cellId('iconTile',b.id)),parent:id,vertex:1,
          style:style({...native.backdrop,...PART})},anchoredGeometry(tile,b,hang)));
        const mark=bound.icon(b);
        cells.push(object(claim(mark.cell),'',mark.attributes,{parent:id,vertex:1,
          style:style({...native.shape,...PART})},anchoredGeometry(native.box,b,hang)));
        continue;
      }
      const mark=bound.icon(b);
      cells.push(object(claim(mark.cell),'',mark.attributes,{parent:id,vertex:1,
        style:style({...profileIconStyle(key,palette.tile(b),palette.glyph),...PART})},
        anchoredGeometry(tile,b,hang)));
    }
  }

  const portCell = new Map<string, string>(), ended = new Set(d.links.flatMap(w => [w.from, w.to]));
  for (const t of ix.pins.values()) {
    const owner = ix.items.get(t.owner)!, ink = palette.pin(t,owner);
    if (isDot(t)) {
      // A dot has no cell: the connector that ends on it paints it. A dot with no connector is a mark of its owner.
      if (ended.has(t.id)) continue;
      const mark = { vertex: 1, parent: parentOf(t.owner),
        style: style({ shape: 'ellipse', fillColor: ink.fill, strokeColor: ink.stroke, strokeWidth: 1, ...FIXED, part: 1 }) };
      const id = claim(cellId('mark', t.owner, t.id)), place = anchoredGeometry(dotBox(t), boxes.get(t.owner)!, portAnchor(t, owner));
      cells.push(t.label ? object(id, '', withTooltip({}, t.label.text), mark, place) : element('mxCell', { id, ...mark }, place));
      continue;
    }
    const { cell: id, attributes } = bound.port(t);
    portCell.set(t.id, claim(id));
    cells.push(object(id, t.label?.text ?? '', attributes, {
      vertex: 1, parent: parentOf(t.owner),
      style: style({
        ...(t.label ? fontStyle(t.label) : {}),
        ...(t.label && compactLabel(t) ? portTextStyle(t.label.text, t.label.font, t.label.weight) : {}),
        ...(t.label && t.labelStyle ? { spacingTop: portSpacing(t.label.font, meanLine(textLines(t.label, 0, true).baselines)) } : {}),
        ...(!ink.radius?{rounded:0}:{rounded:1,absoluteArcSize:1,arcSize:2*ink.radius}),
        ...(ink.dash?{dashed:1,dashPattern:ink.dash,fixDash:1}:{}),
        opacity:ink.opacity===undefined?undefined:ink.opacity*100,
        fillColor: ink.fill, strokeColor: ink.stroke, strokeWidth: nameOutline, fontColor: ink.text,
        align: 'center', verticalAlign: 'middle', spacing: 0, targetShapes: 'rectangle',
        // One connection point at the outer tip. A group port has both tips: its inward links come from inside.
        points: JSON.stringify((owner.kind !== 'group' ? [t.side] : t.side === 'N' || t.side === 'S' ? ['N', 'S'] as const : ['W', 'E'] as const)
          .map(side => [...outerPin[side], 0])),
        ...css(pinPath(t,owner)), ...css(pinPath(t,owner,true),true),
        ...(turnedLabel(t) ? { horizontal: 0 } : {}),
      }),
    }, anchoredGeometry(t, boxes.get(t.owner)!, portAnchor(t, owner))));
  }

  /** The cell a link end attaches to: the port cell of a named port, else the cell of the owner, where the dot stands. */
  const terminal = (t: Terminal) => isDot(t)
    ? { cell: itemCell(ix.items.get(t.owner)!), dot: Math.min(t.w, t.h), caption: t.label?.text }
    : { cell: portCell.get(t.id)!, dot: undefined, caption: undefined };
  /** The paint of a link label. An author's opacity fades its glyphs and not its chip, as in the SVG. */
  const labelPaint = (w: Wire) => {
    const { textOpacity = 100, fontColor = w.primary ? palette.title : palette.label } = css(wirePath(w, true), true);
    return { fontColor: fadedColour(String(fontColor), Number(textOpacity) / 100), labelBackgroundColor: palette.chip };
  };
  const curves = palette.classic ? undefined : smoothCables(d), cornerSize = drawioCorners(d);
  for (const w of [...d.links].sort((a, b) => Number(a.primary) - Number(b.primary))) {
    const ink = palette.cable(w), dash = ink.dash === undefined ? undefined : dashList(ink.dash);
    const fromPin = ix.pins.get(w.from)!, toPin = ix.pins.get(w.to)!;
    const from = terminal(fromPin), to = terminal(toPin);
    const path = paths.get(w.id)!, curve = curves?.get(w);
    const arcSize = curve ? cornerSize(w, path, visiblePath(curve.waypoints, fromPin, toPin, w)) : 0;
    const pinned = (prefix: 'exit' | 'entry') => {
      const [x, y] = endPlace(w, prefix === 'exit' ? 0 : 1);
      return { [`${prefix}X`]: x, [`${prefix}Y`]: y, [`${prefix}Perimeter`]: 0 };
    };
    const marker = (dot: number | undefined, side: 'start' | 'end') => dot === undefined ? { [`${side}Arrow`]: 'none' }
      : { [`${side}Arrow`]: 'oval', [`${side}Fill`]: 1, [`${side}Size`]: dot };
    /** A dot has the colour of its port, as in SVG. Without these keys it takes the colour of the link. */
    const dotInk = (pin: Terminal, side: 'start' | 'end') => {
      if (!isDot(pin)) return {};
      const { fill, stroke } = palette.pin(pin, ix.items.get(pin.owner)!);
      return { [`${side}FillColor`]: fill, [`${side}StrokeColor`]: stroke };
    };
    const anchor = w.label && w.labelBox ? labelAnchor(path, center(w.labelBox)) : undefined;
    const area=labelArea(w);
    const rotated=anchor && area?.rotation;
    const holder = parents.get(w.id), origin = originOf(holder);
    const waypoints = path.slice(1, -1).map(p => element('mxPoint', { x: p.x - origin.x, y: p.y - origin.y })).join('');
    const children = (waypoints ? element('Array', { as: 'points' }, waypoints) : '')
      + (anchor && !rotated ? element('mxPoint', { x: anchor.offset.x, y: anchor.offset.y, as: 'offset' }) : '');
    // The tap of a mesh bus is a piece of the bus, not one link: it has the bus text and no binding.
    const link = bound.link(w);
    const bus = [fromPin, toPin].map(t => ix.items.get(t.owner)!).find(b => b.mesh);
    const id = link?.cell ?? cellId('busStub', w.id);
    // Text the link carries and no cell draws: a label with no measured place, and the caption of a dot it ends on.
    const hidden = [anchor ? undefined : w.label?.text, from.caption, to.caption].filter(line => line !== undefined).join('\n');
    // A link with no class to write has the tag `default`, so a person can select and hide these links as one set.
    const attributes = link ? withTooltip(withTags(link.attributes, 'default'), hidden) : withTooltip({}, busText.get(bus!.id));
    cells.push(object(claim(id), anchor && !rotated ? w.label!.text : '', attributes, {
      edge: 1, parent: parentOf(holder), source: from.cell, target: to.cell,
      style: style({
        ...(w.label ? fontStyle(w.label) : {}), ...labelPaint(w),
        edgeStyle: 'none', ...(arcSize ? { rounded: 1, arcSize } : { rounded: 0 }),
        ...marker(from.dot, 'start'), ...marker(to.dot, 'end'), ...dotInk(fromPin, 'start'), ...dotInk(toPin, 'end'),
        strokeColor: ink.stroke, strokeWidth: ink.width,
        ...(dash && dash !== 'none' ? { dashed: 1, dashPattern: dash, fixDash: 1 } : { dashed: 0 }),
        ...css(wirePath(w)),
        ...pinned('exit'), ...pinned('entry'),
      }),
    }, element('mxGeometry', { x: rotated ? 0 : anchor?.relative ?? 0, y: 0, relative: 1, as: 'geometry' }, children)));
    // draw.io does not rotate an edge's own text. A relative child
    // stays editable and follows the cable when an endpoint moves. Its chip is the background of the text, as on an edge,
    // so the chip fits a new text and stays centred. A filled box keeps its old size.
    if (rotated && area && anchor && w.label && link) {
      const owner=link.attributes['pg-id']!;
      cells.push(object(claim(cellId('linkLabel',owner)),w.label.text,linkLabelBinding(owner),{
        vertex:1, parent:id, connectable:0,
        style:style({...fontStyle(w.label),shape:'rectangle',
          rotation:area.rotation,...labelPaint(w),fillColor:'none',strokeColor:'none',align:'center',verticalAlign:'middle',
          spacing:0}),
      },element('mxGeometry',{x:anchor.relative,y:0,width:area.w,height:area.h,relative:1,as:'geometry'},
        element('mxPoint',{x:anchor.offset.x-area.w/2,y:anchor.offset.y-area.h/2,as:'offset'}))));
    }
  }

  cells.push(strip.drawio);
  const model = element('mxGraphModel', {
    dx: 0, dy: 0, grid: 0, gridSize: 10, guides: 1, tooltips: 1, connect: 1, arrows: 1, fold: 1, page: 0,
    pageScale: 1, pageWidth: strip.canvas.w, pageHeight: strip.canvas.h, background: palette.background, math: 0, shadow: 0,
  }, element('root', {}, cells.join('')));
  return '<?xml version="1.0" encoding="UTF-8"?>\n'
    + element('mxfile', { host: 'portograph' }, element('diagram', { id: 'pg-diagram', name: d.title?.text ?? 'portograph' }, model)) + '\n';
}
