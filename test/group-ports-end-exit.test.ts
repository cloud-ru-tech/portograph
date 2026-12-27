// The end correction on a named port of a group (ADR-0033): the corrected end stands in the middle of the edge
// through which its link leaves, the outer edge for an outward link and the inner edge for an inward one.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import type { Element as XmlElement } from '@xmldom/xmldom';
import { parse } from '../src/input.js';
import { autoLayout, evaluate, makeNetwork, renderAutoDrawio, renderAutoSvg, restoreAutoLayout, saveAutoLayout } from '../src/auto/index.js';
import { digest } from '../src/auto/digest.js';
import { drawingProblems, drawnPaths } from '../src/auto/render.js';
import { correctEndExits } from '../src/auto/end-exit.js';
import { orderForSearch } from '../src/auto/order.js';
import { sizeOnFace } from '../src/auto/place.js';
import { smoothCables } from '../src/auto/smooth.js';
import { visibleTerminal } from '../src/auto/terminal.js';
import type { Candidate } from '../src/auto/ranking.js';
import { geometryProblems } from '../scripts/sheet-check.mjs';
import type { Drawing, Face, Point, Rect, Terminal } from '../src/auto/types.js';

const centre = (r: Rect): Point => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
const FRAME = { x: 500, y: 500, w: 600, h: 600 } as const;
const sides = ['N', 'E', 'S', 'W'] as const;
const opposite = { N: 'S', S: 'N', E: 'W', W: 'E' } as const;
/** The point `out` px outside and `along` px along the middle of a side of the frame. */
const at = (side: Face, out: number, along: number): Point => ({
  N: { x: 800 + along, y: 500 - out }, S: { x: 800 + along, y: 1100 + out },
  W: { x: 500 - out, y: 800 + along }, E: { x: 1100 + out, y: 800 + along },
})[side];

type Pinned = [id: string, side: Face, point: Point];
/** A hand-made drawing of `yaml`: the measured records of a search at the places of the test. Every wire runs straight
 * between the terminal centres. A node pin is named by its node. */
function scene(yaml: string, bodies: Record<string, Rect>, seats: Pinned[]) {
  const doc = parse(yaml), net = orderForSearch(makeNetwork(doc));
  const c: Candidate = structuredClone(autoLayout(doc, { fast: true }).recommended), d = c.drawing;
  d.canvas = { x: 0, y: 0, w: 1600, h: 1600 };
  for (const b of d.items) {
    Object.assign(b, bodies[b.id]!);
    delete b.titleHalo;
    b.titleBox = { ...b.titleBox, x: b.kind === 'group' ? b.x + 6 : b.x + (b.w - b.titleBox.w) / 2, y: b.kind === 'group' ? b.y + 6 : b.y + (b.h - b.titleBox.h) / 2 };
  }
  const pin = (id: string) => d.pins.find(p => p.id === id || p.owner === id)!;
  for (const [id, side, p] of seats) {
    const t = pin(id), measured = net.pins.find(q => q.id === t.id)!;
    delete t.textRotation;
    Object.assign(t, sizeOnFace(measured, side), { side });
    Object.assign(t, { x: p.x - t.w / 2, y: p.y - t.h / 2 });
  }
  const wire = (id: string) => d.links.find(w => w.id === id)!;
  for (const w of d.links) {
    delete w.outerEnds; delete w.trace; delete w.labelBox; delete w.labelSegment;
    w.points = [centre(pin(w.from)), centre(pin(w.to))];
  }
  const run = () => {
    const before = evaluate(net, d);
    expect(before.errors).toEqual([]);
    return correctEndExits(net, { ...c, metrics: before.metrics });
  };
  return { doc, net, c, d, pin, wire, run };
}
const node = (p: Point): Rect => ({ x: p.x - 30, y: p.y - 22, w: 60, h: 44 });
/** The seat of the unnamed port of a node at `p`, on the side `side`. */
const dot = (p: Point, side: Face): Point => ({
  N: { x: p.x, y: p.y - 22 }, S: { x: p.x, y: p.y + 22 }, W: { x: p.x - 30, y: p.y }, E: { x: p.x + 30, y: p.y },
})[side];

const LONG = 'long-road-to-the-old-mill';
const gate = `hall.${LONG}`;
const head = `portograph: 3
classes: {tall: {portLabel: {turn: always}}}
groups: {hall: {class: tall, ports: [${LONG}]}}
`;
/** One port of a frame, on `side`, with an outside node and an inside one, or one of them. The names on the top and
 * the bottom are turned, so on each side the long axis of the name crosses the frame line. The two lines make a V; with
 * `slide` 170 they are one straight line through the port. */
function passage(side: Face, links: 'out' | 'in' | 'both', slide = -170) {
  const out = at(side, 330, -170), inn = at(side, -330, slide), yaml = head + `nodes: {lamp: {}, pine: {group: hall}}
links:
${links === 'in' ? '' : `  - {id: out, from: lamp, to: ${gate}}\n`}${links === 'out' ? '' : `  - {id: in, from: ${gate}, to: pine}\n`}`;
  return scene(yaml, { hall: FRAME, lamp: node(out), pine: node(inn) },
    [[gate, side, at(side, 0, 0)], ...(links === 'in' ? [] : [['lamp', opposite[side], dot(out, opposite[side])] as Pinned]),
      ...(links === 'out' ? [] : [['pine', side, dot(inn, side)] as Pinned])]);
}
/** Half the painted depth of a name across the side of its frame. */
const halfDepth = (t: Terminal) => { const box = visibleTerminal(t); return (t.side === 'N' || t.side === 'S' ? box.h : box.w) / 2; };
const near = (p: Point, q: Point) => { expect(p.x).toBeCloseTo(q.x, 9); expect(p.y).toBeCloseTo(q.y, 9); };

describe.each(sides)('a slanted end on side %s of a frame', side => {
  it('moves an outward end to the middle of the outer edge, and an inward end to the middle of the inner edge', () => {
    for (const links of ['out', 'in', 'both'] as const) {
      const s = passage(side, links), depth = halfDepth(s.pin(gate));
      expect(depth).toBeGreaterThan(40);
      const { candidate, work } = s.run(), moved = (id: string) => candidate.drawing.links.find(w => w.id === id)!;
      const count = links === 'both' ? 2 : 1;
      expect(work).toEqual({ wrongEdge: count, shared: 0, trials: count, corrected: count, carried: 0, refused: {} });
      if (links !== 'in') { expect(moved('out').outerEnds).toBe('to'); near(moved('out').points.at(-1)!, at(side, depth, 0)); }
      if (links !== 'out') { expect(moved('in').outerEnds).toBe('from'); near(moved('in').points[0]!, at(side, -depth, 0)); }
      expect(evaluate(s.net, candidate.drawing).errors).toEqual([]);
      expect(drawingProblems(candidate.drawing)).toEqual([]);
      // The gate reads the side again with its own code.
      expect(geometryProblems(candidate.drawing)).toEqual([]);
      // Bodies, ports, the far ends and the canvas stay.
      expect(candidate.drawing.items).toEqual(s.d.items);
      expect(candidate.drawing.pins).toEqual(s.d.pins);
      if (links !== 'in') expect(moved('out').points[0]).toEqual(s.wire('out').points[0]);
    }
  });

  it('keeps a slanted passage that is one straight line, and one that looks like it', () => {
    // One line; then the inside node 1 px further: the lines miss each other's exits by less than one stroke (1.25 px).
    for (const slide of [170, 171]) {
      const s = passage(side, 'both', slide), { candidate, work } = s.run();
      expect(work).toEqual({ wrongEdge: 2, shared: 0, trials: 2, corrected: 0, carried: 0, refused: { passage: 2 } });
      expect(candidate.drawing).toBe(s.d);
    }
    // A clear turn at the port: both ends move.
    expect(passage(side, 'both', 100).run().work).toMatchObject({ corrected: 2, refused: {} });
  });

  it('refuses a first run that goes back through the name, in the check and in every export', () => {
    const s = passage(side, 'both'), d = s.run().candidate.drawing, depth = halfDepth(s.pin(gate));
    // Out through the other side of the frame, and one pixel back.
    for (const [id, back] of [['in', 85], ['in', -depth + 1], ['out', -85], ['out', depth - 1]] as const) {
      const copy = structuredClone(d), w = copy.links.find(l => l.id === id)!;
      w.points.splice(1, 0, at(side, back, 0));
      expect(evaluate(s.net, copy).errors).toContain(`Link ${id} must leave the outer edge of port ${gate}`);
      const message = `cable ${id} does not leave the outer edge of terminal ${gate}`;
      expect(drawingProblems(copy).join()).toContain(message);
      for (const paint of [renderAutoSvg, renderAutoDrawio]) expect(() => paint(copy)).toThrow(message);
    }
  });

  it('is painted from that edge, and pinned there in draw.io', () => {
    const s = passage(side, 'both'), depth = halfDepth(s.pin(gate)), d = s.run().candidate.drawing;
    near(drawnPaths(d).get('out')!.at(-1)!, at(side, depth, 0));
    near(drawnPaths(d).get('in')![0]!, at(side, -depth, 0));
    const style = pinned(d);
    const fraction = { N: ['0.5', '0'], S: ['0.5', '1'], W: ['0', '0.5'], E: ['1', '0.5'] } as const;
    expect([style('out').entryX, style('out').entryY, style('out').entryPerimeter]).toEqual([...fraction[side], '0']);
    expect([style('in').exitX, style('in').exitY, style('in').exitPerimeter]).toEqual([...fraction[opposite[side]], '0']);
  });

  it('refuses a forged edge, and a decision without its geometry', () => {
    const s = passage(side, 'both'), d = s.run().candidate.drawing, depth = halfDepth(s.pin(gate));
    const forged = (id: 'in' | 'out', p: Point) => {
      const copy = structuredClone(d), w = copy.links.find(l => l.id === id)!;
      w.points[id === 'in' ? 0 : 1] = p;
      return { errors: evaluate(s.net, copy).errors, problems: drawingProblems(copy).join(), gate: geometryProblems(copy).join() };
    };
    for (const [id, p] of [['in', at(side, depth, 0)], ['out', at(side, -depth, 0)], ['in', at(side, 0, 0)], ['out', at(side, 0, 0)]] as const) {
      const found = forged(id, p);
      expect(found.errors).toContain('Missing or misattached link ' + id);
      expect(found.problems).toContain(`cable ${id} does not end at the outer midpoint`);
      expect(found.gate).toContain(`cable ${id} does not end on its side of the centre line`);
    }
  });
});

/** The draw.io style of a link of `d`. */
function pinned(d: Drawing) {
  const file = new DOMParser().parseFromString(renderAutoDrawio(d), 'text/xml');
  const objects = Array.from(file.getElementsByTagName('object')) as unknown as XmlElement[];
  return (id: string) => Object.fromEntries(objects.find(o => o.getAttribute('pg-kind') === 'link' && o.getAttribute('pg-id') === id)!
    .getElementsByTagName('mxCell')[0]!.getAttribute('style')!.split(';').filter(Boolean).map(t => t.split('=') as [string, string])) as Record<string, string>;
}

describe('which ends of a group port can move', () => {
  it('keeps a port with one link on one side and two on the other, also after the file drops the fan', () => {
    const a = at('E', -330, 170), b = at('E', -330, -170), out = at('E', 330, -170);
    const s = scene(head + `nodes: {lamp: {}, pine: {group: hall}, oak: {group: hall}}
links:
  - {id: out, from: lamp, to: ${gate}}
  - {id: a, from: ${gate}, to: pine}
  - {id: b, from: ${gate}, to: oak}
`, { hall: FRAME, lamp: node(out), pine: node(a), oak: node(b) },
    [[gate, 'E', at('E', 0, 0)], ['lamp', 'W', dot(out, 'W')], ['pine', 'E', dot(a, 'E')], ['oak', 'E', dot(b, 'E')]]);
    const { work, candidate } = s.run();
    expect(work).toEqual({ wrongEdge: 0, shared: 3, trials: 0, corrected: 0, carried: 0, refused: {} });
    expect(candidate.drawing).toBe(s.d);
    // A file that drops the fan, and moves the one outward end or one of the two inward ends: every reader refuses it.
    for (const id of ['out', 'a']) {
      const copy = structuredClone(s.d), t = copy.pins.find(p => p.id === gate)!, w = copy.links.find(l => l.id === id)!;
      delete t.fan;
      if (id === 'out') { w.points[1] = at('E', halfDepth(t), 0); w.outerEnds = 'to'; }
      else { w.points[0] = at('E', -halfDepth(t), 0); w.outerEnds = 'from'; }
      expect(evaluate(s.net, copy).errors).toContain('Missing or misattached link ' + id);
      expect(drawingProblems(copy).join()).toContain(`cable ${id} has an outer end on terminal ${gate}`);
      expect(geometryProblems(copy).join()).toContain(`cable ${id} has an outer end on port ${gate}`);
      expect(() => autoLayout(s.doc, { previous: resign(s.doc, s.d, copy) })).toThrow(`outerEnds names port ${gate}`);
      expect(() => restoreAutoLayout(s.doc, resign(s.doc, s.d, copy))).toThrow('Invalid saved geometry');
    }
  });

  it('refuses an outer end on a port with a fan of zero, in every reader', () => {
    const s = passage('E', 'both'), d = s.run().candidate.drawing, copy = structuredClone(d);
    copy.pins.find(p => p.id === gate)!.fan = 0;
    expect(evaluate(s.net, copy).errors).not.toEqual([]);
    expect(drawingProblems(copy).join()).toContain(`cable in has an outer end on terminal ${gate}`);
    for (const paint of [renderAutoSvg, renderAutoDrawio]) expect(() => paint(copy)).toThrow(`outerEnds names port ${gate}`);
    expect(geometryProblems(copy).join()).toContain(`cable in has an outer end on port ${gate}`);
    expect(() => autoLayout(s.doc, { previous: resign(s.doc, d, copy) })).toThrow(`outerEnds names port ${gate}`);
    expect(() => restoreAutoLayout(s.doc, resign(s.doc, d, copy))).toThrow('Invalid saved geometry');
  });

  it('refuses an outer end on an unnamed end of a group', () => {
    const out = at('E', 330, -170);
    const s = scene(`portograph: 3
groups: {hall: {}}
nodes: {lamp: {}, pine: {group: hall}}
links: [{id: out, from: lamp, to: hall}]
`, { hall: FRAME, lamp: node(out), pine: node(at('E', -300, 0)) }, [['lamp', 'W', dot(out, 'W')], ['hall', 'E', at('E', 0, 0)]]);
    expect(s.run().work).toEqual({ wrongEdge: 0, shared: 0, trials: 0, corrected: 0, carried: 0, refused: {} });
    const copy = structuredClone(s.d), w = copy.links[0]!;
    w.outerEnds = 'to'; w.points[1] = at('E', 3, 0);
    expect(evaluate(s.net, copy).errors).toContain('Missing or misattached link out');
    expect(drawingProblems(copy).join()).toContain('has an outer end on terminal');
    expect(() => autoLayout(s.doc, { previous: resign(s.doc, s.d, copy) })).toThrow('outerEnds names port');
  });

  it('keeps a straight passage and a line that starts at the middle of the right edge', () => {
    const out = at('E', 330, 0), inn = at('E', -330, 170);
    const s = scene(head + `nodes: {lamp: {}, pine: {group: hall}}
links:
  - {id: out, from: lamp, to: ${gate}}
  - {id: in, from: ${gate}, to: pine}
`, { hall: FRAME, lamp: node(out), pine: node(inn) }, [[gate, 'E', at('E', 0, 0)], ['lamp', 'W', dot(out, 'W')], ['pine', 'E', dot(inn, 'E')]]);
    // The port lines draw the start of such a line under the name, from the centre to the middle of the edge.
    s.wire('in').points.splice(1, 0, at('E', -halfDepth(s.pin(gate)), 0));
    const { work, candidate } = s.run();
    expect(work).toEqual({ wrongEdge: 0, shared: 0, trials: 0, corrected: 0, carried: 0, refused: {} });
    expect(candidate.drawing).toBe(s.d);
  });
});

/** The saved layout of `d` with the drawing `forged` and a right geometry digest. */
function resign(doc: ReturnType<typeof parse>, d: Drawing, forged: Drawing) {
  return JSON.stringify({ ...JSON.parse(saveAutoLayout(doc, d)), drawing: forged, geometry: digest(forged) });
}

describe('a passage at the far end of the link', () => {
  // A straight line from `hall` through `shed.q` to a node. The long name of `hall` is left through a wrong edge, `q` is not.
  const through = (turn: number) => {
    const p = at('E', 0, 0), q = { x: p.x + 180, y: p.y + 72 }, inn = { x: q.x + 200, y: q.y + 80 + turn };
    return scene(`portograph: 3
groups: {hall: {ports: [${LONG}]}, shed: {ports: [q]}}
nodes: {pine: {group: hall}, oak: {group: shed}}
links:
  - {id: run, from: ${gate}, to: shed.q}
  - {id: in, from: shed.q, to: oak}
`, { hall: FRAME, shed: { x: q.x, y: 700, w: 300, h: 400 }, pine: node({ x: 700, y: 1000 }), oak: node({ x: inn.x + 30, y: inn.y }) },
    [[gate, 'E', p], ['shed.q', 'W', q], ['oak', 'W', inn]]);
  };
  it('keeps the first end when the end that it carries would break the passage', () => {
    const { work } = through(0).run();
    expect(work).toEqual({ wrongEdge: 1, shared: 0, trials: 1, corrected: 0, carried: 0, refused: { passage: 1 } });
  });
  it('moves both ends when the link through the far port turns there', () => {
    expect(through(-120).run().work).toMatchObject({ wrongEdge: 1, corrected: 1, carried: 1, refused: {} });
  });
});

describe('links between frames', () => {
  it('moves both inward ends of a link between two ports of one group', () => {
    const s = scene(`portograph: 3
classes: {tall: {portLabel: {turn: always}}}
groups: {hall: {class: tall, ports: [${LONG}, second-${LONG}]}}
nodes: {pine: {group: hall}}
links: [{id: run, from: ${gate}, to: hall.second-${LONG}}]
`, { hall: FRAME, pine: node({ x: 1040, y: 1040 }) }, [[gate, 'W', at('W', 0, 0)], [`hall.second-${LONG}`, 'N', at('N', 0, 0)]]);
    const { candidate, work } = s.run(), w = candidate.drawing.links[0]!;
    expect(w.outerEnds).toBe('both');
    expect(work.corrected + work.carried).toBe(2);
    near(w.points[0]!, at('W', -halfDepth(s.pin(gate)), 0));
    near(w.points[1]!, at('N', -halfDepth(s.pin(`hall.second-${LONG}`)), 0));
  });

  it('takes the inner edge of the outer frame and the outer edge of the nested one', () => {
    const inner = { x: 600, y: 560, w: 200, h: 200 };
    const s = scene(`portograph: 3
groups: {hall: {ports: [${LONG}]}, yard: {parent: hall, ports: [${LONG}]}}
nodes: {pine: {group: yard}}
links: [{id: step, from: ${gate}, to: yard.${LONG}}]
`, { hall: FRAME, yard: inner, pine: node({ x: 660, y: 720 }) }, [[gate, 'E', at('E', 0, 0)], [`yard.${LONG}`, 'E', { x: 800, y: 660 }]]);
    const { candidate } = s.run(), w = candidate.drawing.links[0]!;
    expect(w.outerEnds).toBe('both');
    near(w.points[0]!, at('E', -halfDepth(s.pin(gate)), 0));
    near(w.points[1]!, { x: 800 + halfDepth(s.pin(`yard.${LONG}`)), y: 660 });
  });
});

describe('the guards of a corrected end on a frame', () => {
  it('keeps the end when the stroke would newly meet the title of the group', () => {
    const s = passage('E', 'in', 170), hall = s.d.items.find(b => b.id === 'hall')!, from = at('E', -halfDepth(s.pin(gate)), 0), to = s.wire('in').points[1]!;
    // The title stands on the line from the inner edge, clear of the line from the centre.
    const k = 0.5, p = { x: from.x + k * (to.x - from.x), y: from.y + k * (to.y - from.y) };
    hall.titleBox = { ...hall.titleBox, x: p.x - hall.titleBox.w, y: p.y - 0.3 - hall.titleBox.h };
    const c = at('E', 0, 0), old = { x: p.x, y: c.y + (p.x - c.x) / (to.x - c.x) * (to.y - c.y) };
    // The old line passes below the title: the title is not on it.
    expect(old.y).toBeGreaterThan(p.y);
    const { work } = s.run();
    expect(work.corrected).toBe(0);
    expect(Object.keys(work.refused)).toHaveLength(1);
    expect(['text', 'check']).toContain(Object.keys(work.refused)[0]);
  });

  it('keeps the end when the stroke would newly meet the line of another frame', () => {
    const inn = at('E', -330, 170), mid = { x: 920, y: 885 };
    // `shed` stands above the link: its lower right corner is `gap` px above the line from the inner edge.
    const beside = (gap: number) => scene(`portograph: 3
classes: {tall: {portLabel: {turn: always}}}
groups: {hall: {class: tall, ports: [${LONG}]}, shed: {parent: hall}}
nodes: {pine: {group: hall}, oak: {group: shed}}
links: [{id: in, from: ${gate}, to: pine}]
`, { hall: FRAME, shed: { x: mid.x - 100, y: mid.y - gap - 100, w: 100, h: 100 }, pine: node(inn), oak: node({ x: mid.x - 50, y: mid.y - gap - 30 }) },
    [[gate, 'E', at('E', 0, 0)], ['pine', 'E', dot(inn, 'E')]]);
    const s = beside(0), wire = s.wire('in'), start = at('E', -halfDepth(s.pin(gate)), 0), end = wire.points[1]!;
    mid.y = start.y + (mid.x - start.x) / (end.x - start.x) * (end.y - start.y);
    const near = beside(0), clear = beside(20);
    expect(near.run().work).toMatchObject({ wrongEdge: 1, corrected: 0, refused: { frame: 1 } });
    expect(clear.run().work).toMatchObject({ wrongEdge: 1, corrected: 1, refused: {} });
  });

  it('keeps the end when the stroke would newly meet the label of another link', () => {
    // The row crosses the link. Its label hangs between the line from the centre and the line from the inner edge.
    const inn = at('E', -330, 170), left = { x: 640, y: 880 }, right = { x: 1060, y: 880 };
    const s = scene(head + `nodes: {pine: {group: hall}, oak: {group: hall}, elm: {group: hall}}
links:
  - {id: in, from: ${gate}, to: pine}
  - {id: row, from: oak, to: elm, label: "7"}
`, { hall: FRAME, pine: node(inn), oak: node(left), elm: node(right) },
    [[gate, 'E', at('E', 0, 0)], ['pine', 'E', dot(inn, 'E')], ['oak', 'E', dot(left, 'E')], ['elm', 'W', dot(right, 'W')]]);
    const row = s.wire('row'), label = row.label!, from = at('E', -halfDepth(s.pin(gate)), 0), to = s.wire('in').points[1]!;
    const seat = (x: number) => { row.labelBox = { x: x - label.w / 2, y: 882, w: label.w, h: label.h }; };
    // Far from the link, the end moves.
    seat(720);
    expect(s.run().work).toMatchObject({ corrected: 1, refused: {} });
    // On the new line, clear of the old one (`run` checks that).
    seat(from.x + (882 + label.h / 2 - from.y) / (to.y - from.y) * (to.x - from.x));
    const { work, candidate } = s.run();
    expect(work).toMatchObject({ wrongEdge: 1, corrected: 0 });
    expect(['text', 'check']).toContain(Object.keys(work.refused)[0]);
    expect(candidate.drawing).toBe(s.d);
  });

  it('measures the lead of a rounded turn from the corrected end', () => {
    const s = passage('E', 'in', 170), depth = halfDepth(s.pin(gate)), end = s.wire('in').points[1]!;
    // The route turns once, 60 px inside the inner edge.
    s.wire('in').points = [at('E', 0, 0), at('E', -depth - 60, 100), end];
    const { candidate } = s.run(), w = candidate.drawing.links[0]!;
    expect(w.outerEnds).toBe('from');
    const first = smoothCables(candidate.drawing).get(w)!.steps[1]!.to;
    expect(first.x).toBeLessThan(at('E', -depth, 0).x);
  });
});

const sheet = 'goldens/synthetic/a-link-leaves-the-name-of-a-group-port-through-the-edge-on-its-side.yaml';
describe('the passages of a whole layout', () => {
  const ends = (name: string, port: string, fast: boolean) => {
    const text = readFileSync(`test/fixtures/group-ports/${name}.yaml`, 'utf8');
    const { recommended, work } = autoLayout(parse(text), { fast });
    return { work: work!.endExit!, ends: recommended.drawing.links.flatMap(w => [w.from === port && w.outerEnds !== 'to' ? w.outerEnds : undefined, w.to === port && w.outerEnds !== 'from' ? w.outerEnds : undefined]).filter(Boolean) };
  };
  it('keeps a passage that looks like one line', () => {
    const { work, ends: moved } = ends('a-passage-that-looks-straight-keeps-its-ends', 'barn.north-door', true);
    expect(work.refused.passage).toBe(1);
    expect(moved).toEqual([]);
  });
  it('corrects both ends of a passage that turns', () => {
    for (const fast of [true, false]) expect(ends('a-passage-that-turns-gets-both-of-its-edges', 'barn.x', fast).ends).toHaveLength(2);
  });
});

describe('the end correction of a whole layout', () => {
  const doc = parse(readFileSync(sheet, 'utf8')), net = makeNetwork(doc);
  const result = autoLayout(doc), d = result.recommended.drawing, saved = saveAutoLayout(doc, d);

  it('corrects an end on a group port', () => {
    const groups = new Set(d.items.filter(b => b.kind === 'group').map(b => b.id)), pins = new Map(d.pins.map(p => [p.id, p]));
    const ends = d.links.flatMap(w => [w.outerEnds === 'from' || w.outerEnds === 'both' ? w.from : '', w.outerEnds === 'to' || w.outerEnds === 'both' ? w.to : ''])
      .filter(id => id && groups.has(pins.get(id)!.owner));
    expect(ends.length).toBeGreaterThan(0);
    expect(result.recommended.revisions).toContain('end-exit');
    expect(evaluate(net, d)).toEqual({ errors: [], metrics: result.recommended.metrics });
  });

  it('replays byte for byte, and gives the same drawing in workers, for reversed input and as its own previous drawing', async () => {
    const back = restoreAutoLayout(doc, saved);
    expect(saveAutoLayout(doc, back)).toBe(saved);
    expect(renderAutoSvg(back)).toBe(renderAutoSvg(d));
    expect(renderAutoDrawio(back)).toBe(renderAutoDrawio(d));
    // The workers run from the build.
    const built = await import(new URL('../dist/index.js', import.meta.url).href) as typeof import('../src/index.js');
    expect(saveAutoLayout(doc, (await built.autoLayoutParallel(doc)).recommended.drawing)).toBe(saved);
    expect(saveAutoLayout(doc, autoLayout(doc, { previous: saved }).recommended.drawing)).toBe(saved);
    const flip = <T>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).reverse());
    const reversed = autoLayout({ ...doc, nodes: flip(doc.nodes), groups: flip(doc.groups), links: [...doc.links].reverse() }).recommended.drawing;
    const wires = (x: Drawing) => x.links.map(w => [w.id, w.points, w.outerEnds]).sort((a, b) => a[0]! < b[0]! ? -1 : 1);
    expect(wires(reversed)).toEqual(wires(d));
  });
});
