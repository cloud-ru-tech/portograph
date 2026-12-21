// Round 5: the text of the drawing stays where it is. The end correction asks no label
// placer; it judges the kept text by geometry (`meetsNewText`, `labelHolds`).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from '../src/input.js';
import { autoLayout, evaluate, makeNetwork } from '../src/auto/index.js';
import { correctEndExits, grazesName, meetsNewText, textRegions } from '../src/auto/end-exit.js';
import { finishDrawing } from '../src/auto/evaluate.js';
import { finalLabels } from '../src/auto/final-labels.js';
import { labelHolds, labelScene } from '../src/auto/link-labels.js';
import { orderForSearch } from '../src/auto/order.js';
import { outerMidpoint, visiblePath, visibleTerminal } from '../src/auto/terminal.js';
import type { Candidate } from '../src/auto/ranking.js';
import type { Point, Rect, Terminal, Wire } from '../src/auto/types.js';

const centre = (r: Rect): Point => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

/** The scene of the third review (repro-label-prealign.mjs): e-1 runs to a long side pill on
 * B; e-2 has a level caption that the final labels seat above its upper run. `aY` is the
 * height of the port of A, which tilts e-1. */
function prealigned(aY: number) {
  const doc = parse(`portograph: 3
nodes:
  A: {}
  B: { ports: [very_long_port_name_01_abcdefghijklmnopqr] }
  C: {}
  D: {}
links:
  - { id: e-1, from: A, to: B.very_long_port_name_01_abcdefghijklmnopqr }
  - { id: e-2, from: C, to: D, label: "level-40G" }
`);
  const net = orderForSearch(makeNetwork(doc));
  const c: Candidate = structuredClone(autoLayout(doc).recommended), d = c.drawing;
  d.canvas = { x: 0, y: 0, w: 800, h: 500 };
  const place = (id: string, x: number, y: number, w = 60, h = 44) => {
    const b = d.items.find(i => i.id === id)!;
    Object.assign(b, { x, y, w, h, titleBox: { ...b.titleBox, x: x + (w - b.titleBox.w) / 2, y: y + (h - b.titleBox.h) / 2 } });
  };
  const setPin = (id: string, side: Terminal['side'], x: number, y: number) => {
    const p = d.pins.find(t => t.id === id || t.owner === id)!;
    return Object.assign(p, { side, x: x - p.w / 2, y: y - p.h / 2 });
  };
  place('A', 10, 105); place('B', 430, 240, 320, 70); place('C', 40, 198); place('D', 40, 310);
  const pA = setPin('A', 'E', 70, aY), pB = setPin('B.very_long_port_name_01_abcdefghijklmnopqr', 'W', 430, 275);
  const pC = setPin('C', 'E', 100, 220), pD = setPin('D', 'E', 100, 332);
  const w1 = d.links.find(l => l.id === 'e-1')!, w2 = d.links.find(l => l.id === 'e-2')!;
  delete w1.outerEnds; delete w2.outerEnds; delete w2.labelSegment;
  w1.points = [centre(pA), centre(pB)];
  w2.points = [centre(pC), { x: 215, y: 220 }, { x: 215, y: 332 }, centre(pD)];
  w2.labelBox = { x: 153.8, y: 224, w: w2.label!.w, h: w2.label!.h };
  expect(finishDrawing(net, d).errors).toEqual([]);
  // The order of index.ts: the final labels, then the end correction.
  const aligned = finalLabels(net)(d);
  return { net, c: { ...c, drawing: aligned, metrics: evaluate(net, aligned).metrics } as Candidate, pB };
}

describe('R4-BLOCK-1: a moved stroke over the chip of another caption', () => {
  it('seats the caption of e-2 above its run (a sitting level caption) that holds its place', () => {
    const { c } = prealigned(127.1);
    const w2 = c.drawing.links.find(l => l.id === 'e-2')!;
    expect(w2.labelSegment).toBeUndefined();
    expect(w2.labelBox!.y + w2.labelBox!.h).toBeLessThanOrEqual(220);
    expect(labelHolds(labelScene(c.drawing), w2)).toBe(true);
  });

  it('refuses the move whose stroke meets that chip (the reviewer scene, 0.071 px from the corner)', () => {
    const { net, c, pB } = prealigned(127.1);
    const d = c.drawing, w1 = d.links.find(l => l.id === 'e-1')!;
    const moved: Wire = { ...w1, points: [w1.points[0]!, outerMidpoint(pB)], outerEnds: 'to' };
    const pins = new Map(d.pins.map(p => [p.id, p]));
    expect(meetsNewText(d, w1, moved, pins.get(w1.from)!, pins.get(w1.to)!)).toBe(true);
    const out = correctEndExits(net, c);
    expect(out.work).toMatchObject({ corrected: 0, refused: { text: 1 } });
    expect(out.candidate).toBe(c);
  });

  it('accepts the move when its stroke stays clear of the chip and the caption keeps its place', () => {
    // A higher port of A tilts e-1 away from the caption of e-2.
    const { net, c } = prealigned(118);
    const out = correctEndExits(net, c);
    expect(out.work).toMatchObject({ corrected: 1, refused: {} });
    const d = out.candidate.drawing, w2 = d.links.find(l => l.id === 'e-2')!;
    expect(w2.labelBox).toEqual(c.drawing.links.find(l => l.id === 'e-2')!.labelBox);
    expect(labelHolds(labelScene(d), w2)).toBe(true);
  });
});

describe('the place rule of a kept caption', () => {
  it('refuses a move whose stroke misses the chip but comes nearer than the caption padding', () => {
    const { net, c, pB } = prealigned(124);
    const d = c.drawing, w1 = d.links.find(l => l.id === 'e-1')!, pins = new Map(d.pins.map(p => [p.id, p]));
    const moved: Wire = { ...w1, points: [w1.points[0]!, outerMidpoint(pB)], outerEnds: 'to' };
    expect(meetsNewText(d, w1, moved, pins.get(w1.from)!, pins.get(w1.to)!)).toBe(false);
    const out = correctEndExits(net, c);
    expect(out.work).toMatchObject({ corrected: 0, refused: { label: 1 } });
  });
});

describe('the audit invariant on corpus sheets', () => {
  for (const sheet of ['a-far-line-link-too-short-outside-the-row', 'two-open-members-take-one-gap-by-content']) {
    it(`no corrected stroke of ${sheet} meets text that its centre-end stroke did not meet`, () => {
      const doc = parse(readFileSync(`goldens/synthetic/${sheet}.yaml`, 'utf8'));
      const d = autoLayout(doc).recommended.drawing, pins = new Map(d.pins.map(p => [p.id, p]));
      const regions = textRegions(d), scene = labelScene(d);
      let corrected = 0;
      for (const w of d.links) {
        if (!w.outerEnds) continue;
        corrected++;
        const a = pins.get(w.from)!, b = pins.get(w.to)!;
        const before = { ...w, points: [...w.points] } as Wire;
        delete before.outerEnds;
        if (w.outerEnds !== 'to') before.points[0] = centre(a);
        if (w.outerEnds !== 'from') before.points[before.points.length - 1] = centre(b);
        expect(meetsNewText(d, before, w, a, b), w.id).toBe(false);
        expect(regions.length).toBeGreaterThan(0);
        if (w.labelBox) expect(labelHolds(scene, w), w.id).toBe(true);
      }
      expect(corrected).toBeGreaterThan(0);
    });
  }
});

describe('R4-NIT-1: a later run of an outer end that grazes its name', () => {
  // A side pill on W; the first run leaves straight out, the third runs back over the pill.
  const t = { id: 'n.p', owner: 'n', kind: 'named', side: 'W', x: 183, y: 94.5, w: 34, h: 11, active: true } as Terminal;
  const m = { id: 'm.q', owner: 'm', kind: 'anonymous', side: 'E', x: 299, y: 92, w: 2, h: 2, active: true } as Terminal;
  const z0 = outerMidpoint(t);
  // The painted name reaches y = 94.0 (half the 1 px outline); the stroke reaches 0.625 px.
  const over = (y: number) => ({ id: 'e', from: m.id, to: t.id, outerEnds: 'to', points: [{ x: 300, y }, { x: 173, y }, { x: 173, y: z0.y }, z0] } as Wire);
  it('refuses a later run 0.3 px from the painted name and accepts one 1 px from it', () => {
    for (const [y, grazes] of [[93.7, true], [93.0, false]] as const) {
      const w = over(y);
      expect(visiblePath(w.points, visibleTerminal(m), visibleTerminal(t), w)).toHaveLength(4);
      expect(grazesName(w, 1, t, visibleTerminal(m), visibleTerminal(t)), String(y)).toBe(grazes);
    }
  });
});
