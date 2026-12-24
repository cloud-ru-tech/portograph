import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from '../src/input.js';
import { restoreFinalLayout } from '../src/index.js';
import { autoLayout, evaluate, makeNetwork, renderAutoDrawio, renderAutoSvg, restoreAutoLayout, saveAutoLayout } from '../src/auto/index.js';
import { evaluateSnapshot } from '../src/auto/evaluate.js';
import { snapshotNetwork } from '../src/auto/network.js';
import { compactLabel, labelMark } from '../src/auto/port-label.js';
import { assertPreviousGeometry } from '../src/auto/stability.js';
import { sizeOnFace } from '../src/auto/place.js';
import { centredPoints, visibleTerminal } from '../src/auto/terminal.js';
import { measureText } from '../src/text/index.js';
import type { Caption, Drawing, Network, Terminal, Wire } from '../src/auto/types.js';

const doc = parse(readFileSync('goldens/synthetic/a-name-fits-the-box-that-it-is-painted-in.yaml', 'utf8'));
const net = makeNetwork(doc);
const drawing = autoLayout(doc).recommended.drawing;
/** The same drawing with every link end at its terminal centre, so that a label can change its size. */
const centred: Drawing = { ...drawing, links: drawing.links.map(w => {
  const { outerEnds: _, ...rest } = w, end = (id: string) => drawing.pins.find(p => p.id === id)!;
  return { ...rest, points: centredPoints(w, end(w.from), end(w.to)) } as Wire;
}) };
const bold = readFileSync('test/fixtures/text/bold-pills.layout.json', 'utf8');
const named = (d: { pins: Terminal[] }) => d.pins.filter(p => p.kind === 'named');
const portGroup = (svg: string, id: string) => svg.match(new RegExp('<g class="pg-terminal pg-port"[^>]*data-id="' + id + '".*?</g>', 's'))![0];

/** Apply one edit to the network and to the drawing, so that they agree: only a check of the text itself can object. */
function agreed(edit: (n: Network, d: Drawing) => void) {
  const n = structuredClone(net), d = structuredClone(centred);
  edit(n, d);
  return { net: n, drawing: d, errors: evaluate(n, d).errors };
}
/** The caption of `text` at `font` px regular, clamped into the box that the 9 px layout reserved (the text probe). */
function clamped(old: Caption, room: { w: number; h: number }, font: number): Caption {
  const m = measureText(old.text, { fontSize: font, weight: 400 });
  return { ...old, font, weight: 400, lineHeight: m.lineHeight, w: Math.min(room.w, Math.ceil(m.width + 6)), h: Math.min(room.h, m.height) };
}

describe('the marker of a compact port label', () => {
  const pin = (font: number, weight: 400 | 700, rest: Partial<Terminal> = {}) => ({ kind: 'named' as const,
    label: { text: 'eth0', font, weight, lineHeight: 11, w: 27, h: 11 }, ...rest });

  it('reads an absent field as the two styles that no version recorded', () => {
    expect(compactLabel(pin(9, 400))).toBe(true);
    expect(compactLabel(pin(10, 700))).toBe(false);
    expect(compactLabel(pin(16, 400))).toBe(false);
  });
  it('reads a present field at any size and weight, and only on a named port with a label', () => {
    expect(compactLabel(pin(16, 400, { labelStyle: 'compact' }))).toBe(true);
    expect(compactLabel(pin(10, 700, { labelStyle: 'compact' }))).toBe(true);
    expect(compactLabel({ kind: 'frame', label: pin(9, 400).label })).toBe(false);
    expect(compactLabel({ kind: 'named' })).toBe(false);
  });
  it('is absent at the present default and present at every other size', () => {
    expect(labelMark({ font: 9, weight: 400 })).toEqual({});
    expect(labelMark({ font: 16, weight: 400 })).toEqual({ labelStyle: 'compact' });
    expect(labelMark({ font: 10, weight: 700 })).toEqual({ labelStyle: 'compact' });
    expect(saveAutoLayout(doc, drawing)).not.toContain('labelStyle');
  });
  it('is compared with the network and refused when it is unknown', () => {
    const id = named(drawing)[0]!.id;
    const forged = (value: unknown) => {
      const d = structuredClone(drawing);
      Object.assign(d.pins.find(p => p.id === id)!, { labelStyle: value });
      return d;
    };
    expect(evaluate(net, forged('compact')).errors).toContain('Missing or invalid port ' + id);
    expect(evaluate(net, forged('wide')).errors).toContain('Missing or invalid port ' + id);
    expect(() => renderAutoSvg(forged('wide'))).toThrow('unknown label style for terminal ' + id);
    expect(() => assertPreviousGeometry(forged('wide'))).toThrow('labelStyle must be compact');
    expect(() => assertPreviousGeometry(forged('compact'))).not.toThrow();
  });
  it('gives a label of another size the paint of a compact label in both exports', () => {
    const { net: n, drawing: d, errors } = agreed((n, d) => {
      const spare = n.pins.find(p => p.id === 'Birch.spare')!, shown = d.pins.find(p => p.id === spare.id)!;
      spare.label = clamped(spare.label!, { w: 200, h: 200 }, 8);
      spare.labelStyle = 'compact';
      shown.label = structuredClone(spare.label);
      shown.labelStyle = 'compact';
    });
    expect(errors).toEqual([]);
    const shown = d.pins.find(p => p.id === 'Birch.spare')!, box = visibleTerminal(shown);
    expect(Math.min(box.w, box.h)).toBe(10);
    expect(evaluateSnapshot(n, d).errors).toEqual([]);
    // An idle compact label keeps the wash of its owner and its text colour.
    const plain = portGroup(renderAutoSvg(drawing, 'light'), 'Birch.spare'), other = portGroup(renderAutoSvg(d, 'light'), 'Birch.spare');
    const paint = (s: string) => [...s.matchAll(/fill="([^"]+)"/g)].map(m => m[1]);
    expect(other).toContain('font-size="8"');
    expect(paint(other)).toEqual(paint(plain));
    expect(renderAutoDrawio(d, 'light')).toContain('fontSize=8;fontStyle=0;html=0;whiteSpace=nowrap;overflow=visible;spacingTop=');
  });
  it('does not take a regular 9 px caption of a dot, a node or a link for a port label', () => {
    const d = structuredClone(centred);
    d.pins = d.pins.map(p => p.label ? { ...p, label: { ...p.label, font: 10, weight: 700 } } : p);
    // Only port labels switch the print rules of the compact style on.
    expect(renderAutoSvg(drawing)).not.toContain('.pg-port[data-active="true"]');
    expect(renderAutoSvg(d)).toContain('.pg-port[data-active="true"]');
  });
});

describe('the 10 px bold port labels of an old layout', () => {
  const saved = JSON.parse(bold), d: Drawing = saved.drawing;
  it('restore, replay byte for byte and keep their whole boxes', () => {
    const model = restoreFinalLayout(bold);
    expect(saveAutoLayout(model.document, model.drawing)).toBe(bold);
    expect(named(d).some(p => p.textRotation === -90) && named(d).some(p => p.fan) && named(d).some(p => !p.active)).toBe(true);
    for (const p of named(model.drawing)) expect(visibleTerminal(p)).toEqual(p);
    const svg = renderAutoSvg(model.drawing, 'light');
    expect(svg).toContain('font-size="10" font-weight="700"');
    // The old idle style: the fill of a body.
    expect(portGroup(svg, 'core.spare-port')).toContain('fill="#fdfdfd"');
    expect(renderAutoDrawio(model.drawing, 'light')).toContain('fontSize=10;fontStyle=1;');
  });
  it('are one style for the whole drawing: a first bold label does not decide for the others', () => {
    const mixed = structuredClone(d), last = named(mixed).at(-1)!;
    last.label = { ...last.label!, font: 9, weight: 400, lineHeight: 11, h: 11 };
    const pins = snapshotNetwork(saved.document, mixed).pins.filter(p => p.kind === 'named');
    expect(pins.every(p => p.label!.font === 9 && p.label!.weight === 400)).toBe(true);
    expect(evaluateSnapshot(snapshotNetwork(saved.document, mixed), mixed).errors.join()).toContain('Missing or invalid port');
    // A compact 10 px bold label is a statement of its own, not an old one.
    const marked = structuredClone(d);
    for (const p of named(marked)) p.labelStyle = 'compact';
    expect(snapshotNetwork(saved.document, marked).pins.find(p => p.kind === 'named')!.label!.weight).toBe(400);
  });
});

describe('the text of a name fits its painted box', () => {
  it('holds on the sheet of the rule and on the old layouts', () => {
    expect(evaluate(net, drawing).errors).toEqual([]);
    expect(restoreAutoLayout(doc, saveAutoLayout(doc, drawing))).toEqual(drawing);
    expect(restoreFinalLayout(readFileSync('test/fixtures/text/pre-wrap.layout.json', 'utf8')).drawing.items).toHaveLength(1);
  });
  for (const marked of [false, true]) it('refuses 16 px port names in the old reservation, ' + (marked ? 'with' : 'without') + ' the marker', () => {
    const { errors } = agreed((n, d) => {
      for (const p of n.pins) if (p.kind === 'named') {
        p.label = clamped(p.label!, p, 16);
        if (marked) p.labelStyle = 'compact';
        const shown = d.pins.find(q => q.id === p.id)!;
        shown.label = structuredClone(p.label);
        if (marked) shown.labelStyle = 'compact';
      }
    });
    expect(errors).toContain('Name of port Alder.quartz-ridge-transit does not fit its box');
    expect(errors.every(e => e.startsWith('Name of port'))).toBe(true);
  });
  it('reads the box along the turned text', () => {
    // The same name and box pass or fail by the turn alone.
    const turnedTo = (rotation: -90 | undefined, swap: boolean) => {
      const { errors } = agreed((n, d) => {
        const expected = n.pins.find(p => p.id === 'Alder.quartz-ridge-transit')!, p = d.pins.find(q => q.id === expected.id)!;
        const size = sizeOnFace(expected, 'N', rotation === -90);
        const c = { x: p.x + p.w / 2, y: p.y + p.h / 2 };
        const [w, h] = swap ? [size.h, size.w] : [size.w, size.h];
        Object.assign(p, { w, h, x: c.x - w / 2, y: c.y - h / 2, side: 'N' });
        if (rotation) p.textRotation = rotation; else delete p.textRotation;
        if (swap) Object.assign(expected, { w: expected.h, h: expected.w });
      });
      return errors.includes('Name of port Alder.quartz-ridge-transit does not fit its box');
    };
    expect([turnedTo(undefined, false), turnedTo(-90, false)]).toEqual([false, false]);
    expect([turnedTo(undefined, true), turnedTo(-90, true)]).toEqual([true, true]);
  });
  it('measures a shared port against its whole box', () => {
    const { errors } = agreed((n, d) => {
      for (const p of [...n.pins, ...d.pins]) if (p.id === 'Cedar.hub') p.label = { ...p.label!, font: 40 };
    });
    expect(errors).toContain('Name of port Cedar.hub does not fit its box');
  });
  const title = (id: string, edit: (c: Caption) => void) => agreed((n, d) => {
    for (const b of [...n.items, ...d.items]) if (b.id === id) edit(b.title);
  }).errors;
  it('refuses a node name that is wider or higher than its place in the title block', () => {
    const message = 'Name of node Birch does not fit its box';
    expect(title('Birch', c => { c.font = 13; })).toContain(message); // wider and higher than the 12 px reserve
    expect(title('Birch', c => { c.lineHeight = 20; })).toContain(message); // the painted lines leave the block
    // A name that pushes the description out of the block does not fit either.
    expect(title('Alder', c => { c.lineHeight = 40; })).toContain('Name of node Alder does not fit its box');
    expect(title('Cedar', c => { c.font = 12; })).toContain('Name of node Cedar does not fit its box'); // 12 px needs a 15 px line, the block holds 14 px
  });
  it('does not measure an empty name', () => {
    const empty = parse('nodes: {a: {label: "", class: router, ports: [p]}, b: {label: "", description: note}}\nlinks: [[a.p, b]]');
    expect(evaluate(makeNetwork(empty), autoLayout(empty).recommended.drawing).errors).toEqual([]);
  });
});
