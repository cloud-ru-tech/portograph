import { inflateRawSync } from 'node:zlib';
import { findAll, parseXml } from './xml.js';
import type { XmlElement } from './xml.js';

export type Point = [number, number];
export interface Box { x: number; y: number; w: number; h: number }

/** One drawio cell. `attrs` holds the attributes of a `UserObject` or `object` wrapper (empty without one). */
export interface DrawioCell {
  id: string;
  parent?: string;
  vertex: boolean;
  edge: boolean;
  source?: string;
  target?: string;
  style: Map<string, string>;
  attrs: Record<string, string>;
  /** The text of the cell: `value` of an mxCell, or `label` of a wrapper. */
  value: string;
  /** `offset`: the `mxPoint as="offset"` (a vertex label offset, or the offset of a relative child). */
  geometry?: { x: number; y: number; w: number; h: number; relative: boolean; points: Point[]; offset: Point; sourcePoint?: Point; targetPoint?: Point };
}

/** The cells of the first page of a drawio file, by id, in file order. */
export function readDrawio(text: string): Map<string, DrawioCell> {
  const file = parseXml(text);
  const diagram = findAll(file, 'diagram')[0];
  let model = findAll(diagram ?? file, 'mxGraphModel')[0];
  if (!model && diagram && diagram.text.trim()) model = findAll(parseXml(inflate(diagram.text.trim())), 'mxGraphModel')[0];
  if (!model) throw new Error('the drawio file has no diagram (mxGraphModel)');
  const root = model.children.find(c => c.name === 'root');
  const cells = new Map<string, DrawioCell>();
  for (const element of root?.children ?? []) {
    const wrapped = element.name === 'UserObject' || element.name === 'object';
    const cell = wrapped ? element.children.find(c => c.name === 'mxCell') : element.name === 'mxCell' ? element : undefined;
    if (!cell) continue;
    const id = wrapped ? element.attrs.id : cell.attrs.id;
    if (id === undefined) continue;
    if (cells.has(id)) throw new Error('Duplicate draw.io cell identifier');
    cells.set(id, {
      id, parent: cell.attrs.parent, vertex: cell.attrs.vertex === '1', edge: cell.attrs.edge === '1',
      source: cell.attrs.source, target: cell.attrs.target, style: parseStyle(cell.attrs.style ?? ''),
      attrs: wrapped ? element.attrs : {}, value: (wrapped ? element.attrs.label : cell.attrs.value) ?? '', geometry: geometryOf(cell.children.find(c => c.name === 'mxGeometry')),
    });
  }
  checkParents(cells);
  return cells;
}

// A cell's parent is an ID reference independent of XML nesting. Validate
// the whole forest once, before geometry and edit comparison walk it.
const maxParentDepth = 256;
function checkParents(cells: Map<string, DrawioCell>) {
  const depths = new Map<string, number>();
  for (const id of cells.keys()) {
    const path = new Set<string>();
    let cursor: string | undefined = id;
    while (cursor !== undefined && cells.has(cursor) && !depths.has(cursor)) {
      if (path.has(cursor)) throw new Error('Cycle in draw.io cell parents');
      path.add(cursor);
      if (path.size > maxParentDepth) throw new Error('Draw.io parent chain exceeds 256 cells');
      cursor = cells.get(cursor)!.parent;
    }
    let depth = cursor === undefined ? 0 : depths.get(cursor) ?? 0;
    for (const key of [...path].reverse()) {
      if (++depth > maxParentDepth) throw new Error('Draw.io parent chain exceeds 256 cells');
      depths.set(key, depth);
    }
  }
}

// Bound the URI-encoded bytes during inflation, before allocating strings.
const maxPageBytes = 16 * 1024 * 1024;
/** A compressed page: base64, then raw deflate, then URI encoding. */
function inflate(text: string): string {
  try {
    return decodeURIComponent(inflateRawSync(Buffer.from(text, 'base64'), { maxOutputLength: maxPageBytes }).toString('utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE')
      throw new Error('Compressed draw.io page expands beyond 16 MiB', { cause: error });
    throw new Error('the drawio page is compressed, and it does not decompress', { cause: error });
  }
}

export function parseStyle(style: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const part of style.split(';')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    if (eq < 0) map.set(part, '');
    else map.set(part.slice(0, eq), part.slice(eq + 1));
  }
  return map;
}

function geometryOf(element: XmlElement | undefined): DrawioCell['geometry'] {
  if (!element) return undefined;
  const n = (v: string | undefined) => v === undefined ? 0 : Number(v);
  const array = element.children.find(c => c.name === 'Array' && c.attrs.as === 'points');
  const points = (array?.children ?? []).filter(c => c.name === 'mxPoint').map(p => [n(p.attrs.x), n(p.attrs.y)] as Point);
  const offset = element.children.find(c => c.name === 'mxPoint' && c.attrs.as === 'offset');
  const point = (as: string): Point | undefined => { const p = element.children.find(c => c.name === 'mxPoint' && c.attrs.as === as); return p ? [n(p.attrs.x), n(p.attrs.y)] : undefined; };
  const sourcePoint = point('sourcePoint'), targetPoint = point('targetPoint');
  return { x: n(element.attrs.x), y: n(element.attrs.y), w: n(element.attrs.width), h: n(element.attrs.height), relative: element.attrs.relative === '1', points,
    offset: offset ? [n(offset.attrs.x), n(offset.attrs.y)] : [0, 0], ...(sourcePoint ? { sourcePoint } : {}), ...(targetPoint ? { targetPoint } : {}) };
}

/**
 * The absolute box of a vertex. A child adds the place of its parent vertex. A child with relative geometry (drawio
 * `relative="1"`) is at the fraction x, y of the parent box, plus its offset.
 */
export function absoluteBox(cells: Map<string, DrawioCell>, id: string, seen: Set<string> = new Set()): Box | undefined {
  const cell = cells.get(id);
  if (!cell?.vertex || !cell.geometry || seen.has(id)) return undefined;
  const g = cell.geometry;
  seen.add(id);
  const parent = cell.parent === undefined ? undefined : absoluteBox(cells, cell.parent, seen);
  seen.delete(id);
  if (!parent) return { x: g.x, y: g.y, w: g.w, h: g.h };
  if (g.relative) return { x: parent.x + g.x * parent.w + g.offset[0], y: parent.y + g.y * parent.h + g.offset[1], w: g.w, h: g.h };
  return { x: parent.x + g.x, y: parent.y + g.y, w: g.w, h: g.h };
}

/**
 * The waypoints of an edge in absolute pixels. drawio can move an edge into the group that holds both of its ends;
 * its points are then relative to that group.
 */
export function edgePoints(cells: Map<string, DrawioCell>, cell: DrawioCell): Point[] {
  const origin = cell.parent === undefined ? undefined : absoluteBox(cells, cell.parent);
  return (cell.geometry?.points ?? []).map(([x, y]) => [x + (origin?.x ?? 0), y + (origin?.y ?? 0)] as Point);
}
