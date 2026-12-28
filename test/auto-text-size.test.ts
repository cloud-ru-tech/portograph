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

/** Where both exports paint each line of a name: the first baseline from the centre of a port box or from the top of
 * a node, and the step between the lines. draw.io 33.0.6 paints plain text in this way, measured in its own SVG export:
 * the step is `round(1.2 size)`, and each spacing is cut to a whole number. A port and a node name are centred, and move
 * by half of the top spacing less half of the bottom one. An `offset` of a cell that is not relative moves its text
 * only. */
function paintedLines(d: Drawing) {
  const all = (xml: string, name: string) => Array.from(new DOMParser().parseFromString(xml, 'text/xml').getElementsByTagName(name)) as XmlElement[];
  const n = (e: XmlElement, key: string) => Number(e.getAttribute(key) ?? 0), svg = new Map<string, number[]>(), drawio = new Map<string, number[]>();
  const sideways = { svg: new Map<string, number>(), drawio: new Map<string, number>() }; // the anchor of a node name from the left side
  for (const g of all(renderAutoSvg(d, 'light'), 'g')) {
    const kind = g.getAttribute('data-pg-kind')!, box = g.getElementsByTagName('rect')[0], text = g.getElementsByTagName('text')[0];
    if (!['node', 'port'].includes(kind) || !box || !text) continue;
    const y = n(box, 'y') + (kind === 'port' ? n(box, 'height') / 2 : 0);
    if (kind === 'node') sideways.svg.set(g.getAttribute('data-id')!, n(text.getElementsByTagName('tspan')[0]! as XmlElement, 'x') - n(box, 'x'));
    // A turned port turns around the centre of its box, so its lines are as far from the centre as upright ones.
    svg.set(kind + ' ' + g.getAttribute('data-id')!, Array.from(text.getElementsByTagName('tspan')).map(t => n(t as XmlElement, 'y') - y));
  }
  for (const o of all(renderAutoDrawio(d, 'light'), 'object')) {
    const kind = o.getAttribute('pg-kind')!;
    if (kind !== 'node' && kind !== 'port') continue;
    const style = Object.fromEntries(o.getElementsByTagName('mxCell')[0]!.getAttribute('style')!.split(';').map(part => part.split('=') as [string, string]));
    const size = Number(style.fontSize), step = Math.round(1.2 * size), lines = o.getAttribute('label')!.split('\n');
    const [top, bottom] = [Math.trunc(Number(style.spacingTop ?? 0)), Math.trunc(Number(style.spacingBottom ?? 0))];
    const geometry = o.getElementsByTagName('mxGeometry')[0]!, offset = geometry.getElementsByTagName('mxPoint')[0];
    const centred = (top - bottom) / 2 + size - 1 - (size + (lines.length - 1) * step) / 2;
    const first = kind === 'port' ? centred : n(geometry, 'height') / 2 + centred + (offset ? n(offset, 'y') : 0);
    if (kind === 'node') {
      const [left, right] = [Math.trunc(Number(style.spacingLeft)), Math.trunc(Number(style.spacingRight))];
      sideways.drawio.set(o.getAttribute('pg-id')!, (style.align === 'left' ? left : (left + n(geometry, 'width') - right) / 2) + (offset ? n(offset, 'x') : 0));
    }
    drawio.set(kind + ' ' + o.getAttribute('pg-id')!.replace(':', '.'), lines.map((_, i) => first + i * step));
  }
  return { svg, drawio, sideways };
}
/** One label of draw.io has its own line step, so only the middle of the lines agrees: line `i` of `n` differs by its distance
 * from the middle times the difference of the steps. draw.io also moves each shape, and no text, by 0.5 px: a middle that is
 * 0 to 0.5 px low is at most 0.5 px off in both views. */
function expectSameMiddle(d: Drawing, ids: string[]) {
  const { svg, drawio, sideways } = paintedLines(d);
  expect(sideways.svg.size).toBeGreaterThan(0);
  for (const [id, x] of sideways.svg) expect(sideways.drawio.get(id)! - x).toBeCloseTo(0.25, 2);
  for (const id of ids) {
    const n = svg.get(id)!.length, name = id.startsWith('node ') ? body(d, id.slice(5)).title : pin(d, id.slice(5)).label!, size = name.font;
    const step = measureText('', { fontSize: size, weight: name.weight }).lineHeight;
    expect(name.lineHeight).toBe(step);
    expect(drawio.get(id)).toHaveLength(n);
    if (n > 1) expect(svg.get(id)![1]! - svg.get(id)![0]!).toBeCloseTo(step, 2);
    svg.get(id)!.forEach((y, i) => {
      const steps = (i - (n - 1) / 2) * (step - Math.round(size * 1.2)), off = drawio.get(id)![i]! - y;
      expect(off + steps).toBeGreaterThan(-1e-3);
      expect(off + steps).toBeLessThan(0.5 + 1e-3);
      expect(Math.abs(off)).toBeLessThan(0.5 + (n - 1) / 2 * (step - Math.round(size * 1.2)) + 1e-3);
    });
  }
}
const manyLines = (size: number, content: string) => parse(`portograph: 3
sheet: {nodeContent: ${content}}
classes: {z: {title: {fontSize: ${size}}, portLabel: {fontSize: ${size}}}}
groups: {}
nodes:
  n: {class: z, icon: router, description: hey, label: "Alder\\nTwo\\nThree", ports: [{name: a, label: "Fox\\nDog\\nCat"}, {name: b, label: one}, {name: c, label: "red\\nblue"}, spare]}
  m: {class: z, label: "Two\\nlines", ports: [{name: a, label: "up\\ndown"}, {name: b, label: x}, c]}
  o: {class: z, label: One}
links: [[n.a, m.a], [n.b, m.b], [n.c, m.c], [n.b, o]]
`);

describe('the lines of a sized name', () => {
  const ids = (d: Drawing) => [...d.items.filter(b => b.kind === 'node').map(b => 'node ' + b.id), ...d.pins.filter(p => p.kind === 'named').map(p => 'port ' + p.id)];
  for (const content of ['stacked', 'card']) for (const size of [6, 8, 10, 13, 16, 17, 72]) it(`have the same middle in both exports: ${content}, ${size} px`, () => {
    const { recommended, alternatives } = autoLayout(manyLines(size, content));
    const turned = alternatives.find(c => c.drawing.pins.some(p => p.textRotation === -90 && p.label!.text.includes('\n')));
    expect(turned ?? recommended).toBeDefined();
    for (const c of [recommended, ...(turned ? [turned] : [])]) expectSameMiddle(c.drawing, ids(c.drawing));
  });
  // The lowest and the highest ink of the two lines, in 2048 units of Verdana regular and bold: `g` and `Ù`.
  for (const size of [16, 72]) it(`do not touch in the SVG at ${size} px`, () => {
    const low = 423 / 2048 * size, high = 2049 / 2048 * size;
    const { recommended, alternatives } = autoLayout(parse(`classes: {z: {title: {fontSize: ${size}}, portLabel: {fontSize: ${size}}}}
nodes:
  n: {class: z, label: "g\\nÙ", ports: [{name: a, label: "g\\nÙ"}, {name: b, label: "g\\nÙg\\nÙ"}]}
  m: {class: z, label: "g\\nÙ", ports: [{name: a, label: "g\\nÙ"}, {name: b, label: "g\\nÙ"}]}
links: [[n.a, m.a], [n.b, m.b]]
`)), drawings = [recommended, ...alternatives].map(c => c.drawing);
    for (const rotation of [undefined, -90]) expect(drawings.some(d => d.pins.some(p => p.textRotation === rotation))).toBe(true);
    for (const d of drawings) for (const [name, lines] of paintedLines(d).svg) {
      expect([name, lines.length > 1]).toEqual([name, true]);
      for (let i = 1; i < lines.length; i++) expect(lines[i]! - high).toBeGreaterThan(lines[i - 1]! + low);
    }
  });
  it('have turned samples', () => {
    const { recommended, alternatives } = autoLayout(manyLines(16, 'stacked'));
    expect([recommended, ...alternatives].some(c => c.drawing.pins.some(p => p.textRotation === -90 && p.label!.text.includes('\n')))).toBe(true);
  });
  it('keep the default step and the default bytes at the default size', () => {
    const names = makeNetwork(manyLines(9, 'stacked')).pins.filter(p => p.kind === 'named');
    expect(names.map(p => p.label!.lineHeight)).toEqual(names.map(() => 11));
    expect(makeNetwork(manyLines(11, 'stacked')).items.map(b => b.title.lineHeight)).toEqual([14, 14, 14]);
    expect(renderAutoDrawio(autoLayout(manyLines(11, 'stacked')).recommended.drawing)).not.toMatch(/pg-kind="node"[^>]*><mxCell[^>]*><mxGeometry[^>]*><mxPoint/);
  });
});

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
        expect(p.label!.lineHeight).toBe(text.lineHeight);
        // The clearance of the default reservation: 4 px of the caption and 5 px in the width, 3 px in the height.
        expect(p.w).toBe(Math.max(base.pins[i]!.w, Math.ceil(text.width) + 9));
        expect(p.h).toBe(Math.max(base.pins[i]!.h, text.height + 3));
        expect(p.label!.w).toBeGreaterThanOrEqual(text.width);
      });
      net.items.forEach((b, i) => {
        expect(b.title.font).toBe(size);
        expect(b.title.w).toBeGreaterThanOrEqual(Math.max(measureText(b.title.text, { fontSize: size, weight: 700 }).width, base.items[i]!.title.w));
        const text = measureText(b.title.text, { fontSize: size, weight: 700 });
        expect(b.title.lineHeight).toBe(text.lineHeight);
        expect(b.title.h).toBeGreaterThanOrEqual(Math.max(text.height, base.items[i]!.title.h));
      });
    }
    // 10 px regular needs no more room than the 10 px bold size that is reserved today.
    expect(at(10).pins.map(p => [p.w, p.h]).slice(0, 3)).toEqual(base.pins.map(p => [p.w, p.h]).slice(0, 3));
  });
  for (const content of ['stacked', 'card']) it(`never make a ${content} node smaller than the default does`, () => {
    const at = (size?: number) => makeNetwork(parse(`portograph: 3
sheet: {nodeContent: ${content}}
${size ? `classes: {z: {title: {fontSize: ${size}}}}` : ''}
groups: {}
nodes:
  icon: {class: z, icon: router}
  text: {class: z, description: hey}
  both: {class: z, icon: router, description: "hey\\nyou"}
  lines: {class: z, icon: router, description: hey, label: "one\\ntwo\\nthree"}
  none: {class: z, icon: router, description: hey, label: ""}
links: []
`)).items;
    const base = at();
    for (const size of [6, 7, 8, 9, 10, 12, 13, 14, 16]) at(size).forEach((b, i) => {
      for (const [now, before] of [[b, base[i]!], [b.title, base[i]!.title]] as const) {
        expect([b.id, size, now.w >= before.w, now.h >= before.h]).toEqual([b.id, size, true, true]);
      }
    });
    expect(at(6).map(b => [b.w, b.h])).toEqual(base.map(b => [b.w, b.h]));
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
    expect(() => restoreAutoLayout(parse(source.replace('  huge:', '  other: { line: dotted }\n  huge:')), saved)).toThrow(/: \$\.classes\.other differs\. Run portograph layout again\.$/);
    const damaged = JSON.stringify({ ...JSON.parse(saved), topology: digest('x') });
    expect(() => restoreAutoLayout(doc, damaged)).toThrow('The topology digest of the saved layout is damaged or modified. Run portograph layout again.');
  });
  it('names the object and the field that the input sizes in another way', () => {
    const message = (edit: (d: Drawing) => void) => { try { restoreAutoLayout(doc, resign(saved, s => edit(s.drawing))); return 'restored'; } catch (e) { return (e as Error).message; } };
    expect(message(d => { pin(d, 'Ash.spare').label!.font = 9; })).toContain('Invalid saved geometry: port Ash.spare label.font is 9 in the drawing and must be 16');
    expect(message(d => { delete pin(d, 'Elm.north').labelStyle; })).toContain('port Elm.north labelStyle is absent in the drawing and must be compact');
    expect(message(d => { body(d, 'Elm').title.font = 11; })).toContain('node Elm title.font is 11 in the drawing and must be 22');
    expect(message(d => { pin(d, 'Ash.spare').w++; })).toMatch(/port Ash\.spare w is \d+ in the drawing and must be \d+/);
    expect(message(d => { pin(d, 'Ash.spare').label!.text = 'private words'; })).toMatch(/port Ash\.spare label\.text differs$/);
    expect(message(d => { pin(d, 'Ash.spare').class = 'private words'; })).toMatch(/port Ash\.spare class differs$/);
    expect(message(d => { pin(d, 'Ash.spare').label!.font = 'private words' as unknown as number; })).toMatch(/port Ash\.spare label must be a valid caption$/);
    expect(message(d => { body(d, 'Ash').description!.text = 'private words'; })).toMatch(/node Ash description\.text differs$/);
    expect(message(d => { body(d, 'Ash').icon = 'private words'; })).toMatch(/node Ash icon differs$/);
    expect(message(d => { d.pins.splice(d.pins.findIndex(p => p.id === 'Ash.spare'), 1); })).toMatch(/port Ash\.spare is absent in the drawing$/);
    expect(message(d => { d.items.splice(d.items.findIndex(p => p.id === 'Ash'), 1); })).toMatch(/node Ash is absent in the drawing$/);
    // Damage that no measured field shows keeps the plain error.
    expect(message(d => { d.links[0]!.points[0]!.x += 9; })).toMatch(/^Invalid saved geometry: Missing or misattached link/);
  });
  it('names the turn of an upright and of a turned port', () => {
    const turned = [result.recommended, ...result.alternatives].find(c => c.drawing.pins.some(p => p.labelStyle && p.textRotation === -90))!.drawing;
    const message = (d: Drawing, find: (p: Terminal) => boolean, edit: (p: Terminal) => void) => {
      const id = d.pins.find(find)!.id;
      try { restoreAutoLayout(doc, resign(saveAutoLayout(doc, d), s => edit(pin(s.drawing, id)))); return 'restored'; } catch (e) { return (e as Error).message.replace(id, 'P'); }
    };
    const wrong = (p: Terminal) => { (p as { textRotation?: number }).textRotation = 90; };
    const upright = (p: Terminal) => p.kind === 'named' && !!p.labelStyle && p.textRotation === undefined && (p.side === 'E' || p.side === 'W');
    expect(message(drawing, upright, wrong)).toContain('port P textRotation must be -90 or absent');
    expect(message(turned, p => p.labelStyle !== undefined && p.textRotation === -90, wrong)).toContain('port P textRotation must be -90 or absent');
    // A right turn is not a difference: another damaged field is named.
    expect(message(turned, p => p.labelStyle !== undefined && p.textRotation === -90, p => { p.label!.font = 9; })).toContain('port P label.font is 9 in the drawing and must be 16');
    expect(message(turned, p => p.labelStyle !== undefined && p.textRotation === -90, p => { p.h++; })).toMatch(/port P h is \d+ in the drawing/);
  });
  it('prints no author text and no control character of a changed or damaged input', () => {
    const own = { ...doc, meta: { owner: 'private words', fontSize: 5 }, css: '.x { fill: red }' };
    const text = saveAutoLayout(own, drawing);
    const message = (now: InputDocument, edit: (document: Record<string, unknown>) => void = () => undefined, topology?: string) => {
      const copy = JSON.parse(text);
      edit(copy.document);
      if (topology) copy.topology = topology;
      try { restoreAutoLayout(now, JSON.stringify(copy)); return 'restored'; } catch (e) { return (e as Error).message.replace(/\. Run portograph layout again\.$/, ''); }
    };
    const prefix = 'Saved layout belongs to a different topology: ';
    expect(message({ ...own, meta: { owner: 'other words', fontSize: 5 } })).toBe(prefix + '$.meta.owner differs');
    expect(message({ ...own, meta: { owner: 'private words', fontSize: 6 } })).toBe(prefix + '$.meta.fontSize differs');
    expect(message({ ...own, css: '.y { fill: red }' })).toBe(prefix + '$.css differs');
    expect(message({ ...own, title: 'x' }, d => { d.title = 'private '.repeat(1000); })).toBe(prefix + '$.title differs');
    const key = 'a\n\u001b[31m\u202e' + 'k'.repeat(10_000);
    const long = message(own, d => { d[key] = 1; }, 'damaged');
    expect(long.length).toBeLessThan(400);
    expect(long).toContain('$.a\\u000a\\u001b[31m\\u202ek');
    expect(long).not.toMatch(/[\p{Cc}\p{Cf}]/u);
    // A damaged value of a size field is not printed.
    const sized = parse(source.replace('fontSize: 16', 'fontSize: 14'));
    expect(message({ ...sized, meta: own.meta, css: own.css }, d => { (d.classes as Record<string, { portLabel: unknown }>).provider!.portLabel = { fontSize: 'private words' }; }))
      .toBe(prefix + '$.classes.provider.portLabel.fontSize differs');
  });
  it('compares -0 as the saved JSON holds it', () => {
    const zero = { ...doc, sheet: { ...doc.sheet, nodeLabelWrap: -0 } }, next = parse(source.replace('fontSize: 16', 'fontSize: 14'));
    expect(() => restoreAutoLayout({ sheet: zero.sheet, ...next }, saveAutoLayout(zero, autoLayout(zero).recommended.drawing))).toThrow('$.classes.provider.portLabel.fontSize is 16');
  });
  it('does not blame the digest when the saved layout holds no document', () => {
    const { document: _document, ...rest } = JSON.parse(saved);
    expect(() => restoreAutoLayout(parse(source.replace('fontSize: 16', 'fontSize: 14')), JSON.stringify(rest))).toThrow('Saved layout belongs to a different topology: its input is absent or damaged. Run portograph layout again.');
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
