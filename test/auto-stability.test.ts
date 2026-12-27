import { describe, expect, it } from 'vitest';
import { assertPreviousGeometry, stabilityCost } from '../src/auto/stability.js';
import type { Body, Caption, Drawing, Face, Rect, Terminal, Wire } from '../src/auto/types.js';
import { autoLayout, parseTopology } from '../src/index.js';

function makeCaption(text: string): Caption {
  return { text, w: Math.max(20, text.length * 7 + 4), h: 14, font: 12, weight: 700, lineHeight: 14 };
}

function makeBody(
  id: string,
  kind: Body['kind'],
  rect: Rect,
  extra: Partial<Body> = {},
): Body {
  const title = extra.title ?? makeCaption(id);
  const titleBox = extra.titleBox ?? { x: rect.x + 4, y: rect.y + 4, w: title.w, h: title.h };
  return { id, kind, ...rect, title, titleBox, margin: extra.margin ?? 0, ...extra };
}

function makePin(
  id: string,
  owner: string,
  side: Face,
  cx: number,
  cy: number,
  extra: Partial<Terminal> = {},
): Terminal {
  const w = extra.w ?? 20;
  const h = extra.h ?? 14;
  return {
    id,
    owner,
    kind: extra.kind ?? 'named',
    active: extra.active ?? true,
    side,
    x: cx - w / 2,
    y: cy - h / 2,
    w,
    h,
    ...extra,
  };
}

function makeWire(id: string, from: Terminal, to: Terminal, extra: Partial<Wire> = {}): Wire {
  return {
    id,
    from: from.id,
    to: to.id,
    primary: extra.primary ?? false,
    points: extra.points ?? [
      { x: from.x + from.w / 2, y: from.y + from.h / 2 },
      { x: to.x + to.w / 2, y: to.y + to.h / 2 },
    ],
    ...extra,
  };
}

function makeDrawing(items: Body[], pins: Terminal[] = [], links: Wire[] = []): Drawing {
  return {
    canvas: { x: 0, y: 0, w: 2000, h: 2000 },
    items,
    pins,
    links,
  };
}

function transformDrawing(drawing: Drawing, scale: number, dx: number, dy: number): Drawing {
  const trRect = (r: Rect): Rect => ({
    x: r.x * scale + dx,
    y: r.y * scale + dy,
    w: r.w * scale,
    h: r.h * scale,
  });
  return {
    ...drawing,
    canvas: trRect(drawing.canvas),
    titleBox: drawing.titleBox ? trRect(drawing.titleBox) : undefined,
    items: drawing.items.map(item => ({ ...item, ...trRect(item), titleBox: trRect(item.titleBox) })),
    pins: drawing.pins.map(pin => ({ ...pin, ...trRect(pin) })),
    links: drawing.links.map(link => ({
      ...link,
      points: link.points.map(p => ({ x: p.x * scale + dx, y: p.y * scale + dy })),
      labelBox: link.labelBox ? trRect(link.labelBox) : undefined,
    })),
  };
}

describe('assertPreviousGeometry', () => {
  it('accepts real autoLayout drawings and valid synthetic drawings', () => {
    const doc = parseTopology(`title: Demo
groups:
  west: {}
  inner: { parent: west }
nodes:
  a: { group: inner, ports: [p1, p2] }
  b: { ports: [q1] }
links:
  - [a.p1, b.q1]
  - [west, b]
`);
    const drawing = autoLayout(doc).recommended.drawing;
    expect(() => assertPreviousGeometry(drawing)).not.toThrow();

    const minimal = makeDrawing([makeBody('n1', 'node', { x: 10, y: 10, w: 60, h: 40 })]);
    expect(() => assertPreviousGeometry(minimal)).not.toThrow();
  });

  it('rejects non-objects, non-finite dimensions, overflow, and malformed collections', () => {
    for (const bad of [null, undefined, 42, 'drawing', [], {}]) {
      expect(() => assertPreviousGeometry(bad)).toThrow(/Invalid previous geometry/);
    }
    const base = makeDrawing([makeBody('n1', 'node', { x: 10, y: 10, w: 60, h: 40 })]);
    expect(() => assertPreviousGeometry({ ...base, canvas: { x: 0, y: 0, w: 0, h: 100 } })).toThrow(/canvas/);
    expect(() => assertPreviousGeometry({ ...base, canvas: { x: 0, y: 0, w: Number.NaN, h: 100 } })).toThrow(/canvas/);
    expect(() => assertPreviousGeometry({ ...base, canvas: { x: 1e308, y: 0, w: 1e308, h: 100 } })).toThrow(/canvas/);
    expect(() => assertPreviousGeometry({ ...base, items: 'nope' })).toThrow(/items/);
    expect(() => assertPreviousGeometry({ ...base, pins: null })).toThrow(/pins/);
    expect(() => assertPreviousGeometry({ ...base, links: {} })).toThrow(/links/);
    expect(() => assertPreviousGeometry(makeDrawing([
      makeBody('n1', 'node', { x: 10, y: 10, w: -5, h: 40 }),
    ]))).toThrow(/node n1 must have finite coordinates/);
    expect(() => assertPreviousGeometry(makeDrawing([
      makeBody('n1', 'node', { x: 10, y: 10, w: 60, h: 40 }, { margin: -1 }),
    ]))).toThrow(/margin/);
  });

  it('rejects broken references, duplicate ids, cycles, and malformed pins or links', () => {
    const n1 = makeBody('n1', 'node', { x: 10, y: 10, w: 60, h: 40 });
    const g1 = makeBody('g1', 'group', { x: 0, y: 0, w: 200, h: 200 });
    const g2 = makeBody('g2', 'group', { x: 10, y: 10, w: 100, h: 100 });

    // Duplicate item id
    expect(() => assertPreviousGeometry(makeDrawing([n1, { ...n1 }]))).toThrow(/duplicate item id/);
    // Unknown parent
    expect(() => assertPreviousGeometry(makeDrawing([{ ...n1, parent: 'missing' }]))).toThrow(/unknown parent/);
    // Parent is a node, not a group
    expect(() => assertPreviousGeometry(makeDrawing([n1, makeBody('n2', 'node', { x: 80, y: 10, w: 60, h: 40 }, { parent: 'n1' })]))).toThrow(/must be a group/);
    // Cyclic group nesting
    expect(() => assertPreviousGeometry(makeDrawing([
      { ...g1, parent: 'g2' },
      { ...g2, parent: 'g1' },
    ]))).toThrow(/cyclic group nesting/);

    // Pin errors
    const badOwnerPin = makePin('n1.p1', 'missing', 'N', 30, 10);
    expect(() => assertPreviousGeometry(makeDrawing([n1], [badOwnerPin]))).toThrow(/unknown owner/);
    const frameOnNode = makePin('n1:0:from', 'n1', 'N', 30, 10, { kind: 'frame' });
    expect(() => assertPreviousGeometry(makeDrawing([n1], [frameOnNode]))).toThrow(/frame pin/);
    const p1 = makePin('n1.p1', 'n1', 'N', 30, 10);
    expect(() => assertPreviousGeometry(makeDrawing([n1], [p1, { ...p1 }]))).toThrow(/duplicate pin id/);
    expect(() => assertPreviousGeometry(makeDrawing([n1], [{ ...p1, side: 'UP' as Face }]))).toThrow(/side/);

    // Link errors
    const p2 = makePin('n1.p2', 'n1', 'S', 30, 50);
    expect(() => assertPreviousGeometry(makeDrawing([n1], [p1], [
      { id: 'l1', from: 'n1.p1', to: 'missing', primary: false, points: [{ x: 0, y: 0 }, { x: 10, y: 10 }] },
    ]))).toThrow(/unknown to pin/);
    expect(() => assertPreviousGeometry(makeDrawing([n1], [p1, p2], [
      makeWire('l1', p1, p2, { points: [{ x: 30, y: 10 }] }),
    ]))).toThrow(/at least 2 finite points/);
    expect(() => assertPreviousGeometry(makeDrawing([n1], [p1, p2], [
      makeWire('l1', p1, p2, { points: [{ x: 30, y: 10 }, { x: Number.POSITIVE_INFINITY, y: 50 }] }),
    ]))).toThrow(/at least 2 finite points/);
    expect(() => assertPreviousGeometry(makeDrawing([n1], [p1, p2], [
      makeWire('l1', p1, p2),
      makeWire('l1', p1, p2),
    ]))).toThrow(/duplicate link id/);
  });
});

describe('stabilityCost', () => {
  it('returns undefined when there are no comparable objects', () => {
    const a = makeDrawing([makeBody('a', 'node', { x: 10, y: 10, w: 60, h: 40 })]);
    const b = makeDrawing([makeBody('b', 'node', { x: 10, y: 10, w: 60, h: 40 })]);
    expect(stabilityCost(a, b)).toBeUndefined();

    // Only one surviving node with anonymous/frame pins -> nothing unambiguously comparable
    const g = makeBody('g', 'group', { x: 0, y: 0, w: 120, h: 120 });
    const single = makeDrawing(
      [g, makeBody('a', 'node', { x: 20, y: 20, w: 60, h: 40 }, { parent: 'g' })],
      [
        makePin('a:0:from', 'a', 'E', 80, 40, { kind: 'anonymous' }),
        makePin('g:0:to', 'g', 'W', 0, 60, { kind: 'frame' }),
      ],
    );
    expect(stabilityCost(single, single)).toBeUndefined();
  });

  it('is 0 for identical, translated, uniformly scaled, and array-reordered drawings', () => {
    const items = [
      makeBody('g1', 'group', { x: 0, y: 0, w: 180, h: 120 }),
      makeBody('a1', 'node', { x: 20, y: 40, w: 50, h: 30 }, { parent: 'g1' }),
      makeBody('a2', 'node', { x: 100, y: 40, w: 50, h: 30 }, { parent: 'g1' }),
      makeBody('g2', 'group', { x: 260, y: 0, w: 180, h: 120 }),
      makeBody('b1', 'node', { x: 280, y: 40, w: 50, h: 30 }, { parent: 'g2' }),
      makeBody('b2', 'node', { x: 360, y: 40, w: 50, h: 30 }, { parent: 'g2' }),
    ];
    const pins = [
      makePin('a1.p1', 'a1', 'N', 32, 40),
      makePin('a1.p2', 'a1', 'N', 58, 40),
      makePin('b1.q1', 'b1', 'S', 292, 70),
      makePin('b1.q2', 'b1', 'S', 318, 70),
    ];
    const links = [makeWire('l1', pins[0]!, pins[2]!)];
    const prev = makeDrawing(items, pins, links);

    expect(stabilityCost(prev, prev)).toBe(0);
    expect(stabilityCost(prev, transformDrawing(prev, 1, 450, -320))).toBe(0);
    expect(stabilityCost(prev, transformDrawing(prev, 2.75, -100, 800))).toBe(0);
    expect(stabilityCost(prev, transformDrawing(prev, 0.25, 15, 25))).toBe(0);

    const reordered: Drawing = {
      ...prev,
      items: [...prev.items].reverse(),
      pins: [...prev.pins].reverse(),
      links: [...prev.links].reverse(),
    };
    expect(stabilityCost(prev, reordered)).toBe(0);
  });

  it('measures flat topologies monotonically from small shift to rotation to reversal', () => {
    const flat = (coords: [string, number, number][]) =>
      makeDrawing(coords.map(([id, x, y]) => makeBody(id, 'node', { x, y, w: 50, h: 30 })));

    const prev = flat([['a', 0, 0], ['b', 100, 0], ['c', 200, 0], ['d', 300, 0]]);
    const same = flat([['a', 40, 20], ['b', 240, 20], ['c', 440, 20], ['d', 640, 20]]);
    const nudged = flat([['a', 0, 0], ['b', 110, 8], ['c', 195, -5], ['d', 300, 0]]);
    const swappedMid = flat([['a', 0, 0], ['c', 100, 0], ['b', 200, 0], ['d', 300, 0]]);
    const rotated90 = flat([['a', 0, 0], ['b', 0, 100], ['c', 0, 200], ['d', 0, 300]]);
    const reversed = flat([['d', 0, 0], ['c', 100, 0], ['b', 200, 0], ['a', 300, 0]]);

    const cSame = stabilityCost(prev, same)!;
    const cNudged = stabilityCost(prev, nudged)!;
    const cSwapped = stabilityCost(prev, swappedMid)!;
    const cRotated = stabilityCost(prev, rotated90)!;
    const cReversed = stabilityCost(prev, reversed)!;

    expect(cSame).toBe(0);
    expect(cNudged).toBeGreaterThan(0);
    expect(cNudged).toBeLessThan(cSwapped);
    expect(cSwapped).toBeLessThan(cRotated);
    expect(cRotated).toBeLessThan(cReversed);
    expect(cReversed).toBeCloseTo(1, 6);
  });

  it('ignores directly affected groups and changed membership while scoring unaffected groups', () => {
    const build = (opts: {
      moveEditedGroup?: boolean;
      addNodeInG1?: boolean;
      scrambleG3?: boolean;
      swapG2G3?: boolean;
    } = {}) => {
      const g1x = opts.moveEditedGroup ? 900 : 0;
      const g1y = opts.moveEditedGroup ? 700 : 0;
      const g2x = opts.swapG2G3 ? 600 : 300;
      const g3x = opts.swapG2G3 ? 300 : 600;
      const items: Body[] = [
        makeBody('g1', 'group', { x: g1x, y: g1y, w: 200, h: 140 }),
        makeBody('a1', 'node', { x: g1x + 20, y: g1y + 40, w: 50, h: 30 }, { parent: 'g1' }),
        makeBody('a2', 'node', { x: g1x + 120, y: g1y + 40, w: 50, h: 30 }, { parent: 'g1' }),
        ...(opts.addNodeInG1
          ? [makeBody('a3', 'node', { x: g1x + 70, y: g1y + 90, w: 50, h: 30 }, { parent: 'g1' })]
          : []),
        makeBody('g2', 'group', { x: g2x, y: 0, w: 200, h: 140 }),
        makeBody('b1', 'node', { x: g2x + 20, y: 40, w: 50, h: 30 }, { parent: 'g2' }),
        makeBody('b2', 'node', { x: g2x + 120, y: 40, w: 50, h: 30 }, { parent: 'g2' }),
        makeBody('g3', 'group', { x: g3x, y: 0, w: 200, h: 140 }),
        makeBody('c1', 'node', { x: g3x + (opts.scrambleG3 ? 120 : 20), y: 40, w: 50, h: 30 }, { parent: 'g3' }),
        makeBody('c2', 'node', { x: g3x + (opts.scrambleG3 ? 20 : 120), y: 40, w: 50, h: 30 }, { parent: 'g3' }),
      ];
      return makeDrawing(items);
    };

    const prev = build();
    // g1 has changed membership AND moved wildly, while g2 and g3 stayed put -> cost 0!
    const movedEditedOnly = build({ addNodeInG1: true, moveEditedGroup: true });
    expect(stabilityCost(prev, movedEditedOnly)).toBe(0);

    // Scrambling unaffected g3 internally incurs penalty
    const scrambledG3 = build({ addNodeInG1: true, moveEditedGroup: true, scrambleG3: true });
    expect(stabilityCost(prev, scrambledG3)!).toBeGreaterThan(0.1);

    // Swapping unaffected groups g2 and g3 incurs even larger penalty
    const swappedG2G3 = build({ addNodeInG1: true, moveEditedGroup: true, swapG2G3: true });
    expect(stabilityCost(prev, swappedG2G3)!).toBeGreaterThan(0.3);
  });

  it('ignores edited links on affected groups and preserves nested unaffected subgroups', () => {
    const build = (extraLinkInSubA: boolean, flipSubB: boolean) => {
      const items = [
        makeBody('outer', 'group', { x: 0, y: 0, w: 500, h: 260 }),
        makeBody('subA', 'group', { x: 20, y: 40, w: 200, h: 180 }, { parent: 'outer' }),
        makeBody('a1', 'node', { x: 40, y: 80, w: 50, h: 30 }, { parent: 'subA' }),
        makeBody('a2', 'node', { x: 140, y: 80, w: 50, h: 30 }, { parent: 'subA' }),
        makeBody('subB', 'group', { x: 260, y: 40, w: 200, h: 180 }, { parent: 'outer' }),
        makeBody('b1', 'node', { x: flipSubB ? 380 : 280, y: 80, w: 50, h: 30 }, { parent: 'subB' }),
        makeBody('b2', 'node', { x: flipSubB ? 280 : 380, y: 80, w: 50, h: 30 }, { parent: 'subB' }),
      ];
      const pins: Terminal[] = [
        makePin('b1:0:from', 'b1', 'E', 330, 95, { kind: 'anonymous' }),
        makePin('b2:0:to', 'b2', 'W', 380, 95, { kind: 'anonymous' }),
      ];
      const links: Wire[] = [];
      if (extraLinkInSubA) {
        const pa = makePin('a1:0:from', 'a1', 'E', 90, 95, { kind: 'anonymous' });
        const pb = makePin('a2:0:to', 'a2', 'W', 140, 95, { kind: 'anonymous' });
        // Note: shifting subB's anonymous pin indices from 0 to 1 must NOT falsely affect subB!
        const b1p = makePin('b1:1:from', 'b1', 'E', 330, 95, { kind: 'anonymous' });
        const b2p = makePin('b2:1:to', 'b2', 'W', 380, 95, { kind: 'anonymous' });
        return makeDrawing(items, [pa, pb, b1p, b2p], [
          makeWire('l_new', pa, pb),
          makeWire('l_b', b1p, b2p),
        ]);
      }
      links.push(makeWire('l_b', pins[0]!, pins[1]!));
      return makeDrawing(items, pins, links);
    };

    const prev = build(false, false);
    // subA got a new link and subB's anonymous pin indices shifted, but subB stayed intact
    expect(stabilityCost(prev, build(true, false))).toBe(0);
    // Flipping subB internally is still detected even though outer/subA were affected
    expect(stabilityCost(prev, build(true, true))!).toBeCloseTo(1, 6);
  });

  it('compares surviving sibling groups after adding a third group inside the same parent', () => {
    const root = makeBody('root','group',{x:0,y:0,w:600,h:250});
    const group = (id:string,x:number) => makeBody(id,'group',{x,y:45,w:120,h:150},{parent:'root'});
    const old = makeDrawing([root,group('a',30),group('b',200)]);
    const next = makeDrawing([root,group('b',30),group('a',200),group('c',370)]);
    expect(stabilityCost(old,next)).toBeCloseTo(1);
  });

  it('scores surviving port side changes and relative order monotonically', () => {
    const sw = makeBody('sw', 'node', { x: 100, y: 100, w: 120, h: 60 });
    const build = (side: Face, order: string[]) => {
      const pins = order.map((name, i) => {
        const offset = 20 + i * 25;
        if (side === 'N') return makePin(`sw.${name}`, 'sw', 'N', sw.x + offset, sw.y);
        if (side === 'S') return makePin(`sw.${name}`, 'sw', 'S', sw.x + offset, sw.y + sw.h);
        if (side === 'E') return makePin(`sw.${name}`, 'sw', 'E', sw.x + sw.w, sw.y + 10 + i * 12);
        return makePin(`sw.${name}`, 'sw', 'W', sw.x, sw.y + 10 + i * 12);
      });
      return makeDrawing([sw], pins);
    };

    const prev = build('N', ['p1', 'p2', 'p3', 'p4']);
    const sameOrdered = stabilityCost(prev, build('N', ['p1', 'p2', 'p3', 'p4']))!;
    const adjOrdered = stabilityCost(prev, build('E', ['p1', 'p2', 'p3', 'p4']))!;
    const sameReversed = stabilityCost(prev, build('N', ['p4', 'p3', 'p2', 'p1']))!;
    const oppOrdered = stabilityCost(prev, build('S', ['p1', 'p2', 'p3', 'p4']))!;
    const adjReversed = stabilityCost(prev, build('E', ['p4', 'p3', 'p2', 'p1']))!;
    const oppReversed = stabilityCost(prev, build('S', ['p4', 'p3', 'p2', 'p1']))!;

    expect(sameOrdered).toBe(0);
    expect(sameOrdered).toBeLessThan(adjOrdered);
    expect(adjOrdered).toBeLessThan(sameReversed);
    expect(sameReversed).toBeLessThan(oppOrdered);
    expect(oppOrdered).toBeLessThan(adjReversed);
    expect(adjReversed).toBeLessThan(oppReversed);
    expect(oppReversed).toBeCloseTo(1, 6);
  });

  it('skips anonymous, frame, repeated port names (#2), reparented owners, and duplicate ids', () => {
    const sw = makeBody('sw', 'node', { x: 100, y: 100, w: 120, h: 60 });
    const prev = makeDrawing([sw], [
      makePin('sw.p1', 'sw', 'N', 120, 100),
      makePin('sw.p2', 'sw', 'N', 150, 100),
      makePin('sw.nic', 'sw', 'N', 180, 100),
      makePin('sw.nic#2', 'sw', 'N', 200, 100),
      makePin('sw:0:from', 'sw', 'S', 140, 160, { kind: 'anonymous' }),
    ]);

    // Flipping repeated `nic`/`nic#2` and anonymous pin to opposite sides must NOT affect cost
    // because unambiguous `p1` and `p2` stayed on N in order.
    const currSameUnambiguous = makeDrawing([sw], [
      makePin('sw.p1', 'sw', 'N', 120, 100),
      makePin('sw.p2', 'sw', 'N', 150, 100),
      makePin('sw.nic', 'sw', 'S', 200, 160),
      makePin('sw.nic#2', 'sw', 'S', 180, 160),
      makePin('sw:0:from', 'sw', 'N', 140, 100, { kind: 'anonymous' }),
    ]);
    expect(stabilityCost(prev, currSameUnambiguous)).toBe(0);

    // If ONLY repeated ports exist, stabilityCost returns undefined
    const onlyRepeatedPrev = makeDrawing([sw], [
      makePin('sw.nic', 'sw', 'N', 120, 100),
      makePin('sw.nic#2', 'sw', 'N', 150, 100),
    ]);
    const onlyRepeatedCurr = makeDrawing([sw], [
      makePin('sw.nic', 'sw', 'S', 150, 160),
    ]);
    expect(stabilityCost(onlyRepeatedPrev, onlyRepeatedCurr)).toBeUndefined();

    // Node changing group membership (reparented) is skipped for ports too
    const g1 = makeBody('g1', 'group', { x: 0, y: 0, w: 300, h: 300 });
    const g2 = makeBody('g2', 'group', { x: 400, y: 0, w: 300, h: 300 });
    const reparentPrev = makeDrawing(
      [g1, g2, { ...sw, parent: 'g1' }],
      [makePin('sw.p1', 'sw', 'N', 120, 100)],
    );
    const reparentCurr = makeDrawing(
      [g1, g2, { ...sw, x: 450, parent: 'g2' }],
      [makePin('sw.p1', 'sw', 'S', 470, 160)],
    );
    expect(stabilityCost(reparentPrev, reparentCurr)).toBeUndefined();

    // Duplicate item IDs passed directly to stabilityCost are safely skipped
    const dupPrev = makeDrawing([
      makeBody('dup', 'node', { x: 0, y: 0, w: 50, h: 30 }),
      makeBody('dup', 'node', { x: 100, y: 0, w: 50, h: 30 }),
    ]);
    expect(stabilityCost(dupPrev, dupPrev)).toBeUndefined();
  });

  it('ignores directly affected nodes in a flat topology with edited links and added/deleted nodes', () => {
    const build = (opts: { editLink?: boolean; swapUnaffected?: boolean; moveAffected?: boolean } = {}) => {
      const aX = opts.moveAffected ? 800 : 0;
      const bX = opts.moveAffected ? 900 : 100;
      const items: Body[] = [
        makeBody('a', 'node', { x: aX, y: 0, w: 50, h: 30 }),
        makeBody('b', 'node', { x: bX, y: 0, w: 50, h: 30 }),
        makeBody('c', 'node', { x: opts.swapUnaffected ? 300 : 200, y: 0, w: 50, h: 30 }),
        makeBody('d', 'node', { x: opts.swapUnaffected ? 200 : 300, y: 0, w: 50, h: 30 }),
        ...(opts.editLink
          ? [makeBody('added', 'node', { x: 400, y: 120, w: 50, h: 30 })]
          : [makeBody('deleted', 'node', { x: 400, y: 120, w: 50, h: 30 })]),
      ];
      const pa = makePin('a:0:from', 'a', 'E', aX + 50, 15, { kind: 'anonymous' });
      const pb = makePin('b:0:to', 'b', 'W', bX, 15, { kind: 'anonymous' });
      const links = opts.editLink ? [makeWire('l_ab', pa, pb)] : [];
      return makeDrawing(items, opts.editLink ? [pa, pb] : [], links);
    };

    const prev = build();
    // Moving directly affected nodes (a, b) and adding/deleting unknown nodes leaves unaffected (c, d) at cost 0
    expect(stabilityCost(prev, build({ editLink: true, moveAffected: true }))).toBe(0);
    // Swapping unaffected nodes (c, d) is detected with maximal cost 1
    expect(stabilityCost(prev, build({ editLink: true, moveAffected: true, swapUnaffected: true }))).toBeCloseTo(1, 6);
  });

  it('detects local scrambling even in the presence of a distant outlier', () => {
    const flat = (xs: number[]) =>
      makeDrawing(xs.map((x, i) => makeBody(`n${i}`, 'node', { x, y: 0, w: 20, h: 20 })));
    const prev = flat([0, 20, 40, 60, 80, 10000]);
    const reversedCluster = flat([80, 60, 40, 20, 0, 10000]);
    expect(stabilityCost(prev, reversedCluster)!).toBeGreaterThan(0.2);
  });

  it('does not falsely mark unaffected groups when mesh link indices shift', () => {
    const build = (meshIndex: number, flipG1: boolean, flipG2: boolean) => {
      const meshId = `:mesh:${meshIndex}`;
      const items: Body[] = [
        makeBody('g1', 'group', { x: 0, y: 0, w: 260, h: 180 }),
        makeBody('m1', 'node', { x: flipG1 ? 180 : 20, y: 40, w: 40, h: 30 }, { parent: 'g1' }),
        makeBody('m2', 'node', { x: 100, y: 40, w: 40, h: 30 }, { parent: 'g1' }),
        makeBody('m3', 'node', { x: flipG1 ? 20 : 180, y: 40, w: 40, h: 30 }, { parent: 'g1' }),
        makeBody(meshId, 'mesh', { x: 40, y: 120, w: 160, h: 24 }, {
          parent: 'g1',
          class: 'sync',
          mesh: [
            ['l1', 'm1', 'm2'],
            ['l2', 'm2', 'm3'],
            ['l3', 'm1', 'm3'],
          ],
        }),
        makeBody('g2', 'group', { x: 320, y: 0, w: 200, h: 180 }),
        makeBody('u1', 'node', { x: flipG2 ? 440 : 340, y: 60, w: 40, h: 30 }, { parent: 'g2' }),
        makeBody('u2', 'node', { x: flipG2 ? 340 : 440, y: 60, w: 40, h: 30 }, { parent: 'g2' }),
      ];
      const pins: Terminal[] = [
        makePin(`${meshId}:0:source`, 'm1', 'S', flipG1 ? 200 : 40, 70, { kind: 'anonymous' }),
        makePin(`${meshId}:0:joint`, meshId, 'N', 60, 120, { kind: 'anonymous' }),
      ];
      const links: Wire[] = [makeWire(`${meshId}:0`, pins[0]!, pins[1]!)];
      return makeDrawing(items, pins, links);
    };

    const prev = build(0, false, false);
    expect(stabilityCost(prev, build(5, false, false))).toBe(0);
    // Flipping g1's internal order is still detected, proving g1 remained unaffected despite mesh index shift
    expect(stabilityCost(prev, build(5, true, false))!).toBeGreaterThan(0.25);
    expect(stabilityCost(prev, build(5, false, true))!).toBeCloseTo(0.2, 6);
  });

  it('works end-to-end on real autoLayout drawings across a small topology edit', () => {
    const baseYaml = `groups:
  west: {}
  east: {}
  south: {}
nodes:
  w1: { group: west, ports: [p1, p2] }
  w2: { group: west, ports: [p1] }
  e1: { group: east, ports: [p1, p2] }
  e2: { group: east, ports: [p1] }
  s1: { group: south, ports: [p1] }
  s2: { group: south, ports: [p1] }
links:
  - [w1.p1, w2.p1]
  - [e1.p1, e2.p1]
  - [s1.p1, s2.p1]
  - [w1.p2, e1.p2]
`;
    const editedYaml = baseYaml
      .replace('  w2: { group: west, ports: [p1] }\n', '  w2: { group: west, ports: [p1] }\n  w3: { group: west, ports: [p1] }\n')
      .replace('links:\n', 'links:\n  - [w2.p1, w3.p1]\n');
    const prev = autoLayout(parseTopology(baseYaml)).recommended.drawing;
    const next = autoLayout(parseTopology(editedYaml)).recommended.drawing;
    expect(() => assertPreviousGeometry(prev)).not.toThrow();
    const cost = stabilityCost(prev, next);
    expect(cost).toBeDefined();
    expect(cost!).toBeGreaterThanOrEqual(0);
    expect(cost!).toBeLessThanOrEqual(1);
  });

  it('scales cleanly to large drawings without quadratic blowup', () => {
    const n = 1500;
    const items: Body[] = [];
    const pins: Terminal[] = [];
    const links: Wire[] = [];
    for (let i = 0; i < n; i++) {
      const col = i % 50;
      const row = Math.floor(i / 50);
      const id = `n${i}`;
      items.push(makeBody(id, 'node', { x: col * 80, y: row * 60, w: 50, h: 30 }));
      pins.push(makePin(`${id}.p1`, id, 'N', col * 80 + 15, row * 60));
      pins.push(makePin(`${id}.p2`, id, 'N', col * 80 + 35, row * 60));
      if (i > 0) {
        links.push(makeWire(`e${i}`, pins[(i - 1) * 2]!, pins[i * 2 + 1]!));
      }
    }
    const prev = makeDrawing(items, pins, links);
    const shifted = transformDrawing(prev, 1.5, 250, -100);
    const reversedItems = items.map((item, i) => {
      const mirror = items[n - 1 - i]!;
      return { ...item, x: mirror.x, y: mirror.y, titleBox: mirror.titleBox };
    });
    const scrambled = makeDrawing(reversedItems, pins, links);

    const t0 = performance.now();
    assertPreviousGeometry(prev);
    const sameCost = stabilityCost(prev, shifted);
    const scrambledCost = stabilityCost(prev, scrambled);
    const elapsedMs = performance.now() - t0;

    expect(sameCost).toBe(0);
    expect(scrambledCost).toBeGreaterThan(0.5);
    expect(scrambledCost).toBeLessThanOrEqual(1);
    expect(elapsedMs).toBeLessThan(1500);
  });
});
