import { readFileSync } from 'node:fs';
import { DOMParser } from '@xmldom/xmldom';
import type { Element as XmlElement } from '@xmldom/xmldom';
import { describe, expect, it } from 'vitest';
import { autoLayout, evaluate, makeNetwork, renderAutoDrawio, renderAutoSvg, restoreAutoLayout, saveAutoLayout } from '../src/auto/index.js';
import { digest } from '../src/auto/digest.js';
import { snapshotNetwork } from '../src/auto/network.js';
import { sharedHubTrials } from '../src/auto/shared-hubs.js';
import { center, sizeOnFace } from '../src/auto/place.js';
import { turnedLabel, visibleTerminal } from '../src/auto/terminal.js';
import { parse } from '../src/input.js';
import { layout, restoreFinalLayout, score, serializeLayoutModel } from '../src/index.js';
import type { InputDocument } from '../src/schema.js';
import { measureText } from '../src/text/index.js';
import type { Drawing, Terminal } from '../src/auto/types.js';

const file = 'goldens/synthetic/a-class-sets-the-size-of-names.yaml';
const source = readFileSync(file, 'utf8'), doc = parse(source);
const result = autoLayout(doc), drawing = result.recommended.drawing;
const body = (d: Drawing, id: string) => d.items.find(b => b.id === id)!;
const pin = (d: Drawing, id: string) => d.pins.find(p => p.id === id)!;
const sorted = (v: unknown): unknown => Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sorted((v as Record<string, unknown>)[k])])) : v;
/** A saved layout with an edited drawing and a matching geometry digest. */
const resign = (saved: string, edit: (s: { document: InputDocument; drawing: Drawing; topology: string; geometry: string }) => void) => {
  const copy = JSON.parse(saved);
  edit(copy);
  return JSON.stringify({ ...copy, topology: digest(copy.document), geometry: digest(copy.drawing) });
};

/** The port names of both exports: text, font, box and turn, by port id. */
function exported(d: Drawing) {
  const elements = (xml: string, name: string) => Array.from(new DOMParser().parseFromString(xml, 'text/xml').getElementsByTagName(name)) as XmlElement[];
  const svg = new Map(elements(renderAutoSvg(d, 'light'), 'g').filter(g => g.getAttribute('data-pg-kind') === 'port' && g.getAttribute('data-kind') === 'named').map(g => {
    const [rect] = Array.from(g.getElementsByTagName('rect')), [text] = Array.from(g.getElementsByTagName('text'));
    return [g.getAttribute('data-id')!, { text: Array.from(text!.getElementsByTagName('tspan')).map(t => t.textContent).join('\n'),
      font: Number(text!.getAttribute('font-size')), bold: text!.getAttribute('font-weight') === '700',
      w: Number(rect!.getAttribute('width')), h: Number(rect!.getAttribute('height')), turned: text!.hasAttribute('transform') }] as const;
  }));
  const drawio = new Map(elements(renderAutoDrawio(d, 'light'), 'object').filter(o => o.getAttribute('pg-kind') === 'port').map(o => {
    const cell = o.getElementsByTagName('mxCell')[0]!, box = o.getElementsByTagName('mxGeometry')[0]!;
    const style = Object.fromEntries(cell.getAttribute('style')!.split(';').map(s => s.split('=') as [string, string]));
    return [o.getAttribute('pg-id')!.replace(':', '.'), { text: o.getAttribute('label')!, font: Number(style.fontSize), bold: style.fontStyle === '1',
      w: Number(box.getAttribute('width')), h: Number(box.getAttribute('height')), turned: style.horizontal === '0' }] as const;
  }));
  return { svg, drawio };
}
function expectEqualExports(d: Drawing) {
  const { svg, drawio } = exported(d), names = d.pins.filter(p => p.kind === 'named');
  expect(svg.size).toBe(names.length);
  expect(Object.fromEntries(drawio)).toEqual(Object.fromEntries(svg));
  for (const p of names) {
    const box = visibleTerminal(p);
    expect(svg.get(p.id)).toMatchObject({ text: p.label!.text, font: p.label!.font, turned: turnedLabel(p) });
    expect([svg.get(p.id)!.w, svg.get(p.id)!.h]).toEqual([box.w, box.h]);
  }
}

describe('text sizes from classes', () => {
  it('reach the names of the drawing, and only the names that a class sizes', () => {
    expect(['Ash', 'Elm', 'Oak', 'Fir'].map(id => body(drawing, id).title.font)).toEqual([14, 22, 11, 11]);
    expect(body(drawing, 'Ash').description!.font).toBe(9);
    expect(['Ash.quartz-ridge-transit', 'Ash.spare', 'Elm.north', 'Ash.small', 'Oak.a'].map(id => pin(drawing, id).label!.font)).toEqual([16, 16, 16, 9, 9]);
    expect(['Ash.spare', 'Ash.small'].map(id => pin(drawing, id).labelStyle)).toEqual(['compact', undefined]);
    expect(pin(drawing, 'Ash.small').fan).toBe(9);
    expect(evaluate(makeNetwork(doc), drawing).errors).toEqual([]);
    expectEqualExports(drawing);
  });
  it('give the drawing of today when they equal the defaults', () => {
    const plain = parse(source.replace(/fontSize: (14|22)/g, 'fontSize: 11').replace('fontSize: 16', 'fontSize: 9'));
    const without = parse(source.replace(/classes:\n( {2}.*\n)+?(?=nodes:)/, ''));
    expect(without.classes).toBeUndefined();
    const a = autoLayout(plain).recommended.drawing, b = autoLayout(without).recommended.drawing;
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect([renderAutoSvg(a), renderAutoDrawio(a)]).toEqual([renderAutoSvg(b), renderAutoDrawio(b)]);
  });
  it('reserve the measured text, and never less than the default', () => {
    const names = ['a', 'WWWWMMMM', 'quartz-ridge-transit', ':'.repeat(160), 'two\nlines', 'Ж漢'];
    const at = (size?: number) => makeNetwork({ portograf: 1, groups: {}, links: [], ...(size ? { classes: { n: { title: { fontSize: size }, portLabel: { fontSize: size } } } } : {}),
      nodes: Object.fromEntries(names.map((label, i) => ['n' + i, { group: '', class: 'n', label, ports: [{ name: 'p', label }] }])) });
    const base = at();
    for (const size of [6, 8, 10, 12, 16, 24, 72]) {
      const net = at(size);
      net.pins.forEach((p, i) => {
        const text = measureText(p.label!.text, { fontSize: size });
        expect(p.label!.font).toBe(size);
        expect(p.w).toBeGreaterThanOrEqual(Math.max(text.width, base.pins[i]!.w));
        expect(p.h).toBeGreaterThanOrEqual(Math.max(text.height, base.pins[i]!.h));
        expect(p.label!.w).toBeGreaterThanOrEqual(text.width);
      });
      net.items.forEach((b, i) => {
        expect(b.title.font).toBe(size);
        expect(b.title.w).toBeGreaterThanOrEqual(Math.max(measureText(b.title.text, { fontSize: size, weight: 700 }).width, base.items[i]!.title.w));
        expect(b.title.h).toBeGreaterThanOrEqual(Math.max(measureText(b.title.text, { fontSize: size, weight: 700 }).height, base.items[i]!.title.h));
      });
    }
    // 10 px regular needs no more room than the 10 px bold size that is reserved today.
    expect(at(10).pins.map(p => [p.w, p.h]).slice(0, 3)).toEqual(base.pins.map(p => [p.w, p.h]).slice(0, 3));
  });
  it('break a long name at the same words at each size', () => {
    const wrapped = parse(readFileSync('goldens/synthetic/a-large-name-wraps-at-the-same-words.yaml', 'utf8'));
    const [first, second] = makeNetwork(wrapped).items;
    expect(second!.title.text).toBe(first!.title.text);
    expect(first!.title.text.split('\n').length).toBeGreaterThan(1);
    expect([first!.title.font, second!.title.font]).toEqual([11, 20]);
    expect(second!.title.w).toBeGreaterThan(first!.title.w);
  });
  for (const content of ['stacked', 'card'] as const) for (const size of [6, 16, 24, 72]) it(`lay out ${content} nodes with icons, descriptions, shared and idle ports at ${size} px`, () => {
    const d = parse(source.replace('classes:', `sheet: {nodeContent: ${content}}\nclasses:`).replace(/fontSize: \d+/g, 'fontSize: ' + size));
    const { recommended, alternatives } = autoLayout(d);
    for (const c of [recommended, ...alternatives]) expect(score({ document: d, drawing: c.drawing }).errors).toEqual([]);
    expectEqualExports(recommended.drawing);
    const saved = saveAutoLayout(d, recommended.drawing);
    expect(saveAutoLayout(d, restoreAutoLayout(d, saved))).toBe(saved);
  });
  it('keep turned names equal in both exports', () => {
    const turned = [result.recommended, ...result.alternatives].find(c => c.drawing.pins.some(p => p.labelStyle && p.textRotation === -90))!;
    expect(turned).toBeDefined();
    expectEqualExports(turned.drawing);
  });
});

describe('the special starts with text sizes', () => {
  const sized = (d: InputDocument, size: number) => {
    const copy = structuredClone(d);
    copy.classes = { sized: { title: { fontSize: size }, portLabel: { fontSize: size } } };
    for (const n of Object.values(copy.nodes)) n.class = [n.class, 'sized'].filter(Boolean).join(' ');
    return copy;
  };
  it('lays out a fabric', () => {
    const fabric = sized(parse(readFileSync('goldens/fabric/s02-l04-h1-ebgp.yaml', 'utf8')), 16);
    const { recommended } = autoLayout(fabric);
    expect(score({ document: fabric, drawing: recommended.drawing }).errors).toEqual([]);
    expect(recommended.drawing.items.filter(b => b.kind === 'node').every(b => b.title.font === 16)).toBe(true);
  });
  it('lays out shared hubs with named ports', () => {
    const nodes: InputDocument['nodes'] = {}, links: InputDocument['links'] = [];
    for (const hub of ['north', 'south']) nodes[hub] = { group: '', ports: Array.from({ length: 6 }, (_, i) => ({ name: 'p' + i })) };
    for (let i = 0; i < 6; i++) {
      nodes['unit' + i] = { group: '', ports: [{ name: 'up' }, { name: 'down' }, { name: 'spare' }] };
      links.push({ from: { node: 'unit' + i, port: 'up', ordinal: 1 }, to: { node: 'north', port: 'p' + i, ordinal: 1 } },
        { from: { node: 'unit' + i, port: 'down', ordinal: 1 }, to: { node: 'south', port: 'p' + i, ordinal: 1 } });
    }
    const count = (d: InputDocument) => {
      const net = makeNetwork(d), trials = sharedHubTrials(net).map(trial => trial()).filter(t => t !== undefined);
      for (const t of trials) expect(evaluate(net, t).errors).toEqual([]);
      return trials.length;
    };
    const plain: InputDocument = { portograf: 1, groups: {}, nodes, links };
    expect(count(plain)).toBeGreaterThan(0);
    for (const size of [16, 24]) expect(count(sized(plain, size))).toBe(count(plain));
  });
});

describe('replay with text sizes', () => {
  const saved = saveAutoLayout(doc, drawing);
  it('restores with the input, on its own and with sorted keys', () => {
    expect(restoreAutoLayout(doc, saved)).toEqual(drawing);
    expect(serializeLayoutModel(restoreFinalLayout(saved))).toBe(saved);
    const reordered = JSON.stringify(sorted(JSON.parse(saved)));
    expect(restoreFinalLayout(reordered).drawing).toEqual(drawing);
  });
  it('names the first input path that differs', () => {
    const with14 = parse(source.replace('fontSize: 16', 'fontSize: 14'));
    expect(() => restoreAutoLayout(with14, saved)).toThrow(
      'Saved layout belongs to a different topology: $.classes.provider.portLabel.fontSize is 16 in the saved layout and 14 in the input');
    expect(() => restoreAutoLayout(parse(source.replace('  huge:', '  other: { line: dotted }\n  huge:')), saved)).toThrow('$.classes.other is absent in the saved layout and a map in the input');
    const damaged = JSON.stringify({ ...JSON.parse(saved), topology: digest('x') });
    expect(() => restoreAutoLayout(doc, damaged)).toThrow('Saved layout belongs to a different topology: its topology digest is damaged or modified');
  });
  it('names the object and the field that the input sizes in another way', () => {
    const message = (edit: (d: Drawing) => void) => { try { restoreAutoLayout(doc, resign(saved, s => edit(s.drawing))); return 'restored'; } catch (e) { return (e as Error).message; } };
    expect(message(d => { pin(d, 'Ash.spare').label!.font = 9; })).toContain('Invalid saved geometry: port Ash.spare label.font is 9 in the drawing, and the input gives 16; Missing or invalid port Ash.spare');
    expect(message(d => { delete pin(d, 'Elm.north').labelStyle; })).toContain('port Elm.north labelStyle is absent in the drawing, and the input gives "compact"');
    expect(message(d => { body(d, 'Elm').title.font = 11; })).toContain('node Elm title.font is 11 in the drawing, and the input gives 22');
    expect(message(d => { pin(d, 'Ash.spare').w++; })).toMatch(/port Ash\.spare [wh] is/);
    // Damage that no measured field shows keeps the plain error.
    expect(message(d => { d.links[0]!.points[0]!.x += 9; })).toMatch(/^Invalid saved geometry: Missing or misattached link/);
  });
  it('never reads a sized topology as an old style', () => {
    const old = JSON.parse(readFileSync('test/fixtures/text/bold-pills.layout.json', 'utf8'));
    old.document.classes = { router: { portLabel: { fontSize: 16 } } };
    const net = snapshotNetwork(old.document, old.drawing);
    expect(net.pins.find(p => p.id === 'core.uplink')!.label).toMatchObject({ font: 16, weight: 400 });
    expect(net.pins.find(p => p.id === 'edge.a')!.label).toMatchObject({ font: 9, weight: 400 });
    const plain = structuredClone(drawing);
    for (const b of plain.items) { delete b.contentStyle; b.title.font = 12; }
    expect(snapshotNetwork(doc, plain).items.find(b => b.id === 'Ash')!.title.font).toBe(14);
  });
});

describe('a previous drawing after a change of a size', () => {
  const old = parse(source.replace(/fontSize: 16/, 'fontSize: 9')), previous = serializeLayoutModel(layout(old));
  it('is still a reference for the new layout', () => {
    const next = autoLayout(doc, { previous }).recommended.drawing;
    expect(score({ document: doc, drawing: next }).errors).toEqual([]);
    expect(pin(next, 'Ash.spare').label!.font).toBe(16);
  });
  it('records why its routes do not survive', () => {
    const fewer = { ...doc, links: doc.links.slice(0, -1) };
    const { refused } = autoLayout(fewer, { previous });
    const reasons = refused.filter(r => r.errors[0]!.startsWith('Surviving routes: '));
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toMatchObject({ engine: 'general', variant: -1 });
    // Without a change of size the same routes survive, and no refusal is recorded.
    const same = autoLayout({ ...old, links: old.links.slice(0, -1) }, { previous });
    expect(same.refused.filter(r => r.errors[0]!.startsWith('Surviving routes: '))).toEqual([]);
  });
});

it('places a sized name on each face with the box of its turn', () => {
  const net = makeNetwork(doc), p = net.pins.find(q => q.id === 'Ash.quartz-ridge-transit')!;
  for (const side of ['N', 'E', 'S', 'W'] as const) for (const outward of [false, true]) {
    const size = sizeOnFace(p, side, outward), t = { ...p, ...size, side, x: 0, y: 0 } as Terminal, box = visibleTerminal(t);
    const text = measureText(p.label!.text, { fontSize: 16 });
    const [along, across] = size.textRotation ? [box.h, box.w] : [box.w, box.h];
    expect(along).toBeGreaterThanOrEqual(text.width);
    expect(across).toBeGreaterThanOrEqual(text.height);
    expect(center(box)).toEqual(center(t));
  }
});
