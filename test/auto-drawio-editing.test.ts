/**
 * The draw.io export as a document that a person edits: which cell owns a link, which points a link stores, how it is
 * rounded, and how a frame holds its title. Each test reads the exported XML.
 */
import { readFileSync } from 'node:fs';
import { DOMParser } from '@xmldom/xmldom';
import type { Element as XmlElement } from '@xmldom/xmldom';
import { describe, expect, it } from 'vitest';
import { drawioProblems } from '../scripts/sheet-check.mjs';
import { autoLayout, evaluate, makeNetwork } from '../src/auto/index.js';
import { labelArea } from '../src/auto/link-labels.js';
import { renderAutoDrawio } from '../src/auto/render.js';
import type { Body, Drawing, Point, Rect, Terminal, Wire } from '../src/auto/types.js';
import { boxBounds } from '../src/geometry/rotated-box.js';
import { parse } from '../src/input.js';
import { textLines } from '../src/auto/name-box.js';
import { labelTurn, leanRun, linkLabelPlace } from '../src/render/drawio-cells.js';
import { edgeText } from '../src/render/port-text.js';
import { hiddenLabelSheet } from './hidden-label-sheet.js';

const p = (x: number, y: number): Point => ({ x, y });
const title = (text: string) => ({ text, font: 12, weight: 700 as const, lineHeight: 15, w: 40, h: 15 });
const box = (id: string, kind: 'node' | 'group', x: number, y: number, w: number, h: number, extra: Partial<Body> = {}): Body =>
  ({ id, kind, x, y, w, h, title: title(id), margin: 0, titleBox: { x: x + w / 2 - 20, y: y + 6, w: 40, h: 15 }, ...extra });
/** A dot: an unnamed port of a node, or an end on a frame. */
const dot = (id: string, owner: string, side: Terminal['side'], at: Point, kind: 'anonymous' | 'frame' = 'anonymous'): Terminal =>
  ({ id, owner, side, kind, active: true, x: at.x - 3, y: at.y - 3, w: 6, h: 6 });
const wire = (id: string, from: string, to: string, ...points: Point[]): Wire => ({ id, from, to, primary: false, points });

interface Cell { id: string; label: string; parent: string; source: string; target: string; style: Record<string, string>; geometry: XmlElement; points: [number, number][] }
function cells(xml: string): Map<string, Cell> {
  const doc = new DOMParser().parseFromString(xml, 'text/xml'), found = new Map<string, Cell>();
  for (const o of Array.from(doc.getElementsByTagName('object'))) {
    const cell = o.getElementsByTagName('mxCell')[0]!, geometry = cell.getElementsByTagName('mxGeometry')[0]!;
    if (!geometry) continue;
    found.set(o.getAttribute('id')!, {
      id: o.getAttribute('id')!, label: o.getAttribute('label')!, parent: cell.getAttribute('parent')!, geometry,
      source: cell.getAttribute('source') ?? '', target: cell.getAttribute('target') ?? '',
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

  /** The frames of a file in the order in which draw.io paints them. */
  const painted = (all: Map<string, Cell>, ...ids: string[]) => [...all.keys()].filter(id => ids.includes(id));

  it('is that frame also when the line runs through a sibling: the sibling paints first, whatever its name', () => {
    // `wide` and `early` stand beside the rack. The link of two rack members goes through them.
    for (const name of ['wide', 'early']) {
      const d = site(wire('tour', 'a.e', 'b.e', p(140, 130), p(260, 130), p(260, 290), p(140, 290)));
      d.items.push(box(name, 'group', 220, 200, 70, 60, { parent: 'site' }));
      const all = exported(d);
      expect(link(all, 'tour').parent).toBe('pg-group~rack');
      expect(painted(all, 'pg-group~rack', 'pg-group~' + name)).toEqual(['pg-group~' + name, 'pg-group~rack']);
    }
  });

  it('is that frame also when the line runs through a body deep in the subtree of another frame', () => {
    const d = site(wire('tour', 'a.e', 'b.e', p(140, 130), p(260, 130), p(260, 290), p(140, 290)));
    d.items.push(box('wing', 'group', 210, 180, 100, 100, { parent: 'site' }), box('e', 'node', 230, 200, 60, 60, { parent: 'wing' }));
    const all = exported(d);
    expect(link(all, 'tour').parent).toBe('pg-group~rack');
    expect(painted(all, 'pg-group~rack', 'pg-group~wing', 'pg-node~e')).toEqual(['pg-group~wing', 'pg-node~e', 'pg-group~rack']);
  });

  it('is that frame also when the label reaches into a sibling, turned or not', () => {
    // The line stays inside `g`. Its label stands beside the run and reaches into `z`.
    const { drawing } = hiddenLabelSheet(), wire = drawing.links[0]!;
    expect(labelArea(wire)!.rotation).toBe(-90);
    // The same place with a horizontal label.
    const flat = structuredClone(drawing), box = flat.links[0]!;
    delete box.labelSegment;
    box.labelBox = { ...box.labelBox!, w: 26, h: 11 };
    for (const d of [drawing, flat]) {
      const all = exported(d);
      expect(link(all, 'a->b').parent).toBe('pg-group~g');
      expect(painted(all, 'pg-group~g', 'pg-group~z')).toEqual(['pg-group~z', 'pg-group~g']);
    }
  });

  it('is an ancestor only when the orders contradict each other, for as few links as possible', () => {
    // Two links of the rack go through `wide`, and one link of `wide` goes through the rack: one of the two frames paints last.
    const d = site(
      wire('tour', 'a.e', 'b.e', p(140, 130), p(260, 130), p(260, 290), p(140, 290)),
      wire('trip', 'a.s', 'b.e', p(100, 160), p(100, 180), p(270, 180), p(270, 290), p(140, 290)),
      wire('back', 'e.w', 'f.w', p(230, 160), p(190, 160), p(190, 230), p(230, 230)),
    );
    d.items.push(box('wide', 'group', 220, 120, 70, 150, { parent: 'site' }),
      box('e', 'node', 230, 150, 40, 20, { parent: 'wide' }), box('f', 'node', 230, 220, 40, 20, { parent: 'wide' }));
    d.pins.push(dot('e.w', 'e', 'W', p(230, 160)), dot('f.w', 'f', 'W', p(230, 230)));
    const parents = (drawing: Drawing) => { const all = exported(drawing); return ['tour', 'trip', 'back'].map(id => link(all, id).parent); };
    expect(parents(d)).toEqual(['pg-group~rack', 'pg-group~rack', 'pg-group~site']);
    // The order of the lists in the drawing decides nothing (R3).
    const turned = { ...d, items: [...d.items].reverse(), links: [...d.links].reverse(), pins: [...d.pins].reverse() };
    expect(parents(turned)).toEqual(parents(d));
    expect([...exported(turned).keys()].filter(id => /^pg-(group|node)~/.test(id))).toEqual([...exported(d).keys()].filter(id => /^pg-(group|node)~/.test(id)));
  });

  it('is that frame for each link outside a contradiction', () => {
    // The two links of `b` go through `z` and the two links of `z` through `b`. The one link of `c` goes through `b`, so `c` waits
    // for one link only, less than `b` and `z`. But `c` is in no contradiction: `b` can still paint before it.
    const d: Drawing = { canvas: { x: 0, y: 0, w: 980, h: 680 }, items: [], pins: [], links: [] };
    for (const [group, x, y, side, lane, count] of [['z', 40, 100, 'E', 385, 4], ['b', 350, 145, 'W', 265, 4], ['c', 660, 190, 'W', 575, 2]] as const) {
      d.items.push(box(group, 'group', x, 30, 260, 600));
      const at = (i: number) => p(x + (side === 'E' ? 170 : 90), y + i * 135);
      for (let i = 0; i < count; i++) {
        d.items.push(box(group + i, 'node', x + 90, at(i).y - 20, 80, 40, { parent: group }));
        d.pins.push(dot(`${group}${i}.p`, group + i, side, at(i)));
        if (i % 2) d.links.push(wire(group + i, `${group}${i - 1}.p`, `${group}${i}.p`, at(i - 1), p(lane, at(i - 1).y), p(lane, at(i).y), at(i)));
      }
    }
    for (const drawing of [d, { ...d, items: [...d.items].reverse(), links: [...d.links].reverse(), pins: [...d.pins].reverse() }]) {
      const all = exported(drawing);
      expect(['c1', 'z1', 'z3', 'b1', 'b3'].map(id => link(all, id).parent)).toEqual(['pg-group~c', 'pg-group~z', 'pg-group~z', 'pg-layer~diagram', 'pg-layer~diagram']);
      expect(painted(all, 'pg-group~b', 'pg-group~c', 'pg-group~z')).toEqual(['pg-group~b', 'pg-group~c', 'pg-group~z']);
    }
  });

  it('is the frame for each inner link of two frames with detours, with the full and the fast search', () => {
    const doc = parse(readFileSync('goldens/synthetic/two-rank-rows-of-one-frame-are-ordered-together.yaml', 'utf8'));
    for (const fast of [false, true]) {
      const all = cells(renderAutoDrawio(autoLayout(doc, { fast }).recommended.drawing, 'auto', doc));
      const inner = [...all.values()].filter(c => c.id.startsWith('pg-link~') && ['source', 'target'].every(end =>
        all.get((all.get(c[end as 'source'])!.id.startsWith('pg-port~') ? all.get(c[end as 'source'])!.parent : c[end as 'source']))?.parent === 'pg-group~core'));
      expect(inner).toHaveLength(19);
      expect(inner.map(c => c.parent)).toEqual(Array(19).fill('pg-group~core'));
    }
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

describe('the connection points of a node in draw.io', () => {
  const points = (all: Map<string, Cell>, id: string) => JSON.parse(all.get('pg-node~' + id)!.style.points!) as number[][];

  it('stand where its links attach, one for each place, from the top to the bottom and from the left to the right', () => {
    const all = exported(site(
      wire('one', 'a.e', 'c.w', p(140, 130), p(300, 130)), wire('two', 'c.w', 'a.e', p(300, 130), p(250, 160), p(140, 130)),
      wire('down', 'a.s', 'b.n', p(100, 160), p(100, 260)), wire('left', 'b.w', 'a.w', p(60, 290), p(50, 290), p(50, 130), p(60, 130)),
    ));
    expect(points(all, 'a')).toEqual([[0, 0.5, 0], [1, 0.5, 0], [0.5, 1, 0]]);
    expect(points(all, 'b')).toEqual([[0.5, 0, 0], [0, 0.5, 0]]);
    expect(points(all, 'c')).toEqual([[0, 0.5, 0]]);
    expect(points(all, 'd')).toEqual([]);
  });

  it('are the places that the ends of the links state, digit for digit, so a moved end can snap back to its place', () => {
    let some = 0, none = 0;
    for (const name of ['a-full-mesh-on-one-row-draws-as-one-bus', 'group-port-binding', 'a-link-label-takes-a-free-stretch-of-its-cable']) {
      const doc = parse(readFileSync(`goldens/synthetic/${name}.yaml`, 'utf8')), xml = renderAutoDrawio(autoLayout(doc, { fast: true }).recommended.drawing, 'auto', doc);
      const all = cells(xml), ends = new Map<string, Set<string>>();
      for (const c of all.values()) for (const [id, end] of [[c.source, 'exit'], [c.target, 'entry']] as const)
        if (id) ends.set(id, (ends.get(id) ?? new Set()).add(`[${c.style[end + 'X']},${c.style[end + 'Y']},0]`));
      for (const node of [...all.values()].filter(c => c.id.startsWith('pg-node~'))) {
        const own = ends.get(node.id) ?? new Set(), stated = node.style.points!.slice(1, -1).split(/,(?=\[)/).filter(Boolean);
        expect(new Set(stated), node.id).toEqual(own);
        expect(stated).toHaveLength(own.size);
        if (own.size) some++; else none++;
      }
      // The hover arrows start a link from a node with no point near the pointer.
      expect(xml).toContain(' arrows="1" ');
    }
    expect(some).toBeGreaterThan(5);
    expect(none).toBeGreaterThan(0);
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

  it('keeps a right angle where a redundant point subdivides either leg just beside the corner', () => {
    const [a, b, c, e] = square as [Point, Point, Point, Point];
    for (const points of [[a, b, p(260, 130 + 1e-8), c, e], [a, p(260 - 1e-8, 130), b, c, e], [a, b, c, p(260 - 1e-8, 290), e], [a, b, p(260, 290 - 1e-8), c, e]])
      for (const theme of ['auto', 'classic'] as const) {
        const { points: stored } = link(cells(renderAutoDrawio(site(wire('w', 'a.e', 'b.e', ...points)), theme, undefined, { legend: false })), 'w');
        expect(stored).toHaveLength(2);
        for (const [i, [x, y]] of [[220, 70], [220, 230]].entries()) {
          expect(stored[i]![0]).toBeCloseTo(x!, 6);
          expect(stored[i]![1]).toBeCloseTo(y!, 6);
        }
      }
  });

  it('keeps the clearance between two corners of one link', () => {
    // The step of 6 px: with a reach of 2 px the two curves would stand 2 px apart. The SVG leaves 4 px.
    const step = site(wire('w', 'a.e', 'b.e', p(140, 130), p(260, 130), p(260, 136), p(280, 136), p(280, 290), p(140, 290)));
    expect(link(exported(step), 'w').style.arcSize).toBe('2');
    // A step of 5 px leaves no room for two corners, and a step of 40 px does not limit them.
    for (const [height, rounded] of [[5, '0'], [40, '1']] as const) {
      const d = site(wire('w', 'a.e', 'b.e', p(140, 130), p(260, 130), p(260, 130 + height), p(280, 130 + height), p(280, 290), p(140, 290)));
      expect(link(exported(d), 'w').style.rounded).toBe(rounded);
    }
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

  /** The point of draw.io for a relative position from -1 to 1 along the stored line. */
  const along = (line: Point[], at: number): Point => {
    const lengths = line.slice(1).map((q, i) => Math.hypot(q.x - line[i]!.x, q.y - line[i]!.y));
    let left = (at / 2 + 0.5) * lengths.reduce((a, b) => a + b, 0);
    for (const [i, length] of lengths.entries()) {
      if (left <= length || i === lengths.length - 1) return p(line[i]!.x + (line[i + 1]!.x - line[i]!.x) * left / length, line[i]!.y + (line[i + 1]!.y - line[i]!.y) * left / length);
      left -= length;
    }
    throw new Error('empty line');
  };

  it('anchors a label on the stored line, not on the curve of the SVG', () => {
    // The angled bend makes the curve much shorter than the stored line, and the label stands away from the middle.
    const line = [p(140, 130), p(260, 210), p(140, 290)], label = { text: '10G', font: 9, weight: 400 as const, lineHeight: 11, w: 20, h: 11 };
    const flat = site({ ...wire('w', 'a.e', 'b.e', ...line), label, labelBox: { x: 165, y: 230, w: 20, h: 11 } });
    const cell = link(exported(flat), 'w'), run = Math.hypot(120, 80);
    expect(cell.style.rounded).toBe('1');
    // Its distance is at right angles to the second run, so it needs no offset.
    const at = along(line, Number(cell.geometry.getAttribute('x'))), away = Number(cell.geometry.getAttribute('y'));
    expect(at.x + away * 80 / run).toBeCloseTo(175, 6);
    expect(at.y + away * 120 / run).toBeCloseTo(235.5, 6);

    // A turned label is a cell of its own. It stands on the second run, at 0.7 of it. Its offset goes to its corner.
    const chipBox = boxBounds({ x: 166, y: 260.5, w: 20, h: 11, rotation: -Math.atan2(80, 120) * 180 / Math.PI });
    const turned = site({ ...wire('w', 'a.e', 'b.e', ...line), label, labelBox: chipBox, labelSegment: 1 });
    const chip = exported(turned).get('pg-linkLabel~w')!, corner = chip.geometry.getElementsByTagName('mxPoint')[0]!;
    const from = along(line, Number(chip.geometry.getAttribute('x'))), gap = Number(chip.geometry.getAttribute('y'));
    expect(from.x + gap * 80 / run + Number(corner.getAttribute('x')) + 10).toBeCloseTo(176, 6);
    expect(from.y + gap * 120 / run + Number(corner.getAttribute('y')) + 5.5).toBeCloseTo(266, 6);
  });

  const text = { text: '10G', font: 9, weight: 400 as const, lineHeight: 11, w: 20, h: 11 };
  /** The label of a link with its middle at `c`, on the run `segment` when it is turned: the keys that say how draw.io turns it. */
  const labelled = (c: Point, segment: number | undefined, from: string, to: string, ...points: Point[]) => {
    const w: Wire = { ...wire('w', from, to, ...points), label: text, labelBox: { x: c.x - 10, y: c.y - 5.5, w: 20, h: 11 } };
    if (segment !== undefined) { w.labelSegment = segment; const { rotation } = labelArea(w)!; w.labelBox = boxBounds({ ...w.labelBox!, rotation }); }
    const all = exported(site(w)), cell = all.get('pg-linkLabel~w') ?? link(all, 'w'), offset = Array.from(cell.geometry.getElementsByTagName('mxPoint')).find(e => e.getAttribute('as') === 'offset');
    const half = cell.id === 'pg-linkLabel~w' ? [10, 5.5] as const : [0, 0] as const, n = (v: number) => Number(v.toFixed(6)) + 0;
    return { turns: cell.style.labelAutoRotate === '1', y: n(Number(cell.geometry.getAttribute('y'))), rest: [n(Number(offset?.getAttribute('x') ?? 0) + half[0]), n(Number(offset?.getAttribute('y') ?? 0) + half[1])] };
  };

  it('turns a label with its link, and keeps its distance at right angles to the line', () => {
    const E = [p(140, 130), p(300, 130)] as const, N = [p(100, 260), p(100, 160)] as const;
    // A level label above a level line: the left side of a line drawn to the right, the right side of a line drawn to the left.
    expect(labelled(p(220, 120), undefined, 'a.e', 'c.w', ...E)).toEqual({ turns: true, y: 10, rest: [0, 0] });
    expect(labelled(p(220, 120), undefined, 'c.w', 'a.e', E[1], E[0])).toEqual({ turns: true, y: -10, rest: [0, 0] });
    // A turned label on the left of a line straight up. The text goes up, as draw.io turns it.
    expect(labelled(p(90.5, 210), 0, 'b.n', 'a.s', ...N)).toEqual({ turns: true, y: 9.5, rest: [0, 0] });
    // A slanted line, in both directions.
    const S = [p(100, 160), p(300, 130)] as const, L = Math.hypot(200, 30), above = p(200 - 9.5 * 30 / L, 145 - 9.5 * 200 / L);
    expect(labelled(above, 0, 'a.s', 'c.w', ...S)).toEqual({ turns: true, y: 9.5, rest: [0, 0] });
    expect(labelled(above, 0, 'c.w', 'a.s', S[1], S[0])).toEqual({ turns: true, y: -9.5, rest: [0, 0] });
  });

  /** How far the upper end of a run stands to the right of the lower one in the file, by the arithmetic of draw.io. */
  const leans = (all: Map<string, Cell>, run: number) => {
    const { style, source, target, points, parent } = link(all, 'w'), n = (c: Cell, k: string) => Number(c.geometry.getAttribute(k) ?? 0);
    const at = (id: string): { x: number; y: number } => { const c = all.get(id); if (!c) return p(0, 0); const up = at(c.parent); return p(up.x + n(c, 'x'), up.y + n(c, 'y')); };
    const end = (id: string, k: string) => p(at(id).x + Number(style[k + 'X']) * n(all.get(id)!, 'width') + Number(style[k + 'Dx'] ?? 0), at(id).y + Number(style[k + 'Y']) * n(all.get(id)!, 'height'));
    const line = [end(source, 'exit'), ...points.map(([x, y]) => p(at(parent).x + x, at(parent).y + y)), end(target, 'entry')], a = line[run]!, b = line[run + 1]!;
    return a.y < b.y ? a.x - b.x : b.x - a.x;
  };

  it('lets a vertical run lean to the right under a turned label, so that no zoom turns the text over', () => {
    // Up to 1e-5 px the drawing takes a run as vertical. `up3` of the review leans to the left by 1e-9 px.
    for (const drift of [0, 1e-12, -1e-12, 1e-9, -1e-9, 9.999e-6, -9.999e-6]) for (const up of [true, false]) {
      const low = p(100, 260), high = p(100 + drift, 160), [from, to] = up ? [low, high] : [high, low];
      const w: Wire = { ...wire('w', up ? 'b.n' : 'a.s', up ? 'a.s' : 'b.n', from, to), label: text, labelSegment: 0, labelBox: { x: 85 + drift / 2, y: 200, w: 11, h: 20 } };
      const d = site(w), pin = d.pins.find(q => q.id === 'a.s')!;
      pin.x += drift;
      const all = exported(d), chip = all.get('pg-linkLabel~w')!, { style } = link(all, 'w');
      expect([chip.style.rotation, chip.style.labelAutoRotate]).toEqual(['-90', '1']);
      expect(leans(all, 0)).toBeCloseTo(0.0001, 9);
      // The pin stays on the connection point of its node.
      const points = JSON.parse(all.get(up ? 'pg-node~b' : 'pg-node~a')!.style.points!) as number[][];
      expect(points).toContainEqual([Number(style.exitX), Number(style.exitY), 0]);
      expect(style.entryDx).toBeUndefined();
    }
  });

  it('leans a run beside or between corners, and leaves every other line as it is', () => {
    const line = [p(140, 130), p(260, 130), p(260, 290), p(140, 290)];
    const at = (points: Point[], from: string, to: string, box: Rect, labelSegment?: number) =>
      exported(site({ ...wire('w', from, to, ...points), label: text, labelBox: box, ...(labelSegment === undefined ? {} : { labelSegment }) }));
    for (const [points, from, to] of [[line, 'a.e', 'b.e'], [[...line].reverse(), 'b.e', 'a.e']] as const) {
      const all = at([...points], from, to, { x: 245, y: 200, w: 11, h: 20 }, 1);
      expect(leans(all, 1)).toBeCloseTo(0.0001, 9);
      expect([link(all, 'w').style.exitDx, link(all, 'w').style.entryDx]).toEqual([undefined, undefined]);
    }
    // The first and the last run move their end on the node, and not the corner.
    expect(leanRun([p(0, 0), p(0, 50), p(40, 50)], 0)).toEqual({ exitDx: 0.0001, corners: [p(0, 50)] });
    expect(leanRun([p(40, 50), p(0, 50), p(0, 0)], 1)).toEqual({ entryDx: 0.0001, corners: [p(0, 50)] });
    // Level text beside the same vertical run.
    const level = link(at(line, 'a.e', 'b.e', { x: 270, y: 204, w: 20, h: 11 }), 'w');
    expect(level.style.exitDx).toBeUndefined();
    expect(level.points.map(q => q[0])).toEqual([220, 220]);
  });

  it('leans an end of a square connector from the corner that draw.io rounds to a tenth of a px', () => {
    const line = [p(10.04, 0), p(10.04, 50), p(80, 50), p(80, 90)];
    expect(10.04 + leanRun(line, 0, 0).exitDx!).toBeCloseTo(10.0001, 9);
    expect(10.04 + leanRun(line, 0, 0.02).exitDx!).toBeCloseTo(10.0801, 9);
    expect(leanRun(line, 2, 0)).toMatchObject({ entryDx: expect.closeTo(-0.0001, 9) });
    const middle = [p(0, 0), p(30, 0), p(30, 50), p(0, 50)];
    expect(leanRun(middle, 1, 0)).toEqual({ corners: [p(30, 0), p(30, 50)] });
  });

  it('counts the way along a line as draw.io does: 6 decimals, then whole px', () => {
    // The label is nearest to the first run at 69 px and to the second one at 70 px of a line of 240 px.
    const line = [p(0, 0), p(114, 0), p(114, 126)], gap = { x: 0, y: 44.25 }, angle = (length: number) => linkLabelPlace(line, 2 * length / 240 - 1, gap, 0).run;
    expect(angle(69.499999)).toBe(0);
    expect(angle(69.4999998)).toBe(1);
    expect(angle(69.5)).toBe(1);
  });

  it('turns a label on a line straight down too, at the same place, and keeps the drawn angle for older versions', () => {
    expect(labelled(p(90.5, 210), 0, 'a.s', 'b.n', p(100, 160), p(100, 260))).toEqual({ turns: true, y: -9.5, rest: [0, 0] });
    const w: Wire = { ...wire('w', 'a.s', 'b.n', p(100, 160), p(100, 260)), label: text, labelBox: { x: 85, y: 200, w: 11, h: 20 }, labelSegment: 0 };
    expect(exported(site(w)).get('pg-linkLabel~w')!.style.rotation).toBe('-90');
  });

  it('gives no key to level text that draw.io would turn away from its drawn angle', () => {
    // Level text beside a vertical or a slanted line.
    expect(labelled(p(85, 210), undefined, 'b.n', 'a.s', p(100, 260), p(100, 160)).turns).toBe(false);
    expect(labelled(p(200, 120), undefined, 'a.s', 'c.w', p(100, 160), p(300, 130)).turns).toBe(false);
  });

  it('takes the run that draw.io takes on a line with corners', () => {
    const line = [p(140, 130), p(260, 130), p(260, 290), p(140, 290)];
    expect(labelled(p(250.5, 210), 1, 'a.e', 'b.e', ...line)).toEqual({ turns: true, y: -9.5, rest: [0, 0] });
    expect(labelled(p(250.5, 210), 1, 'b.e', 'a.e', ...[...line].reverse())).toEqual({ turns: true, y: 9.5, rest: [0, 0] });
    // Beside a corner: draw.io measures `y` from the run after the corner. Both runs are as near, so the label has no key.
    expect(labelled(p(270, 120), undefined, 'a.e', 'b.e', ...line)).toEqual({ turns: false, y: 10, rest: [0, -10] });
  });

  it('gives no key when a run of another angle is as near as the nearest one, within 0.001 px', () => {
    const key = (line: Point[], x: number, gap: Point, angle: number) => { const { key, ...rest } = labelTurn(line, x, linkLabelPlace(line, x, gap, angle), angle); return { key: key.labelAutoRotate, ...rest }; };
    const line = [p(0, 0), p(100, 0), p(100, 100)], still = { key: undefined, corners: [p(100, 0)] };
    // Level text 18 px below the level run. The vertical run is `more` px further away than that.
    const level = (more: number) => key(line, 2 * 82 / 200 - 1, p(-more, 18), 0);
    expect(level(0.0011)).toEqual({ ...still, key: 1 });
    for (const more of [0.0009, 1e-12, 0, -1e-12, -0.0011]) expect(level(more), `${more}`).toEqual(still);
    // Turned text 18 px beside a vertical run between two corners, and the upper level run `more` px further away. The lean brings that
    // run 0.0001 px nearer, and stays when the label has no key.
    const three = [...line, p(0, 100)];
    const turned = (more: number) => key(three, 2 * 118 / 300 - 1, p(-18, more), -90);
    expect(turned(0.0012)).toEqual({ key: 1, corners: [p(100.0001, 0), p(100, 100)] });
    for (const more of [0.00105, 0.0009]) expect(turned(more), `${more}`).toEqual({ key: undefined, corners: [p(100.0001, 0), p(100, 100)] });
    // At no difference the level run comes first, so nothing leans.
    expect(turned(0)).toEqual({ key: undefined, corners: three.slice(1, -1) });
    // Two runs of one direction, and a run of no length on a level run, give one angle.
    expect(key([p(0, 0), p(50, 0), p(100, 0)], 0, p(0, -8), 0).key).toBe(1);
    expect(key([p(0, 0), p(50, 0), p(50, 0), p(100, 0)], 0, p(0, -8), 0).key).toBe(1);
  });

  it('has no distance and no wrong turn from a run of no length or from noise', () => {
    const none = { x: 0, y: 0 };
    expect(linkLabelPlace([p(0, 0), p(100, 0), p(100, 0), p(100, 50)], 0.2, { x: 0, y: -8 }, 0)).toEqual({ y: 8, rest: none, run: 0, along: true });
    expect(linkLabelPlace([p(0, 0), p(100, 1e-12)], 0, { x: 0, y: -8 }, 0)).toEqual({ y: 8, rest: none, run: 0, along: true });
    // A vertical line keeps its key when noise makes it lean.
    expect(linkLabelPlace([p(0, 100), p(0, 0)], 0, none, -90).along).toBe(true);
    expect(linkLabelPlace([p(0, 100), p(-1e-9, 0)], 0, none, -90).along).toBe(true);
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
  });

  it('has its baseline where the SVG has it, at the top and at the bottom of the frame', () => {
    // Measured in the editor of draw.io 33.0.9: 5 px of base spacing at the top and 1 px at the bottom, 2 px under the last baseline.
    expect([edgeText.top, edgeText.rise(12), edgeText.bottom, edgeText.drop]).toEqual([5, 11, 1, 2]);
    for (const y of [6, 279]) {
      const d = site(), rack = d.items.find(b => b.id === 'rack')!;
      rack.titleBox.y = rack.y + y;
      const style = exported(d).get('pg-group~rack')!.style, [baseline] = textLines(rack.title, y + 7.5, false).baselines;
      const painted = y === 6 ? Number(style.spacingTop) + 5 + 11 : rack.h - Number(style.spacingBottom) - 1 - 2;
      // The file holds whole px.
      expect(Math.abs(painted - baseline!)).toBeLessThanOrEqual(0.5);
    }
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

describe('the place of a frame in draw.io', () => {
  /** The site at a place that is not on whole pixels, on a sheet whose corner is not on whole pixels either. The rack has a named port on each of two sides. */
  function shifted(dx: number, dy: number): Drawing {
    const d = site(
      wire('inward', 'b.w', 'rack.w', p(60, 290), p(40, 290)),
      wire('outward', 'c.w', 'rack.e', p(300, 130), p(250, 130), p(250, 290), p(200, 290)),
      { ...wire('named', 'a.n', 'rack.up', p(100, 100), p(120, 60)), label: title('one'), labelBox: { x: 110, y: 72, w: 30, h: 15 } },
      wire('over', 'd.w', 'site.n', p(560, 130), p(500, 130), p(500, 5), p(300, 5), p(300, 20)),
    );
    const port = (id: string, side: Terminal['side'], x: number, y: number): Terminal =>
      ({ id, owner: 'rack', side, kind: 'named', active: true, label: { text: id.slice(5), font: 9, weight: 400, lineHeight: 11, w: 20, h: 11 }, x, y, w: 30, h: 16 });
    d.pins.push(dot('rack.w', 'rack', 'W', p(40, 290), 'frame'), dot('a.n', 'a', 'N', p(100, 100)), dot('site.n', 'site', 'N', p(300, 20), 'frame'),
      port('rack.up', 'N', 105, 52), port('rack.down', 'S', 85, 352));
    const move = (r: Point) => { r.x += dx; r.y += dy; };
    for (const b of d.items) { move(b); move(b.titleBox); }
    for (const t of d.pins) move(t);
    for (const w of d.links) { w.points.forEach(move); if (w.labelBox) move(w.labelBox); }
    d.canvas = { x: 0.1, y: -0.3, w: 700, h: 400 };
    return d;
  }
  const number = (e: XmlElement | undefined, key: string) => Number(e?.getAttribute(key) || 0);
  const offset = (c: Cell) => Array.from(c.geometry.getElementsByTagName('mxPoint')).find(e => e.getAttribute('as') === 'offset');
  /** The box of a cell on the sheet, in the coordinates of the drawing, as draw.io places it. */
  function placed(all: Map<string, Cell>, c: Cell, d: Drawing): Rect {
    const holder = all.get(c.parent), at = holder ? placed(all, holder, d) : { ...d.canvas, w: 0, h: 0 };
    const g = c.geometry, [x, y, w, h] = ['x', 'y', 'width', 'height'].map(k => number(g, k)) as [number, number, number, number];
    return g.getAttribute('relative') === '1' ? { x: at.x + x * at.w + number(offset(c), 'x'), y: at.y + y * at.h + number(offset(c), 'y'), w, h } : { x: at.x + x, y: at.y + y, w, h };
  }
  const close = (a: Point, b: Point) => { expect(a.x).toBeCloseTo(b.x, 6); expect(a.y).toBeCloseTo(b.y, 6); };
  const far = (r: Rect): Point => ({ x: r.x + r.w, y: r.y + r.h });
  const at = (r: Rect, style: Record<string, string>, end: 'exit' | 'entry'): Point => ({ x: r.x + r.w * Number(style[end + 'X']), y: r.y + r.h * Number(style[end + 'Y']) });

  // The rack is at 40, 60: with these shifts it goes back, forward, or in one direction only, against the corner of the sheet.
  for (const [dx, dy] of [[0.4, 0.1], [-0.35, 0.45], [0.1, 0.3]] as const) {
    it(`is on whole pixels, also in another frame, while all else keeps its place (${dx}, ${dy})`, () => {
      const d = shifted(dx, dy), all = exported(d);
      for (const id of ['site', 'rack']) {
        const cell = all.get('pg-group~' + id)!, body = d.items.find(b => b.id === id)!, now = placed(all, cell, d);
        expect([number(cell.geometry, 'x'), number(cell.geometry, 'y')].map(Number.isInteger)).toEqual([true, true]);
        expect(Math.max(Math.abs(now.x - body.x), Math.abs(now.y - body.y))).toBeLessThanOrEqual(0.5 + 1e-9);
        close(far(now), far(body));
      }
      for (const b of d.items.filter(b => b.kind === 'node')) {
        const now = placed(all, all.get('pg-node~' + b.id)!, d);
        close(now, b);
        close(far(now), far(b));
      }
      // A bend and a label keep their place.
      const bends = link(all, 'outward'), holder = placed(all, all.get(bends.parent)!, d);
      bends.points.forEach(([x, y], i) => close({ x: x + holder.x, y: y + holder.y }, d.links.find(w => w.id === 'outward')!.points[i + 1]!));
    });

    it(`leaves the ends of its links and its ports where they were, and a centred port still holds on to the middle (${dx}, ${dy})`, () => {
      const d = shifted(dx, dy), all = exported(d), rack = placed(all, all.get('pg-group~rack')!, d), whole = placed(all, all.get('pg-group~site')!, d);
      close(at(rack, link(all, 'inward').style, 'entry'), { x: 40 + dx, y: 290 + dy });
      close(at(rack, link(all, 'outward').style, 'entry'), { x: 200 + dx, y: 290 + dy });
      close(at(whole, link(all, 'over').style, 'entry'), { x: 300 + dx, y: 20 + dy });
      for (const [name, x, y, hold] of [['up', 120, 60, 0.5], ['down', 100, 360, 0]] as const) {
        const port = all.get(`pg-port~rack~${name}~1`)!, now = placed(all, port, d);
        close({ x: now.x + now.w / 2, y: now.y + now.h / 2 }, { x: x + dx, y: y + dy });
        expect(number(port.geometry, 'x')).toBe(hold);
      }
    });

    it(`leaves its title where it was, at the middle and at a corner, at the top and at the bottom (${dx}, ${dy})`, () => {
      for (const [tx, ty] of [[0, 0], [-50, 0], [50, 0], [0, 270]] as const) {
        const titled = (d: Drawing) => { const rack = d.items.find(b => b.id === 'rack')!; rack.titleBox.x += tx; rack.titleBox.y += ty; return d; };
        const d = titled(shifted(dx, dy)), now = exported(d).get('pg-group~rack')!, old = exported(titled(site())).get('pg-group~rack')!;
        expect(now.style).toEqual({ ...old.style, points: now.style.points });
        // The place that the text hangs on, with the offset of the text.
        const hold = { left: 0, center: 0.5, right: 1 }[now.style.align!]!, low = now.style.verticalAlign === 'bottom' ? 1 : 0;
        const box = placed(exported(d), now, d), body = d.items.find(b => b.id === 'rack')!;
        close({ x: box.x + hold * box.w + number(offset(now), 'x'), y: box.y + low * box.h + number(offset(now), 'y') }, { x: body.x + hold * body.w, y: body.y + low * body.h });
      }
    });
  }

  it('is the place of the layout for a frame on whole pixels, and for a duo, which does not fold', () => {
    const whole = exported(site()).get('pg-group~rack')!;
    expect(offset(whole)).toBeUndefined();
    expect(['x', 'y', 'width', 'height'].map(k => number(whole.geometry, k))).toEqual([20, 40, 160, 300]);
    const d = shifted(0.4, 0.1);
    d.items.find(b => b.id === 'rack')!.duoId = 'pair';
    const all = exported(d);
    close(placed(all, all.get('pg-duo~pair')!, d), { x: 40.4, y: 60.1 });
  });

  /** A frame g with a node a, `inset` px from its left side, on a sheet that puts the frame at `left`. The document is a real one. */
  function lone(left: number, inset: number) {
    const doc = parse('groups: {g: {}}\nnodes: {a: {group: g}}\nlinks: []'), d = autoLayout(doc, { fast: true }).recommended.drawing;
    const g = d.items.find(b => b.id === 'g')!, a = d.items.find(b => b.id === 'a')!, by = g.x + inset - a.x;
    a.x += by; a.titleBox.x += by;
    d.canvas.x = g.x - left; d.canvas.w += 2;
    expect(evaluate(makeNetwork(doc), d).errors).toEqual([]);
    return { doc, d };
  }

  it('is the place of the layout when the nearest whole pixel would leave a child outside', () => {
    for (const [left, inset, place] of [[16.5, 0, 16.5], [16.5, 0.1, 16.5], [16.7, 0.2, 16.7], [16.7, 0.4, 17], [16.5, 0.5, 17], [16.2, 0, 16]] as const) {
      const { doc, d } = lone(left, inset), xml = renderAutoDrawio(d, 'auto', doc), all = cells(xml), g = all.get('pg-group~g')!, a = all.get('pg-node~a')!;
      expect(number(g.geometry, 'x')).toBeCloseTo(place, 9);
      expect(number(a.geometry, 'x')).toBeCloseTo(left + inset - place, 9);
      expect(number(g.geometry, 'width') + place).toBeCloseTo(left + 80, 9);
      expect(drawioProblems(doc, xml, d)).toEqual([]);
    }
  });

  it('is on a whole pixel also when the layout has a child outside by float noise', () => {
    for (const noise of [1e-12, 1e-7]) {
      const doc = parse('groups: {g: {}, z: {parent: g}}\nnodes: {a: {group: z}}\nlinks: []'), d = autoLayout(doc, { fast: true }).recommended.drawing;
      const left = d.items.find(b => b.id === 'g')!.x;
      for (const b of d.items.filter(b => b.id !== 'g')) { b.titleBox.x += left - noise - b.x; b.x = left - noise; }
      expect(evaluate(makeNetwork(doc), d).errors).toEqual([]);
      const xml = renderAutoDrawio(d, 'auto', doc), all = cells(xml);
      expect(drawioProblems(doc, xml, d)).toEqual([]);
      expect(['pg-group~g', 'pg-group~z'].map(id => placed(all, all.get(id)!, d).x - d.canvas.x)).toEqual([16, 16]);
    }
  });

  /** The place on the sheet of each frame of two or more bodies, with the bodies in both orders. */
  function frames(items: Body[], css?: string) {
    const d: Drawing = { canvas: { x: 0, y: 0, w: 700, h: 400 }, items, pins: [], links: [] };
    const doc = css === undefined ? undefined : { ...parse('nodes: {n: {}}\nlinks: []'), css };
    const [one, two] = [items, [...items].reverse()].map(items => {
      const all = cells(renderAutoDrawio({ ...d, items }, 'auto', doc, { legend: false }));
      return Object.fromEntries(items.filter(b => b.kind === 'group').map(b => { const r = placed(all, all.get('pg-group~' + b.id)!, d); return [b.id, [r.x, r.y]]; }));
    });
    expect(two).toEqual(one);
    return one!;
  }

  it('is the place of the layout when the move would bring its line or its fill onto another body', () => {
    // A node has a line of 1.25 px, a frame one of 1 px, half of it outside the box.
    const beside = (gap: number, css?: string) => frames([box('n', 'node', 20, 40, 80 - gap + 0.4, 40), box('z', 'group', 100.4, 20, 200, 100)], css).z;
    expect(beside(1.6)).toEqual([100, 20]);
    expect(beside(1.4)).toEqual([100.4, 20]);
    // The lines meet in the layout already, and the fill of the frame would cut the line of the node.
    expect(beside(1.0)).toEqual([100.4, 20]);
    expect(beside(0.8)).toEqual([100.4, 20]);
    // A body that is not beside the frame does not matter, and a body without a line has only its box.
    expect(frames([box('n', 'node', 20, 200, 80, 40), box('z', 'group', 100.4, 20, 200, 100)]).z).toEqual([100, 20]);
    expect(beside(0.6, '.node-body, .group-box { stroke: none; }')).toEqual([100, 20]);
    expect(beside(0.3, '.node-body, .group-box { stroke: none; }')).toEqual([100.4, 20]);
    // The other body can be in another frame. The line of that frame is thinner, and it stays clear.
    const g = box('g', 'group', 10, 10, 88.9, 200);
    expect(frames([g, box('z', 'group', 100.4, 20, 200, 100)]).z).toEqual([100, 20]);
    expect(frames([g, box('n', 'node', 18.9, 40, 80, 40, { parent: 'g' }), box('z', 'group', 100.4, 20, 200, 100)]).z).toEqual([100.4, 20]);
  });

  it('checks two frames that both move in their final places', () => {
    // `a` goes to the left and `b` goes up. Each one alone is clear of the other. Both together meet at a corner.
    const a = box('a', 'group', 100.4, 20, 100, 80.3), b = box('b', 'group', 10, 101.4, 89.2, 60);
    expect(frames([{ ...a }, { ...b, y: 103.4 }])).toEqual({ a: [100, 20], b: [10, 103] });
    expect(frames([{ ...a, x: 101.4 }, b])).toEqual({ a: [101, 20], b: [10, 101] });
    expect(frames([a, b])).toEqual({ a: [100, 20], b: [10, 101.4] });
  });

  it('does not depend on the order of the bodies where the lines of two frames meet to the last digit', () => {
    // In the layout, x + width of g is a little more than 256.00001, so z at 257 would touch g. After the move of g, the sum has other last digits.
    const g = box('g', 'group', 5.004, 16, 250.99601, 99), z = box('z', 'group', 257.4, 16, 80, 99);
    expect(5.004 + 250.99601).not.toBe(5 + (250.99601 + (5.004 - 5)));
    for (const items of [[g, z], [z, g]]) expect(frames(items)).toEqual({ g: [5, 16], z: [257.4, 16] });
    const turned = (b: Body) => box(b.id, 'group', b.y, b.x, b.h, b.w);
    expect(frames([turned(g), turned(z)])).toEqual({ g: [16, 5], z: [16, 257.4] });
  });

  it('is the place of the layout when the frame around it stays and the whole pixel is outside that frame', () => {
    // The node n stops g on the x axis. It is above z, so only g can stop z.
    const n = box('n', 'node', 50.9, 20, 48, 36), g = box('g', 'group', 100.4, 10.4, 112, 200), z = box('z', 'group', 100.45, 90.23, 80, 95, { parent: 'g' });
    expect(frames([n, g, z])).toEqual({ g: [100.4, 10], z: [100.45, 90] });
    expect(frames([g, z])).toEqual({ g: [100, 10], z: [100, 90] });
  });

  it('is at most half a pixel from the layout, and brings no child outside, for nested frames at any place', () => {
    let seed = 7, stay = 0;
    const part = () => (seed = seed * 48271 % 2147483647) % 21 / 20;
    for (let run = 0; run < 300; run++) {
      const d = site(), chain = ['f0', 'f1', 'f2', 'f3'];
      d.canvas = { x: -part(), y: -part(), w: 700, h: 400 };
      d.items = []; d.pins = [];
      let x = part(), y = part();
      chain.forEach((id, i) => { d.items.push(box(id, 'group', x, y, 400 - x, 300 - y, i ? { parent: chain[i - 1]! } : {})); x += part(); y += part(); });
      d.items.push(box('n', 'node', x, y, 60, 40, { parent: 'f3' }));
      const all = exported(d);
      for (const [i, b] of d.items.entries()) {
        const c = all.get((b.kind === 'group' ? 'pg-group~' : 'pg-node~') + b.id)!, r = placed(all, c, d);
        for (const axis of ['x', 'y'] as const) {
          const on = r[axis] - d.canvas[axis], whole = Math.abs(on - Math.round(on)) < 1e-9, by = Math.abs(r[axis] - b[axis]);
          expect(by).toBeLessThanOrEqual(b.kind === 'group' ? 0.5 + 1e-9 : 1e-9);
          expect(whole || by < 1e-9).toBe(true);
          if (b.kind === 'group' && !whole) stay++;
          if (i) expect(number(c.geometry, axis)).toBeGreaterThanOrEqual(-1e-5);
        }
      }
    }
    expect(stay).toBeGreaterThan(0);
  });

  it('decides which body can hide a link: the frame that comes nearer paints before the link', () => {
    for (const part of ['label', 'bend']) {
      const { doc, drawing: d } = hiddenLabelSheet(), w = d.links[0]!;
      // The label, or the bend, ends 0.1 px before the frame z, which then goes 0.45 px back.
      if (part === 'bend') { w.points[2]!.x = w.points[3]!.x = 95; w.labelBox!.x = 80; }
      for (const b of d.items.filter(b => ['z', 'c'].includes(b.id))) { b.x += 13.1; b.titleBox.x += 13.1; }
      d.canvas.x = -16.35; d.canvas.w += 20;
      expect(evaluate(makeNetwork(doc), d).errors).toEqual([]);
      for (const items of [d.items, [...d.items].reverse()]) {
        const xml = renderAutoDrawio({ ...d, items }, 'auto', doc), all = cells(xml);
        expect(drawioProblems(doc, xml, d)).toEqual([]);
        expect([...all.values()].find(c => c.source)!.parent).toBe('pg-group~g');
      }
    }
  });

  it('changes nothing on a sheet where each frame is on whole pixels, digit for digit', () => {
    const doc = parse('groups: {g: {}, z: {parent: g}}\nnodes: {a: {group: z}}\nlinks: []'), d = autoLayout(doc, { fast: true }).recommended.drawing;
    d.canvas.x += 0.06;
    for (const b of d.items) { b.x += 0.06; b.titleBox.x += 0.06; }
    const [g, z, a] = ['g', 'z', 'a'].map(id => d.items.find(b => b.id === id)!) as [Body, Body, Body], all = exported(d);
    expect([g, z, a].map(b => b.x - d.canvas.x)).toEqual([16, 32, 48]);
    // The subtraction has float noise, as it always had in the file.
    expect(z.x - g.x).not.toBe(16);
    expect(['pg-group~g', 'pg-group~z', 'pg-node~a'].map(id => number(all.get(id)!.geometry, 'x'))).toEqual([16, z.x - g.x, a.x - z.x]);
  });

  it('takes the size and the children along however small the distance is', () => {
    const { d } = lone(16.0000008, 6), all = exported(d), g = all.get('pg-group~g')!.geometry, a = all.get('pg-node~a')!.geometry;
    expect(number(g, 'x')).toBe(16);
    expect(number(g, 'width')).toBeCloseTo(80.0000008, 10);
    expect(number(a, 'x')).toBeCloseTo(6.0000008, 10);
  });
});
