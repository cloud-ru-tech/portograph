import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import {
  autoLayout, checkLayoutText, checkSheet, computeGeometry, convertV2, drawio, makeNetwork, parse,
  parseInput, parseWithDiagnostics, render, renderDrawio, restoreFinalLayout, routeLayout, saveAutoLayout, stringifyInput,
} from '../src/index.js';
import { digest } from '../src/auto/digest.js';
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
  expect(() => saveAutoLayout(doc, drawing)).toThrow(/^Cannot save invalid drawing: node \S+ title\.\w+ /);
});

it('takes recorded breaks by node ID and checks them against authored lines', () => {
  const doc = parse('nodes: {a: {label: "North South"}, b: {label: "East West"}}');
  const narrow = autoLayout({...doc, sheet: {nodeLabelWrap: 5}}).recommended.drawing;
  narrow.items.reverse();
  const saved = saveAutoLayout(doc, narrow);
  const model = restoreFinalLayout(saved);
  expect(model.drawing.items.map(b => b.title.text)).toEqual(narrow.items.map(b => b.title.text));
  expect(() => saveAutoLayout({...doc, sheet: {nodeLabelWrap: 0}}, narrow)).toThrow(/^Cannot save invalid drawing: node \S+ title\.\w+ /);
  const unbroken = autoLayout(doc).recommended.drawing;
  doc.nodes.a!.label = 'North\nSouth';
  expect(() => saveAutoLayout(doc, unbroken)).toThrow(/^Cannot save invalid drawing: node \S+ title\.\w+ /);
});

it('fits equality inside a packed line and breaks only at the last interior space', () => {
  expect(name('P m xxxx', 3)).toBe('P m\nxxxx');
  expect(name('  abc xyz  ', 3)).toBe('  abc\nxyz  ');
  expect(name('abc    xyz', 3)).toBe('abc   \nxyz');
});

const handLayout = readFileSync('test/fixtures/review-11/plain-ab.layout.yaml', 'utf8');
function handInput(b: string, c: string, nodeLabelWrap?: number) {
  const doc = parseInput(readFileSync('test/fixtures/review-11/zwsp-ab.input.yaml', 'utf8'));
  doc.nodes.b!.label = b;
  doc.nodes.c!.label = c;
  if (nodeLabelWrap !== undefined) doc.sheet = {nodeLabelWrap};
  return doc;
}

it('compares and reports measured names with matching authored and added breaks', async () => {
  const shown = 'Distribution switch\nof the east wing';
  const doc = handInput('Distribution switch of the east wing', shown);
  const {defects} = await checkSheet(doc, handLayout);
  expect(defects).toMatchObject([{code: 'node-identity', ids: ['b', 'c']}]);
  expect(defects[0]!.message).toContain(JSON.stringify(shown));
});

it('distinguishes a wrapped name from a single line and respects zero', async () => {
  const defects = async (second: string, columns: number) =>
    (await checkSheet(handInput('North South', second, columns), handLayout)).defects.map(d => d.code);
  expect(await defects('North\u00a0South', 5)).toEqual([]);
  expect(await defects('North\nSouth', 5)).toEqual(['node-identity']);
  expect(await defects('North\nSouth', 0)).toEqual([]);
  expect(await defects('North\u00a0South', 0)).toEqual(['node-identity']);
});

it.each([
  ['North\tSouth', 'North\n\n\n\nSouth'],
  ['North  South', 'North\n\nSouth'],
  ['North  South', 'North\n South'],
  [' North South ', '\nNorth South\n'],
  ['Start\r\nNorth\t South', 'Start\nNorth   \n South'],
])('rejects impossible recorded breaks in %j despite valid geometry', (source, drawn) => {
  const document = (label: string) => parse(JSON.stringify({nodes: {a: {label}}}));
  const other = document(drawn);
  const drawing = autoLayout(other).recommended.drawing;
  const saved = JSON.parse(saveAutoLayout(other, drawing));
  const doc = document(source);
  saved.document = doc;
  saved.topology = digest(doc);
  expect(() => restoreFinalLayout(JSON.stringify(saved))).toThrow(/^Invalid saved geometry: node a title\.\w+ /);
  expect(() => saveAutoLayout(doc, drawing)).toThrow(/^Cannot save invalid drawing: node a title\.\w+ /);
});

it('locates legal breaks after tabs, CRLF and spare spaces without replay reflow', () => {
  const doc = handInput('A\tB  C\r\nD\tE F', 'Other', 1);
  const drawing = autoLayout(doc).recommended.drawing;
  const saved = saveAutoLayout({...doc, sheet: {nodeLabelWrap: 80}}, drawing);
  const replay = restoreFinalLayout(saved);
  expect(replay.drawing.items.find(n => n.id === 'b')!.title.text).toBe('A    B \nC\nD    E\nF');
});

it.each([5, 0])('keeps the measured hand node label in draw.io at width %i', async columns => {
  const doc = handInput('North South', 'West', columns);
  const {geometry, routes} = await routeLayout(doc, checkLayoutText(doc, handLayout).resolved!);
  const cell = readDrawio(renderDrawio(doc, geometry, routes)).get('b')!;
  expect(cell.value).toBe(columns ? 'North\nSouth' : 'North South');
  expect(cell.style.get('whiteSpace')).toBe('nowrap');
});

it('uses the hand measurement override for the limit, breaks and label box', () => {
  const doc = handInput('iiiiii iiiiii', 'WWWW WWWW', 10);
  const layout = checkLayoutText(doc, handLayout).resolved!;
  const measure = (s: string) => {
    const lines = s.split('\n');
    return {width: 10 * Math.max(...lines.map(line => line.length)), height: 16 * lines.length};
  };
  const geometry = computeGeometry(doc, layout, {measure});
  expect(geometry.nodes.find(n => n.id === 'b')!.label).toMatchObject({text: 'iiiiii\niiiiii', box: {w: 60, h: 32}});
  expect(geometry.nodes.find(n => n.id === 'c')!.label).toMatchObject({text: 'WWWW WWWW', box: {w: 90, h: 16}});
});

it('uses unrounded default hand advances and accepts exact equality', () => {
  // At 12 px both names fit three rounded zeros, but only P m fits three actual zeros.
  const doc = handInput('P W', 'P m', 3);
  const {nodes} = computeGeometry(doc, checkLayoutText(doc, handLayout).resolved!);
  expect(nodes.find(n => n.id === 'b')!.label.text).toBe('P\nW');
  expect(nodes.find(n => n.id === 'c')!.label.text).toBe('P m');
});

it.each(['North South', 'North'])('rejects an unsupported hand font weight for %s', label => {
  const doc = parseInput(`portograph: 3\ngroups: {g: {}}\nnodes: {a: {group: g, label: "${label}"}}\nlinks: []`);
  const layout = checkLayoutText(doc, 'layout: 1\nnodes: {a: 1 1}\nlinks: {}').resolved!;
  // @ts-expect-error JavaScript callers can supply a weight outside the declared union.
  const measure = () => computeGeometry(doc, layout, {style: {nodeFont: {fontSize: 12, lineHeight: 16, weight: 500}}});
  expect(measure).toThrow(RangeError);
  expect(measure).toThrow(/^Supported font weights are 400 and 700$/);
});

it('packs an exact fit at a fractional hand font size', () => {
  // The first three words occupy exactly seven zeros in bold Verdana.
  const doc = handInput('a o Do00 zzzzzzzzzzzzzz', 'West', 7);
  const layout = checkLayoutText(doc, handLayout).resolved!;
  const {nodes} = computeGeometry(doc, layout, {style: {nodeFont: {fontSize: 11.1, lineHeight: 16, weight: 700}}});
  expect(nodes.find(n => n.id === 'b')!.label).toMatchObject({text: 'a o Do00\nzzzzzzzzzzzzzz', box: {h: 32}});
});

it('measures a custom line as a whole when its width includes fixed padding', () => {
  const doc = handInput('P m xxxx', 'West', 2);
  const layout = checkLayoutText(doc, handLayout).resolved!;
  const measure = (s: string) => {
    const lines = s.split('\n');
    return {width: 10 + 10 * Math.max(...lines.map(line => line.length)), height: 16 * lines.length};
  };
  const {nodes} = computeGeometry(doc, layout, {measure});
  expect(nodes.find(n => n.id === 'b')!.label).toMatchObject({text: 'P m\nxxxx', box: {w: 50, h: 32}});
});
