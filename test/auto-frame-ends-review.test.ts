import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { layout, restoreFinalLayout, score, serializeLayoutModel, type LayoutModel } from '../src/api.js';
import { adapt } from '../src/auto/adaptive.js';
import { bankMoves } from '../src/auto/banks.js';
import { improveCompact, improveMatrix } from '../src/auto/compact.js';
import { improveCrossings, improveShortcuts } from '../src/auto/crossing.js';
import { directCables } from '../src/auto/direct.js';
import { compose, evaluateSnapshot } from '../src/auto/evaluate.js';
import { retryForeignTurn } from '../src/auto/foreign-turn.js';
import { improveFrameRoutes } from '../src/auto/frame-routes.js';
import { frameFits, frameRoom } from '../src/auto/frames.js';
import { placeFree } from '../src/auto/free.js';
import { improveJoint } from '../src/auto/joint.js';
import { improvePlacement } from '../src/auto/local.js';
import { center, placeScene } from '../src/auto/place.js';
import { improvePortOrder } from '../src/auto/port-order.js';
import { orderForSearch } from '../src/auto/order.js';
import { rankCandidates, type Candidate, type Refusal } from '../src/auto/ranking.js';
import { refine } from '../src/auto/refine.js';
import { searchFamily } from '../src/auto/search.js';
import type { Drawing, Face, Network, Placement, Point, Terminal } from '../src/auto/types.js';
import { autoLayout, evaluate, makeNetwork, parse, restoreAutoLayout, saveAutoLayout } from '../src/index.js';

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
/** The same network with each unnamed group end as a named port of the same size and without a label. */
const named = (net: Network): Network => ({ ...net, pins: net.pins.map(p => p.kind === 'frame' ? { ...p, kind: 'named' as const } : p) });

/** `g` is (0,0,300,200). `a` is in it at (120,70) or left of it at (-180,70). The link goes from g to a. */
function link(inside: boolean, sides: [Face, Face], points: Point[], kind: 'dot' | 'named' = 'dot') {
  const doc = parse(`portograph: 3\ngroups: {g: {}}\nnodes: {a: ${inside ? '{group: g}' : '{}'}}\nlinks: [[g, a]]\n`);
  const raw = makeNetwork(doc), net = kind === 'named' ? named(raw) : raw;
  const boxes = { g: { x: 0, y: 0, w: 300, h: 200 }, a: { x: inside ? 120 : -180, y: 70, w: 60, h: 60 } };
  const items = net.items.map(b => {
    const r = boxes[b.id as 'g' | 'a'], t = b.title;
    return { ...b, ...r, titleBox: { x: r.x + (b.id === 'g' ? 200 : (r.w - t.w) / 2), y: r.y + (b.id === 'g' ? 6 : (r.h - t.h) / 2), w: t.w, h: t.h } };
  });
  const pins = net.pins.map((p, i): Terminal => {
    const r = boxes[p.owner as 'g' | 'a'], x = sides[i] === 'W' ? r.x : r.x + r.w;
    return { ...p, side: sides[i]!, x: x - p.w / 2, y: r.y + r.h / 2 - p.h / 2 };
  });
  const scene = { items, pins };
  return { net, scene, drawing: compose(net, scene, [{ ...net.links[0]!, points }]) };
}
const path = (...points: [number, number][]): Point[] => points.map(([x, y]) => ({ x, y }));

describe('a save of a wrong side', () => {
  const doc = () => parse(readFileSync('test/fixtures/review-07/frame.input.yaml', 'utf8'));
  /** The case of the review: both ends of the one link leave to the outside. */
  function wrong(): LayoutModel {
    const model = layout(doc()), g = model.drawing.items[0]!, wire = model.drawing.links[0]!;
    const right = g.x + g.w + 8, bottom = g.y + g.h + 8;
    const out = (p: Point) => p.x === g.x + g.w ? { x: right, y: p.y } : { x: p.x, y: bottom };
    const [u, v] = [wire.points[0]!, wire.points.at(-1)!];
    wire.points = [u, out(u), { x: right, y: bottom }, out(v), v];
    return model;
  }

  it('refuses a fresh drawing', () => {
    const model = wrong();
    expect(score(model).errors.join()).toContain('wrong side');
    expect(() => serializeLayoutModel(model)).toThrow('to the wrong side of the frame of g');
  });

  it('accepts only the unchanged object of a restore, with its topology', () => {
    const text = readFileSync('test/fixtures/group-ports/dots-on-one-group.yaml', 'utf8');
    const saved = readFileSync('test/fixtures/group-ports/dots-on-one-group.saved-0.8.json', 'utf8');
    const document = parse(text), drawing = restoreAutoLayout(document, saved);
    expect(saveAutoLayout(document, drawing)).toBe(saved);
    expect(saveAutoLayout(parse(text), drawing)).toBe(saved);
    expect(serializeLayoutModel(restoreFinalLayout(saved))).toBe(saved);
    expect(() => saveAutoLayout(document, clone(drawing))).toThrow('wrong side');
    // The same names and links with a new class are another topology.
    const other = parse(text.replace('g: {}', 'g: {role: core}'));
    expect(() => saveAutoLayout(other, drawing)).toThrow();
    drawing.links.find(w => w.id === 'a~b')!.trace = 3;
    expect(() => saveAutoLayout(document, drawing)).toThrow('wrong side');
    expect(score({ document, drawing }).errors.join()).toContain('wrong side');
  });

  it('keeps score a function of the model alone', () => {
    const batch: LayoutModel[] = [layout(doc()), layout(doc())];
    expect(score.length).toBe(1);
    // An index is not an option: `tsc` compiles this, and each model gets the full check.
    expect(batch.map(score).map(r => r.errors)).toEqual([[], []]);
    expect([wrong()].map(score)[0]!.errors.length).toBe(2);
  });
});

it.each(['free', 'grid', 'general', undefined] as const)('draws three labelled links between two nested frames (%s)', engine => {
  const doc = parse(JSON.stringify({ portograph: 3, groups: { g: {}, h: { parent: 'g' } }, nodes: {},
    links: Array.from({ length: 3 }, () => ['h', 'g', { label: 'long label' }]) }));
  for (const fast of [true, false]) {
    const { recommended: { drawing }, work } = autoLayout(doc, { engine, fast });
    expect(evaluate(makeNetwork(doc), drawing).errors).toEqual([]);
    const g = drawing.items.find(b => b.id === 'g')!, h = drawing.items.find(b => b.id === 'h')!;
    for (const p of drawing.links.flatMap(w => w.points)) {
      expect(p.x >= g.x - 1e-5 && p.y >= g.y - 1e-5 && p.x <= g.x + g.w + 1e-5 && p.y <= g.y + g.h + 1e-5).toBe(true);
      expect(p.x > h.x + 1e-5 && p.y > h.y + 1e-5 && p.x < h.x + h.w - 1e-5 && p.y < h.y + h.h - 1e-5).toBe(false);
    }
    // Counted, and at most once for each of the three scales of a proposal.
    expect(work!.frameRetries).toBeGreaterThan(0);
    expect(work!.frameRetries!).toBeLessThanOrEqual(3 * work!.routes);
  }
});

it('tries no extra route on a sheet with no end on a frame', () => {
  const doc = parse('portograph: 3\ngroups: {g: {}}\nnodes: {a: {group: g}, b: {}}\nlinks: [[a, b]]\n');
  expect(autoLayout(doc).work).not.toHaveProperty('frameRetries');
});

describe('the frame passes read the rule', () => {
  it('keeps a frame round the link from its own end to a member', () => {
    const { net, drawing } = link(true, ['W', 'W'], path([0, 100], [30, 100], [30, 190], [90, 190], [90, 100], [120, 100]));
    expect(evaluate(net, drawing).errors).toEqual([]);
    const bodies = new Map(drawing.items.map(b => [b.id, b])), g = bodies.get('g')!;
    const room = frameRoom(net, drawing, bodies, g);
    expect(room.runs.every(r => r.internal && !r.unrelated)).toBe(true);
    // The member is content of the frame. The end on the frame itself is not.
    expect(room.inside.map(p => p.owner)).toEqual(['a']);
    expect(room.outside).toEqual([]);
    expect(frameFits(room, { ...g, h: 170 })).toBe(false);
    expect(frameFits(room, { ...g, h: 199 })).toBe(true);
  });

  it('draws a clear chord from a frame to a member, and between two ends on one frame', () => {
    const a = link(true, ['W', 'W'], path([0, 100], [120, 100]));
    expect(directCables(a.net, a.scene)!.map(w => w.points)).toEqual([path([0, 100], [120, 100])]);
    expect(evaluate(a.net, a.drawing).errors).toEqual([]);
    // From the far side the member is behind its own body, and an outward end still faces outward.
    expect(directCables(a.net, { ...a.scene, pins: a.scene.pins.map(p => p.owner === 'g' ? { ...p, side: 'E', x: 297 } : p) })).toBeUndefined();
    const out = link(false, ['W', 'E'], path([0, 100], [-120, 100]));
    expect(directCables(out.net, out.scene)!.map(w => w.points)).toEqual([path([0, 100], [-120, 100])]);
  });
});

describe.each(['dot', 'named'] as const)('the width of the frame line, %s', kind => {
  const errors = (inside: boolean, sides: [Face, Face], points: Point[]) => link(inside, sides, points, kind);
  const eps = 1e-5, below = 0.9 * eps, above = 1.1 * eps;
  // Outward: out to the left, back to the line, `d` over it, and to the node.
  const outward = (d: number) => errors(false, ['W', 'E'], path([0, 100], [-30, 100], [-30, 70], [d, 70], [d, 40], [-70, 40], [-70, 100], [-120, 100]));
  // Inward: into the frame, to its left line, `d` over it, and to the member.
  const inward = (d: number) => errors(true, ['W', 'W'], path([0, 100], [30, 100], [30, 70], [-d, 70], [-d, 40], [70, 40], [70, 100], [120, 100]));
  const slanted = (d: number) => errors(false, ['W', 'E'], path([0, 100], [-30, 100], [d, 70], [-70, 40], [-70, 100], [-120, 100]));

  it.each([['outward', outward], ['outward and slanted', slanted], ['inward', inward]] as const)('%s: a touch passes, a crossing is refused', (_name, draw) => {
    const check = (d: number) => { const { net, drawing } = draw(d); return evaluate(net, drawing).errors; };
    expect(check(0)).toEqual([]);
    expect(check(below)).toEqual([]);
    expect(check(above)).toEqual(['Link g~a crosses the frame of its own end on g']);
    expect(check(1.5 * eps)).toEqual(['Link g~a crosses the frame of its own end on g']);
    const { net, drawing } = draw(above);
    expect(evaluateSnapshot(net, drawing, 'replayed').errors.length).toBe(kind === 'named' ? 1 : 0);
  });

  it('counts a first run as a departure only when it goes more than eps to its side', () => {
    const start = (d: number, inside: boolean) => {
      const s = inside ? 1 : -1;
      const { net, drawing } = errors(inside, ['W', inside ? 'W' : 'E'], path([0, 100], [s * d, 170], [s * 60, 170], [s * 60, 100], [s * 120, 100]));
      return evaluate(net, drawing).errors.join();
    };
    for (const inside of [true, false]) {
      for (const d of [0, 1e-12, below, -above]) expect(start(d, inside), `${d}`).toContain('to the wrong side of the frame of g');
      expect(start(above, inside)).toBe('');
    }
  });
});

it('starts the crossing revision from the original too, only on a sheet with an end on a frame', () => {
  const starts = (text: string) => {
    const net = orderForSearch(makeNetwork(parse(text)));
    const { candidates } = searchFamily({ net, family: 'established', only: 'free', fast: true });
    const original: Candidate = { ...candidates[0]!, selectionCost: candidates[0]!.metrics.cost };
    original.metrics = { ...original.metrics, crossings: 1, cost: 50, refinementCost: 50, bends: 9, length: 9e4, area: 9e6 };
    const seen: string[] = [];
    adapt(net, [original], undefined, [], {
      regional: (_net, base) => ({ drawing: clone(base.drawing), metrics: evaluate(net, base.drawing).metrics }),
      crossing: (_net, base) => { seen.push(base === original ? 'original' : 'revision'); return undefined; },
    });
    return seen;
  };
  const links = 'links: [[a, b], [a, c], [b, c]';
  // The regional copy wins at once. It has no crossing, so only the original asks for the revision.
  expect(starts(`portograph: 3\ngroups: {g: {}}\nnodes: {a: {group: g}, b: {}, c: {}}\n${links}, [g, b]]\n`)).toEqual(['original']);
  expect(starts(`portograph: 3\ngroups: {g: {}}\nnodes: {a: {group: g}, b: {}, c: {}}\n${links}]\n`)).toEqual([]);
});

it('keeps the clear primary path that only the original start reaches', () => {
  const doc = parse(`portograph: 3
groups: {g: {}, h: {parent: g}, j: {parent: g}}
nodes: {a: {group: h}, b: {group: h}, c: {group: j}, d: {group: g}, e: {}}
duos: {pair: {nodes: [a, b]}}
links:
  - [e, j, {id: l0}]
  - [j, a, {id: l1}]
  - [a, h, {id: l2}]
  - [d, c, {id: l3, label: net}]
  - [c, c, {id: l4}]
  - [b, g, {id: l5}]
primaryPath: [l0, l1]
`);
  const { recommended, work } = autoLayout(doc, { engine: 'free' });
  expect(recommended.metrics.crossings).toBe(0);
  // Since the pins on frames take their seats first, a start reaches the clear path. Only the straight lines come after it.
  expect(recommended.revisions).toEqual(['port-lines']);
  expect(work!.adaptive!.crossing ?? 0).toBeLessThanOrEqual(48); // two runs of at most 24 probes
});

it('bounds the crossing revision of a sheet with ports on a frame, and accepts a revision of its drawing', () => {
  // The primary path above needs no crossing revision now. Here the free search still crosses once with its straight lines,
  // so the crossing revision runs, and the drawing that wins has a revision of the adaptive search. The gate has links
  // on its outward side only: a port with links on both sides gives a start with the pull (`pull.ts`), the test below.
  const doc = parse(`portograph: 3
groups: {yard: {label: Yard of the old mill, ports: [gate, door-to-the-yard]}}
nodes: {ash: {group: yard, ports: [a, b]}, elm: {group: yard, ports: [a, b]}, oak: {group: yard, ports: [a, b]}, mast: {ports: [a, b]}, lamp: {ports: [a, b]}}
links: [[elm.b, mast.a], [yard.gate, mast.a], [yard.gate, mast.a], [elm, mast], [elm.b, oak], [ash, oak], [ash, oak.b], [oak, elm.b]]
`);
  const { recommended, work } = autoLayout(doc, { engine: 'free' });
  expect(recommended.variant).toBeLessThan(600);
  expect(work!.adaptive!.crossing).toBeGreaterThan(0);
  expect(work!.adaptive!.crossing).toBeLessThanOrEqual(48); // two runs of at most 24 probes
  expect(recommended.revisions).toContain('clearance');
  expect(evaluate(makeNetwork(doc), recommended.drawing).errors).toEqual([]);
});

it('bounds the crossing revision of a sheet with a passage too, where a start with the pull wins', () => {
  // The control of the test above for a port with links on both sides. The node outside and the members beyond the
  // port are neighbours (`pull.ts`), and a start with the pull (variants 600 to 619) gives the drawing. The free
  // search still crosses once, so the crossing revision runs on that drawing, within its bound.
  const doc = parse(`portograph: 3
groups: {yard: {label: Yard of the old mill, ports: [gate, door-to-the-yard]}}
nodes: {ash: {group: yard, ports: [a, b]}, elm: {group: yard, ports: [a, b]}, oak: {group: yard, ports: [a, b]}, mast: {ports: [a, b]}, lamp: {ports: [a, b]}}
links: [[oak.a, mast.b], [ash.b, mast.a], [yard.door-to-the-yard, elm], [mast.b, yard.door-to-the-yard], [ash.b, yard.door-to-the-yard], [elm.b, yard.door-to-the-yard]]
`);
  const { recommended, work } = autoLayout(doc, { engine: 'free' });
  expect(recommended.variant).toBeGreaterThanOrEqual(600);
  expect(recommended.variant).toBeLessThan(620);
  expect(work!.adaptive!.crossing).toBeGreaterThan(0);
  expect(work!.adaptive!.crossing).toBeLessThanOrEqual(48); // two runs of at most 24 probes
  expect(recommended.revisions).toContain('clearance');
  expect(evaluate(makeNetwork(doc), recommended.drawing).errors).toEqual([]);
});

describe('the late passes and a named port on a frame', () => {
  // Two facing banks with one offset: `bankMoves` slides such a run of node ports together.
  function bank(kind: 'node' | 'group') {
    const doc = parse(`portograph: 3\n${kind === 'node' ? 'nodes: {p: {}, q: {}}' : 'groups: {p: {}, q: {}}\nnodes: {}'}\nlinks: [[p, q], [p, q]]\n`);
    const raw = makeNetwork(doc), net = { ...raw, pins: raw.pins.map(p => ({ ...p, kind: 'named' as const })) };
    const items = net.items.map(b => ({ ...b, x: b.id === 'p' ? 0 : 300, y: 0, w: 100, h: 200, titleBox: { x: b.id === 'p' ? 30 : 330, y: 6, w: b.title.w, h: b.title.h } }));
    const row = new Map<string, number>();
    const pins = net.pins.map((p): Terminal => {
      const i = row.get(p.owner) ?? 0; row.set(p.owner, i + 1);
      return p.owner === 'p' ? { ...p, side: 'E', x: 97, y: 77 + 30 * i } : { ...p, side: 'W', x: 297, y: 97 + 30 * i };
    });
    const at = new Map(pins.map(p => [p.id, { x: p.x + 3, y: p.y + 3 }]));
    return compose(net, { items, pins }, net.links.map(l => {
      const [u, v] = [at.get(l.from)!, at.get(l.to)!];
      return { ...l, points: [u, { x: 200, y: u.y }, { x: 200, y: v.y }, v] };
    }));
  }

  it('slides a bank of node ports, and no bank of named ports on frames', () => {
    expect(bank('group').pins.every(p => p.kind === 'named' && !p.fan)).toBe(true);
    expect([...bankMoves(bank('node'))].length).toBeGreaterThan(0);
    expect([...bankMoves(bank('group'))]).toEqual([]);
  });

  it('refines a wire between nodes, and leaves one with a named end on a frame', () => {
    const bent = (d: Drawing) => { const next = refine(d); return next.links.some((w, i) => JSON.stringify(w.points) !== JSON.stringify(d.links[i]!.points)); };
    expect(bent(bank('node'))).toBe(true);
    expect(bent(bank('group'))).toBe(false);
  });

  // The kind of a pin on a frame may change no late pass. Every start is one drawing with dots and the same
  // drawing with the dots as named ports of the same size.
  const sheets = [
    `portograph: 3\ngroups: {ga: {}, gb: {parent: ga}, gc: {}}\nnodes:\n  a: {}\n  b: {}\n  c: {group: ga}\n  d: {group: gb}\n  e: {group: gb}\n  f: {group: gc}\n  k: {group: gc}\n` +
      'links: [[a, gb], [b, gb], [a, gc], [ga, c], [gb, d], [gc, f], [gc, a], [c, f], [d, k], [e, a], [b, k], [e, f], [gb, ga]]\n',
    `portograph: 3\ngroups: {west: {}, east: {}}\nnodes:\n${[...'abcd'].map(n => `  ${n}: {group: west}\n  ${n}2: {group: east}\n`).join('')}` +
      `links: [${[...'abcd'].flatMap((n, i, all) => [`[${n}, ${all[(i + 2) % 4]}2]`, `[${n}, east]`, `[west, ${n}2]`]).join(', ')}]\n`,
  ].map(text => orderForSearch(makeNetwork(parse(text))));
  const plain = (value: unknown) => JSON.stringify(value, (key, v: unknown) => key === 'kind' && (v === 'frame' || v === 'named') ? 'on-frame' : v);
  type Pass = (net: Network, start: Candidate) => unknown;
  const passes: [string, Pass][] = [
    ['refine', (_net, c) => refine(c.drawing)],
    ['local', (net, c) => improvePlacement(net, c)],
    ['crossing', (net, c) => improveCrossings(net, c, 24)],
    ['shortcuts', (net, c) => improveShortcuts(net, c)],
    ['compact', (net, c) => improveCompact(net, c, 24, c.metrics.length)],
    ['matrix', (net, c) => improveMatrix(net, c)],
    ['port-order', (net, c) => improvePortOrder(net, c, 24)],
    ['frame-routes', (net, c) => improveFrameRoutes(net, c)],
    ['joint', (net, c) => improveJoint(net, c, 24)],
    ['foreign-turn', (net, c) => { const ranked = [c]; retryForeignTurn(net, ranked, []); return ranked.map(r => r.drawing); }],
  ];
  const starts = sheets.map(net => (['established', 'general'] as const).flatMap(family => searchFamily({ net, only: undefined, fast: true, family }).candidates));

  it.each(passes)('%s gives one drawing for a dot and for a named port of its size', (_name, pass) => {
    sheets.forEach((net, i) => {
      expect(starts[i]!.length).toBeGreaterThan(2);
      for (const start of starts[i]!) {
        const dots = clone({ ...start, selectionCost: start.metrics.cost });
        const ports = { ...clone(dots), drawing: { ...clone(dots.drawing), pins: dots.drawing.pins.map(p => p.kind === 'frame' ? { ...p, kind: 'named' as const } : p) } };
        expect(plain(pass(named(net), ports))).toBe(plain(pass(net, dots)));
      }
    });
  });

  it('places a dot and a named port on a frame at one point when each stands alone on its side', () => {
    const doc = parse(`portograph: 3\ngroups: {g: {label: A frame}, h: {}}\nnodes: {a: {}, b: {group: g}, c: {group: g}, d: {group: h}, e: {group: h}}\n` +
      'links: [[a, g], [b, c], [c, d], [d, e], [h, a]]\n');
    const net = makeNetwork(doc), seats = (n: Network, place: () => Placement, variant: number) =>
      placeScene(n, place, variant).pins.map(p => [p.id, p.side, center(p)]);
    const base = placeFree(net, 0);
    // Move the node round the two frames, so that its ends take each side and stand off the middle.
    for (let i = 0; i < 24; i++) for (const variant of [0, 1]) {
      const at = { ...base, a: { ...base.a!, x: base.g!.x + base.g!.w / 2 + 420 * Math.cos(i * Math.PI / 12), y: base.g!.y + base.g!.h / 2 + 420 * Math.sin(i * Math.PI / 12) } };
      expect(seats(named(net), () => at, variant)).toEqual(seats(net, () => at, variant));
    }
  });

  it('runs every pass of a full search with named ports on frames', () => {
    for (const net of sheets.map(named)) {
      const candidates: Candidate[] = [], refused: Refusal[] = [];
      for (const family of ['established', 'general'] as const) {
        const batch = searchFamily({ net, only: undefined, fast: false, family });
        candidates.push(...batch.candidates); refused.push(...batch.refused);
      }
      rankCandidates(candidates);
      adapt(net, candidates, undefined, refused);
      retryForeignTurn(net, candidates, refused);
      expect(candidates.length).toBeGreaterThan(3);
      // Since the pins on frames take their seats first, the starts of these sheets need no revision. Each pass
      // still runs on each start in the cases above.
      for (const { drawing } of candidates) expect(evaluate(net, drawing).errors).toEqual([]);
      expect(refused.flatMap(r => r.errors).filter(e => /undefined|not a function|not iterable/.test(e))).toEqual([]);
    }
  });

  it('accepts a revision in a full search with named ports on a frame', () => {
    // The sheets above need no revision. On this one the joint revision of a start is accepted.
    const net = orderForSearch(makeNetwork(parse(`portograph: 3
groups: {yard: {label: A, titleSide: bottom, ports: [gate, spare]}}
nodes: {ash: {group: yard, ports: [a, b]}, lamp: {ports: [a, b]}, pole: {ports: [a, b]}}
links: [[yard.gate, ash.a], [pole, yard.gate], [pole, lamp], [yard.gate, yard.gate]]
`)));
    const candidates: Candidate[] = [], refused: Refusal[] = [];
    for (const family of ['established', 'general'] as const) {
      const batch = searchFamily({ net, only: undefined, fast: false, family });
      candidates.push(...batch.candidates); refused.push(...batch.refused);
    }
    rankCandidates(candidates);
    adapt(net, candidates, undefined, refused);
    retryForeignTurn(net, candidates, refused);
    const revised = candidates.filter(c => c.revisions?.length);
    expect(revised.length).toBeGreaterThan(0);
    expect(revised.flatMap(c => c.revisions)).toContain('joint');
    for (const { drawing } of candidates) expect(evaluate(net, drawing).errors).toEqual([]);
  });
});
