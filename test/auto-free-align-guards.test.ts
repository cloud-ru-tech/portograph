import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse } from '../src/input.js';
import { autoLayout, evaluate, makeNetwork } from '../src/auto/index.js';
import { diagonal, freeAlign, insideCanvas, proposals } from '../src/auto/free-align.js';
import { orderForSearch } from '../src/auto/order.js';
import { alignLinkLabels, labelHolds, labelScene } from '../src/auto/link-labels.js';
import { compose } from '../src/auto/evaluate.js';
import { haloArea, strokeMeets } from '../src/auto/end-exit.js';
import { cableWidth } from '../src/auto/strokes.js';
import { visiblePath, visibleTerminal } from '../src/auto/terminal.js';
import { smoothCables } from '../src/auto/smooth.js';
import { traceColours } from '../src/auto/evaluate.js';
import * as directLines from '../src/auto/direct-lines.js';
import type { Candidate } from '../src/auto/ranking.js';
import type { Body, Drawing, Face, Network, Point, Rect, Terminal, Wire } from '../src/auto/types.js';

afterEach(() => { vi.restoreAllMocks(); });

type End = [number, number, Face];
interface Plan {
  /** Body boxes by node id: x, y, w, h. */
  bodies: Record<string, [number, number, number, number]>;
  /** The two ends of each link by link id. */
  ends: Record<string, [End, End]>;
  /** Routes other than the chord between the two ends. */
  routes?: Record<string, Point[]>;
  /** Caption boxes (top-left) by link id. */
  captions?: Record<string, [number, number]>;
  /** Title tops by group id, where not 6 px below the top of the frame. */
  titles?: Record<string, number>;
  canvas: Rect;
}

/** A checked drawing built by hand from the drawing of `text`: every body, terminal, route
 * and caption where `plan` puts it. It passes stage 5 or the construction throws. */
function scene(text: string, plan: Plan) {
  const doc = parse(text), net = orderForSearch(makeNetwork(doc)), seed = autoLayout(doc).recommended;
  const d = structuredClone(seed.drawing);
  for (const b of d.items) {
    const [x, y, w, h] = plan.bodies[b.id]!;
    // A node caption stands in the middle of the body, a group title at the top of its frame.
    const ty = plan.titles?.[b.id] ?? (b.kind === 'group' ? y + 6 : y + (h - b.titleBox.h) / 2);
    Object.assign(b, { x, y, w, h, titleBox: { ...b.titleBox, x: x + (w - b.titleBox.w) / 2, y: ty } });
  }
  const at = new Map<string, End>();
  for (const w of d.links) { at.set(w.from, plan.ends[w.id]![0]); at.set(w.to, plan.ends[w.id]![1]); }
  for (const p of d.pins) { const [x, y, side] = at.get(p.id)!; Object.assign(p, { x: x - p.w / 2, y: y - p.h / 2, side }); }
  for (const w of d.links) {
    delete w.outerEnds; delete w.trace; delete w.labelSegment;
    const [a, b] = plan.ends[w.id]!;
    w.points = plan.routes?.[w.id] ?? [{ x: a[0], y: a[1] }, { x: b[0], y: b[1] }];
    const c = plan.captions?.[w.id];
    if (w.label && c) w.labelBox = { x: c[0], y: c[1], w: w.label.w, h: w.label.h };
    else delete w.labelBox;
  }
  d.canvas = plan.canvas;
  d.items = directLines.chordHalos(d);
  const { metrics, errors } = evaluate(net, d);
  if (errors.length) throw Error(errors.join('; '));
  const base: Candidate = { ...seed, drawing: d, metrics, selectionCost: metrics.cost - 0.125 };
  delete base.alsoFoundBy;
  return { doc, net, base };
}

const canvas = { x: -56, y: 0, w: 620, h: 400 };
/** Alpha (east side) feeds Bravo (west face) on a diagonal of 100 px; either can slide. */
function pair(a = 'a', b = 'b', more = '', extra: Partial<Plan> = {}) {
  return scene(`portograph: 3
nodes:
  ${a}: {label: Alpha}
  ${b}: {label: Bravo}
${more}`, {
    canvas, ...extra,
    bodies: { [a]: [100, 100, 80, 48], [b]: [300, 200, 80, 48], ...extra.bodies },
    ends: { main: [[180, 124, 'E'], [300, 224, 'W']], ...extra.ends },
  });
}
const linksOf = (rest: string, a = 'a', b = 'b') => `links:\n  - {id: main, from: ${a}, to: ${b}}\n${rest}`;
const body = (d: Drawing, id: string) => d.items.find(x => x.id === id)!;
const wire = (d: Drawing, id: string) => d.links.find(x => x.id === id)!;

describe('the guards of a copy, built by hand', () => {
  it('keeps the place of a stationary caption that held (BLOCK 1)', () => {
    const { net, base } = pair('a', 'b', `  c: {}\n  d: {}\n${linksOf('  - {id: captioned, from: c, to: d, label: Station}')}`, {
      bodies: { c: [-36, 241, 80, 48], d: [450, 241, 80, 48] },
      ends: { captioned: [[44, 265, 'E'], [450, 265, 'W']] },
      captions: { captioned: [150, 249] },
    });
    const i = base.drawing.links.findIndex(w => w.id === 'captioned');
    expect(labelHolds(labelScene(base.drawing), base.drawing.links[i]!)).toBe(true);
    const { candidate, work } = freeAlign(net, base);
    // Alpha sliding down to Bravo would stand 1 px from the caption: refused.
    expect(work.refused).toEqual({ caption: 1 });
    const d = candidate!.drawing;
    expect(body(d, 'a').y).toBe(100);
    expect(labelHolds(labelScene(d), d.links[i]!)).toBe(true);
  });

  it('keeps every rounded turn of a stationary wire, by its vertex (BLOCK 2)', () => {
    const route = [{ x: 44, y: 265 }, { x: 98, y: 265 }, { x: 98, y: 248 }, { x: 350, y: 248 }, { x: 350, y: 265 }, { x: 450, y: 265 }];
    const { net, base } = pair('a', 'b', `  c: {}\n  d: {}\n${linksOf('  - {id: around, from: c, to: d}')}`, {
      bodies: { c: [-36, 241, 80, 48], d: [450, 241, 80, 48] },
      ends: { around: [[44, 265, 'E'], [450, 265, 'W']] },
      routes: { around: route },
    });
    const turns = (d: Drawing) => smoothCables(d).get(wire(d, 'around'))?.steps.filter(s => s.arc || s.via).length ?? 0;
    expect(turns(base.drawing)).toBe(3);
    const { candidate, work } = freeAlign(net, base);
    // Alpha next to the turn at (98, 248) would cost that turn its rounding.
    expect(work.refused.turns).toBe(1);
    expect(turns(candidate!.drawing)).toBeGreaterThanOrEqual(3);
    expect(body(candidate!.drawing, 'a').y).toBe(100);
  });

  it('breaks a tie by the geometry of the block, not by an id (FIX 3, R3)', () => {
    const winner = (a: string) => {
      const { net, base } = pair(a, 'b', linksOf('', a));
      const { candidate, work } = freeAlign(net, base);
      expect(work.accepted).toBe(2);
      return candidate!.drawing.items.map(b => [b.title.text, b.x, b.y]).sort();
    };
    expect(winner('z')).toEqual(winner('a'));
  });

  it('keeps the selection adjustment of the leader on the new cost (FIX 4)', () => {
    const { net, base } = pair('a', 'b', linksOf(''));
    const { candidate } = freeAlign(net, base);
    expect(candidate!.selectionCost).toBeCloseTo(candidate!.metrics.cost - 0.125, 12);
  });

  it('places a turned caption again and keeps a carried caption on its run (FIX 6)', () => {
    const built = pair('a', 'b', `links:\n  - {id: main, from: a, to: b, label: Caption}\n`, { captions: { main: [182, 173] } });
    const { net } = built, base = built.base;
    base.drawing = alignLinkLabels(base.drawing, new Set(['main']));
    base.metrics = evaluate(net, base.drawing).metrics;
    expect(wire(base.drawing, 'main').labelSegment).toBe(0);
    const { candidate, work } = freeAlign(net, base);
    expect(work.accepted).toBe(2);
    const w = wire(candidate!.drawing, 'main');
    expect(w.labelSegment).toBeUndefined();
    expect(labelHolds(labelScene(candidate!.drawing), w)).toBe(true);
    expect(evaluate(net, candidate!.drawing).errors).toEqual([]);
  });

  it('refuses a turned caption that the label stage cannot place again', () => {
    const built = pair('a', 'b', `links:\n  - {id: main, from: a, to: b, label: CaptionThatIsFarTooWideForTheShortRun}\n`,
      { captions: { main: [100, 160] }, canvas: { x: -56, y: 0, w: 900, h: 400 } });
    const { candidate, work } = freeAlign(built.net, built.base);
    expect(candidate).toBeUndefined();
    expect(work.refused.caption).toBe(2);
  });

  it('counts each whole-drawing check where it happens (R4)', () => {
    const { net, base } = pair('a', 'b', linksOf(''));
    const { work } = freeAlign(net, base);
    // One check of the leader and one for each copy that passed the geometric guards.
    expect(work).toMatchObject({ tried: 2, accepted: 2, checks: 3, variants: 0 });
    expect(work.checks).toBeLessThanOrEqual(1 + work.tried);
  });

  it('takes fewest diagonals before cost', () => {
    // Alpha is held by its west link; Bravo levels two links, Echo one, and Echo's slide saves more length.
    const { net, base } = scene(`portograph: 3
nodes:
  a: {label: Alpha}
  b: {label: Bravo}
  e: {label: Echo}
  f: {label: Fox}
links:
  - {id: ab1, from: a, to: b}
  - {id: ab2, from: a, to: b}
  - {id: ae, from: a, to: e}
  - {id: fa, from: f, to: a}
`, {
      canvas: { x: -160, y: 0, w: 800, h: 660 },
      bodies: { a: [100, 100, 80, 96], b: [300, 200, 80, 48], e: [500, 486, 80, 48], f: [-100, 100, 80, 48] },
      ends: {
        ab1: [[180, 124, 'E'], [300, 224, 'W']], ab2: [[180, 138, 'E'], [300, 238, 'W']], ae: [[180, 110, 'E'], [500, 510, 'W']],
        fa: [[-20, 124, 'E'], [100, 124, 'W']],
      },
    });
    const { candidate, work } = freeAlign(net, base);
    expect(work).toMatchObject({ before: 3, after: 1, accepted: 2 });
    expect(candidate!.drawing.links.filter(diagonal).length).toBe(1);
    expect(body(candidate!.drawing, 'b').y).toBe(100);
  });
});

describe('the count of diagonals', () => {
  it('refuses a copy whose slide misses its peer in floating point (fewer)', () => {
    // Alpha stands near 2^54 px, where neighbouring numbers are 4 px apart. Its slide by the
    // offset of the chord rounds and lands 1 px off the level, so the chord stays diagonal.
    // The slide of Bravo comes too near the idle body.
    const far = 2 ** 54;
    const { net, base } = scene(`portograph: 3
nodes:
  a: {label: Alpha, ports: [p]}
  b: {label: Bravo, ports: [p]}
  idle: {label: Idle}
links:
  - {id: main, from: a.p, to: b.p}
`, {
      canvas: { x: -128, y: -128, w: 700, h: far + 1024 },
      bodies: { a: [100, far, 80, 48], b: [300, 1, 80, 48], idle: [300, far, 80, 48] },
      ends: { main: [[180, far + 24, 'E'], [300, 25, 'W']] },
    });
    const { candidate, work } = freeAlign(net, base);
    expect(candidate).toBeUndefined();
    expect(work).toMatchObject({ tried: 2, accepted: 0, before: 1, after: 1, refused: { fewer: 1, gap: 1 } });
  });
});

describe('a frame that slides', () => {
  const text = `portograph: 3
groups:
  g: {label: Garden}
nodes:
  a: {label: Alpha, group: g}
  c: {label: Charlie, group: g}
  b: {label: Bravo}
links:
  - {id: main, from: a, to: b}
  - {id: inner, from: a, to: c, label: In}
`;
  it('carries the caption of an internal link with its frame and keeps it on its run', () => {
    const { net, base } = scene(text, {
      canvas: { x: -40, y: -40, w: 600, h: 560 },
      bodies: { g: [60, 40, 160, 240], a: [100, 80, 80, 48], c: [100, 200, 80, 48], b: [300, 260, 80, 48] },
      ends: { main: [[180, 104, 'E'], [300, 284, 'W']], inner: [[140, 128, 'S'], [140, 200, 'N']] },
      captions: { inner: [146, 150] },
    });
    expect(labelHolds(labelScene(base.drawing), wire(base.drawing, 'inner'))).toBe(true);
    const { candidate } = freeAlign(net, base);
    const was = wire(base.drawing, 'inner'), now = wire(candidate!.drawing, 'inner');
    const dy = body(candidate!.drawing, 'a').y - body(base.drawing, 'a').y;
    expect(dy).toBe(180);
    expect(now.labelBox).toEqual({ ...was.labelBox, y: was.labelBox!.y + dy });
  });

  it('drops the halo of a title that no chord crosses any more', () => {
    const { net, base } = scene(`portograph: 3
groups:
  g: {label: Garden}
nodes:
  a: {label: Alpha}
  b: {label: Bravo}
  c: {label: Charlie, group: g}
links:
  - {id: main, from: a, to: b}
`, {
      canvas,
      bodies: { a: [100, 100, 80, 48], b: [300, 200, 80, 48], g: [196, 150, 88, 120], c: [210, 228, 60, 30] },
      ends: { main: [[180, 124, 'E'], [300, 224, 'W']] },
    });
    expect(body(base.drawing, 'g').titleHalo).toBe(true);
    const { candidate } = freeAlign(net, base);
    expect(candidate!.drawing.links.filter(diagonal)).toEqual([]);
    expect(body(candidate!.drawing, 'g').titleHalo).toBeUndefined();
  });
});

describe('traces', () => {
  it('traces the copy afresh, and a shared-hub drawing keeps its fan traces', () => {
    const { net, base } = pair('a', 'b', linksOf(''));
    base.drawing.links[0]!.trace = 4;
    const fresh = freeAlign(net, base).candidate!.drawing;
    expect(fresh.links.map(w => w.trace)).toEqual(traceColours(net, fresh));
    expect(wire(fresh, 'main').trace).toBeUndefined();
    const fan = freeAlign(net, { ...base, strategy: 'shared-hubs' }).candidate!.drawing;
    expect(wire(fan, 'main').trace).toBe(4);
  });
});

/** A hand-made drawing for the proposal generator: bodies, terminals and two-point wires. */
function plain(items: Partial<Body>[], pins: [string, string, Face][], links: [string, string, Point[]][]): Drawing {
  return {
    items: items.map(b => ({ kind: 'node', w: 40, h: 40, titleBox: { x: 0, y: 0, w: 1, h: 1 }, title: { text: '' }, ...b })),
    pins: pins.map(([id, owner, side]) => ({ id, owner, side, kind: 'anonymous', x: 0, y: 0, w: 2, h: 2 })),
    links: links.map(([from, to, points]) => ({ id: from + '~' + to, from, to, points })),
    canvas: { x: 0, y: 0, w: 1000, h: 1000 },
  } as unknown as Drawing;
}
const listed = (d: Drawing) => [...proposals(d)].map(p => [p.block.id, ...[...p.moves.values()]]);
const chord = (ax: number, ay: number, bx: number, by: number) => [{ x: ax, y: ay }, { x: bx, y: by }];

describe('the proposals', () => {
  it('slides a node by each distinct diagonal offset, and no level chord adds a slide', () => {
    const d = plain([{ id: 'a' }, { id: 'b' }, { id: 'c' }], [['a1', 'a', 'E'], ['a2', 'a', 'E'], ['b1', 'b', 'W'], ['c1', 'c', 'W']],
      [['a1', 'b1', chord(40, 10, 100, 60)], ['a2', 'c1', chord(40, 30, 100, 30.5)]]);
    expect(listed(d).filter(([id]) => id === 'a')).toEqual([['a', 50]]);
  });

  it('gives no copy for a bent boundary link, a face that is not opposite or two sides', () => {
    const base = (points: Point[], far: Face) => plain([{ id: 'a' }, { id: 'b' }], [['a1', 'a', 'E'], ['b1', 'b', far]], [['a1', 'b1', points]]);
    expect(listed(base(chord(40, 10, 100, 60), 'W'))).toEqual([['a', 50], ['b', -50]]);
    expect(listed(base([{ x: 40, y: 10 }, { x: 70, y: 10 }, { x: 70, y: 60 }, { x: 100, y: 60 }], 'W'))).toEqual([]);
    expect(listed(base(chord(40, 10, 100, 60), 'N'))).toEqual([]);
    const two = plain([{ id: 'a' }, { id: 'b' }, { id: 'c' }], [['a1', 'a', 'E'], ['a2', 'a', 'S'], ['b1', 'b', 'W'], ['c1', 'c', 'N']],
      [['a1', 'b1', chord(40, 10, 100, 60)], ['a2', 'c1', chord(20, 40, 60, 100)]]);
    expect(listed(two).filter(([id]) => id === 'a')).toEqual([]);
    // A bent link beside a diagonal chord holds the block too.
    const mixed = plain([{ id: 'a' }, { id: 'b' }, { id: 'c' }], [['a1', 'a', 'E'], ['a2', 'a', 'E'], ['b1', 'b', 'W'], ['c1', 'c', 'W']],
      [['a1', 'b1', chord(40, 10, 100, 60)], ['a2', 'c1', [{ x: 40, y: 30 }, { x: 70, y: 30 }, { x: 70, y: 90 }, { x: 100, y: 90 }]]]);
    expect(listed(mixed).filter(([id]) => id === 'a')).toEqual([]);
  });

  it('leaves a frame with a link end or a frame child alone', () => {
    const items: Partial<Body>[] = [{ id: 'g', kind: 'group' }, { id: 'a', parent: 'g' }, { id: 'b' }];
    const linked = plain(items, [['a1', 'a', 'E'], ['b1', 'b', 'W']], [['a1', 'b1', chord(40, 10, 100, 60)]]);
    expect(listed(linked).map(([id]) => id)).toEqual(['g', 'a', 'b']);
    const ended = plain(items, [['a1', 'a', 'E'], ['b1', 'b', 'W'], ['g1', 'g', 'E'], ['b2', 'b', 'W']],
      [['a1', 'b1', chord(40, 10, 100, 60)], ['g1', 'b2', chord(40, 30, 100, 35)]]);
    expect(listed(ended).map(([id]) => id)).not.toContain('g');
    const nested = plain([...items, { id: 'h', kind: 'group', parent: 'g' }], [['a1', 'a', 'E'], ['b1', 'b', 'W']], [['a1', 'b1', chord(40, 10, 100, 60)]]);
    expect(listed(nested).map(([id]) => id)).not.toContain('g');
  });

  it('changes the pitch of the linked members and keeps an idle member in place (FIX 7)', () => {
    const d = plain([{ id: 'g', kind: 'group' }, { id: 'a', parent: 'g' }, { id: 'c', parent: 'g' }, { id: 'idle', parent: 'g' }, { id: 'b' }, { id: 'e' }],
      [['a1', 'a', 'E'], ['c1', 'c', 'E'], ['b1', 'b', 'W'], ['e1', 'e', 'W']],
      [['a1', 'b1', chord(40, 10, 100, 60)], ['c1', 'e1', chord(40, 110, 100, 100)]]);
    const frame = [...proposals(d)].filter(p => p.block.id === 'g');
    expect(frame.map(p => Object.fromEntries(p.moves))).toEqual([
      { a: 50, c: 50, idle: 50 }, { a: -10, c: -10, idle: -10 }, { a: 50, c: -10, idle: 0 },
    ]);
  });

  it('offers no change of pitch when a linked member has two offsets', () => {
    const d = plain([{ id: 'g', kind: 'group' }, { id: 'a', parent: 'g' }, { id: 'c', parent: 'g' }, { id: 'b' }, { id: 'e' }, { id: 'f' }],
      [['a1', 'a', 'E'], ['a2', 'a', 'E'], ['c1', 'c', 'E'], ['b1', 'b', 'W'], ['e1', 'e', 'W'], ['f1', 'f', 'W']],
      [['a1', 'b1', chord(40, 10, 100, 60)], ['a2', 'f1', chord(40, 20, 100, 90)], ['c1', 'e1', chord(40, 110, 100, 100)]]);
    expect([...proposals(d)].filter(p => p.block.id === 'g').map(p => new Set(p.moves.values()).size)).toEqual([1, 1, 1]);
  });

  it('offers no copy where no boundary chord is diagonal, also with sub-pixel offsets', () => {
    const d = plain([{ id: 'g', kind: 'group' }, { id: 'a', parent: 'g' }, { id: 'c', parent: 'g' }, { id: 'b' }, { id: 'e' }],
      [['a1', 'a', 'E'], ['c1', 'c', 'E'], ['b1', 'b', 'W'], ['e1', 'e', 'W']],
      [['a1', 'b1', chord(40, 10, 100, 10.5)], ['c1', 'e1', chord(40, 110, 100, 110)]]);
    expect(listed(d)).toEqual([]);
  });
});

describe('the canvas', () => {
  it('keeps the padded extent inside the canvas on each side', () => {
    const c = { x: 0, y: 0, w: 100, h: 100 };
    expect(insideCanvas({ x: 0, y: 0, w: 100, h: 100 }, c)).toBe(true);
    for (const r of [{ x: -1, y: 0, w: 50, h: 50 }, { x: 0, y: -1, w: 50, h: 50 }, { x: 51, y: 0, w: 50, h: 50 }, { x: 0, y: 51, w: 50, h: 50 }])
      expect(insideCanvas(r, c)).toBe(false);
  });

  it('reads the padded extent of the copy after its caption is placed again (round 3, R2)', () => {
    // The leader fills its canvas exactly, with the caption on the rising chord. Sliding Bravo
    // down levels the chord at y 203; its caption, placed again, stays in the canvas. Sliding
    // Alpha up levels it at y 103; the caption goes above the chord, past the top padding.
    const built = scene(`portograph: 3
nodes:
  a: {label: Alpha}
  b: {label: Bravo}
links:
  - {id: main, from: a, to: b, label: Caption}
`, {
      canvas: { x: -56, y: 84, w: 620, h: 400 },
      bodies: { a: [100, 200, 80, 48], b: [300, 100, 80, 48] },
      ends: { main: [[180, 203, 'E'], [300, 103, 'W']] },
      captions: { main: [182, 173] },
    });
    const { net, base } = built;
    base.drawing = alignLinkLabels(base.drawing);
    base.drawing.canvas = compose(net, base.drawing, base.drawing.links).canvas;
    const checked = evaluate(net, base.drawing);
    expect(checked.errors).toEqual([]);
    base.metrics = checked.metrics;
    const { candidate, work } = freeAlign(net, base);
    expect(work).toMatchObject({ tried: 2, accepted: 1, refused: { canvas: 1 } });
    const d = candidate!.drawing;
    expect(d.canvas).toEqual(base.drawing.canvas);
    expect(insideCanvas(compose(net, d, d.links).canvas, d.canvas)).toBe(true);
    expect(body(d, 'a').y).toBe(200);
  });
});

const pitchSheet = 'goldens/synthetic/a-one-sided-frame-spreads-its-members-to-level-its-links.yaml';
function pitchBase() {
  const doc = parse(readFileSync(pitchSheet, 'utf8')), net = makeNetwork(doc), result = autoLayout(doc);
  return { doc, net, result, base: structuredClone(result.alternatives[0]!) };
}
/** A copy of node `from` of the network under id `id`. */
function addItem(net: Network, d: Drawing, from: string, item: Body) {
  net.items.push({ ...net.items.find(b => b.id === from)!, id: item.id, ...(item.parent === undefined ? {} : { parent: item.parent }) });
  d.items.push(item);
}

describe('frames and routes on the pitch sheet', () => {
  it('refuses a node that would leave its frame by the parent check, and the rigid slide that tilts the other feed', () => {
    const { result } = pitchBase();
    expect(result.work!.freeAlign!.refused).toEqual({ tilt: 1, frame: 1 });
  });

  it('keeps an idle member in place while the linked members change pitch (FIX 7)', () => {
    const { net, base } = pitchBase(), d = base.drawing, h = body(d, 'hub-1');
    const hub = body(d, 'hub'), idle = { ...h, id: 'idle', y: (body(d, 'hub-1').y + body(d, 'hub-2').y) / 2, titleBox: { ...h.titleBox } };
    idle.titleBox.y += idle.y - h.y;
    addItem(net, d, 'hub-1', idle);
    base.metrics = evaluate(net, d).metrics;
    expect(evaluate(net, d).errors).toEqual([]);
    const { candidate, work } = freeAlign(net, base);
    expect(work).toMatchObject({ accepted: 1, after: 0 });
    expect(body(candidate!.drawing, 'idle').y).toBe(idle.y);
    expect(body(candidate!.drawing, 'hub').y).toBeLessThanOrEqual(hub.y);
  });

  it('refuses a change of pitch that pulls a bent internal link apart (route)', () => {
    const { net, base } = pitchBase(), d = base.drawing;
    const pin = (owner: string, id: string, x: number, y: number, side: Face) => {
      const schema = { ...net.pins.find(p => p.owner === owner)!, id };
      net.pins.push(schema);
      d.pins.push({ ...schema, x: x - 3, y: y - 3, side } as Terminal);
      return id;
    };
    const one = body(d, 'hub-1'), two = body(d, 'hub-2'), x = one.x + 20;
    const from = pin('hub-1', 'inner-from', x, one.y + one.h, 'S'), to = pin('hub-2', 'inner-to', x + 10, two.y, 'N');
    const link = { id: 'inner', from, to, primary: false };
    net.links.push(link as never);
    const mid = (one.y + one.h + two.y) / 2;
    d.links.push({ ...link, points: [{ x, y: one.y + one.h }, { x, y: mid }, { x: x + 10, y: mid }, { x: x + 10, y: two.y }] } as Wire);
    expect(evaluate(net, d).errors).toEqual([]);
    base.metrics = evaluate(net, d).metrics;
    expect(freeAlign(net, base).work.refused.route).toBe(1);
  });

  it('refuses a frame that would come too near a sibling frame by its own place check', () => {
    const { net, base } = pitchBase(), d = base.drawing, h = body(d, 'hub');
    const sibling = { ...structuredClone(h), id: 'enclosure', y: h.y + h.h + 40, h: 75 } as Body;
    sibling.titleBox = { ...sibling.titleBox, y: sibling.y + 4 };
    addItem(net, d, 'hub', sibling);
    d.canvas = { ...d.canvas, h: Math.max(d.canvas.h, sibling.y + sibling.h + 40 - d.canvas.y) };
    expect(evaluate(net, d).errors).toEqual([]);
    base.metrics = evaluate(net, d).metrics;
    const { work } = freeAlign(net, base);
    expect(work.accepted).toBe(0);
    expect(work.refused.frame).toBeGreaterThanOrEqual(2);
    expect(work.refused.gap).toBeUndefined();
  });
});

describe('text', () => {
  it('turns a met title to its other ledge, or refuses the copy (FIX 5)', () => {
    const doc = parse(readFileSync('goldens/synthetic/a-chord-that-turns-onto-an-axis-meets-a-title.yaml', 'utf8'));
    const { recommended, alternatives, work } = autoLayout(doc);
    expect(recommended.revisions).toContain('free-align');
    expect(work!.freeAlign).toMatchObject({ variants: 1, after: 0 });
    const was = body(alternatives[0]!.drawing, 'e-top-b'), now = body(recommended.drawing, 'e-top-b');
    expect(was.titleBox.y < was.y + was.h / 2).toBe(true);
    expect(now.titleBox.y > now.y + now.h / 2).toBe(true);
    expect(now.titleHalo).toBeUndefined();
    vi.spyOn(directLines, 'turnTitle').mockReturnValue(undefined);
    const held = autoLayout(doc);
    expect(held.work!.freeAlign!.refused.text).toBe(1);
    expect(held.recommended.revisions ?? []).not.toContain('free-align');
  });

  it('turns titles in the order of their place, so a rename of frame ids keeps the result (round 3, R3)', () => {
    // Alpha feeds Bravo on a diagonal; its level form at y 224 or y 324 passes the titles of
    // Left and Right. Their children are joined by a chord of 10 px. Turning the Left title
    // first moves its child 10 px and levels that chord, so Right can no longer turn; the
    // other order turns both. The order of place (Left, then Right) holds under either id.
    const run = (left: string, right: string) => {
      const { net, base } = scene(`portograph: 3
groups: {${left}: {label: Left}, ${right}: {label: Right}}
nodes: {a: {}, b: {}, c: {group: ${left}}, d: {group: ${right}}}
links: [{id: main, from: a, to: b}, {id: peer, from: c, to: d}]
`, {
        canvas: { x: -40, y: 100, w: 900, h: 300 },
        bodies: { a: [0, 300, 80, 48], b: [740, 200, 80, 48], c: [188, 264, 44, 32], d: [548, 254, 44, 32],
          [left]: [155, 210, 110, 130], [right]: [515, 210, 110, 126] },
        ends: { main: [[80, 324, 'E'], [740, 224, 'W']], peer: [[232, 280, 'E'], [548, 270, 'W']] },
      });
      const { candidate, work } = freeAlign(net, base);
      return { work, links: candidate!.drawing.links.map(w => [w.id, w.points]),
        titles: candidate!.drawing.items.filter(b => b.kind === 'group').map(b => [b.title.text, b.titleBox.y]).sort() };
    };
    const one = run('aa', 'zz'), two = run('zz', 'aa');
    expect(two).toEqual(one);
    expect(one.work).toMatchObject({ tried: 6, variants: 1, accepted: 5, refused: { text: 1 } });
    expect(one.links).toEqual([['main', [{ x: 80, y: 324 }, { x: 740, y: 324 }]], ['peer', [{ x: 232, y: 280 }, { x: 548, y: 270 }]]]);
  });

  it('counts the painted halo of a title as text that a wire may not newly meet (round 3)', () => {
    // A vertical wire crosses the title of g, which takes a halo. The other wire, levelled at
    // y 224, passes 1.5 px above the title box: clear of the bare box, inside the halo. The
    // copy turns the title to its other ledge, away from the wire.
    const { net, base } = scene(`portograph: 3
groups: {g: {label: Title}}
nodes: {a: {}, b: {}, c: {}, d: {}}
links: [{id: horizontal, from: a, to: b}, {id: vertical, from: c, to: d}]
`, {
      canvas: { x: -20, y: -28, w: 560, h: 430 },
      bodies: { a: [20, 100, 80, 48], b: [400, 200, 80, 48], c: [200, 10, 80, 48], d: [200, 320, 80, 48], g: [165, 92, 155, 158] },
      titles: { g: 225.5 },
      ends: { horizontal: [[100, 124, 'E'], [400, 224, 'W']], vertical: [[240, 58, 'S'], [240, 320, 'N']] },
    });
    const g = body(base.drawing, 'g');
    expect(g.titleHalo).toBe(true);
    const painted = (d: Drawing, area: Rect) => {
      const w = wire(d, 'horizontal'), end = (id: string) => visibleTerminal(d.pins.find(p => p.id === id)!);
      return strokeMeets(visiblePath(w.points, end(w.from), end(w.to), w), cableWidth(false) / 2, area as never);
    };
    // The levelled wire meets the halo of the title where it stands, not its bare box.
    const level = structuredClone(base.drawing);
    wire(level, 'horizontal').points = [{ x: 100, y: 224 }, { x: 400, y: 224 }];
    expect([painted(level, g.titleBox), painted(level, haloArea(g)!)]).toEqual([false, true]);
    const { candidate, work } = freeAlign(net, base);
    expect(work.variants).toBe(1);
    const d = candidate!.drawing, now = body(d, 'g');
    expect(wire(d, 'horizontal').points).toEqual([{ x: 100, y: 224 }, { x: 400, y: 224 }]);
    expect(now.titleBox.y).not.toBe(225.5);
    expect(painted(d, haloArea(now) ?? now.titleBox)).toBe(false);
    expect(evaluate(net, d).errors).toEqual([]);
  });

  it('refuses a title turn that tilts the level chords inside its frame (round 4)', () => {
    // The feed of Alpha levels at y 224 once the title of Group moves to its other ledge. The
    // turn carries the two peer chords inside the frame 458.2 px down, where their 1 px rise
    // rounds onto the diagonal tolerance: one diagonal before, two after.
    const cy = 255.4, dy = 256.4;
    const { net, base } = scene(`portograph: 3
groups: {g: {label: Group}}
nodes: {a: {}, b: {}, c: {group: g}, d: {group: g}, e: {group: g}, f: {group: g}, idle: {}}
links: [{id: main, from: a, to: b}, {id: peer, from: c, to: d}, {id: second, from: e, to: f}]
`, {
      canvas: { x: -40, y: 100, w: 1900, h: 800 },
      bodies: { a: [0, 300, 80, 48], b: [1740, 200, 80, 48], idle: [1740, 300, 80, 48], c: [188, cy - 16, 44, 32],
        d: [350, dy - 16, 44, 32], e: [490, cy - 16, 44, 32], f: [650, dy - 16, 44, 32], g: [155, 210, 600, 550] },
      ends: { main: [[80, 324, 'E'], [1740, 224, 'W']], peer: [[232, cy, 'E'], [350, dy, 'W']], second: [[534, cy, 'E'], [650, dy, 'W']] },
    });
    const turned = directLines.turnTitle(base.drawing, 'g')!;
    expect(turned.links.filter(diagonal).length).toBe(3);
    const { candidate, work } = freeAlign(net, base);
    expect(candidate).toBeUndefined();
    expect(work).toMatchObject({ tried: 2, variants: 1, accepted: 0, before: 1, after: 1, refused: { tilt: 1, gap: 1 } });
  });

  it('judges the title-turn variant by every guard, on the copy after the turn (round 4)', () => {
    // The halo sheet: the level feed newly meets the halo of g, and the variant turns the title.
    // Below it stand a wire with rounded turns, a captioned wire and a free wire. Each case
    // breaks one guard after the real turn; the plain copy and the other slide stay as they are.
    const { net, base } = scene(`portograph: 3
groups: {g: {label: Title}}
nodes: {a: {}, b: {}, c: {}, d: {}, e: {}, f: {}, h: {}, i: {}, k: {}, l: {}}
links:
  - {id: horizontal, from: a, to: b}
  - {id: vertical, from: c, to: d}
  - {id: around, from: e, to: f}
  - {id: captioned, from: h, to: i, label: Station}
  - {id: free, from: k, to: l}
`, {
      canvas: { x: -20, y: -28, w: 640, h: 720 },
      bodies: { a: [20, 100, 80, 48], b: [400, 200, 80, 48], c: [200, 10, 80, 48], d: [200, 320, 80, 48], g: [165, 92, 155, 158],
        e: [4, 441, 80, 48], f: [490, 441, 80, 48], h: [4, 541, 80, 48], i: [490, 541, 80, 48], k: [4, 621, 80, 48], l: [490, 621, 80, 48] },
      titles: { g: 225.5 },
      ends: { horizontal: [[100, 124, 'E'], [400, 224, 'W']], vertical: [[240, 58, 'S'], [240, 320, 'N']],
        around: [[84, 465, 'E'], [490, 465, 'W']], captioned: [[84, 565, 'E'], [490, 565, 'W']], free: [[84, 645, 'E'], [490, 645, 'W']] },
      routes: { around: [{ x: 84, y: 465 }, { x: 138, y: 465 }, { x: 138, y: 448 }, { x: 390, y: 448 }, { x: 390, y: 465 }, { x: 490, y: 465 }] },
      captions: { captioned: [190, 549] },
    });
    const real = directLines.turnTitle;
    const run = (change?: (t: Drawing, d: Drawing) => Drawing) => {
      const spy = vi.spyOn(directLines, 'turnTitle').mockImplementation((d, id) => {
        const t = real(d, id);
        return t && change ? change(structuredClone(t), d) : t;
      });
      const result = freeAlign(net, base);
      spy.mockRestore();
      return result;
    };
    const plain = run();
    expect(plain.work).toMatchObject({ tried: 2, variants: 1, accepted: 2, refused: {} });
    const points = (t: Drawing, id: string, p: Point[]) => { wire(t, id).points = p; return t; };
    const cases: [string, (t: Drawing, d: Drawing) => Drawing][] = [
      ['tilt', t => points(t, 'vertical', [{ x: 240, y: 58 }, { x: 242, y: 320 }])],
      ['fewer', t => points(t, 'horizontal', [{ x: 100, y: 224 }, { x: 400, y: 229 }])],
      ['canvas', t => { body(t, 'k').x -= 100; return t; }],
      ['frame', t => { Object.assign(body(t, 'g'), { x: 236, w: 84 }); return t; }],
      ['caption', t => { wire(t, 'captioned').labelBox = { ...wire(t, 'captioned').labelBox!, y: 640 }; return t; }],
      ['turns', t => points(t, 'around', [{ x: 84, y: 465 }, { x: 150, y: 465 }, { x: 150, y: 448 }, { x: 390, y: 448 }, { x: 390, y: 465 }, { x: 490, y: 465 }])],
      ['closeRun', t => points(t, 'free', [{ x: 150, y: 450 }, { x: 380, y: 450 }])],
      // The turn that does not move the title: the copy still meets it.
      ['text', (_t, d) => d],
    ];
    const seen = cases.map(([, change]) => run(change).work);
    expect(seen.map(w => [w.variants, w.accepted, w.refused])).toEqual(cases.map(([guard]) => [1, 1, { [guard]: 1 }]));
  });

  it('leaves the campus sheet as it was: its feed would meet a title that cannot turn clear', () => {
    const { recommended, work } = autoLayout(parse(readFileSync('goldens/real/avd-campus-fabric.yaml', 'utf8')));
    expect(work!.freeAlign!.refused.text).toBe(1);
    expect(recommended.revisions ?? []).not.toContain('free-align');
  });
});

describe('the search around the pass', () => {
  it('counts the aligned copy among the inputs of the last distinct set (FIX 8)', () => {
    const { result } = pitchBase();
    expect(result.recommended.revisions?.at(-1)).toBe('free-align');
    expect(result.work!.duplicates).toBe(1);
  });

  it('keeps the selection adjustment on a corpus sheet (FIX 4)', () => {
    const { recommended, alternatives } = autoLayout(parse(readFileSync('goldens/synthetic/a-fan-track-keeps-the-group-edge-margin.yaml', 'utf8')));
    expect(recommended.revisions?.at(-1)).toBe('free-align');
    const leader = alternatives[0]!;
    expect(recommended.selectionCost! - recommended.metrics.cost).toBeCloseTo(leader.selectionCost! - leader.metrics.cost, 12);
  });
});
