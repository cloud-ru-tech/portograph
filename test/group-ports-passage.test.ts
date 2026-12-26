import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, it, vi } from 'vitest';
import * as pg from '../src/index.js';
import { straightenPassages } from '../src/auto/passage-align.js';
import { rankedTerms } from '../src/auto/evaluate.js';
import { correctEndExits } from '../src/auto/end-exit.js';
import { frameEnds } from '../src/attachment.js';
import { alignmentRound, checkPassage } from '../src/auto/free-align.js';
import { followingChord } from '../src/auto/port-lines.js';
import { heldPlaces } from '../src/auto/stability.js';
import { center, seatedName } from '../src/auto/place.js';
import { visiblePath, visibleTerminal } from '../src/auto/terminal.js';

// The tests of this file read the passage pass on the drawings of the search without the neighbours through a port
// (`pull.ts`). With them a start with the pull often has the straight passage already, and the pass has nothing to do:
// `group-ports-pull.test.ts` holds the two together. Only the built library below searches with the neighbours.
vi.mock('../src/auto/pull.js', () => ({ pullPairs: () => [] }));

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
  // The built library has the starts with the pull, so its two searches are compared with each other.
  expect(JSON.stringify(await built.autoLayoutParallel(doc, { fast }))).toEqual(JSON.stringify(built.autoLayout(doc, { fast })));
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
  const previous = pg.saveAutoLayout(doc, drawing);
  expect(pg.saveAutoLayout(doc, pg.autoLayout(doc, { previous }).recommended.drawing) === previous).toBe(true);
});

// A single outward link. An idle port blocks the level of the lamp. The lamp has
// another wire, so only a slide of its whole frame can reach the open seat.
function oneSide(strength?: 'required' | 'preferred') {
  const doc = pg.parse(`portograph: 3
groups: {hall: {titleSide: bottom}, yard: {ports: [idle, gate]}}
nodes: {lamp: {group: hall, ports: [a, b]}, bulb: {group: hall, ports: [b]}, mark: {}}
links: [[bulb.b, lamp.b], [lamp.a, yard.gate]]
${strength ? 'placement: [{sameRow: [lamp, mark], strength: ' + strength + '}]' : ''}`);
  return placed(doc, {
    hall: [40, 50, 300, 160], bulb: [65, 100, 90, 40], lamp: [210, 100, 90, 40],
    yard: [420, 50, 160, 160], mark: [660, 100, 90, 40],
  }, {
    'lamp.a': [300, 120, 'E'], 'lamp.b': [210, 120, 'W'], 'bulb.b': [155, 120, 'E'],
    'yard.idle': [420, 120, 'W'], 'yard.gate': [420, 145, 'W'],
  }, { 'yard.gate': [{ x: 360, y: 120 }, { x: 360, y: 145 }] });
}

function placed(doc: ReturnType<typeof pg.parse>, boxes: Record<string, [number, number, number, number]>,
  ends: Record<string, [number, number, 'E' | 'W']>, turns: Record<string, { x: number; y: number }[]> = {}) {
  const net = pg.makeNetwork(doc);
  const items = net.items.map(b => {
    const [x, y, w, h] = boxes[b.id]!;
    const titleBox = { x: x + (w - b.title.w) / 2, y: b.titleSide === 'bottom' ? y + h - b.title.h - 6 :
      b.kind === 'group' ? y + 6 : y + (h - b.title.h) / 2, w: b.title.w, h: b.title.h };
    return { ...b, x, y, w, h, titleBox };
  });
  const pins = net.pins.map(p => {
    const [x, y, side] = ends[p.id]!;
    return { ...p, x: x - p.w / 2, y: y - p.h / 2, side };
  });
  const point = (id: string) => center(pins.find(p => p.id === id)!);
  const links = net.links.map(w => ({ ...w, points: [point(w.from), ...(turns[w.to] ?? []), point(w.to)] }));
  const drawing = { items, pins, links, canvas: { x: 0, y: 0, w: 800, h: 350 } };
  const { errors, metrics } = pg.evaluate(net, drawing);
  expect(errors).toEqual([]);
  const base: pg.Candidate = { drawing, metrics, engine: 'grid', variant: 0 };
  return { doc, net, base };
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

it('does not slide a level visible run to remove a turn hidden in the name box', () => {
  const { net, base } = oneSide();
  const gate = base.drawing.pins.find(p => p.id === 'yard.gate')!;
  const lamp = base.drawing.pins.find(p => p.id === 'lamp.a')!;
  base.drawing.pins.find(p => p.id === 'yard.idle')!.y -= 30;
  gate.y -= 22;
  const wire = base.drawing.links.find(w => w.to === gate.id)!;
  wire.points = [center(lamp), { x: visibleTerminal(gate).x, y: center(lamp).y }, center(gate)];
  const { errors, metrics } = pg.evaluate(net, base.drawing);
  expect(errors).toEqual([]);
  expect(visiblePath(wire.points, visibleTerminal(lamp), visibleTerminal(gate)).map(p => p.y)).toEqual([120, 120]);
  expect(straightenPassages(net, { ...base, metrics })).toBeUndefined();
});

it('carries the caption when a straight part of the passage travels with both ends', () => {
  const doc = pg.parse(readFileSync('goldens/synthetic/a-carried-passage-keeps-its-caption.yaml', 'utf8'));
  const r = pg.autoLayout(doc, { fast: true });
  expect(r.work?.passageAlign?.straightened).toBe(1);
  const caption = (d: pg.Drawing) => d.links.find(w => w.labelBox)!;
  const old = caption(r.alternatives[0]!.drawing), now = caption(r.recommended.drawing);
  const dy = now.points[0]!.y - old.points[0]!.y;
  expect(dy).not.toBe(0);
  expect(now.labelBox).toEqual({ ...old.labelBox, y: old.labelBox!.y + dy });
});

it.each([['zed', 'LR'], ['ant', 'LR'], ['zed', 'RL']])('holds the members with outside node %s and flow %s', (outside, flow) => {
  const member = outside === 'zed' ? 'ant' : 'zed';
  const doc = pg.parse(`portograph: 3
sheet: {flow: ${flow}}
groups: {hall: {label: Hall, ports: [gate]}}
nodes: {${outside}: {ports: [a]}, ${member}: {group: hall, ports: [a]}, rock: {group: hall}}
links: [[${outside}.a, hall.gate], [hall.gate, ${member}.a]]`);
  const result = pg.autoLayout(doc, flow === 'RL' ? { engine: 'general' } : {});
  expect(result.work?.passageAlign?.straightened).toBe(1);
  const members = (d: pg.Drawing) => d.items.filter(b => b.parent === 'hall');
  expect(members(result.recommended.drawing)).toEqual(members(result.alternatives[0]!.drawing));
});

it('refuses a facing seat that cannot clear the node name inside the corner insets', () => {
  const doc = pg.parse(`portograph: 3
title: Sheet 4
groups: {hall: {label: A, ports: [gate]}}
nodes: {h0: {group: hall, ports: [a, b]}, h1: {group: hall, ports: [a, b]}, o0: {ports: [a, b]}}
links: [[hall.gate, h0.a], [o0.a, hall.gate, {label: trunk to the yard}]]`);
  const r = pg.autoLayout(doc, { fast: true });
  expect(r.work?.passageAlign?.refused).toMatchObject({ seat: 1 });
  expect(r.recommended.drawing.pins.find(p => p.id === 'h0.a')!.side).toBe('E');
});

it('keeps a previous drawing with a nested passage fixed', () => {
  const doc = pg.parse(`portograph: 3
title: Sheet 190
groups:
  hall: {label: A, titleSide: bottom, ports: [north-road]}
  yard: {label: Shed, parent: hall, ports: [uplink]}
nodes:
  h0: {group: hall, ports: [a, b]}
  h1: {group: hall, ports: [a, b]}
  h2: {group: hall, ports: [a, b]}
  y0: {group: yard, ports: [a, b]}
  y1: {group: yard, ports: [a, b]}
  o0: {ports: [a, b]}
links: [[hall.north-road, h2], [o0.b, hall.north-road], [yard.uplink, y0.a], [yard.uplink, h2.b], [h2, h1]]
sheet: {flow: RL}`);
  const previous = pg.saveAutoLayout(doc, pg.autoLayout(doc).recommended.drawing);
  expect(pg.saveAutoLayout(doc, pg.autoLayout(doc, { previous }).recommended.drawing) === previous).toBe(true);
});

it('straightens two separate chains in successive checked rounds', () => {
  const doc = pg.parse(`portograph: 3
title: Sheet 39
groups: {hall: {label: Hall, titleSide: bottom, ports: [uplink, door]}}
nodes: {h0: {group: hall, ports: [a, b]}, h1: {group: hall, ports: [a, b]}, o0: {ports: [a, b]}}
links: [[hall.uplink, h0.a], [o0.a, hall.uplink], [hall.door, h1.a]]`);
  const r = pg.autoLayout(doc);
  expect(r.work?.passageAlign?.straightened).toBe(2);
  expect(r.recommended.metrics.bends).toBe(0);
  expect(pg.evaluate(pg.makeNetwork(doc), r.recommended.drawing).errors).toEqual([]);
});

it('uses a port alone when it can keep the row and its pitch', () => {
  const { net, base } = oneSide();
  base.drawing.pins.find(p => p.id === 'yard.idle')!.y -= 30;
  const { candidate } = straightenPassages(net, base)!;
  expect(candidate?.drawing.items).toEqual(base.drawing.items);
  expect(center(candidate!.drawing.pins.find(p => p.id === 'yard.gate')!).y).toBe(120);
});

it.each([[10, 'order'], [-18, 'pitch']] as const)('protects bank %s (%s)', (offset, reason) => {
  const { net, base } = oneSide();
  base.drawing.pins.find(p => p.id === 'yard.idle')!.y += offset;
  expect(straightenPassages(net, base)!.work.refused).toMatchObject({ [reason]: 1 });
});

it('counts and refuses slides longer than the moving node', () => {
  const { net, base } = oneSide();
  base.drawing.pins.find(p => p.id === 'yard.gate')!.y += 70;
  expect(straightenPassages(net, base)!.work.refused.distance).toBe(2);
});

it('does not start at a dot or follow a fan, or revise outer ends', () => {
  const { net, base } = oneSide();
  const gate = base.drawing.pins.find(p => p.id === 'yard.gate')!;
  gate.kind = 'frame';
  expect(straightenPassages(net, base)).toBeUndefined();
  gate.kind = 'named';
  const lamp = base.drawing.pins.find(p => p.id === 'lamp.a')!;
  lamp.fan = 30;
  expect(straightenPassages(net, base)).toBeUndefined();
  delete lamp.fan;
  base.drawing.links[0]!.outerEnds = 'from';
  expect(straightenPassages(net, base)!.work.refused.outerEnds).toBe(1);
});

it('does not follow a chain round a corner', () => {
  const doc = pg.parse(nested), net = pg.makeNetwork(doc), base = pg.autoLayout(doc).alternatives[0]!;
  const pin = base.drawing.pins.find(p => p.owner === net.items.find(b => b.kind === 'group')!.id)!;
  pin.side = 'N';
  expect(straightenPassages(net, base)).toBeUndefined();
});

it('never offers the garden enclosing both ends as a moving block', () => {
  const doc = pg.parse(nested.replace('yard: {', 'garden: {}\n  yard: {parent: garden, ')
    .replace('lamp: {', 'lamp: {group: garden, '));
  const result = pg.autoLayout(doc);
  // Two nodes, hall and yard. The garden must not be tried from either end.
  expect(result.work?.passageAlign?.tried).toBe(4);
});

it('retains the selection adjustment and refuses a less stable slide', () => {
  const { net, base } = oneSide();
  base.selectionCost = base.metrics.cost - 0.1;
  const { candidate } = straightenPassages(net, base)!;
  expect(candidate!.selectionCost).toBeCloseTo(candidate!.metrics.cost - 0.1);
  expect(straightenPassages(net, base, base.drawing)!.work.refused.stability).toBe(1);
});

it('keeps the normal frame padding when the only slide would break a row', () => {
  const doc = pg.parse(`portograph: 3
title: Sheet 92
sheet: {flow: RL}
groups:
  hall: {label: Shed, ports: [door, gate, uplink]}
  yard: {label: A, ports: [door]}
  shed: {label: Hall, parent: yard, ports: [p, q, north-road]}
nodes:
  h0: {group: hall, ports: [a, b]}
  h1: {group: hall, ports: [a, b]}
  h2: {group: hall, ports: [a, b]}
  y0: {group: yard, ports: [a, b]}
  y1: {group: yard, ports: [a, b]}
  s0: {group: shed, ports: [a, b]}
  o0: {ports: [a, b]}
  o1: {ports: [a, b]}
  o2: {ports: [a, b]}
  o3: {ports: [a, b]}
links:
  - [hall.door, h0.a]
  - [o1.b, hall.door]
  - [hall.gate, h1.a]
  - [o0.a, hall.gate]
  - [hall.uplink, h2.a]
  - [yard.door, y1.a, {label: trunk to the yard}]
  - [o0, yard.door]
  - [shed.p, s0.a]
  - [o2.a, shed.p, {label: trunk to the yard}]
  - [shed.q, s0]
  - [shed.q, y0.b]
  - [shed.north-road, s0]
  - [shed.north-road, y0]
  - [h0, h1]`);
  const result = pg.autoLayout(doc, { fast: true });
  const y = (id: string) => center(result.recommended.drawing.items.find(b => b.id === id)!).y;
  expect(y('h0')).toBe(y('h2'));
  expect(result.work?.passageAlign?.refused.rowGap).toBeGreaterThan(0);
});

it('slides an internal caption and drops the stale run of a turned one', () => {
  const { net, base } = oneSide();
  const inner = base.drawing.links.find(w => w.from === 'bulb.b')!;
  const outer = base.drawing.links.find(w => w.to === 'yard.gate')!;
  const label = { text: 'a', w: 7, h: 11, lineHeight: 11, font: 9, weight: 400 as const };
  for (const w of [inner, outer]) {
    w.label = label;
    net.links.find(c => c.id === w.id)!.label = label;
  }
  inner.labelBox = { x: 179, y: 106, w: 7, h: 11 };
  outer.labelBox = { x: 364, y: 129, w: 11, h: 7 };
  outer.labelSegment = 1;
  const { errors, metrics } = pg.evaluate(net, base.drawing);
  expect(errors).toEqual([]);
  const { candidate, work } = straightenPassages(net, { ...base, metrics })!;
  expect(candidate, JSON.stringify(work)).toBeDefined();
  const links = candidate!.drawing.links;
  expect(links.find(w => w.id === inner.id)!.labelBox).toEqual({ ...inner.labelBox, y: 131 });
  expect(links.find(w => w.id === outer.id)!.labelSegment).toBeUndefined();
});

it('keeps a previous drawing with several shared and labelled group ends fixed', () => {
  const doc = pg.parse(`portograph: 3
title: Sheet 171
groups:
  hall: {label: Shed, ports: [door]}
  yard: {label: Yard of the old mill, ports: [lane, north-road, uplink, spare]}
  shed: {label: Yard of the old mill, titleSide: bottom, ports: [door]}
nodes:
  h0: {group: hall, ports: [a, b]}
  h1: {group: hall, ports: [a, b]}
  h2: {group: hall, ports: [a, b]}
  y0: {group: yard, ports: [a, b]}
  y1: {group: yard, ports: [a, b]}
  s0: {group: shed, ports: [a, b]}
  o0: {ports: [a, b]}
  o1: {ports: [a, b]}
  o2: {ports: [a, b]}
  o3: {ports: [a, b]}
links:
  - [hall.door, h1, {label: trunk to the yard}]
  - [hall.door, h2.a]
  - [o1.b, hall.door]
  - [yard.lane, y0.a]
  - [o0.a, yard.lane, {label: trunk to the yard}]
  - [yard.north-road, y0]
  - [o2, yard.north-road]
  - [yard.uplink, y1.a]
  - [o1, yard.uplink, {label: trunk to the yard}]
  - [shed.door, s0.a, {label: 10G}]
  - [o2.a, shed.door]
  - [o1, o0]`);
  const result = pg.autoLayout(doc, { fast: true });
  const previous = pg.saveAutoLayout(doc, result.recommended.drawing);
  const again = pg.autoLayout(doc, { fast: true, previous });
  expect(pg.saveAutoLayout(doc, again.recommended.drawing) === previous).toBe(true);
});

it('takes the ordinary search only for an exact match of the previous passage', () => {
  const doc = pg.parse(readFileSync('goldens/synthetic/a-carried-passage-keeps-its-caption.yaml', 'utf8'));
  const result = pg.autoLayout(doc);
  expect(result.recommended.revisions).toEqual(['port-lines', 'passage-align']);
  const previous = pg.saveAutoLayout(doc, result.recommended.drawing);
  const again = pg.autoLayout(doc, { previous });
  expect(again.work?.previousPassage).toBeDefined();
  expect(pg.saveAutoLayout(doc, again.recommended.drawing) === previous).toBe(true);
  // An extra pixel of canvas is enough to rule out the ordinary search.
  const larger = structuredClone(result.recommended.drawing);
  larger.canvas.w++;
  const near = pg.autoLayout(doc, { previous: pg.saveAutoLayout(doc, larger) });
  expect(near.work?.previousPassage).toBeDefined();
  expect(pg.saveAutoLayout(doc, near.recommended.drawing) === previous).toBe(false);
});

it('holds the frame seat even when stability gives the same score to a slide', () => {
  const { net, base } = oneSide();
  base.drawing.pins.find(p => p.id === 'yard.idle')!.y -= 30;
  const previous = structuredClone(base.drawing);
  expect(straightenPassages(net, base, previous)!.candidate).toBeUndefined();
  // Only the gate has moved since the previous drawing. It can still slide back.
  previous.pins.find(p => p.id === 'yard.gate')!.y -= 25;
  expect(straightenPassages(net, base, previous)!.candidate?.drawing.items).toEqual(base.drawing.items);
});

it('holds a surviving frame when its contents are new and lets a new frame slide', () => {
  const { net, base } = oneSide();
  const { canvas, items } = base.drawing;
  const previous = (id: string) => ({ canvas, items: items.filter(b => b.id === id), pins: [], links: [] });
  expect(straightenPassages(net, base, previous('hall'))!.candidate).toBeUndefined();
  expect(straightenPassages(net, base, previous('yard'))!.candidate?.metrics.bends).toBe(0);
});

it('keeps the previous stepped passage even with a lone member and no sibling order to lose', () => {
  const doc = pg.parse(nested);
  const old = pg.autoLayout(doc, { fast: true }).alternatives[0]!.drawing;
  const previous = pg.saveAutoLayout(doc, old);
  const again = pg.autoLayout(doc, { fast: true, previous });
  expect(again.work?.passageAlign?.straightened).toBe(0);
  expect(pg.saveAutoLayout(doc, again.recommended.drawing) === previous).toBe(true);
});

it('skips the second search on a changed topology or without a straight passage end', () => {
  const old = pg.parse(nested), edited = pg.parse(nested.replace('lamp: {', 'rock: {}\n  lamp: {'));
  const previous = pg.saveAutoLayout(old, pg.autoLayout(old).recommended.drawing);
  expect(pg.autoLayout(edited, { previous }).work?.previousPassage).toBeUndefined();
  const { doc, base } = oneSide();
  const stepped = pg.saveAutoLayout(doc, base.drawing);
  const result = pg.autoLayout(doc, { previous: stepped });
  expect(pg.saveAutoLayout(doc, result.recommended.drawing) === stepped).toBe(false);
  expect(result.work?.previousPassage).toBeUndefined();
});

const twoRows = `portograph: 3
title: Two rows
sheet: {flow: RL}
groups: {hall: {label: Yard of the old mill, ports: [north-road]}}
nodes:
  h0: {group: hall, ports: [a, b]}
  h1: {group: hall, ports: [a, b]}
  h2: {group: hall, ports: [a, b]}
  o0: {ports: [a, b]}
  o1: {ports: [a, b]}
links: [[hall.north-road, h1.a], [o1, hall.north-road], [h0, o0]]`;

it('breaks one level pair instead of two when the slides tie', () => {
  const r = pg.autoLayout(pg.parse(twoRows), { fast: true });
  expect(r.work?.passageAlign?.accepted).toBe(2);
  const members = (d: pg.Drawing) => d.items.filter(b => b.parent === 'hall');
  expect(members(r.recommended.drawing)).toEqual(members(r.alternatives[0]!.drawing));
});

it('refuses a facing seat when the only slot on that face is occupied', () => {
  const doc = pg.parse(twoRows), net = pg.makeNetwork(doc);
  const base = pg.autoLayout(doc, { fast: true }).alternatives[0]!;
  const a = base.drawing.pins.find(p => p.id === 'h1.a')!, b = base.drawing.pins.find(p => p.id === 'h1.b')!;
  [a.side, b.side] = [b.side, a.side];
  [a.x, b.x] = [b.x, a.x];
  [a.y, b.y] = [b.y, a.y];
  const wire = base.drawing.links.find(w => w.to === a.id)!;
  const from = wire.points[0]!, to = center(a), x = from.x - 30, y = to.y - 20;
  wire.points = [from, { x, y: from.y }, { x, y }, { x: to.x, y }, to];
  const { metrics, errors } = pg.evaluate(net, base.drawing);
  expect(errors).toEqual([]);
  expect(straightenPassages(net, { ...base, metrics })!.work.refused.seat).toBe(1);
});

it('keeps the normal sibling gap when sliding out of a row', () => {
  const doc = pg.parse(twoRows), net = pg.makeNetwork(doc);
  const base = pg.autoLayout(doc, { fast: true }).alternatives[0]!;
  const outside = base.drawing.items.find(b => b.id === 'o1')!;
  // A sibling 60 px below would be only 41 px away after the 19 px slide.
  const dy = outside.h + 60;
  const rock = { ...outside, id: 'rock', y: outside.y + dy, titleBox: { ...outside.titleBox, y: outside.titleBox.y + dy } };
  net.items.push(rock);
  base.drawing.items.push(rock);
  base.drawing.canvas.h += dy;
  const { metrics, errors } = pg.evaluate(net, base.drawing);
  expect(errors).toEqual([]);
  expect(straightenPassages(net, { ...base, metrics })!.work.refused.rowGap).toBe(1);
});

it('aims a one-ended nested passage at the closer frame seat, already level with the node', () => {
  const doc = pg.parse(nested), net = pg.makeNetwork(doc), base = pg.autoLayout(doc).alternatives[0]!;
  base.drawing.links = base.drawing.links.filter(w => w.to !== 'pine.a');
  net.links = net.links.filter(w => w.to !== 'pine.a');
  for (const scene of [base.drawing, net]) scene.pins.find(p => p.id === 'pine.a')!.active = false;
  const { metrics, errors } = pg.evaluate(net, base.drawing);
  expect(errors).toEqual([]);
  // The near level needs no node slide, leaving just the frame-port plan.
  expect(straightenPassages(net, { ...base, metrics })!.work.tried).toBe(1);
});

function follower(bent = false) {
  const { net, base } = oneSide();
  const { drawing } = base, bulb = drawing.items.find(b => b.id === 'bulb')!;
  bulb.y += 25;
  bulb.titleBox.y += 25;
  drawing.pins.find(p => p.id === 'bulb.b')!.y += 25;
  const wire = drawing.links.find(w => w.from === 'bulb.b')!;
  wire.points[0]!.y += 25;
  if (bent) wire.points.splice(1, 0, { x: 180, y: 145 }, { x: 180, y: 120 });
  const { errors, metrics } = pg.evaluate(net, drawing);
  expect(errors).toEqual([]);
  const previous = { canvas: drawing.canvas, items: drawing.items.filter(b => b.id === 'hall'), pins: [], links: [] };
  return straightenPassages(net, { ...base, metrics }, previous)!;
}

it('lets a straight wire follow one end when the passage levels and its frame is held', () => {
  const { candidate, work } = follower();
  expect(candidate?.metrics.bends, JSON.stringify(work)).toBe(0);
  expect(candidate!.drawing.links.every(w => w.points.every(p => p.y === 145))).toBe(true);
});

it('carries both straight lanes at a shared frame port without moving either painted exit on its box', () => {
  const net = pg.makeNetwork(pg.parse(`portograph: 3
groups: {hall: {titleSide: bottom, ports: [hub]}, yard: {ports: [idle, gate]}}
nodes: {lamp: {group: hall, ports: [a, b]}, bulb: {group: hall, ports: [b]}, mark: {}}
links: [[hall.hub, bulb.b], [hall.hub, lamp.b], [lamp.a, yard.gate]]`));
  const { base } = oneSide(), { drawing } = base;
  const at = (id: string) => drawing.pins.find(p => p.id === id)!;
  const hub = net.pins.find(p => p.id === 'hall.hub')!;
  drawing.pins.push({ ...hub, x: 180 - hub.w / 2, y: 50 - hub.h / 2, side: 'N' });
  for (const id of ['bulb.b', 'lamp.b']) {
    const p = at(id), body = drawing.items.find(b => b.id === p.owner)!;
    Object.assign(p, { side: 'N', x: center(body).x - p.w / 2, y: body.y - p.h / 2 });
  }
  drawing.links = net.links.map(w => w.from !== hub.id ? drawing.links.find(l => l.to === w.to)! :
    { ...w, points: [center(at(hub.id)), { x: w.to === 'bulb.b' ? 176 : 184, y: 50 + hub.h / 2 }, center(at(w.to))] });
  const { errors, metrics } = pg.evaluate(net, drawing);
  expect(errors).toEqual([]);
  const { candidate, work } = straightenPassages(net, { ...base, metrics })!;
  expect(candidate, JSON.stringify(work)).toBeDefined();
  // Moving the lamp alone would cut one lane of the bank.
  expect(work.refused.route).toBe(1);
  for (const wire of drawing.links.filter(w => w.from === hub.id)) {
    const now = candidate!.drawing.links.find(w => w.id === wire.id)!;
    expect(now.points).toEqual(wire.points.map(p => ({ ...p, y: p.y + 25 })));
    const pins = candidate!.drawing.pins;
    const painted = (id: string) => visibleTerminal(pins.find(p => p.id === id)!);
    const path = visiblePath(now.points, painted(now.from), painted(now.to));
    expect(path).toHaveLength(2);
    expect(path[0]).toEqual(now.points[1]);
  }
});

it('refuses to replace a bent follower with a chord', () => {
  const { candidate, work } = follower(true);
  expect(candidate).toBeUndefined();
  expect(work.refused.route).toBe(1);
});

it('refuses a follower that would leave through the back of its port', () => {
  const { items, pins } = oneSide().base.drawing;
  const a = pins.find(p => p.id === 'bulb.b')!, b = pins.find(p => p.id === 'lamp.b')!;
  expect(followingChord(a, { ...b, side: 'E' }, frameEnds(items))).toBeUndefined();
});

// Offer a damaged copy of the same successful slide to each whole-drawing guard.
function checkedSlide() {
  const { net, base } = oneSide();
  const copy = straightenPassages(net, base)!.candidate!.drawing;
  const round = alignmentRound(net, base, undefined, { checks: 0 });
  const lamp = copy.links.find(w => w.to === 'yard.gate')!;
  const inner = copy.links.find(w => w.from === 'bulb.b')!;
  return { copy, inner, lamp, check: () => checkPassage(round, copy, { links: new Set([lamp.id]), axis: 'y' }) };
}

it('rejects a new bend in a carried wire', () => {
  const { inner, check } = checkedSlide();
  inner.points.splice(1, 0, { x: 180, y: 140 });
  expect(check()).toBe('route');
});

it('rejects a carried wire running beside the new passage', () => {
  const { inner, check } = checkedSlide();
  inner.points = [{ x: 340, y: 147 }, { x: 390, y: 147 }];
  expect(check()).toBe('clearance');
});

it('ignores a text contact confined to the hidden part of the wire', () => {
  const { copy, lamp, check } = checkedSlide();
  const { x, y } = lamp.points[0]!;
  const pin = visibleTerminal(copy.pins.find(p => p.id === lamp.from)!);
  lamp.points.splice(1, 0, { x: pin.x + pin.w, y });
  copy.titleBox = { x, y, w: 2, h: 2 };
  expect(check()).not.toBe('text');
  copy.titleBox.x += 20;
  expect(check()).toBe('text');
});

it('holds the face as well as the centre of a previous pin', () => {
  const { drawing } = oneSide().base, copy = structuredClone(drawing);
  copy.pins.find(p => p.id === 'lamp.a')!.side = 'N';
  expect(heldPlaces(drawing, drawing)(copy)).toBe(false);
});

// A node between two held frame ports, with a sibling on its row. The two
// chords span equal widths, so aligning either leaves the same total length.
function betweenGates(left: number) {
  const { net, base } = placed(pg.parse(`portograph: 3
groups: {west: {ports: [p]}, east: {ports: [p]}}
nodes: {lamp: {ports: [a, b]}, mark: {}}
links: [[west.p, lamp.a], [lamp.b, east.p]]`), {
    west: [40, 50, 120, 160], lamp: [260, 100, 90, 40], east: [450, 50, 120, 160], mark: [660, 100, 90, 40],
  }, {
    'west.p': [160, left, 'E'], 'lamp.a': [260, 120, 'W'], 'lamp.b': [350, 120, 'E'], 'east.p': [450, 140, 'W'],
  });
  const { canvas, items, pins } = base.drawing;
  return straightenPassages(net, base, {
    canvas, items: items.filter(b => b.kind === 'group'), pins: pins.filter(p => p.owner !== 'lamp'), links: [],
  })!;
}

it('retires both chains when one slide levels both wires', () => {
  const { work } = betweenGates(140);
  expect(work.straightened, JSON.stringify(work)).toBe(2);
  expect(work.tried).toBe(4);
});

it('takes the shorter row-breaking slide on a tie', () => {
  const { candidate, work } = betweenGates(150);
  expect(work.accepted, JSON.stringify(work)).toBe(2);
  expect(center(candidate!.drawing.items.find(b => b.id === 'lamp')!).y).toBe(140);
});

it('seats the node name again after a port takes another face', () => {
  const { net, base } = oneSide(), { drawing } = base;
  const lamp = drawing.items.find(b => b.id === 'lamp')!, a = drawing.pins.find(p => p.id === 'lamp.a')!;
  Object.assign(a, { side: 'N', x: center(lamp).x - a.w / 2, y: lamp.y - a.h / 2 });
  lamp.titleBox = seatedName(lamp, drawing.pins);
  const wire = drawing.links.find(w => w.from === a.id)!;
  wire.points = [center(a), { x: 255, y: 75 }, { x: 360, y: 75 }, ...wire.points.slice(2)];
  const { metrics, errors } = pg.evaluate(net, drawing);
  expect(errors).toEqual([]);
  const next = straightenPassages(net, { ...base, metrics })!.candidate!.drawing;
  const now = next.items.find(b => b.id === lamp.id)!;
  expect(now.titleBox).toEqual(seatedName(now, next.pins));
});
