// Reproductions of the second review of the end correction (round 4). Each scene is the
// one of the review scripts; each test failed on the round 3 commit d9d96985.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse } from '../src/input.js';
import { autoLayout, evaluate, makeNetwork } from '../src/auto/index.js';
import { correctEndExits, grazesName, inkAllowance } from '../src/auto/end-exit.js';
import { enters, finishDrawing, traceColours } from '../src/auto/evaluate.js';
import { orderForSearch } from '../src/auto/order.js';
import { outerMidpoint, visibleTerminal } from '../src/auto/terminal.js';
import * as terminal from '../src/auto/terminal.js';
import type { Candidate } from '../src/auto/ranking.js';
import type { Body, Drawing, Network, Point, Rect, Terminal, Wire } from '../src/auto/types.js';

// These tests read the drawings of the passes before free alignment, which moves blocks of
// some of their sheets (its own tests: auto-free-align.test.ts). Free alignment returns no copy here.
vi.mock('../src/auto/free-align.js', async load => ({
  ...await load<typeof import('../src/auto/free-align.js')>(),
  freeAlign: () => ({ work: { bound: 0, tried: 0, accepted: 0, before: 0, after: 0, refused: {} } }),
}));

afterEach(() => { vi.restoreAllMocks(); });

const centre = (r: Rect): Point => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
const seg = (a: Point, b: Point) => ({ a, b, minX: Math.min(a.x, b.x), maxX: Math.max(a.x, b.x), minY: Math.min(a.y, b.y), maxY: Math.max(a.y, b.y) });

/** A laid-out sheet to rearrange by hand: the recommended candidate and its network. */
function scene(yaml: string, canvas: Rect) {
  const doc = parse(yaml), net = orderForSearch(makeNetwork(doc));
  const c: Candidate = structuredClone(autoLayout(doc).recommended), d = c.drawing;
  d.canvas = canvas;
  const body = (id: string) => d.items.find(i => i.id === id)!;
  const place = (id: string, x: number, y: number, w: number, h: number) => {
    const b = body(id);
    Object.assign(b, { x, y, w, h, titleBox: { ...b.titleBox, x: x + (w - b.titleBox.w) / 2, y: y + (h - b.titleBox.h) / 2 } });
    return b;
  };
  const setPin = (id: string, side: Terminal['side'], x: number, y: number) => {
    const p = d.pins.find(t => t.id === id || t.owner === id)!;
    Object.assign(p, { side, x: x - p.w / 2, y: y - p.h / 2 });
    return p;
  };
  const wire = (id: string) => d.links.find(l => l.id === id)!;
  return { net, c, d, body, place, setPin, wire };
}

function run(net: Network, c: Candidate, finish = false) {
  const before = finish ? finishDrawing(net, c.drawing) : evaluate(net, c.drawing);
  expect(before.errors).toEqual([]);
  c.metrics = before.metrics;
  return correctEndExits(net, c);
}

describe('NEW-BLOCK-1: a moved chord through a clear group title', () => {
  it('keeps the end when the move would need a new title halo', () => {
    const s = scene(`portograph: 3
groups:
  G: { label: "Clean Group" }
nodes:
  A: { group: G }
  B: { ports: [pe0x0] }
links:
  - { id: e-1, from: A, to: B.pe0x0 }
`, { x: 0, y: 0, w: 750, h: 480 });
    s.place('B', 300, 40, 160, 80);
    s.place('A', 242.5, 280, 80, 60);
    const pA = s.setPin('A', 'N', 282.5, 280), pB = s.setPin('B.pe0x0', 'W', 300, 80);
    const g = s.body('G') as Body;
    delete g.titleHalo;
    Object.assign(g, { x: 100, y: 140, w: 260, h: 220, titleBox: { ...g.titleBox, x: 291 - g.titleBox.w, y: 146 } });
    const w = s.wire('e-1');
    delete w.outerEnds;
    w.points = [centre(pA), centre(pB)];
    // The moved chord would cut the title, which no chord enters now.
    expect(enters(seg(centre(pA), outerMidpoint(pB)), g.titleBox)).toBe(true);
    // Stage 5 refuses the chord through a title without a halo; the pass mints no halo.
    const out = run(s.net, s.c);
    expect(out.work).toMatchObject({ corrected: 0, refused: { check: 1 } });
    expect(out.candidate).toBe(s.c);
    expect(out.candidate.drawing.items.find(b => b.id === 'G')!.titleHalo).toBeUndefined();
  });

  it('keeps the end when the move would leave a title halo without its chord', () => {
    const s = scene(`portograph: 3
groups:
  G: { label: "Clean Group" }
nodes:
  A: { group: G }
  B: { ports: [pe0x0] }
links:
  - { id: e-1, from: A, to: B.pe0x0 }
`, { x: 0, y: 0, w: 750, h: 480 });
    s.place('B', 300, 40, 160, 80);
    s.place('A', 242.5, 280, 80, 60);
    const pA = s.setPin('A', 'N', 282.5, 280), pB = s.setPin('B.pe0x0', 'W', 300, 80);
    const g = s.body('G') as Body;
    // The title stands on the chord from the centre, right of the chord from the outer end.
    Object.assign(g, { x: 100, y: 140, w: 360, h: 220, titleHalo: true, titleBox: { ...g.titleBox, x: 287.5, y: 146 } });
    const w = s.wire('e-1');
    delete w.outerEnds;
    w.points = [centre(pA), centre(pB)];
    expect(enters(seg(centre(pA), centre(pB)), g.titleBox)).toBe(true);
    expect(enters(seg(centre(pA), outerMidpoint(pB)), g.titleBox)).toBe(false);
    const out = run(s.net, s.c);
    expect(out.work).toMatchObject({ corrected: 0, refused: { halo: 1 } });
    expect(out.candidate.drawing.items.find(b => b.id === 'G')!.titleHalo).toBe(true);
  });
});

describe('NEW-BLOCK-2: a level label beside the wire', () => {
  it('keeps the end when the moved stroke would meet its own level label', () => {
    const s = scene(`portograph: 3
nodes:
  A: {}
  B: { ports: [pe0x0] }
  C: {}
  D: {}
links:
  - { id: e-1, from: A, to: B.pe0x0, label: "uplink-10G" }
  - { id: e-2, from: C, to: D }
`, { x: 0, y: 0, w: 600, h: 400 });
    const w1 = s.wire('e-1'), w2 = s.wire('e-2'), lh = w1.label!.h;
    const top = 150 - lh / 2 - 2.5, bottom = 150 + lh / 2 + 2.5;
    s.place('A', 20, 106, 80, 48);
    s.place('B', 230, 167, 120, 80);
    s.place('C', 108, top - 48, 140, 48);
    s.place('D', 180, 260, 80, 48);
    const pA = s.setPin('A', 'E', 100, 149.99);
    const pB = s.d.pins.find(p => p.id === 'B.pe0x0')!;
    Object.assign(pB, { side: 'N', w: 16, h: 44, textRotation: -90, x: 252, y: 145 });
    const pC = s.setPin('C', 'W', 108, 100), pD = s.setPin('D', 'N', 222, 260);
    delete w1.outerEnds; delete w1.labelSegment;
    w1.points = [centre(pA), centre(pB)];
    w1.labelBox = { x: 185, y: top + 0.5, w: w1.label!.w, h: lh };
    w2.points = [centre(pC), { x: 8, y: 100 }, { x: 8, y: bottom }, { x: 222, y: bottom }, centre(pD)];
    const before = structuredClone(w1.labelBox);
    const out = run(s.net, s.c, true);
    expect(out.work).toMatchObject({ corrected: 0, refused: { text: 1 } });
    const after = out.candidate.drawing.links.find(l => l.id === 'e-1')!;
    expect(after.labelBox).toEqual(before);
    expect(after.labelSegment).toBeUndefined();
  });

  it('keeps a label that stands away from a short wire, and corrects its end', () => {
    // a-far-line-link-too-short-outside-the-row: round 3 re-placed these labels and refused.
    const doc = parse(readFileSync('goldens/synthetic/a-far-line-link-too-short-outside-the-row.yaml', 'utf8'));
    const r = autoLayout(doc);
    expect(r.work!.endExit!.refused.label).toBeUndefined();
    const d = r.recommended.drawing;
    for (const id of ['beam1-leaf0', 'beam1-leaf1']) expect(d.links.find(w => w.id === id)!.outerEnds).toBe('both');
  });
});

describe('NIT-3: trace colours after a move that swaps a crossing', () => {
  it('keeps the end when the move would change a trace colour', () => {
    const s = scene(`portograph: 3
nodes:
  A: {}
  B: { ports: [very_long_port_name_01_abcdefghijklmnopqr] }
  C: {}
  D: {}
  E: {}
  F: {}
  G: {}
  H: {}
  I: {}
  J: {}
  K: {}
  L: {}
links:
  - { id: e-0, from: G, to: H }
  - { id: e-1, from: A, to: B.very_long_port_name_01_abcdefghijklmnopqr }
  - { id: e-2, from: C, to: D }
  - { id: e-3, from: E, to: F }
  - { id: e-5, from: I, to: J }
  - { id: e-6, from: K, to: L }
`, { x: 0, y: 0, w: 900, h: 850 });
    const box: [string, number, number, number, number][] = [['A', 40, 10, 60, 44], ['B', 390, 700, 320, 80], ['F', 282, 508, 32, 44],
      ['C', 282, 575, 32, 44], ['E', 20, 398, 60, 44], ['D', 620, 398, 60, 44], ['G', 120, 340, 60, 44], ['H', 120, 570, 60, 44],
      ['I', 480, 340, 60, 44], ['J', 480, 560, 60, 44], ['K', 20, 510, 60, 44], ['L', 175, 510, 30, 44]];
    for (const b of box) s.place(...b);
    const p = (id: string, side: Terminal['side'], x: number, y: number) => centre(s.setPin(id, side, x, y));
    const ends: [string, Point[]][] = [
      ['e-1', [p('A', 'E', 100, 32), { x: 220, y: 32 }, { x: 220, y: 85 }, p('B.very_long_port_name_01_abcdefghijklmnopqr', 'W', 390, 740)]],
      ['e-2', [p('C', 'E', 314, 597), p('D', 'W', 620, 420)]], ['e-3', [p('E', 'E', 80, 420), p('F', 'W', 282, 530)]],
      ['e-0', [p('G', 'S', 150, 384), p('H', 'N', 150, 570)]], ['e-5', [p('I', 'S', 510, 384), p('J', 'N', 510, 560)]],
      ['e-6', [p('K', 'E', 80, 532), p('L', 'W', 175, 532)]]];
    for (const [id, points] of ends) { const w = s.wire(id); delete w.outerEnds; delete w.trace; w.points = points; }
    const out = run(s.net, s.c, true);
    // The first run of this move also grazes the pill corner (84.7 degrees), which refuses it first.
    expect(out.work).toMatchObject({ corrected: 0, refused: { graze: 1 } });
    expect(out.candidate).toBe(s.c);
    // The trace guard on its own: the moved drawing gets other colours from the stage function.
    const w = s.wire('e-1'), t = s.d.pins.find(q => q.id === w.to)!;
    const moved = { ...s.d, links: s.d.links.map(l => l === w ? { ...w, points: [...w.points.slice(0, -1), outerMidpoint(t)], outerEnds: 'to' as const } : l) };
    expect(evaluate(s.net, moved).errors).toEqual([]);
    expect(traceColours(s.net, moved)).not.toEqual(traceColours(s.net, s.d));
  });
});

describe('NEW-FIX-1: the painted stroke against the painted name', () => {
  /** A side pill on W: its painted name box and an outer end that leaves it at `angle`
   * degrees from the outer normal, upward. */
  function pill(angle: number) {
    const t = { id: 'n.p', owner: 'n', kind: 'named', side: 'W', x: 183, y: 94.5, w: 34, h: 11, active: true } as Terminal;
    const z = outerMidpoint(t), r = (angle * Math.PI) / 180;
    const far = { x: z.x - 100 * Math.cos(r), y: z.y - 100 * Math.sin(r) };
    const w = { id: 'e', from: 'm.q', to: t.id, points: [far, z], outerEnds: 'to' } as Wire;
    const m = { id: 'm.q', owner: 'm', kind: 'anonymous', side: 'E', x: far.x - 1, y: far.y - 1, w: 2, h: 2, active: true } as Terminal;
    return { t, w, m };
  }
  // The corner of the painted name stands half the outline (0.5 px) beyond the visible box,
  // and the stroke reaches half its width (0.625 px): the first run clears that corner.
  const bound = () => {
    const half = terminal.nameOutline / 2, reach = 1.25 / 2, a = 11 / 2 + half;
    // a cos(x) - half sin(x) = reach
    const phi = Math.atan2(half, a), x = Math.acos(reach / Math.hypot(a, half)) - phi;
    return (x * 180) / Math.PI;
  };
  it('accepts a first run just inside the bound and refuses one just past it', () => {
    const limit = bound();
    expect(limit).toBeGreaterThan(70);
    for (const [angle, grazes] of [[limit - 1e-6, false], [limit + 1e-6, true], [0, false], [85, true]] as const) {
      const { t, w, m } = pill(angle);
      expect(grazesName(w, 1, t, visibleTerminal(m), visibleTerminal(t))).toBe(grazes);
    }
  });

  it('refuses an away hook that runs up the face of the pill', () => {
    const s = scene(`portograph: 3
nodes:
  A: {}
  B: { ports: [pe0x0] }
links:
  - { id: e-1, from: A, to: B.pe0x0 }
`, { x: 0, y: 0, w: 500, h: 350 });
    s.place('A', 10, 110, 72, 50);
    s.place('B', 200, 80, 140, 80);
    const pA = s.setPin('A', 'E', 82, 125), pB = s.setPin('B.pe0x0', 'W', 200, 100);
    const w = s.wire('e-1');
    delete w.outerEnds;
    w.points = [centre(pA), { x: 182.5, y: 76 }, centre(pB)];
    const out = run(s.net, s.c);
    expect(out.work).toMatchObject({ corrected: 0, refused: { graze: 1 } });
  });

  it('refuses the corner grazes of the corpus', () => {
    // a-flat-block-member-pushed-past-its-box-falls-back: et14 left its pill at 84 degrees.
    // The placement trial now replaces that drawing; it stays the first alternative, and
    // the correction runs on it here.
    const doc = parse(readFileSync('goldens/synthetic/a-flat-block-member-pushed-past-its-box-falls-back.yaml', 'utf8'));
    const r = autoLayout(doc);
    expect(r.work!.placementTrial!.picked).toBeDefined();
    const out = correctEndExits(orderForSearch(makeNetwork(doc)), r.alternatives[0]!), d = out.candidate.drawing;
    expect(out.work.refused.graze).toBe(2);
    const pins = new Map(d.pins.map(p => [p.id, p]));
    for (const w of d.links) for (const end of [0, 1] as const) {
      if (!terminal.isOuterEnd(w, end)) continue;
      const t = pins.get(end ? w.to : w.from)!;
      expect(grazesName(w, end, t, visibleTerminal(pins.get(w.from)!), visibleTerminal(pins.get(w.to)!))).toBe(false);
    }
  });
});

describe('NEW-FIX-2: the allowance of a carried end', () => {
  const doc = parse(readFileSync('goldens/synthetic/two-open-members-take-one-gap-by-content.yaml', 'utf8'));
  const net = orderForSearch(makeNetwork(doc));
  const full = autoLayout(doc);
  const centred = (): Candidate => {
    const c = structuredClone(full.recommended), d = c.drawing, pins = new Map(d.pins.map(p => [p.id, p]));
    d.links = d.links.map(w => {
      const { outerEnds: _, ...rest } = w;
      return { ...rest, points: terminal.centredPoints(w, pins.get(w.from)!, pins.get(w.to)!) } as Wire;
    });
    return { ...c, metrics: evaluate(net, d).metrics };
  };
  /** The visible length of every carried wire: `before` with centre ends, `before + grow` with both outer ends. */
  const carriedInk = (grow: (w: Wire, d: Drawing) => number) => {
    const real = terminal.visibleLength;
    vi.spyOn(terminal, 'visibleLength').mockImplementation((w, a, b) => w.outerEnds === 'both' ? 100 + grow(w, full.recommended.drawing) : w.outerEnds ? real(w, a, b) : 100);
  };
  const both = (w: Wire, d: Drawing) => {
    const pins = new Map(d.pins.map(p => [p.id, p]));
    return inkAllowance(pins.get(w.from)!) + inkAllowance(pins.get(w.to)!);
  };
  it('lets a carried wire grow by the allowances of both its ends', () => {
    carriedInk((w, d) => both(w, d));
    // More than one end may add: the sum of the two ends.
    expect(both(full.recommended.drawing.links.find(w => w.outerEnds === 'both')!, full.recommended.drawing)).toBeGreaterThan(inkAllowance(full.recommended.drawing.pins[0]!));
    expect(correctEndExits(net, centred()).work.carried).toBe(2);
  });
  it('refuses a carried wire that grows past the allowances of both its ends', () => {
    carriedInk((w, d) => both(w, d) + 1e-6);
    const work = correctEndExits(net, centred()).work;
    expect(work.carried).toBe(0);
    expect(work.refused.ink).toBeGreaterThanOrEqual(2);
  });
});

describe('NEW-NIT-1: a straight point in the lead of an outer end', () => {
  it('judges the turn after the straight run as the reversal of the lead', () => {
    const doc = parse(readFileSync('goldens/synthetic/a-named-end-leaves-its-name-through-the-outer-edge.yaml', 'utf8'));
    const net = orderForSearch(makeNetwork(doc));
    const d = structuredClone(autoLayout(doc).recommended.drawing);
    const w = d.links.find(l => l.id === 'e-1')!, t = d.pins.find(p => p.id === w.to)!;
    expect(w.outerEnds).toBe('to');
    const z0 = outerMidpoint(t);
    // A lead of 20 px out of the W face, a straight point in its middle, then a turn back of 170 degrees.
    w.points = [w.points[0]!, { x: z0.x - 1, y: z0.y - 3 }, { x: z0.x - 20, y: z0.y }, { x: z0.x - 10, y: z0.y }, z0];
    expect(evaluate(net, d).errors).toContain('Link e-1 reverses within its lead from port ' + t.id);
  });
});
