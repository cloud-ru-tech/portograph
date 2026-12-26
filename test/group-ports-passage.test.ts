import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import * as pg from '../src/index.js';
import { straightenPassages } from '../src/auto/passage-align.js';
import { rankedTerms } from '../src/auto/evaluate.js';
import { correctEndExits } from '../src/auto/end-exit.js';
import { center } from '../src/auto/place.js';

const nested = readFileSync('goldens/synthetic/a-small-slide-lines-up-a-passage-through-two-frames.yaml', 'utf8');

it.each([true, false])('slides the outside node to line up two nested passages (fast %s)', async fast => {
  const doc = pg.parse(nested), net = pg.makeNetwork(doc);
  const result = pg.autoLayout(doc, { fast }), { drawing, metrics, revisions } = result.recommended;
  expect(metrics.bends).toBe(0);
  expect(revisions).toContain('passage-align');
  const line = center(drawing.pins.find(p => p.id === 'pine.a')!).y;
  for (const w of drawing.links) for (const p of w.points) expect(p.y).toBeCloseTo(line, 8);
  expect(pg.evaluate(net, drawing).errors).toEqual([]);
  const old = result.alternatives[0]!;
  expect(old.metrics.bends).toBeGreaterThan(0);
  expect(drawing.canvas).toEqual(old.drawing.canvas);
  const before = rankedTerms(net, old.metrics);
  for (const [k, n] of Object.entries(rankedTerms(net, metrics))) expect(n).toBeLessThanOrEqual(before[k as keyof typeof before]);
  const saved = pg.saveAutoLayout(doc, drawing);
  expect(pg.saveAutoLayout(doc, pg.restoreAutoLayout(doc, saved))).toBe(saved);
  const built = await import(pathToFileURL('dist/index.js').href) as typeof pg;
  expect(JSON.stringify(await built.autoLayoutParallel(doc, { fast }))).toEqual(JSON.stringify(result));
});

it('faces the member port toward the passage without tilting a link between nodes', () => {
  const doc = pg.parse(`portograph: 3
title: A side passage
groups:
  core: {label: Core, ports: [uplink]}
  site: {label: Site}
nodes:
  isp: {ports: [lan]}
  r1: {group: core, ports: [up, down]}
  r2: {group: core, ports: [up, down]}
  sw1: {group: site, ports: [a, b]}
links:
  - [isp.lan, core.uplink]
  - [core.uplink, r1.up]
  - [r1.down, sw1.a]
  - [r2.down, sw1.b]
  - [r1, r2]`);
  const result = pg.autoLayout(doc), { drawing } = result.recommended;
  expect(result.recommended.metrics.bends).toBe(0);
  expect(drawing.pins.find(p => p.id === 'r1.up')!.side).toBe('W');
  const nodeLinks = (d: pg.Drawing) => d.links.filter(w => ![w.from, w.to].includes('core.uplink')).map(w => w.points);
  // The end correction runs only on the winner. Compare the same stage on both drawings.
  const before = correctEndExits(pg.makeNetwork(doc), result.alternatives[0]!).candidate.drawing;
  expect(nodeLinks(drawing)).toEqual(nodeLinks(before));
});

// A single outward link. An idle port blocks the level of the lamp. The lamp has
// another wire, so only a slide of its whole frame can reach the open seat.
function oneSide(strength?: 'required' | 'preferred') {
  const doc = pg.parse(`portograph: 3
groups: {hall: {titleSide: bottom}, yard: {ports: [idle, gate]}}
nodes: {lamp: {group: hall, ports: [a, b]}, bulb: {group: hall, ports: [b]}, mark: {}}
links: [[bulb.b, lamp.b], [lamp.a, yard.gate]]
${strength ? 'placement: [{sameRow: [lamp, mark], strength: ' + strength + '}]' : ''}`);
  const net = pg.makeNetwork(doc);
  const boxes: Record<string, [number, number, number, number]> = {
    hall: [40, 50, 300, 160], bulb: [65, 100, 90, 40], lamp: [210, 100, 90, 40],
    yard: [420, 50, 160, 160], mark: [660, 100, 90, 40],
  };
  const items = net.items.map(b => {
    const [x, y, w, h] = boxes[b.id]!;
    const titleBox = { x: x + (w - b.title.w) / 2, y: b.id === 'hall' ? y + h - b.title.h - 6 :
      b.id === 'yard' ? y + 6 : y + (h - b.title.h) / 2, w: b.title.w, h: b.title.h };
    return { ...b, x, y, w, h, titleBox };
  });
  const ends: Record<string, [number, number, 'E' | 'W']> = {
    'lamp.a': [300, 120, 'E'], 'lamp.b': [210, 120, 'W'], 'bulb.b': [155, 120, 'E'],
    'yard.idle': [420, 120, 'W'], 'yard.gate': [420, 145, 'W'],
  };
  const pins = net.pins.map(p => {
    const [x, y, side] = ends[p.id]!;
    return { ...p, x: x - p.w / 2, y: y - p.h / 2, side };
  });
  const point = (id: string) => center(pins.find(p => p.id === id)!);
  const links = net.links.map(w => ({ ...w, points: [point(w.from),
    ...(w.to === 'yard.gate' ? [{ x: 360, y: 120 }, { x: 360, y: 145 }] : []), point(w.to)] }));
  const drawing = { items, pins, links, canvas: { x: 0, y: 0, w: 800, h: 350 } };
  const { errors, metrics } = pg.evaluate(net, drawing);
  expect(errors).toEqual([]);
  const base: pg.Candidate = { drawing, metrics, engine: 'grid', variant: 0 };
  return { net, base };
}

it('slides a frame with its internal wire and bottom title for a lone link to a group port', () => {
  const { net, base } = oneSide();
  const { candidate, work } = straightenPassages(net, base)!;
  expect(candidate?.metrics.bends, JSON.stringify(work)).toBe(0);
  expect(work.tried).toBeLessThanOrEqual(work.bound);
  expect(work.checks).toBeLessThanOrEqual(work.tried + 1);
  expect(work.refused.route).toBe(1);
  const next = candidate!.drawing;
  expect(pg.evaluate(net, next).errors).toEqual([]);
  for (const b of next.items.filter(b => b.id === 'hall' || b.parent === 'hall')) {
    const was = base.drawing.items.find(a => a.id === b.id)!;
    expect(b.y).toBe(was.y + 25);
    expect(b.titleBox.y).toBe(was.titleBox.y + 25);
  }
  expect(next.links.flatMap(w => w.points.map(p => p.y))).toEqual([145, 145, 145, 145]);
  expect(straightenPassages(net, candidate!)).toBeUndefined();
});

it.each(['required', 'preferred'] as const)('leaves the leader intact when the slide would lose a %s row', strength => {
  const { net, base } = oneSide(strength), snapshot = structuredClone(base);
  const { candidate, work } = straightenPassages(net, base)!;
  expect(candidate).toBeUndefined();
  expect(work.refused[strength === 'required' ? 'check' : 'placementCost']).toBeGreaterThan(0);
  expect(base).toEqual(snapshot);
});

it('leaves a straight wire with intermediate collinear points alone', () => {
  const { net, base } = oneSide();
  const gate = base.drawing.pins.find(p => p.id === 'yard.gate')!;
  const idle = base.drawing.pins.find(p => p.id === 'yard.idle')!;
  idle.y -= 30;
  gate.y -= 25;
  const wire = base.drawing.links.find(w => w.to === gate.id)!;
  wire.points = [wire.points[0]!, { x: 360, y: 120 }, center(gate)];
  const { errors, metrics } = pg.evaluate(net, base.drawing);
  expect(errors).toEqual([]);
  expect(metrics.bends).toBe(0);
  expect(straightenPassages(net, { ...base, metrics })).toBeUndefined();
});
