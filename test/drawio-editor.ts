import { DOMParser, XMLSerializer } from '@xmldom/xmldom';

/** A small drawio editor for the tests: the owner's edits are changes of cell attributes. */
export class Edit {
  readonly doc: Document;
  constructor(xml: string) { this.doc = new DOMParser().parseFromString(xml, 'text/xml') as unknown as Document; }
  /** The mxCell of an id; the id can be on a UserObject wrapper. */
  cell(id: string): Element {
    const all = Array.from(this.doc.getElementsByTagName('*'));
    const owner = all.find(e => e.getAttribute('id') === id);
    if (!owner) throw new Error(`no cell ${id}`);
    return owner.tagName === 'mxCell' ? owner : owner.getElementsByTagName('mxCell')[0]!;
  }
  geometry(id: string): Element { return this.cell(id).getElementsByTagName('mxGeometry')[0]!; }
  /** The text of a cell: the `label` of an object wrapper, or the `value` of a bare mxCell. */
  textOf(id: string): string | null { const o = this.owner(id); return o.getAttribute(o.tagName === 'mxCell' ? 'value' : 'label'); }
  setText(id: string, value: string): this { const o = this.owner(id); o.setAttribute(o.tagName === 'mxCell' ? 'value' : 'label', value); return this; }
  private owner(id: string): Element {
    const found = Array.from(this.doc.getElementsByTagName('*')).find(e => e.getAttribute('id') === id);
    if (!found) throw new Error(`no cell ${id}`);
    return found;
  }
  /** The absolute box of a vertex, as drawio draws it: a relative child is at a fraction of its parent, plus its offset. */
  box(id: string): { x: number; y: number; w: number; h: number } {
    const g = this.geometry(id), n = (e: Element | undefined, k: string) => Number(e?.getAttribute(k) || 0);
    const parent = this.cell(id).getAttribute('parent'), p = parent && parent !== 'pg:sheet' && parent !== 'pg:root' ? this.box(parent) : { x: 0, y: 0, w: 0, h: 0 };
    const relative = g.getAttribute('relative') === '1', offset = relative ? this.offset(g) : undefined;
    return { x: p.x + n(g, 'x') * (relative ? p.w : 1) + n(offset, 'x'), y: p.y + n(g, 'y') * (relative ? p.h : 1) + n(offset, 'y'), w: n(g, 'width'), h: n(g, 'height') };
  }
  private offset(g: Element): Element | undefined {
    return Array.from(g.getElementsByTagName('mxPoint')).find(e => e.getAttribute('as') === 'offset');
  }
  /** A drag: drawio changes the offset of a relative child and keeps its fraction. */
  move(id: string, dx: number, dy: number): this {
    const g = this.geometry(id), at = g.getAttribute('relative') === '1' ? this.offset(g)! : g;
    at.setAttribute('x', String(Number(at.getAttribute('x') || 0) + dx));
    at.setAttribute('y', String(Number(at.getAttribute('y') || 0) + dy));
    return this;
  }
  /** Move a vertex so that its centre is at an absolute point. */
  centreAt(id: string, cx: number, cy: number): this {
    const b = this.box(id);
    return this.move(id, cx - (b.x + b.w / 2), cy - (b.y + b.h / 2));
  }
  style(id: string, values: Record<string, string | number>): this {
    const cell = this.cell(id);
    const map = new Map((cell.getAttribute('style') ?? '').split(';').filter(Boolean).map(kv => kv.split('=') as [string, string]));
    for (const [k, v] of Object.entries(values)) map.set(k, String(v));
    cell.setAttribute('style', [...map].map(([k, v]) => `${k}=${v}`).join(';') + ';');
    return this;
  }
  /** The origin of the points of an edge: its parent frame or node. */
  private origin(id: string): { x: number; y: number } {
    const parent = this.cell(id).getAttribute('parent')!;
    return parent === 'pg:sheet' ? { x: 0, y: 0 } : this.box(parent);
  }
  /** The waypoints of an edge (absolute points). */
  points(id: string): [number, number][] {
    const o = this.origin(id);
    return Array.from(this.geometry(id).getElementsByTagName('mxPoint')).filter(p => !p.getAttribute('as'))
      .map(p => [Number(p.getAttribute('x') || 0) + o.x, Number(p.getAttribute('y') || 0) + o.y]);
  }
  /** Replace the waypoints of an edge (absolute points). */
  waypoints(id: string, points: [number, number][]): this {
    const g = this.geometry(id);
    for (const a of Array.from(g.getElementsByTagName('Array'))) g.removeChild(a);
    const o = this.origin(id);
    if (points.length) {
      const array = this.doc.createElement('Array'); array.setAttribute('as', 'points');
      for (const [x, y] of points) { const p = this.doc.createElement('mxPoint'); p.setAttribute('x', String(x - o.x)); p.setAttribute('y', String(y - o.y)); array.appendChild(p); }
      g.appendChild(array);
    }
    return this;
  }
  ids(): string[] { return Array.from(this.doc.getElementsByTagName('*')).flatMap(e => e.getAttribute('id') ?? []); }
  /** The absolute point where an edge leaves its source (`exit`) or enters its target (`entry`). */
  end(id: string, which: 'exit' | 'entry'): [number, number] {
    const cell = this.cell(id), b = this.box(cell.getAttribute(which === 'exit' ? 'source' : 'target')!);
    const at = (axis: 'X' | 'Y') => Number(new RegExp(`(?:^|;)${which}${axis}=([^;]+)`).exec(cell.getAttribute('style')!)![1]);
    return [b.x + at('X') * b.w, b.y + at('Y') * b.h];
  }
  text(): string { return new XMLSerializer().serializeToString(this.doc as never); }
}

/** Fold a frame as drawio does: it gets the size of its title, and its open size goes to `alternateBounds`. */
export function fold(edit: Edit, id: string) {
  const g = edit.geometry(id), open = edit.doc.createElement('mxRectangle');
  for (const [k, v] of [['x', g.getAttribute('x')], ['y', g.getAttribute('y')], ['width', g.getAttribute('width')], ['height', g.getAttribute('height')], ['as', 'alternateBounds']]) open.setAttribute(k!, v!);
  g.appendChild(open);
  g.setAttribute('width', '110'); g.setAttribute('height', '22');
  edit.cell(id).setAttribute('collapsed', '1');
}
