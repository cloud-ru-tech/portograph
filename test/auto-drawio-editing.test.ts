/**
 * The draw.io export as a document that a person edits: which cell owns a link, which points a link stores, how it is
 * rounded, and how a frame holds its title. Each test reads the exported XML.
 */
import { readFileSync } from 'node:fs';
import { DOMParser } from '@xmldom/xmldom';
import type { Element as XmlElement } from '@xmldom/xmldom';
import { describe, expect, it } from 'vitest';
import { autoLayout } from '../src/auto/index.js';
import { renderAutoDrawio } from '../src/auto/render.js';
import type { Body, Drawing, Point, Terminal, Wire } from '../src/auto/types.js';
import { parse } from '../src/input.js';

const p = (x: number, y: number): Point => ({ x, y });
const title = (text: string) => ({ text, font: 12, weight: 700 as const, lineHeight: 15, w: 40, h: 15 });
const box = (id: string, kind: 'node' | 'group', x: number, y: number, w: number, h: number, extra: Partial<Body> = {}): Body =>
  ({ id, kind, x, y, w, h, title: title(id), margin: 0, titleBox: { x: x + w / 2 - 20, y: y + 6, w: 40, h: 15 }, ...extra });
/** A dot: an unnamed port of a node, or an end on a frame. */
const dot = (id: string, owner: string, side: Terminal['side'], at: Point, kind: 'anonymous' | 'frame' = 'anonymous'): Terminal =>
  ({ id, owner, side, kind, active: true, x: at.x - 3, y: at.y - 3, w: 6, h: 6 });
const wire = (id: string, from: string, to: string, ...points: Point[]): Wire => ({ id, from, to, primary: false, points });

interface Cell { id: string; label: string; parent: string; style: Record<string, string>; geometry: XmlElement; points: [number, number][] }
function cells(xml: string): Map<string, Cell> {
  const doc = new DOMParser().parseFromString(xml, 'text/xml'), found = new Map<string, Cell>();
  for (const o of Array.from(doc.getElementsByTagName('object'))) {
    const cell = o.getElementsByTagName('mxCell')[0]!, geometry = cell.getElementsByTagName('mxGeometry')[0]!;
    if (!geometry) continue;
    found.set(o.getAttribute('id')!, {
      id: o.getAttribute('id')!, label: o.getAttribute('label')!, parent: cell.getAttribute('parent')!, geometry,
      style: Object.fromEntries(cell.getAttribute('style')!.split(';').filter(Boolean).map(s => s.split('=') as [string, string])),
      points: Array.from(geometry.getElementsByTagName('mxPoint')).filter(e => !e.hasAttribute('as'))
        .map(e => [Number(e.getAttribute('x')), Number(e.getAttribute('y'))]),
    });
  }
  return found;
}
const exported = (d: Drawing) => cells(renderAutoDrawio(d, 'auto', undefined, { legend: false }));
const link = (all: Map<string, Cell>, id: string) => [...all.values()].find(c => c.id === 'pg-link~' + id)!;

/** A site with a rack (a, b) and a lone node c, and a node d outside. */
function site(...links: Wire[]): Drawing {
  return {
    canvas: { x: 0, y: 0, w: 700, h: 400 },
    items: [
      box('site', 'group', 20, 20, 400, 360), box('rack', 'group', 40, 60, 160, 300, { parent: 'site' }),
      box('a', 'node', 60, 100, 80, 60, { parent: 'rack' }), box('b', 'node', 60, 260, 80, 60, { parent: 'rack' }),
      box('c', 'node', 300, 100, 80, 60, { parent: 'site' }), box('d', 'node', 560, 100, 80, 60),
    ],
    pins: [
      dot('a.s', 'a', 'S', p(100, 160)), dot('a.e', 'a', 'E', p(140, 130)), dot('a.w', 'a', 'W', p(60, 130)), dot('b.n', 'b', 'N', p(100, 260)), dot('b.e', 'b', 'E', p(140, 290)),
      dot('b.w', 'b', 'W', p(60, 290)), dot('c.w', 'c', 'W', p(300, 130)), dot('c.e', 'c', 'E', p(380, 130)), dot('d.w', 'd', 'W', p(560, 130)),
      dot('rack.e', 'rack', 'E', p(200, 290), 'frame'),
    ],
    links,
  };
}

describe('the parent of a link in draw.io', () => {
  it('is the nearest frame that holds both ends, with the waypoints in the coordinates of that frame', () => {
    const all = exported(site(
      wire('inner', 'a.w', 'b.w', p(60, 130), p(50, 130), p(50, 290), p(60, 290)),
      wire('across', 'a.e', 'c.w', p(140, 130), p(300, 130)),
      wire('out', 'c.e', 'd.w', p(380, 130), p(560, 130)),
    ));
    expect(link(all, 'inner').parent).toBe('pg-group~rack');
    expect(link(all, 'inner').points).toEqual([[10, 70], [10, 230]]);
    expect(link(all, 'across').parent).toBe('pg-group~site');
    expect(link(all, 'out').parent).toBe('pg-layer~diagram');
  });

  it('counts an inward end on a frame as inside that frame, and an outward end as outside', () => {
    const all = exported(site(
      wire('inward', 'b.e', 'rack.e', p(140, 290), p(200, 290)),
      wire('outward', 'c.w', 'rack.e', p(300, 130), p(250, 130), p(250, 290), p(200, 290)),
    ));
    expect(link(all, 'inward').parent).toBe('pg-group~rack');
    expect(link(all, 'outward').parent).toBe('pg-group~site');
    expect(link(all, 'outward').points).toEqual([[230, 110], [230, 270]]);
  });

  it('is an ancestor when a frame that paints later would cover the line', () => {
    // `wide` stands beside the rack and paints after it, because its id sorts later. The link of two rack members goes through it.
    const d = site(wire('tour', 'a.e', 'b.e', p(140, 130), p(260, 130), p(260, 290), p(140, 290)));
    d.items.push(box('wide', 'group', 220, 200, 70, 60, { parent: 'site' }));
    expect(link(exported(d), 'tour').parent).toBe('pg-group~site');
    // A frame that paints before the rack hides nothing: the link stays with its members.
    d.items.at(-1)!.id = 'early';
    expect(link(exported(d), 'tour').parent).toBe('pg-group~rack');
  });

  it('gives a self-link to its node, so its bends follow the node', () => {
    const d = site(wire('loop', 'a.e', 'a.s', p(140, 130), p(170, 130), p(170, 190), p(100, 190), p(100, 160)));
    expect(link(exported(d), 'loop').parent).toBe('pg-node~a');
    expect(link(exported(d), 'loop').points).toEqual([[110, 30], [110, 90], [40, 90]]);
  });

  it('puts the taps of a bus in the frame that holds the bus and the node', () => {
    const drawing = autoLayout(parse(['groups: {hall: {}}', 'nodes:', ...['a', 'b', 'c'].map(n => `  ${n}: {group: hall}`),
      'links:', '  - {from: a, to: b, class: sync}', '  - {from: b, to: c, class: sync}', '  - {from: a, to: c, class: sync}'].join('\n')), { fast: true }).recommended.drawing;
    const taps = [...exported(drawing).values()].filter(c => c.id.startsWith('pg-busStub~'));
    expect(taps).toHaveLength(3);
    expect(taps.map(c => c.parent)).toEqual(Array(3).fill('pg-group~hall'));
  });
});

describe('the corners of a link in draw.io', () => {
  const square = [p(140, 130), p(260, 130), p(260, 290), p(140, 290)];

  it('stores the true corners only, and lets draw.io round them', () => {
    const { points, style } = link(exported(site(wire('w', 'a.e', 'b.e', ...square))), 'w');
    expect(points).toEqual([[220, 70], [220, 230]]);
    expect([style.edgeStyle, style.rounded]).toEqual(['none', '1']);
    // The SVG has a quarter circle of 4 px. The curve of draw.io is nearest to it with a reach of 4 to 5 px.
    expect([8, 10]).toContain(Number(style.arcSize));
  });

  it('leaves out a point on a straight run, and keeps a chord without points', () => {
    const [a, b, c, e] = square as [Point, Point, Point, Point];
    const d = site(wire('w', 'a.e', 'b.e', a, p(200, 130), b, p(260, 200), c, e), wire('chord', 'a.s', 'b.n', p(100, 160), p(100, 260)));
    expect(link(exported(d), 'w').points).toEqual([[220, 70], [220, 230]]);
    expect(link(exported(d), 'chord').points).toEqual([]);
    expect(link(exported(d), 'chord').style.rounded).toBe('0');
  });

  it('draws sharp corners in the classic theme', () => {
    const style = link(cells(renderAutoDrawio(site(wire('w', 'a.e', 'b.e', ...square)), 'classic', undefined, { legend: false })), 'w').style;
    expect([style.rounded, style.arcSize]).toEqual(['0', undefined]);
  });

  it('keeps the whole link sharp when one corner has no room: draw.io has one corner size for a link', () => {
    // The dot of `near` leaves no clearance at the corner (260, 130). The SVG keeps that corner sharp and rounds the other one.
    const d = site(wire('w', 'a.e', 'b.e', ...square));
    d.items.push(box('near', 'node', 261, 60, 30, 72));
    const style = link(exported(d), 'w').style;
    expect([style.rounded, style.arcSize]).toEqual(['0', undefined]);
  });

  it('takes the corner size that is nearest to the curve of the SVG, 60 px at most', () => {
    // An angled bend with long runs: the curve of the SVG cuts the corner far more than 4 px.
    const d = site(wire('w', 'a.e', 'b.e', p(140, 130), p(260, 210), p(140, 290)));
    const { points, style } = link(exported(d), 'w');
    expect(points).toEqual([[220, 150]]);
    expect(style.rounded).toBe('1');
    expect(Number(style.arcSize)).toBe(60);
  });

  it('anchors the label on the stored line', () => {
    const d = site({ ...wire('w', 'a.e', 'b.e', ...square), label: { text: '10G', font: 9, weight: 400, lineHeight: 11, w: 20, h: 11 }, labelBox: { x: 270, y: 204.5, w: 20, h: 11 } });
    const cell = link(exported(d), 'w');
    // The middle of the run at x = 260 is the middle of the line of 120 + 160 + 120 px; the label is 20 px to the right.
    expect(Number(cell.geometry.getAttribute('x'))).toBeCloseTo(0, 9);
    const offset = Array.from(cell.geometry.getElementsByTagName('mxPoint')).find(e => e.getAttribute('as') === 'offset')!;
    expect([Number(offset.getAttribute('x')), Number(offset.getAttribute('y'))]).toEqual([20, 0]);
  });

  it('gives an end dot the colour of its port', () => {
    const { style } = link(exported(site(wire('w', 'a.e', 'b.e', ...square))), 'w');
    for (const end of ['start', 'end']) {
      expect(style[end + 'FillColor']).toMatch(/^light-dark\(/);
      expect(style[end + 'FillColor']).not.toBe(style.strokeColor);
      expect(style[end + 'StrokeColor']).toBe(style[end + 'FillColor']);
    }
  });
});

describe('the title of a frame in draw.io', () => {
  /** The base spacing that draw.io adds to a text at the top and at the bottom of its cell. */
  const base = { top: 5, bottom: 1 };

  it('is the label of the frame, also when a link crosses it', () => {
    const doc = parse(readFileSync('goldens/synthetic/a-group-title-yields-with-a-halo.yaml', 'utf8'));
    const drawing = autoLayout(doc).recommended.drawing, all = exported(drawing);
    const halo = drawing.items.filter(b => b.titleHalo);
    expect(halo.length).toBeGreaterThan(0);
    for (const b of halo) expect(all.get('pg-group~' + b.id)!.label).toBe(b.title.text);
    expect([...all.keys()].filter(id => id.startsWith('pg-groupTitle~'))).toEqual([]);
  });

  it('is centred with small margins, and hangs on the nearer side', () => {
    const d = site(), rack = d.items.find(b => b.id === 'rack')!;
    const top = exported(d).get('pg-group~rack')!.style;
    expect(top).toMatchObject({ align: 'center', verticalAlign: 'top' });
    expect(top.spacingLeft).toBe(top.spacingRight);
    expect(Number(top.spacingLeft)).toBeLessThanOrEqual(12);
    expect(top.spacingBottom).toBeUndefined();
    rack.titleBox.y = rack.y + rack.h - 6 - 15;
    const bottom = exported(d).get('pg-group~rack')!.style;
    expect(bottom).toMatchObject({ align: 'center', verticalAlign: 'bottom' });
    expect(bottom.spacingTop).toBeUndefined();
    expect(Number(bottom.spacingBottom) + base.bottom).toBeLessThan(12);
    expect(Number(top.spacingTop) + base.top).toBeLessThan(12);
  });

  it('keeps its distance to the nearer corner when it stands off the centre', () => {
    const d = site(), rack = d.items.find(b => b.id === 'rack')!;
    rack.titleBox.x = rack.x + 8;
    const left = exported(d).get('pg-group~rack')!.style;
    expect(left.align).toBe('left');
    expect(Number(left.spacingLeft)).toBeGreaterThanOrEqual(8);
    expect(Number(left.spacingLeft)).toBeLessThan(20);
    rack.titleBox.x = rack.x + rack.w - 8 - 40;
    const right = exported(d).get('pg-group~rack')!.style;
    expect(right.align).toBe('right');
    expect(right.spacingRight).toBe(left.spacingLeft);
  });

  it('stays with the middle when it stands only a few px beside it', () => {
    const d = site(), rack = d.items.find(b => b.id === 'rack')!;
    rack.titleBox.x += 3;
    const style = exported(d).get('pg-group~rack')!.style;
    expect(style.align).toBe('center');
    // draw.io moves a centred text by half of the difference of the two spacings.
    expect((Number(style.spacingLeft) - Number(style.spacingRight)) / 2).toBe(3);
  });

  it('gives a frame no connection points of its own', () => {
    const all = exported(site());
    for (const id of ['pg-group~site', 'pg-group~rack']) expect(all.get(id)!.style.points).toBe('[]');
  });

  it('writes a duo title as an editable part of the duo that follows its size', () => {
    const drawing = autoLayout(parse(readFileSync('goldens/synthetic/drawio-duo-title.yaml', 'utf8')), { fast: true }).recommended.drawing;
    const all = exported(drawing), duo = drawing.items.find(b => b.duoId)!, cell = all.get('pg-duoTitle~' + duo.duoId)!;
    expect(cell.parent).toBe('pg-duo~' + duo.duoId);
    expect(cell.style).toMatchObject({ part: '1', movable: '0', resizable: '0', connectable: '0', fillColor: 'none' });
    expect(cell.style.editable).toBeUndefined();
    expect(cell.geometry.getAttribute('relative')).toBe('1');
    expect(Number(cell.geometry.getAttribute('x'))).toBe(0.5);
    expect(all.get('pg-duo~' + duo.duoId)!.style.points).toBe('[]');
    // The links between the two members move with the pair.
    const mutual = drawing.links.filter(w => [w.from, w.to].every(id => drawing.items.find(b => b.id === drawing.pins.find(t => t.id === id)!.owner)!.parent === duo.id));
    expect(mutual.length).toBeGreaterThan(0);
    const parents = [...all.values()].filter(c => c.id.startsWith('pg-link~')).map(c => c.parent);
    expect(parents.filter(id => id === 'pg-duo~' + duo.duoId)).toHaveLength(mutual.length);
  });
});
