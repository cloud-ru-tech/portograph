// Reproductions of the adversarial review of the end correction (review-end-exit, round 3).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import type { Element as XmlElement } from '@xmldom/xmldom';
import { parse } from '../src/input.js';
import { autoLayout, evaluate, makeNetwork, renderAutoDrawio, restoreAutoLayout, saveAutoLayout } from '../src/auto/index.js';
import { correctEndExits } from '../src/auto/end-exit.js';
import { ends } from '../src/auto/end-shape.js';
import { enters, finishDrawing } from '../src/auto/evaluate.js';
import { digest } from '../src/auto/digest.js';
import { drawingProblems } from '../src/auto/render.js';
import { orderForSearch } from '../src/auto/order.js';
import { outerMidpoint, visibleTerminal } from '../src/auto/terminal.js';
import { geometryProblems } from '../scripts/sheet-check.mjs';
import type { Candidate } from '../src/auto/ranking.js';
import type { Drawing, Point, Rect, Wire } from '../src/auto/types.js';

const golden = 'goldens/synthetic/a-named-end-leaves-its-name-through-the-outer-edge.yaml';
const goldenDoc = parse(readFileSync(golden, 'utf8'));
const goldenSaved = JSON.parse(saveAutoLayout(goldenDoc, autoLayout(goldenDoc).recommended.drawing));
const resign = (saved: { drawing: Drawing; geometry?: string }) => JSON.stringify({ ...saved, geometry: digest(saved.drawing) });
const seg = (a: Point, b: Point) => ({ a, b, minX: Math.min(a.x, b.x), maxX: Math.max(a.x, b.x), minY: Math.min(a.y, b.y), maxY: Math.max(a.y, b.y) });
const centre = (r: Rect) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

describe('BLOCK-1 and FIX-2: an outer end only on a named port with one link, on every read path', () => {
  const doc = parse(`portograph: 3
nodes:
  C0: {}
  C1: {}
  E0:
    ports: [pe0x0]
links:
  - { id: e-1, from: C0, to: E0.pe0x0 }
  - { id: e-2, from: C1, to: E0.pe0x0 }
`);
  const forged = () => {
    const saved = JSON.parse(saveAutoLayout(doc, autoLayout(doc).recommended.drawing));
    const pin = saved.drawing.pins.find((p: { id: string }) => p.id === 'E0.pe0x0');
    expect(pin.fan).toBeGreaterThan(0);
    delete pin.fan;
    const w = saved.drawing.links.find((l: Wire) => l.id === 'e-1');
    const mid = outerMidpoint(pin);
    const out = { N: [0, -15], S: [0, 15], W: [-15, 0], E: [15, 0] }[pin.side as 'N'][0]!;
    const up = { N: [0, -15], S: [0, 15], W: [-15, 0], E: [15, 0] }[pin.side as 'N'][1]!;
    w.points = [w.points[0], { x: mid.x + out, y: mid.y + up - (out ? 15 : 0) }, mid];
    w.outerEnds = 'to';
    return saved;
  };
  it('refuses a shared port whose fan was removed from the saved layout', () => {
    const saved = forged();
    expect(() => restoreAutoLayout(doc, resign(saved))).toThrow(/Invalid saved geometry/);
    expect(drawingProblems(saved.drawing).join(' ')).toMatch(/outer end/);
    expect(geometryProblems(saved.drawing).join(' ')).toMatch(/outer/);
  });
  it('refuses a previous drawing with an outer end on a dot or a shared port', () => {
    const dot = structuredClone(goldenSaved);
    dot.drawing.links.find((l: Wire) => l.id === 'e-1').outerEnds = 'both';
    expect(() => autoLayout(goldenDoc, { previous: resign(dot) })).toThrow(/outerEnds/);
    expect(() => autoLayout(doc, { previous: resign(forged()) })).toThrow(/outerEnds/);
  });
});

describe('BLOCK-2: the admission judges the ink that the exports paint', () => {
  it('refuses a move that makes a visible hook that the routing reservation would hide', () => {
    const doc = parse(`portograph: 3
nodes:
  A: {}
  B:
    ports: [pe0x0]
links:
  - { id: e-1, from: A, to: B.pe0x0 }
`);
    const net = orderForSearch(makeNetwork(doc));
    const c = structuredClone(autoLayout(doc).recommended);
    const d = c.drawing;
    d.canvas = { x: 0, y: 0, w: 500, h: 350 };
    const a = d.items.find(i => i.id === 'A')!, b = d.items.find(i => i.id === 'B')!;
    Object.assign(a, { x: 40, y: 122, w: 80, h: 60, titleBox: { ...a.titleBox, x: 40 + (80 - a.titleBox.w) / 2, y: 122 + (60 - a.titleBox.h) / 2 } });
    Object.assign(b, { x: 240, y: 90, w: 140, h: 80, titleBox: { ...b.titleBox, x: 240 + (140 - b.titleBox.w) / 2, y: 90 + (80 - b.titleBox.h) / 2 } });
    const pa = d.pins.find(p => p.owner === 'A')!, pb = d.pins.find(p => p.id === 'B.pe0x0')!;
    Object.assign(pa, { side: 'E', x: a.x + a.w - pa.w / 2, y: 140 - pa.h / 2 });
    Object.assign(pb, { side: 'W', x: b.x - pb.w / 2, y: 118 - pb.h / 2 });
    const w = d.links[0]!, mid = outerMidpoint(pb);
    delete w.outerEnds;
    w.points = [centre(pa), { x: mid.x - 6, y: mid.y - 17.5 }, centre(pb)];
    const checked = evaluate(net, d);
    expect(checked.errors).toEqual([]);
    c.metrics = checked.metrics;
    const out = correctEndExits(net, c);
    const after = out.candidate.drawing.links[0]!;
    // Whatever the pass decides, the painted ink has no new hook.
    const before = ends(w, visibleTerminal(pa), visibleTerminal(pb))!;
    const painted = ends(after, visibleTerminal(pa), visibleTerminal(pb))!;
    expect(painted[1].hook && !before[1].hook).toBe(false);
  });
});

describe('BLOCK-3: a moved chord keeps its halos and label consistent', () => {
  it('leaves no stale title halo and no chord through its own label', () => {
    const doc = parse(`portograph: 3
groups:
  G: { label: "Long Group Title Here" }
nodes:
  A: { group: G }
  B: { ports: [very_long_port_name_01] }
links:
  - { id: e-1, from: A, to: B.very_long_port_name_01, label: "uplink-10G" }
`);
    const net = orderForSearch(makeNetwork(doc));
    const c = structuredClone(autoLayout(doc).recommended);
    const d = c.drawing;
    d.canvas = { x: 0, y: 0, w: 700, h: 450 };
    const g = d.items.find(i => i.id === 'G')!, a = d.items.find(i => i.id === 'A')!, b = d.items.find(i => i.id === 'B')!;
    Object.assign(b, { x: 300, y: 40, w: 300, h: 80, titleBox: { ...b.titleBox, x: 300 + (300 - b.titleBox.w) / 2, y: 40 + (80 - b.titleBox.h) / 2 } });
    Object.assign(a, { x: 110, y: 220, w: 80, h: 60, titleBox: { ...a.titleBox, x: 110 + (80 - a.titleBox.w) / 2, y: 220 + (60 - a.titleBox.h) / 2 } });
    const pa = d.pins.find(p => p.owner === 'A')!, pb = d.pins.find(p => p.id === 'B.very_long_port_name_01')!;
    Object.assign(pa, { side: 'N', x: a.x + a.w / 2 - pa.w / 2, y: a.y - pa.h / 2 });
    Object.assign(pb, { side: 'W', x: b.x - pb.w / 2, y: 80 - pb.h / 2 });
    const cA = centre(pa), mid = outerMidpoint(pb), yTitle = 146;
    const xAfterTop = cA.x + ((yTitle - cA.y) / (mid.y - cA.y)) * (mid.x - cA.x);
    Object.assign(g, { x: 40, y: 140, w: 420, h: 170, titleHalo: true, titleBox: { ...g.titleBox, x: xAfterTop + 2, y: yTitle } });
    const w = d.links[0]!;
    delete w.outerEnds;
    delete w.labelSegment;
    w.points = [cA, centre(pb)];
    const yLabel = 105, xOn = cA.x + ((yLabel + w.label!.h / 2 - cA.y) / (mid.y - cA.y)) * (mid.x - cA.x);
    w.labelBox = { x: xOn - w.label!.w / 2, y: yLabel, w: w.label!.w, h: w.label!.h };
    const checked = evaluate(net, d);
    expect(checked.errors).toEqual([]);
    expect(enters(seg(w.points[0]!, w.points[1]!), g.titleBox)).toBe(true);
    c.metrics = checked.metrics;
    // Round 4: the pass compares the halos and does not rewrite them, so the copy is refused.
    const result = correctEndExits(net, c);
    expect(result.work).toMatchObject({ corrected: 0, refused: { halo: 1 } });
    expect(result.candidate).toBe(c);
    const out = result.candidate.drawing;
    const after = out.links[0]!, frame = out.items.find(i => i.id === 'G')!;
    const chords = out.links.filter(l => l.points.length === 2);
    expect(!!frame.titleHalo).toBe(chords.some(l => enters(seg(l.points[0]!, l.points[1]!), frame.titleBox)));
    // A level label stands beside its chord; a turned label lies on its run (stage 5 checks that run).
    if (after.labelSegment === undefined) expect(enters(seg(after.points[0]!, after.points[1]!), after.labelBox!)).toBe(false);
    expect(evaluate(net, out).errors).toEqual([]);
  });
});

describe('FIX-1: the exports and stage 5 read the stored outer end', () => {
  it('pins an outer end at the middle of the outer edge even 5e-6 px inside the name', () => {
    const s = structuredClone(goldenSaved);
    const w = s.drawing.links.find((l: Wire) => l.id === 'e-1');
    const p = s.drawing.pins.find((t: { id: string }) => t.id === w.to);
    const z0 = outerMidpoint(p);
    w.points = [w.points[0], { x: z0.x - 1e-6, y: z0.y - 40 }, { x: z0.x + 5e-6, y: z0.y }];
    const r = restoreAutoLayout(goldenDoc, resign(s));
    const xml = new DOMParser().parseFromString(renderAutoDrawio(r, 'auto', goldenDoc), 'text/xml');
    const link = (Array.from(xml.getElementsByTagName('object')) as unknown as XmlElement[]).find(o => o.getAttribute('pg-id') === 'e-1')!;
    const style = Object.fromEntries(link.getElementsByTagName('mxCell')[0]!.getAttribute('style')!.split(';').filter(Boolean).map(kv => kv.split('=') as [string, string]));
    expect([style.entryX, style.entryY]).toEqual(['0', '0.5']);
  });
  it('refuses a near-zero outward lead that turns back into the painted name', () => {
    const s = structuredClone(goldenSaved);
    const w = s.drawing.links.find((l: Wire) => l.id === 'e-1');
    const p = s.drawing.pins.find((t: { id: string }) => t.id === w.to);
    const vis = visibleTerminal(p), z0 = outerMidpoint(p);
    w.points = [w.points[0], { x: vis.x + 8, y: vis.y - 10 }, { x: vis.x + 8, y: z0.y - 3 }, { x: z0.x - 1e-7, y: z0.y - 3 }, { x: z0.x - 1e-7, y: z0.y }, z0];
    expect(() => restoreAutoLayout(goldenDoc, resign(s))).toThrow(/Invalid saved geometry/);
  });
});

describe('FIX-3 and NIT-3: what the winner derives from its wires', () => {
  const net = orderForSearch(makeNetwork(goldenDoc));
  const uncorrected = (): Candidate => {
    const c = structuredClone(autoLayout(goldenDoc).recommended), d = c.drawing;
    const w = d.links.find(l => l.id === 'e-1')!, t = d.pins.find(p => p.id === w.to)!;
    delete w.outerEnds;
    w.points[w.points.length - 1] = centre(t);
    c.metrics = evaluate(net, d).metrics;
    return c;
  };
  it('drops alsoFoundBy from a corrected winner', () => {
    const base = { ...uncorrected(), alsoFoundBy: [{ engine: 'general' as const, variant: 9 }] };
    const out = correctEndExits(net, base);
    expect(out.work.corrected).toBe(1);
    expect(out.candidate.alsoFoundBy).toBeUndefined();
  });
  it('assigns the trace colours from the crossings of the corrected drawing', () => {
    const out = correctEndExits(net, uncorrected()).candidate.drawing;
    const again = { ...out, links: out.links.map(l => { const copy = { ...l }; delete copy.trace; return copy; }) };
    expect(finishDrawing(net, again).errors).toEqual([]);
    expect(out.links.map(l => l.trace)).toEqual(again.links.map(l => l.trace));
  });
});
