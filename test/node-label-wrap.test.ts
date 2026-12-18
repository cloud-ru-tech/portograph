import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import {
  autoLayout, checkLayoutText, computeGeometry, convertV2, drawio, makeNetwork, parse,
  parseInput, parseWithDiagnostics, render, restoreFinalLayout, saveAutoLayout, stringifyInput,
} from '../src/index.js';
import { readDrawio } from '../src/drawio-import/model.js';

function name(label: string, columns?: number) {
  const sheet = columns === undefined ? undefined : {nodeLabelWrap: columns};
  const doc = parse(JSON.stringify({sheet, nodes: {a: {label}}}));
  return makeNetwork(doc).items[0]!.title.text;
}

it('uses Verdana advances and wraps only above the limit, including the default', () => {
  // "P m" measures exactly three zeros in bold Verdana.
  const at = '0000P m000';
  expect(name(at, 10)).toBe(at);
  expect(name(at + 'i', 10)).toBe('0000P\nm000i');
  expect(name('iiiiii iiiiii', 10)).toBe('iiiiii iiiiii');
  expect(name('WWWW WWWW', 10)).toBe('WWWW\nWWWW');
  const line = '0'.repeat(13) + 'P m' + '0'.repeat(12);
  expect(name(line)).toBe(line);
  expect(name(line + '0')).toContain('\n');
  expect(name(line + '0', 0)).toBe(line + '0');
});

it('balances a short last line without splitting words or crossing authored breaks', () => {
  const host = 'core-sw-01.example.net';
  expect(name(host, 5)).toBe(host);
  expect(name(host + ' west', 5)).toBe(host + '\nwest');
  expect(name('aa\tbb\u00a0cc', 2)).toBe('aa    bb\u00a0cc');
  expect(name('000 000 000 0\r\n\n000 000 000 0', 11)).toBe('000 000\n000 0\n\n000 000\n000 0');
  expect(name('00\n00', 11)).toBe('00\n00');
});

it('round trips zero, rejects invalid limits and does not invent a v2 setting', () => {
  const source = 'portograph: 3\ngroups: {}\nnodes: {}\nsheet: {nodeLabelWrap: ';
  const doc = parseInput(source + '0}');
  expect(parseInput(stringifyInput(doc)).sheet).toEqual({nodeLabelWrap: 0});
  for (const value of ['-1', '0.5', '"5"', 'false', 'true', 'null', '.inf', '9007199254740992']) {
    expect(parseWithDiagnostics(source + value + '}')).toMatchObject({
      ok: false, diagnostics: [{path: '$.sheet.nodeLabelWrap', code: 'INVALID_TYPE'}],
    });
  }
  expect(parseWithDiagnostics('nodes: {}\nsheet: {labelWrap: 5}')).toMatchObject({ok:false, diagnostics:[{code:'UNKNOWN_KEY'}]});
  const old = convertV2('portograph: 2\ngroups: {}\nnodes: {}\nlayout: {nodeLabelWrap: 5}');
  expect(old.document.sheet?.nodeLabelWrap).toBeUndefined();
  expect(old.dropped).toContainEqual(expect.objectContaining({path:'$.layout.nodeLabelWrap'}));
});

it('wraps only the name in card and hand layout and keeps plain text in draw.io', () => {
  const label = 'North & South';
  const doc = parseInput(`portograph: 3
sheet: {nodeLabelWrap: 7, nodeContent: card}
groups: {g: {label: &name "${label}"}}
nodes:
  a: {group: g, label: *name, description: *name, ports: [{name: p, label: *name}]}
  b: {group: g}
links: [[a.p, b, {id: ab, label: *name}]]`);
  const net = makeNetwork(doc);
  expect(net.items[0]!.title.text).toBe(label);
  expect(net.items[1]!.description!.text).toBe(label);
  expect(net.pins[0]!.label!.text).toBe(label);
  expect(net.links[0]!.label!.text).toBe(label);
  const {drawing} = autoLayout(doc).recommended;
  const model = restoreFinalLayout(saveAutoLayout(doc, drawing));
  const cell = readDrawio(drawio(model)).get('pg-node~a')!;
  expect(cell.style.get('html')).toBe('0');
  expect(cell.value).toBe('North &\nSouth');
  expect(render(model)).toContain('North &amp;');
  expect(model.document.nodes.a!.label).toBe(label);
  const hand = checkLayoutText(doc, 'layout: 1\nnodes: {a: 1 1, b: 1 3}\nports: {a: E p}\nlinks: {ab: P W}');
  expect(computeGeometry(doc, hand.resolved!).nodes[0]!.label.text).toBe(cell.value);
});

it('replays the 0.7.0 drawing byte for byte and draws it again with zero', () => {
  const saved = readFileSync('test/fixtures/text/pre-wrap.layout.json','utf8');
  const {document, drawing} = restoreFinalLayout(saved);
  expect(saveAutoLayout(document, drawing)).toBe(saved);
  expect(autoLayout({...document, sheet:{nodeLabelWrap:0}}).recommended.drawing).toEqual(drawing);
  expect(autoLayout(document).recommended.drawing.items[0]!.title.text).toContain('\n');
});

it('keeps straight links and measured lines through replay on the long-name fan', () => {
  const doc = parse(readFileSync('goldens/synthetic/a-long-node-label-wraps-at-spaces.yaml','utf8'));
  const {drawing,metrics} = autoLayout(doc).recommended;
  expect(metrics).toMatchObject({bends:0, crossings:0});
  expect(drawing.canvas.w / drawing.canvas.h).toBeLessThan(2);
  expect(drawing.items.filter(b => b.kind === 'node').every(b => b.title.text.includes('\n'))).toBe(true);
  const saved = saveAutoLayout(doc, drawing);
  expect(restoreFinalLayout(saved).drawing).toEqual(drawing);
  const east = drawing.items.find(b => b.id === 'east')!;
  east.title.text = east.title.text.replace('ridge', 'river');
  expect(() => saveAutoLayout(doc, drawing)).toThrow(/invalid body/);
});

it('takes recorded breaks by node ID and checks them against authored lines', () => {
  const doc = parse('nodes: {a: {label: "North South"}, b: {label: "East West"}}');
  const narrow = autoLayout({...doc, sheet: {nodeLabelWrap: 5}}).recommended.drawing;
  narrow.items.reverse();
  const saved = saveAutoLayout(doc, narrow);
  const model = restoreFinalLayout(saved);
  expect(model.drawing.items.map(b => b.title.text)).toEqual(narrow.items.map(b => b.title.text));
  expect(() => saveAutoLayout({...doc, sheet: {nodeLabelWrap: 0}}, narrow)).toThrow(/invalid body/);
  const unbroken = autoLayout(doc).recommended.drawing;
  doc.nodes.a!.label = 'North\nSouth';
  expect(() => saveAutoLayout(doc, unbroken)).toThrow(/invalid body/);
});
