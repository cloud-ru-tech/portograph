// Round 6: the geometry under the acceptance of an end correction. The segment-to-box
// distance has one owner (src/geometry/segment-box.ts); the close-run comparison clips both
// wires at their painted names.
import { describe, expect, it } from 'vitest';
import { parse } from '../src/input.js';
import { autoLayout, evaluate, makeNetwork } from '../src/auto/index.js';
import { correctEndExits, meetsNewText, textRegions } from '../src/auto/end-exit.js';
import { closeRuns } from '../src/auto/end-shape.js';
import { detourScene } from '../src/auto/detour-scene.js';
import { orderForSearch } from '../src/auto/order.js';
import { sizeOnFace } from '../src/auto/place.js';
import { outerMidpoint, visibleTerminal } from '../src/auto/terminal.js';
import { pointSegmentDistance, segmentBoxGap, segmentsMeet } from '../src/geometry/segment-box.js';
import type { Candidate } from '../src/auto/ranking.js';
import type { Body, Drawing, Point, Terminal, Wire } from '../src/auto/types.js';

describe('segmentBoxGap: the one segment-to-box distance', () => {
  const box = { x: 100, y: 100, w: 40, h: 10 };
  it('keeps the distance of a segment on the line of an edge but beyond its end', () => {
    // Collinear with the top edge (y = 100), 30 px to the left of it.
    expect(segmentsMeet({ x: 40, y: 100 }, { x: 70, y: 100 }, { x: 100, y: 100 }, { x: 140, y: 100 })).toBe(false);
    expect(segmentBoxGap({ x: 40, y: 100 }, { x: 70, y: 100 }, box)).toBeCloseTo(30, 12);
    // The same line, overlapping the edge, meets it.
    expect(segmentsMeet({ x: 40, y: 100 }, { x: 110, y: 100 }, { x: 100, y: 100 }, { x: 140, y: 100 })).toBe(true);
    expect(segmentBoxGap({ x: 40, y: 100 }, { x: 110, y: 100 }, box)).toBe(0);
  });
  it('measures a crossing, a point inside and a clear segment', () => {
    expect(segmentBoxGap({ x: 120, y: 50 }, { x: 120, y: 150 }, box)).toBe(0);
    expect(segmentBoxGap({ x: 110, y: 105 }, { x: 300, y: 300 }, box)).toBe(0);
    expect(segmentBoxGap({ x: 100, y: 80 }, { x: 140, y: 80 }, box)).toBeCloseTo(20, 12);
    expect(pointSegmentDistance({ x: 0, y: 5 }, { x: -1, y: 0 }, { x: 1, y: 0 })).toBe(5);
  });
  it('turns a box with a rotation about its centre', () => {
    const turned = { x: 90, y: 115, w: 60, h: 10, rotation: 45 };
    // (140, 138) lies near the long axis of the turned box, 13 px below its upright rectangle.
    expect(segmentBoxGap({ x: 140, y: 138 }, { x: 140, y: 300 }, turned)).toBe(0);
    expect(segmentBoxGap({ x: 140, y: 138 }, { x: 140, y: 300 }, { ...turned, rotation: 0 })).toBeCloseTo(13, 9);
  });
});

/** A drawing with only text, and two dots that a straight cable joins. */
function textScene(items: Partial<Body>[], links: Partial<Wire>[], titleBox?: Drawing['titleBox']) {
  const dot = (id: string, x: number, y: number) => ({ id, owner: id, kind: 'anonymous', side: 'N', x: x - 1, y: y - 1, w: 2, h: 2, active: true }) as Terminal;
  const d = { items, links, pins: [], titleBox, canvas: { x: 0, y: 0, w: 600, h: 600 } } as unknown as Drawing;
  /** Whether the stroke from (x0, y0) to (x1, y1) meets text that a stroke far away does not. */
  const meets = (x0: number, y0: number, x1: number, y1: number) => {
    const a = dot('a', x0, y0), b = dot('b', x1, y1);
    const far = { id: 'w', from: 'a', to: 'b', points: [{ x: 590, y: 590 }, { x: 595, y: 595 }] } as Wire;
    return meetsNewText(d, far, { ...far, points: [{ x: x0, y: y0 }, { x: x1, y: y1 }] }, a, b);
  };
  return { d, meets };
}

describe('meetsNewText on each kind of text', () => {
  // The stroke of an ordinary cable reaches 0.625 px; a halo reaches 2.5 px beyond its title.
  const title = { x: 200, y: 200, w: 80, h: 12 };
  it('refuses a stroke that meets only the halo of a title, and keeps one past the halo', () => {
    const { meets } = textScene([{ id: 'g', kind: 'group', titleBox: title, titleHalo: true }], []);
    // 1.5 px above the title: inside the halo, clear of the title box.
    expect(meets(150, 198.5, 330, 198.5)).toBe(true);
    // 3.5 px above the title: 1 px beyond the halo.
    expect(meets(150, 196.5, 330, 196.5)).toBe(false);
    // Without the halo the same stroke 1.5 px above is clear.
    expect(textScene([{ id: 'g', kind: 'group', titleBox: title }], []).meets(150, 198.5, 330, 198.5)).toBe(false);
  });
  it('refuses a stroke that meets the sheet title, and keeps one just clear of it', () => {
    const { d, meets } = textScene([], [], title);
    expect(textRegions(d)).toContainEqual(title);
    expect(meets(150, 199.6, 330, 199.6)).toBe(true);
    expect(meets(150, 199.3, 330, 199.3)).toBe(false);
  });
  it('judges a turned chip by its turned box, not by its upright rectangle', () => {
    // A caption of 60 x 10 on a run at 45 degrees, centred at (120, 120).
    const chip = { id: 'c', from: 'p', to: 'q', points: [{ x: 20, y: 20 }, { x: 220, y: 220 }],
      label: { text: 'turned', font: 9, weight: 400, lineHeight: 10, w: 60, h: 10 }, labelSegment: 0,
      labelBox: { x: 120 - 42.43, y: 120 - 42.43, w: 84.85, h: 84.85 } } as Partial<Wire>;
    const { d, meets } = textScene([], [chip]);
    expect(textRegions(d)[0]!.rotation).toBeCloseTo(45, 9);
    // Meets the turned chip; its upright rectangle (y 115 to 125) stays 3 px away.
    expect(meets(126, 128, 126, 300)).toBe(true);
    // Meets the upright rectangle only; the turned chip stays clear.
    expect(meets(149, 121, 149, 300)).toBe(false);
  });
});

describe('BLOCK 1: a far collinear first run does not hide a new contact (collinear.mjs)', () => {
  it('refuses the move whose stroke enters the sheet title', () => {
    const doc = parse(`portograph: 3
title: Mark
nodes:
  A: {}
  B: {ports: [very_long_port_name_01_abcdefghijklmnopqr]}
links:
  - {id: e, from: A, to: B.very_long_port_name_01_abcdefghijklmnopqr}
`);
    const net = orderForSearch(makeNetwork(doc)), c: Candidate = structuredClone(autoLayout(doc).recommended), d = c.drawing;
    const pin = (owner: string) => d.pins.find(p => p.owner === owner)!;
    const put = (owner: string, x: number, y: number, w: number, h: number, side: Terminal['side'], px: number, py: number) => {
      const b = d.items.find(i => i.id === owner)!;
      Object.assign(b, { x, y, w, h, titleBox: { ...b.titleBox, x: x + (w - b.titleBox.w) / 2, y: y + (h - b.titleBox.h) / 2 } });
      const p = pin(owner); Object.assign(p, { side, x: px - p.w / 2, y: py - p.h / 2 });
    };
    put('A', 4, 183, 60, 44, 'E', 64, 205); put('B', 430, 240, 320, 70, 'W', 430, 275);
    d.canvas = { x: 0, y: 0, w: 800, h: 500 };
    const w = d.links[0]!; delete w.outerEnds;
    const m = outerMidpoint(pin('B')), bend = { x: 100, y: 127 };
    w.points = [{ x: 64, y: 205 }, { x: 80, y: 205 }, bend, { x: 430, y: 275 }];
    const corner = bend.x + (m.x - bend.x) * (204.75 - bend.y) / (m.y - bend.y);
    Object.assign(d.titleBox!, { x: corner - d.titleBox!.w, y: 205 });
    const before = evaluate(net, d);
    expect(before.errors).toEqual([]);
    c.metrics = before.metrics;
    // The first run lies on the line of the title's top edge, 86 px short of it.
    expect(segmentBoxGap(w.points[0]!, w.points[1]!, d.titleBox!)).toBeGreaterThan(80);
    const out = correctEndExits(net, c);
    expect(out.work).toMatchObject({ corrected: 0, refused: { text: 1 } });
    expect(out.candidate).toBe(c);
  });
});

describe('BLOCK 2: the close run of a neighbour clipped at its painted name (near.mjs)', () => {
  // The named port of the neighbour stands at its source, then at its target: the painted
  // clip holds at either end of the neighbour.
  it.each([['from C', false], ['to C', true]] as const)('refuses the move that runs 64.6 px beside the painted stroke of the neighbour (%s)', (_, reversed) => {
    const near = reversed ? '{id: near, from: D, to: C.near_port}' : '{id: near, from: C.near_port, to: D}';
    const doc = parse(`portograph: 3
nodes:
  A: {}
  B: {ports: [i]}
  C: {ports: [near_port]}
  D: {}
links:
  - {id: first, from: A, to: B.i}
  - ${near}
`);
    const net = makeNetwork(doc), c: Candidate = structuredClone(autoLayout(doc).recommended), d = c.drawing;
    d.canvas = { x: 0, y: 0, w: 600, h: 600 };
    const slope = 0.6, offset = 3.7, start = 10, end = 67;
    const pt = (x: number, y: number): Point => ({ x: 200 + x, y: 200 + y });
    const put = (owner: string, px: number, py: number, side: Terminal['side']) => {
      const b = d.items.find(i => i.id === owner)!, t = d.pins.find(p => p.owner === owner)!, q = net.pins.find(p => p.id === t.id)!;
      delete t.textRotation; Object.assign(t, sizeOnFace(q, side, owner === 'B'));
      const v = pt(px, py); Object.assign(t, { side, x: v.x - t.w / 2, y: v.y - t.h / 2 });
      const bw = owner === 'C' ? 120 : 54, bh = 46, bx = v.x - (side === 'E' ? bw : bw / 2), by = v.y - (side === 'N' ? 0 : side === 'S' ? bh : bh / 2);
      Object.assign(b, { x: bx, y: by, w: bw, h: bh, titleBox: { ...b.titleBox, x: bx + (bw - b.titleBox.w) / 2, y: by + (bh - b.titleBox.h) / 2 } });
    };
    put('C', 0, 0, 'E'); put('B', end, end * slope + offset + 9.5, 'N'); put('A', start - 38, 120, 'N'); put('D', end, -60, 'S');
    const w = d.links.find(l => l.id === 'first')!, v = d.links.find(l => l.id === 'near')!;
    delete w.outerEnds; delete v.outerEnds;
    w.points = [pt(start - 38, 120), pt(start, start * slope + offset), pt(end, end * slope + offset + 9.5)];
    v.points = [pt(0, 0), pt(end, end * slope), pt(end, -60)];
    if (reversed) v.points.reverse();
    const before = evaluate(net, d);
    expect(before.errors).toEqual([]);
    c.metrics = before.metrics;
    const out = correctEndExits(net, c);
    expect(out.work.refused.closeRun).toBe(1);
    expect(out.candidate.drawing.links.find(l => l.id === 'first')!.outerEnds).toBeUndefined();
    // The measure itself: with the routing reservation of C the run hides; with the painted
    // names of both wires it is 64.569 px after the move and absent before.
    const t = d.pins.find(p => p.id === w.to)!, moved = { ...w, outerEnds: 'to' as const, points: [...w.points.slice(0, -1), outerMidpoint(t)] };
    const scene = detourScene(d), [a, b] = [w.from, w.to].map(id => visibleTerminal(scene.pins.get(id)!));
    const reserved = closeRuns(w, a!, b!, scene), painted = closeRuns(w, a!, b!, scene, visibleTerminal);
    expect(reserved(moved, a!, b!).size).toBe(0);
    expect(painted(w, a!, b!).size).toBe(0);
    expect(painted(moved, a!, b!).get('near')!.length).toBeCloseTo(64.569, 3);
  });
});
