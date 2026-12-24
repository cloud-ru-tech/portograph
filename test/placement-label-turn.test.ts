import { expect, it } from 'vitest';
import { autoLayout, evaluate, makeNetwork, renderAutoDrawio, renderAutoSvg, restoreAutoLayout, saveAutoLayout } from '../src/auto/index.js';
import { compose } from '../src/auto/evaluate.js';
import { center, placeScene } from '../src/auto/place.js';
import { restoreFinalLayout, serializeLayoutModel } from '../src/index.js';
import { parse } from '../src/input.js';
import { measurePlacement, placementErrors } from '../src/placement/measure.js';
import type { Drawing, Network, Scene } from '../src/auto/types.js';

/** A required relation between two nodes whose ports have `turn: always`. */
const input = (turn: string) => parse(`sheet: {flow: TB}
classes: {up: {portLabel: {fontSize: 16, turn: ${turn}}}}
nodes:
  carrier: {class: up, ports: [north-exchange, south-exchange]}
  rack: {class: up, ports: [first-uplink, second-uplink, a]}
  shelf: {ports: [b, c]}
links: [[rack.first-uplink, carrier.north-exchange], [carrier.south-exchange, rack.second-uplink], [rack.a, shelf.b]]
placement: [{above: [carrier, rack]}]
`);
const doc = input('always'), net = makeNetwork(doc), result = autoLayout(doc), drawing = result.recommended.drawing;
const record = (n: Network, scene: Scene) => measurePlacement(n.relations!, scene).records[0]!;
/** The gap from the boxes alone: the lowest edge of the carrier and its ports to the highest edge of the rack and its ports. */
function gap(d: Scene) {
  const own = (id: string) => [d.items.find(b => b.id === id)!, ...d.pins.filter(p => p.owner === id)];
  return Math.min(...own('rack').map(r => r.y)) - Math.max(...own('carrier').map(r => r.y + r.h));
}

it('measures the gap of `above` from the turned port', () => {
  // The same bodies, 100 px apart: upright names leave room, and turned names reach past each other.
  const at = (n: Network) => placeScene(n, m => {
    const [carrier, rack, shelf] = ['carrier', 'rack', 'shelf'].map(id => m.items.find(b => b.id === id)!);
    const box = (b: { w: number; h: number }, y: number) => ({ x: 0, y, w: b.w, h: b.h });
    return { carrier: box(carrier!, 0), rack: box(rack!, carrier!.h + 100), shelf: box(shelf!, carrier!.h + rack!.h + 400) };
  }, 0);
  const upright = makeNetwork(input('auto')), flat = at(upright), deep = at(net);
  expect(placementErrors(upright.relations!, flat)).toEqual([]);
  expect(record(upright, flat).gap).toBeCloseTo(gap(flat), 6);
  const { upper, lower } = record(net, deep).terminals!;
  expect([upper, lower].map(p => [p!.side, p!.textRotation])).toEqual([['S', -90], ['N', -90]]);
  // Each port stands with half its depth outside its body, and a turned name is as deep as it is long.
  const long = (id: string) => net.pins.find(p => p.id === id)!.w;
  expect(record(net, deep).gap).toBeCloseTo(100 - (long(upper!.id) + long(lower!.id)) / 2, 6);
  expect(record(net, deep).gap).toBeLessThan(0);
  expect(placementErrors(net.relations!, deep)).toEqual([expect.stringMatching(/^PLACEMENT_VIOLATION: .*above \[carrier, rack\] failed\. Gap −[\d.]+ px .*south port of carrier/)]);
  // Stage 5 has the same answer for the drawing.
  const drawn = (n: Network, scene: Scene): Drawing => compose(n, scene, n.links.map(l => ({ ...l, points: [l.from, l.to].map(id => center(scene.pins.find(p => p.id === id)!)) })));
  const violations = (n: Network, scene: Scene) => evaluate(n, drawn(n, scene)).errors.filter(e => e.startsWith('PLACEMENT_VIOLATION'));
  expect([violations(upright, flat).length, violations(net, deep).length]).toEqual([0, 1]);
});

it('draws only starts that hold the relation with the turned ports', () => {
  const start = (c: { engine: string; variant: number; portOrientation?: string }) => [c.engine, c.variant, c.portOrientation].join(' ');
  const candidates = [result.recommended, ...result.alternatives];
  const early = result.refused.filter(r => r.stage === 'place' && !r.retry);
  expect(early.length).toBeGreaterThan(0);
  for (const r of early) expect(r.errors[0]).toMatch(/^PLACEMENT_VIOLATION: /);
  // A start that was refused before routing does not come back as a candidate.
  const drawn = new Set(candidates.flatMap(c => [c, ...(c.alsoFoundBy ?? [])]).map(start));
  expect(early.map(start).filter(s => drawn.has(s))).toEqual([]);
  for (const { drawing: d } of candidates) {
    expect(evaluate(net, d).errors).toEqual([]);
    expect(gap(d)).toBeGreaterThanOrEqual(0);
    expect(record(net, d).gap).toBeCloseTo(gap(d), 6);
    expect(d.pins.filter(p => p.turn && (p.side === 'N' || p.side === 'S') !== (p.textRotation === -90))).toEqual([]);
  }
  expect(record(net, drawing).terminals).toMatchObject({ upper: { turn: 'always', textRotation: -90 }, lower: { turn: 'always', textRotation: -90 } });
});

it('replays the turned ports and the relation', () => {
  const saved = saveAutoLayout(doc, drawing), again = restoreAutoLayout(doc, saved);
  expect(again).toEqual(drawing);
  expect(saveAutoLayout(doc, again)).toBe(saved);
  expect(serializeLayoutModel(restoreFinalLayout(saved))).toBe(saved);
  expect([renderAutoSvg(again), renderAutoDrawio(again)]).toEqual([renderAutoSvg(drawing), renderAutoDrawio(drawing)]);
});
