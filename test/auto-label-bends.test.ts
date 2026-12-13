import { expect, it } from 'vitest';
import { autoLayout, evaluate, makeNetwork, parseTopology, restoreAutoLayout, saveAutoLayout } from '../src/index.js';
import { Grid } from '../src/auto/routing/grid.js';
import { placeLabel, RectIndex } from '../src/auto/routing/labels.js';
import { evaluateSnapshot, finishDrawing, scoreRoutes } from '../src/auto/evaluate.js';

it('keeps bends visible in every labelled recommendation and alternative', () => {
  const doc = parseTopology(JSON.stringify({
    nodes: Object.fromEntries([...'abcdefgh'].map(k => [k, {}])),
    links: 'ag bc bd be bg bh df dg dh ef eg gh'.split(' ').map(e => [...e, { label: 'uplink 10G' }]),
  }));
  const { recommended, alternatives } = autoLayout(doc);
  expect(alternatives.length).toBeGreaterThan(0);
  for (const candidate of [recommended, ...alternatives]) {
    for (const wire of candidate.drawing.links) {
      const box = wire.labelBox!;
      const hidden = wire.points.slice(1, -1).filter(p =>
        p.x > box.x && p.x < box.x + box.w && p.y > box.y && p.y < box.y + box.h);
      expect(hidden, [candidate.engine, candidate.variant, candidate.router, wire.id].join(' ')).toEqual([]);
    }
  }
});

it.each([false, true])('rejects the only available spot over a turn (relaxed %s)', relaxed => {
  const ctx = {
    grid: new Grid([0, 10, 20], [0, 10, 20]), solids: new RectIndex(20), labels: new RectIndex(20),
    frames: [], bounds: { x: 5, y: 5, w: 10, h: 10 }, pitch: 10, clearance: 1, gap: 2,
  };
  const path = [{ x: 0, y: 10 }, { x: 10, y: 10 }, { x: 10, y: 20 }];
  const place = () => placeLabel(path, { w: 10, h: 10 }, 0, 1, 2, ctx, relaxed);
  expect(place()).toBeNull();
  path[2] = { x: 20, y: 10 };
  expect(place()?.box).toEqual(ctx.bounds);
});

it('rejects a newly hidden bend while preserving replay of earlier geometry', () => {
  const doc = parseTopology('nodes: {a: [], b: []}\nlinks: [[a,b,{label: x}]]');
  const net = makeNetwork(doc);
  const drawing = autoLayout(doc).recommended.drawing;
  const wire = drawing.links[0]!;
  const box = wire.labelBox!;
  wire.points.splice(1, wire.points.length - 2, { x: box.x + box.w / 2, y: box.y + box.h / 2 });
  expect(scoreRoutes(net, drawing).errors.join()).toContain('covers a bend');
  expect(finishDrawing(net, drawing).errors.join()).toContain('covers a bend');
  expect(evaluate(net, drawing).errors.join()).toContain('covers a bend');
  expect(evaluateSnapshot(net, drawing).errors).toEqual([]);
  const saved = saveAutoLayout(doc, drawing);
  expect(restoreAutoLayout(doc, saved)).toEqual(JSON.parse(saved).drawing);
});
