import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { layout, score, serializeLayoutModel } from '../src/api.js';
import { compose, evaluateReplay, evaluateSnapshot, scoreRoutes } from '../src/auto/evaluate.js';
import type { Face, Network, Point, Rect, Terminal } from '../src/auto/types.js';
import { evaluate, makeNetwork, parse } from '../src/index.js';

const eps = 1e-5;
type At = [into: number, along: number];
interface Setup { side: Face; inside: boolean; end: 'from' | 'to'; kind: 'dot' | 'named' }

/** Links from a port on the frame of `g` to the node `a`, in coordinates of the side: `into` counts from the
 * frame line (0) to the side of the end, and `along` runs on the line. The port stands at (0, 100), the frame is
 * 300 deep, and `a` faces the port at `into` 120. A name is 26 by 13 px in a reservation of 34 by 17 px, and it
 * is turned on N and S, so the box of the port is the same in these coordinates on each side. */
function draw({ side, inside, end, kind }: Setup, routes: At[][]) {
  const pair = end === 'from' ? '[g, a]' : '[a, g]';
  const raw = makeNetwork(parse(`portograph: 3\ngroups: {g: {}}\nnodes: {a: ${inside ? '{group: g}' : '{}'}}\nlinks: [${routes.map(() => pair).join(', ')}]\n`));
  const door = { id: 'g.door', owner: 'g', kind: 'named' as const, active: true, w: 34, h: 17, labelStyle: 'compact' as const,
    label: { text: 'door', font: 9, weight: 400 as const, lineHeight: 11, w: 26, h: 13 }, ...(routes.length > 1 ? { fan: 4 + 5 * (routes.length - 1) } : {}) };
  const named = (id: string) => kind === 'named' && id.startsWith('g:') ? door.id : id;
  const net: Network = { ...raw, links: raw.links.map(l => ({ ...l, from: named(l.from), to: named(l.to) })),
    pins: kind === 'named' ? [...raw.pins.filter(p => p.owner !== 'g'), door] : raw.pins };
  const row = side === 'N' || side === 'S', low = side === 'N' || side === 'W';
  // `into` counts inward for an inward end, and outward for the other.
  const world = ([into, along]: At): Point => {
    const depth = inside ? into : -into, across = low ? depth : 300 - depth;
    return row ? { x: along, y: across } : { x: across, y: along };
  };
  const box = (p: At, q: At): Rect => { const [u, v] = [world(p), world(q)]; return { x: Math.min(u.x, v.x), y: Math.min(u.y, v.y), w: Math.abs(u.x - v.x), h: Math.abs(u.y - v.y) }; };
  const about = (c: Point, w: number, h: number) => ({ x: c.x - w / 2, y: c.y - h / 2, w, h });
  const frame = row ? { x: 0, y: 0, w: 200, h: 300 } : { x: 0, y: 0, w: 300, h: 200 }, node = box([120, 70], [180, 130]);
  const items = net.items.map(b => {
    const r = b.id === 'g' ? frame : node, title = row ? { x: 20, y: low ? 230 : 70 } : { x: low ? 230 : 70, y: 20 };
    return { ...b, ...r, titleBox: about(b.id === 'g' ? title : { x: r.x + r.w / 2, y: r.y + r.h / 2 }, b.title.w, b.title.h) };
  });
  const opposite = { N: 'S', S: 'N', W: 'E', E: 'W' } as const;
  let index = 0;
  const pins = net.pins.map((p): Terminal => {
    if (p.owner !== 'g') return { ...p, side: inside ? side : opposite[side], ...about(world([120, routes[index++]!.at(-1)![1]]), p.w, p.h) };
    const turned = row && kind === 'named', w = turned ? p.h : p.w, h = turned ? p.w : p.h;
    return { ...p, side, ...about(world([0, 100]), w, h), ...(turned ? { textRotation: -90 as const } : {}) };
  });
  const drawing = compose(net, { items, pins }, net.links.map((l, i) => {
    const points = routes[i]!.map(world);
    return { ...l, points: end === 'from' ? points : points.reverse() };
  }));
  return { net, drawing };
}

const wrong = expect.stringMatching(/^Link .* leaves g\S* to the wrong side of the frame of g$/);
const setups = (['W', 'N', 'E', 'S'] as const).flatMap(side => [true, false].flatMap(inside =>
  (['from', 'to'] as const).flatMap(end => (['dot', 'named'] as const).map((kind): Setup => ({ side, inside, end, kind })))));

describe.each(setups)('the departure on $side, inward $inside, at the $end end, $kind', setup => {
  const check = (...routes: At[][]) => {
    const { net, drawing } = draw(setup, routes);
    const { errors } = evaluate(net, drawing);
    expect(scoreRoutes(net, drawing).errors).toEqual(errors);
    expect(evaluateSnapshot(net, drawing).errors).toEqual(errors);
    // Replay excuses a dot, and never a named port.
    for (const replay of [evaluateReplay(net, drawing), evaluateSnapshot(net, drawing, 'replayed')])
      expect(replay.errors).toEqual(setup.kind === 'dot' ? [] : errors);
    return errors;
  };
  const tail: At[] = [[60, 170], [60, 100], [120, 100]];
  const named = setup.kind === 'named';

  it('measures from the frame line, not from the stored start', () => {
    // The start may stand up to eps off the line. The whole first run stays within eps of the line.
    expect(check([[-0.9 * eps, 100], [0.9 * eps, 170], ...tail])).toEqual([wrong]);
    expect(check([[-0.9 * eps, 100], [0, 135], [0.9 * eps, 170], ...tail])).toEqual([wrong]);
    expect(check([[0, 100], [eps, 170], ...tail])).toEqual([wrong]);
    expect(check([[0, 100], [0, 170], ...tail])).toEqual([wrong]);
    // A start off the line to the good side is no departure either, and it takes nothing from a real one.
    expect(check([[0.9 * eps, 100], [0.9 * eps, 170], ...tail])).toEqual([wrong]);
    expect(check([[0.9 * eps, 100], [1.1 * eps, 170], ...tail])).toEqual([]);
  });

  it('reads a straight run to its end, also through a point in the middle', () => {
    expect(check([[0, 100], [1.8 * eps, 170], ...tail])).toEqual([]);
    expect(check([[0, 100], [0.9 * eps, 135], [1.8 * eps, 170], ...tail])).toEqual([]);
    expect(check([[0, 100], [0, 100], [0.45 * eps, 117.5], [0.9 * eps, 135], [1.8 * eps, 170], ...tail])).toEqual([]);
  });

  it('reads the same run with a point added on it', () => {
    const end = (into: number, along: number): At[] => [[into, along], [60, along], [60, 100], [120, 100]];
    // The middle point lies just outside the name, whose edge is at 106.5. The clip rounds the visible start.
    const d = 2 ** -16, y = 113.0078125, middle: At = [d / 2, (100 + y) / 2];
    expect(check([[0, 100], ...end(d, y)])).toEqual([]);
    expect(check([[0, 100], middle, ...end(d, y)])).toEqual([]);
    expect(check([[0, 100], middle, middle, ...end(d, y)])).toEqual([]);
    // The same with a middle point that rounds.
    for (const past of [1e-5, 1e-4, 1e-3])
      expect(check([[0, 100], [2 * eps * (6.5 + past) / 20, 106.5 + past], ...end(2 * eps, 120)])).toEqual([]);
    // The added point is within eps of the end of the run, and only the end is more than eps from the line.
    const n = Math.ceil(eps * 2 ** 39), at = (k: number): At => [k * 2 ** -39, 100 + k * 2 ** -17];
    expect(check([at(0), ...end(...at(n))])).toEqual([]);
    expect(check([at(0), at(n - 1), ...end(...at(n))])).toEqual([]);
  });

  it('keeps a real turn within eps of the line', () => {
    expect(check([[0, 100], [0.5 * eps, 135], [60, 170], [60, 100], [120, 100]])).toEqual([wrong]);
    // A run that turns back on itself ends at the far point. The overlap of its two parts is a different error.
    const d = 2 ** -16, { net, drawing } = draw(setup, [[[0, 100], [d, 126], [d / 2, 113], [60, 113], [60, 100], [120, 100]]]);
    expect(evaluate(net, drawing).errors).toEqual([expect.stringContaining('Overlapping cable segments')]);
  });

  it('does not count a bend that the name hides', () => {
    // Under the name the wire steps to its side and back. The visible run follows the frame line. A dot hides nothing.
    const along: At[] = [[0, 100], [1, 100], [0, 105], [0, 170], ...tail];
    expect(check(along)).toEqual(named ? [wrong] : []);
    // Under the name the wire follows the line. The visible run goes to its side.
    const away: At[] = [[0, 100], [0, 103], [60, 103], [60, 100], [120, 100]];
    expect(check(away)).toEqual(named ? [] : [wrong]);
  });

  it('accepts a slanted run through the lateral edge of the name', () => {
    expect(check([[0, 100], [20, 160], [60, 160], [60, 100], [120, 100]])).toEqual([]);
  });

  it.runIf(named)('accepts the hidden lanes of a shared port', () => {
    // Each lane starts along the frame line. The box of a shared port hides that part.
    expect(check([[0, 100], [0, 96], [50, 96], [50, 85], [120, 85]], [[0, 100], [0, 104], [50, 104], [50, 115], [120, 115]])).toEqual([]);
    // One visible run along the line is still refused, for its own link alone.
    const { net, drawing } = draw(setup, [[[0, 100], [0, 170], ...tail.slice(0, 1), [60, 115], [120, 115]], [[0, 100], [0, 96], [50, 96], [50, 85], [120, 85]]]);
    expect(evaluate(net, drawing).errors.filter(e => e.includes('wrong side'))).toEqual([wrong]);
  });
});

it('refuses the cases of the review on a drawing of the search', () => {
  const doc = parse(readFileSync('test/fixtures/review-07/frame.input.yaml', 'utf8'));
  const model = (...start: [number, number][]) => {
    const next = layout(doc);
    next.drawing.links[0]!.points = [...start, [24, 49], [24, 66]].map(([x, y]) => ({ x: x!, y: y! }));
    return next;
  };
  // 48 - 47.99999 is more than 1e-5 as a double: compare places, not distances.
  for (const start of [[[48.000009, 33], [47.999991, 49]], [[48, 33], [47.99999, 49]], [[48, 33], [47.999991, 49]]] as [number, number][][]) {
    expect(score(model(...start)).errors).toEqual([wrong]);
    expect(() => serializeLayoutModel(model(...start))).toThrow('wrong side');
  }
  for (const start of [[[48, 33], [47.999982, 49]], [[48, 33], [47.999991, 41], [47.999982, 49]]] as [number, number][][])
    expect(score(model(...start)).errors).toEqual([]);
});
