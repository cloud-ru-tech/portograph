import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { frameEnds } from '../src/attachment.js';
import * as pg from '../src/index.js';
import { shortEdge } from '../src/auto/detour-graph.js';
import { crossingSine } from '../src/auto/evaluate.js';
import { bendCount } from '../scripts/sheet-check.mjs';
import { visiblePath, visibleTerminal, withoutMidpoints } from '../src/auto/terminal.js';
import type { Drawing, Point, Wire } from '../src/auto/types.js';

/** Straight lines at the ends on a frame (ADR-0033, ticket 19), read from whole drawings through the public API. */

const sheets = {
  fan: 'goldens/synthetic/the-links-of-a-shared-group-port-run-straight-in-the-order-of-their-partners.yaml',
  round: 'goldens/synthetic/a-link-at-a-group-port-does-not-go-round-its-own-node.yaml',
  pair: 'test/fixtures/group-ports/parallel-links-at-a-port-become-straight-together.yaml',
  labelled: 'test/fixtures/group-ports/parallel-links-with-one-label-stay-together.yaml',
  lane: 'test/fixtures/group-ports/a-lane-keeps-its-run-when-a-step-goes.yaml',
  outline: 'test/fixtures/group-ports/a-link-leaves-the-outline-of-its-own-port.yaml',
  comb: 'test/fixtures/group-ports/a-shared-node-port-keeps-its-comb.yaml',
};
const load = (file: string) => pg.parse(readFileSync(file, 'utf8'));
/** The workers need the compiled package, which the test runner builds first. */
const built = await import(pathToFileURL('dist/index.js').href) as typeof pg;
const modes = [{ fast: false }, { fast: true }];

/** The painted line of a wire: the part between the two port boxes, without points in the middle of a run. */
function seen(d: Drawing, w: Wire): Point[] {
  const pin = (id: string) => visibleTerminal(d.pins.find(p => p.id === id)!);
  return withoutMidpoints(visiblePath(withoutMidpoints(w.points), pin(w.from), pin(w.to), w));
}
const turns = (d: Drawing, w: Wire) => seen(d, w).length - 2;
/** How far a wire runs along the outline of the painted name at its own ends, in px. An own reader, from the raw points. */
function alongOutline(d: Drawing, w: Wire): number {
  let sum = 0;
  for (const id of [w.from, w.to]) {
    const pin = d.pins.find(p => p.id === id)!, box = visibleTerminal(pin);
    if (pin.kind !== 'named') continue;
    for (const [i, b] of w.points.entries()) {
      const a = w.points[i - 1];
      if (!a) continue;
      for (const [x, y, wide, high] of [['x', 'y', 'w', 'h'], ['y', 'x', 'h', 'w']] as const) for (const edge of [box[x], box[x] + box[wide]])
        if (Math.abs(a[x] - edge) < 1e-5 && Math.abs(b[x] - edge) < 1e-5)
          sum += Math.max(0, Math.min(Math.max(a[y], b[y]), box[y] + box[high]) - Math.max(Math.min(a[y], b[y]), box[y]));
    }
  }
  return sum;
}
const atPort = (d: Drawing, port: string) => d.links.filter(w => w.from === port || w.to === port);
const crosses = (a: Point[], b: Point[]) => a.slice(1).some((q, i) => b.slice(1).some((t, j) => !!crossingSine(a[i]!, q, b[j]!, t)));

describe.each(modes)('the links of a shared group port, fast: $fast', ({ fast }) => {
  it('run straight from their own lanes, and no two of them cross', () => {
    const doc = load(sheets.fan), { recommended: { drawing: d, metrics } } = pg.autoLayout(doc, { fast });
    const links = atPort(d, 'farm.trunk');
    expect(links).toHaveLength(5);
    expect(links.map(w => turns(d, w))).toEqual([0, 0, 0, 0, 0]);
    const paths = links.map(w => seen(d, w));
    for (const [i, a] of paths.entries()) for (const b of paths.slice(0, i)) expect(crosses(a, b)).toBe(false);
    const box = d.pins.find(p => p.id === 'farm.trunk')!, ends = frameEnds(d.items), pins = new Map(d.pins.map(p => [p.id, p]));
    // Two lanes of one side never share a point, and they stand in the order of their partners.
    for (const inward of [false, true]) {
      const row = box.side === 'N' || box.side === 'S', axis = row ? 'x' : 'y', half = (row ? box.w : box.h) / 2;
      const side = links.filter(w => ends.inward(box, pins.get(w.from === box.id ? w.to : w.from)!) === inward).map(w => {
        const p = seen(d, w), lane = w.from === box.id ? p[0]! : p.at(-1)!, far = w.from === box.id ? p.at(-1)! : p[0]!;
        const depth = row ? 'y' : 'x';
        return { lane: lane[axis], bearing: (far[axis] - box[axis] - half) / Math.abs(far[depth] - lane[depth]) };
      }).sort((a, b) => a.lane - b.lane);
      expect(side.every((s, i) => !i || s.lane - side[i - 1]!.lane > 3)).toBe(true);
      expect(side.map(s => s.bearing)).toEqual([...side.map(s => s.bearing)].sort((a, b) => a - b));
    }
    expect(metrics.crossings).toBe(0);
  });

  it('do not go round their own node when another side is free', () => {
    const { recommended: { drawing: d, metrics } } = pg.autoLayout(load(sheets.round), { fast });
    expect(metrics.crossings).toBe(0);
    for (const w of atPort(d, 'pod.fabric')) {
      const path = seen(d, w), end = w.from === 'pod.fabric' ? w.to : w.from;
      const node = d.items.find(b => b.id === d.pins.find(p => p.id === end)!.owner)!;
      const length = path.slice(1).reduce((n, p, i) => n + Math.hypot(p.x - path[i]!.x, p.y - path[i]!.y), 0);
      const direct = Math.hypot(path[0]!.x - path.at(-1)!.x, path[0]!.y - path.at(-1)!.y);
      // The way round a node adds at least its height and its width.
      expect(length - direct, w.id).toBeLessThan(node.w + node.h);
      expect(turns(d, w), w.id).toBeLessThanOrEqual(2);
    }
  });

  it('become straight together when they are parallel', () => {
    const { recommended: { drawing: d } } = pg.autoLayout(load(sheets.pair), { fast });
    for (const node of ['c1', 'c2']) {
      const pair = atPort(d, 'core.down').filter(w => w.from.startsWith(node + '.'));
      expect(pair).toHaveLength(2);
      expect(new Set(pair.map(w => turns(d, w) === 0)).size, node).toBe(1);
    }
  });

  it('become straight together when only one of them has a label', () => {
    const { recommended: { drawing: d } } = pg.autoLayout(load(sheets.labelled), { fast });
    expect(atPort(d, 'core.down').map(w => turns(d, w))).toEqual([0, 0]);
    expect(d.links.filter(w => w.labelBox)).toHaveLength(1);
  });

  it('do not run along the outline of their own port, in any candidate', () => {
    for (const file of Object.values(sheets)) for (const engine of ['grid', undefined] as const) {
      const { recommended, alternatives } = pg.autoLayout(load(file), { fast, engine });
      for (const { drawing: d } of [recommended, ...alternatives]) for (const w of d.links) expect(alongOutline(d, w), `${file} ${w.id}`).toBeLessThan(1e-5);
    }
  });

  it('have no repeated point, and the bends that the polylines have', () => {
    for (const file of Object.values(sheets)) {
      const { recommended, alternatives } = pg.autoLayout(load(file), { fast });
      for (const { drawing: d, metrics } of [recommended, ...alternatives]) {
        for (const w of d.links) expect(w.points.some((p, i) => i > 0 && shortEdge(p, w.points[i - 1]!)), `${file} ${w.id}`).toBe(false);
        expect(d.links.reduce((n, w) => n + bendCount(w.points), 0), file).toBe(metrics.bends);
      }
    }
  });

  it('keep every check, the saved layout, and the drawing under another order of the input', async () => {
    for (const file of Object.values(sheets)) {
      const doc = load(file), result = pg.autoLayout(doc, { fast }), net = pg.makeNetwork(doc);
      for (const c of [result.recommended, ...result.alternatives]) expect(pg.evaluate(net, c.drawing).errors).toEqual([]);
      const d = result.recommended.drawing, saved = pg.saveAutoLayout(doc, d);
      expect(pg.restoreAutoLayout(doc, saved)).toEqual(d);
      const svg = pg.render({ document: doc, drawing: d });
      expect(pg.render({ document: doc, drawing: (await built.autoLayoutParallel(doc, { fast })).recommended.drawing })).toBe(svg);
      const other = { ...doc, links: [...doc.links].reverse(), nodes: Object.fromEntries(Object.entries(doc.nodes).reverse()) };
      const byId = <T extends { id: string }>(list: T[]) => new Map(list.map(x => [x.id, x]));
      const again = pg.autoLayout(other, { fast }).recommended.drawing;
      expect(byId(again.pins)).toEqual(byId(d.pins));
      expect(byId(again.links)).toEqual(byId(d.links));
    }
  });
});
