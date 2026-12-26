import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from '../src/input.js';
import { restoreFinalLayout } from '../src/index.js';
import { autoLayout, evaluate, makeNetwork, renderAutoDrawio, renderAutoSvg, restoreAutoLayout, saveAutoLayout } from '../src/auto/index.js';
import { evaluateSnapshot } from '../src/auto/evaluate.js';
import { snapshotNetwork } from '../src/auto/network.js';
import { compactLabel, labelMark } from '../src/auto/port-label.js';
import { assertPreviousGeometry } from '../src/auto/stability.js';
import { nodeNameFits, portLinesFit, portNameFits } from '../src/auto/name-box.js';
import { sizeOnFace } from '../src/auto/place.js';
import { centredPoints, turnedLabel, visibleTerminal } from '../src/auto/terminal.js';
import { measureText } from '../src/text/index.js';
import type { Body, Caption, Drawing, Network, Terminal, Wire } from '../src/auto/types.js';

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
    expect(compactLabel(pin(9, 700))).toBe(false);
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
    expect(labelMark({ font: 9, weight: 700 })).toEqual({ labelStyle: 'compact' });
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
    expect(() => renderAutoSvg(forged('wide'))).toThrow(`port ${id} labelStyle must be compact or absent`);
    expect(() => assertPreviousGeometry(forged('wide'))).toThrow('labelStyle must be compact');
    expect(() => assertPreviousGeometry(forged('compact'))).not.toThrow();
  });
  it('is refused when it is unknown, also when the network holds the same value', () => {
    const { net: n, drawing: d, errors } = agreed((n, d) => {
      for (const p of [...n.pins, ...d.pins]) if (p.id === 'Birch.spare') Object.assign(p, { labelStyle: 'wide' });
    });
    expect(errors).toEqual(['Missing or invalid port Birch.spare']);
    expect(evaluateSnapshot(n, d).errors).toEqual(errors);
  });
  it('keeps the weight of a marked label in both exports', () => {
    const d = structuredClone(centred), p = d.pins.find(q => q.id === 'Birch.spare')!;
    Object.assign(p, { labelStyle: 'compact', label: { ...p.label!, font: 9, weight: 700 } });
    expect(portGroup(renderAutoSvg(d, 'light'), p.id)).toContain('font-size="9" font-weight="700"');
    const cell = renderAutoDrawio(d, 'light').split('<object').find(c => c.includes('pg-port~Birch~spare'))!;
    expect(cell).toContain('fontStyle=1;');
    expect(cell).not.toContain('fontStyle=0;');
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
    expect(errors.every(e => /^(Name|Lines) of port/.test(e))).toBe(true);
  });
  it('reads the box along the turned text', () => {
    // The same name and box pass or fail by the turn alone.
    const turnedTo = (rotation: -90 | undefined, swap: boolean) => {
      const { errors } = agreed((n, d) => {
        const expected = n.pins.find(p => p.id === 'Alder.quartz-ridge-transit')!, p = d.pins.find(q => q.id === expected.id)!;
        expected.label = { ...expected.label!, font: 8 };
        p.label = { ...expected.label };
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
    // A high box with no recorded turn holds a turned name (an old layout), so only the recorded turn is wrong here.
    expect([turnedTo(undefined, true), turnedTo(-90, true)]).toEqual([false, true]);
  });
  /** A port on the top face of a body, 9 px regular unless `label` says so. */
  const port = (w: number, h: number, label: Partial<Caption>, rest: Partial<Terminal> = {}): Terminal => ({ id: 'a.p', owner: 'a', kind: 'named', active: false,
    side: 'N', x: 0, y: 0, w, h, label: { text: 'p', font: 9, weight: 400, lineHeight: 11, w, h, ...label }, ...rest });
  it('does not apply to the present default style: its reservation comes from the 10 px bold size, as in 0.7.3', () => {
    const saved = readFileSync('test/fixtures/text/wide-colon-name.layout.json', 'utf8');
    const { document, drawing: d } = restoreFinalLayout(saved), p = d.pins[0]!;
    expect(saveAutoLayout(document, d)).toBe(saved);
    expect(saveAutoLayout(document, autoLayout(document).recommended.drawing)).toBe(saved);
    // The known case: 160 colons are wider in 9 px regular than in 10 px bold with its padding.
    expect(measureText(p.label!.text, { fontSize: 9 }).width).toBeGreaterThan(p.w);
    expect(portNameFits(p, 1e-5)).toBe(true);
    // The exception holds for no other style: a marker, another size or another weight.
    expect(portNameFits({ ...p, labelStyle: 'compact' }, 1e-5)).toBe(false);
    expect(portNameFits({ ...p, label: { ...p.label!, font: 9.5 } }, 1e-5)).toBe(false);
    expect([400, 700].map(weight => portNameFits(port(24, 16, { text: 'WWWWWW', weight: weight as 400 | 700 }), 1e-5))).toEqual([true, false]);
  });
  it('compares the text with the visible box, not with the reservation', () => {
    expect(portNameFits(port(24, 16, { text: 'i', w: 24, h: 11 }, { labelStyle: 'compact' }), 1e-5)).toBe(true);
    expect(portNameFits(port(24, 16, { text: 'i', w: 1, h: 11 }, { labelStyle: 'compact' }), 1e-5)).toBe(false);
  });
  it('keeps the whole reservation of a shared compact port', () => {
    const shared = port(60, 16, { w: 24, h: 11 }, { fan: 60 });
    expect(compactLabel(shared)).toBe(true);
    expect(visibleTerminal(shared)).toEqual(shared);
  });
  it('reads one turn in the check and in both exports, also when an old layout records only the box', () => {
    const shown = (t: Terminal) => {
      const body = { id: 'a', kind: 'node', margin: 21, title: { text: '', font: 11, weight: 700, lineHeight: 14, w: 4, h: 1 }, x: -40, y: 21, w: 100, h: 60, titleBox: { x: 0, y: 60, w: 4, h: 1 } } as Body;
      const d: Drawing = { items: [body], pins: [t], links: [], canvas: { x: -60, y: -20, w: 140, h: 120 } };
      return { svg: portGroup(renderAutoSvg(d, 'light'), 'a.p').includes('rotate(-90'), drawio: renderAutoDrawio(d, 'light').includes('horizontal=0'), check: turnedLabel(t),
        errors: evaluate({ items: [body], pins: [t], links: [], peers: [] }, d).errors };
    };
    // Three lines of 11 px across a box of 19 px: turned by the box, and too deep for it.
    expect(shown(port(19, 42, { text: 'i\ni\ni', w: 24, h: 33 }))).toEqual({ svg: true, drawio: true, check: true, errors: ['Lines of port a.p leave its box'] });
    // An old bold name that stands turned in its box.
    expect(shown(port(19, 42, { text: 'WWW', font: 10, weight: 700, lineHeight: 13, w: 38, h: 13 }))).toEqual({ svg: true, drawio: true, check: true, errors: [] });
    expect(shown(port(38, 42, { text: 'WWW', font: 10, weight: 700, lineHeight: 13, w: 38, h: 13 }))).toEqual({ svg: false, drawio: false, check: false, errors: [] });
  });
  it('refuses a stored line step that puts a line outside the box', () => {
    const lines = (lineHeight: number, rest: Partial<Caption> = {}) => portLinesFit(port(24, 42, { text: 'i\ni\ni', w: 24, h: 33, lineHeight, ...rest }), 1e-5);
    expect([lines(11), lines(30)]).toEqual([true, false]);
    expect([lines(13, { font: 10, weight: 700, h: 39 }), lines(30, { font: 10, weight: 700, h: 39 })]).toEqual([true, false]);
    const { errors } = agreed((n, d) => {
      for (const p of [...n.pins, ...d.pins]) if (p.id === 'Birch.up') p.label = { ...p.label!, lineHeight: 30 };
    });
    expect(errors).toEqual(['Lines of port Birch.up leave its box']);
    // The title of an old layout has no content style: its lines are centred in the title box.
    const old = (lineHeight: number) => nodeNameFits({ id: 'a', kind: 'node', margin: 0, x: 0, y: 0, w: 60, h: 60,
      title: { text: 'a\nb', font: 12, weight: 700, lineHeight, w: 13, h: 30 }, titleBox: { x: 20, y: 15, w: 13, h: 30 } }, 1e-5);
    expect([old(15), old(40), old(-40), old(-1)]).toEqual([true, false, false, false]);
  });
  it('refuses a line step that is not a finite positive number, on a port and in an old title', () => {
    const doc = parse(JSON.stringify({ nodes: { a: { ports: [{ name: 'p', label: 'i\ni\ni' }] } }, links: [] }));
    const n = makeNetwork(doc), d = structuredClone(autoLayout(doc).recommended.drawing);
    expect(evaluate(n, d).errors).toEqual([]);
    for (const step of [-40, -1, 0, NaN, Infinity]) {
      for (const p of [...n.pins, ...d.pins]) p.label = { ...p.label!, lineHeight: step };
      // NaN never equals the network, so there the comparison refuses the port first.
      const expected = [Number.isNaN(step) ? 'Missing or invalid port a.p' : 'Lines of port a.p leave its box'];
      expect([step, evaluate(n, d).errors]).toEqual([step, expected]);
      expect([step, evaluateSnapshot(n, d).errors]).toEqual([step, expected]);
      expect(portLinesFit(d.pins[0]!, 1e-5)).toBe(false);
    }
  });
  it('refuses a line step below the measured line, also in a tall box', () => {
    const measured = (font: number, weight: 400 | 700) => measureText('', { fontSize: font, weight }).lineHeight;
    for (const [font, weight] of [[9, 400], [10, 700], [16, 400], [72, 400]] as const) {
      const step = measured(font, weight), fits = (lineHeight: number) => portLinesFit(port(300, 300, { text: 'g\n\u00d9', font, weight, w: 300, h: 300, lineHeight }, { labelStyle: 'compact' }), 1e-5);
      expect([font, fits(step), fits(step - 1), fits(1)]).toEqual([font, true, false, false]);
    }
    const title = (lineHeight: number) => nodeNameFits({ id: 'a', kind: 'node', contentStyle: 'stacked', margin: 0, x: 0, y: 0, w: 200, h: 200,
      title: { text: 'g\n\u00d9', font: 16, weight: 700, lineHeight, w: 100, h: 150 }, titleBox: { x: 20, y: 15, w: 100, h: 150 } }, 1e-5);
    expect([title(20), title(19), title(1)]).toEqual([true, false, false]);
  });
  it('checks the lower edge of the last line', () => {
    // A step of 10 px starts one line of 10.94 px lower in its box of 11 px.
    expect(portLinesFit(port(24, 16, { w: 24, h: 11, lineHeight: 10 }), 1e-5)).toBe(false);
  });
  it('reads an unrecorded turn from the visible box, with half a pixel of tolerance', () => {
    const bold = (w: number) => turnedLabel(port(19, 42, { text: 'WWW', font: 10, weight: 700, lineHeight: 13, w, h: 13 }));
    expect([bold(19.5), bold(19.501)]).toEqual([false, true]);
    // The reservation is higher than wide, but the visible box of the short label is not.
    const short = port(19, 42, { w: 24, h: 11 });
    expect(visibleTerminal(short)).toMatchObject({ w: 19, h: 11 });
    expect(turnedLabel(short)).toBe(false);
  });
  it('does not check the tooltip of a dot', () => {
    const plain = parse('nodes: {a: {}, b: {}}\nlinks: [[a, b]]'), n = makeNetwork(plain), d = structuredClone(autoLayout(plain).recommended.drawing);
    for (const p of [...n.pins, ...d.pins]) p.label = { text: 'Tooltip', font: 16, weight: 400, lineHeight: 20, w: 60, h: 20 };
    expect(evaluate(n, d).errors).toEqual([]);
    expect(renderAutoSvg(d, 'light')).toContain('<title>Tooltip</title>');
  });
  it('runs in snapshot mode too', () => {
    const { net: n, drawing: d } = agreed((n, d) => {
      for (const p of [...n.pins, ...d.pins]) if (p.id === 'Birch.spare') p.label = { ...p.label!, font: 40 };
      for (const b of [...n.items, ...d.items]) if (b.id === 'Birch') b.title.font = 13;
    });
    expect(evaluateSnapshot(n, d).errors).toEqual(['Name of node Birch does not fit its box', 'Name of port Birch.spare does not fit its box',
      'Lines of port Birch.spare leave its box']);
  });
  it('starts the name of a card at its inset', () => {
    const width = measureText('Alder', { fontSize: 11, weight: 700 }).width;
    const card = (spare: number) => nodeNameFits({ id: 'a', kind: 'node', contentStyle: 'card', margin: 0, x: 0, y: 0, w: 100, h: 60,
      title: { text: 'Alder', font: 11, weight: 700, lineHeight: 14, w: width + spare, h: 14 }, titleBox: { x: 20, y: 15, w: width + spare, h: 14 } }, 1e-5);
    expect([card(1), card(2)]).toEqual([false, true]);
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
    // One pixel more leaves the name inside the block, but not the description under it.
    expect(title('Alder', c => { c.lineHeight++; })).toEqual(['Name of node Alder does not fit its box']);
    expect(title('Cedar', c => { c.font = 12; })).toContain('Name of node Cedar does not fit its box'); // 12 px needs a 15 px line, the block holds 14 px
  });
  it('does not measure an empty name', () => {
    const empty = parse('nodes: {a: {label: "", class: router, ports: [p]}, b: {label: "", description: note}}\nlinks: [[a.p, b]]');
    expect(evaluate(makeNetwork(empty), autoLayout(empty).recommended.drawing).errors).toEqual([]);
  });
});
