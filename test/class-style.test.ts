import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FONT_SIZE, hasNameStyles, textSizes } from '../src/class-style.js';
import { differenceText, firstDifference, pathText, safeText } from '../src/input-difference.js';
import { parse, parseWithDiagnostics } from '../src/input.js';
import { checkLayoutText } from '../src/layout-file/check.js';
import { parseInput, parseTopology } from '../src/parse.js';
import { sheetPaint } from '../src/render/paint.js';
import { stringifyInput } from '../src/serialize.js';

const classes = (text: string) => `portograph: 3\nclasses: ${text}\ngroups: {}\nnodes: {}\n`;

describe('the text sizes of a class', () => {
  it('are read, and survive the short YAML form', () => {
    const doc = parse(classes('{a: {line: dotted, title: {fontSize: 14}, portLabel: {fontSize: 16}}, b: {title: {fontSize: 6}}, c: {portLabel: {fontSize: 72}}}'));
    expect(doc.classes).toEqual({ a: { line: 'dotted', title: { fontSize: 14 }, portLabel: { fontSize: 16 } }, b: { title: { fontSize: 6 } }, c: { portLabel: { fontSize: 72 } } });
    expect(parseTopology(stringifyInput(doc))).toEqual(doc);
  });
  it('have limits, with an error that names the field', () => {
    expect(FONT_SIZE).toEqual({ min: 6, max: 72 });
    for (const bad of ['5', '73', '12.5', '"12"', '0', '-9', '.nan', '.inf', 'true', '[12]', 'null']) for (const field of ['title', 'portLabel']) {
      const result = parseWithDiagnostics(classes(`{a: {${field}: {fontSize: ${bad}}}}`));
      expect([bad, result.ok, result.diagnostics[0]?.path]).toEqual([bad, false, `$.classes.a.${field}.fontSize`]);
      expect(result.diagnostics[0]!.message).toBe('Expected a whole number of pixels from 6 to 72');
    }
  });
  it('leave every other key an error', () => {
    const path = (text: string) => { const r = parseWithDiagnostics(classes(text)); return r.ok ? 'ok' : r.diagnostics[0]!.code + ' ' + r.diagnostics[0]!.path; };
    expect(path('{a: {fontSize: 12}}')).toBe('UNKNOWN_KEY $.classes.a.fontSize');
    expect(path('{a: {title: {fontSize: 12, weight: 400}}}')).toBe('UNKNOWN_KEY $.classes.a.title.weight');
    expect(path('{a: {title: {fontSize: 12, turn: always}}}')).toBe('UNKNOWN_KEY $.classes.a.title.turn');
    expect(path('{a: {portLabel: {}}}')).toBe('INVALID_TYPE $.classes.a.portLabel');
    expect(path('{a: {portLabel: {fontSize: 12, minScreenPx: 10}}}')).toBe('UNKNOWN_KEY $.classes.a.portLabel.minScreenPx');
    expect(path('{a: {title: {}}}')).toBe('INVALID_TYPE $.classes.a.title.fontSize');
    expect(path('{a: {title: 12}}')).toBe('INVALID_TYPE $.classes.a.title');
    expect(path('{a: {}}')).toBe('INVALID_TYPE $.classes.a');
    expect(path('{a: {line: bogus}}')).toBe('INVALID_TYPE $.classes.a.line');
  });
});

describe('the turn of a port label', () => {
  it('is read with or without a size, and survives the short YAML form', () => {
    const doc = parse(classes('{a: {portLabel: {turn: always}}, b: {portLabel: {fontSize: 16, turn: auto}}}'));
    expect(doc.classes).toEqual({ a: { portLabel: { turn: 'always' } }, b: { portLabel: { fontSize: 16, turn: 'auto' } } });
    expect(parseTopology(stringifyInput(doc))).toEqual(doc);
  });
  it('is one of two words, with an error that names the field', () => {
    for (const bad of ['never', 'Always', 'true', '90', '-90', 'null', '[always]', '""']) {
      const result = parseWithDiagnostics(classes(`{a: {portLabel: {turn: ${bad}}}}`));
      expect([bad, result.ok, result.diagnostics[0]?.path, result.diagnostics[0]?.message]).toEqual([bad, false, '$.classes.a.portLabel.turn', 'Expected auto, always']);
    }
  });
  it('is resolved as a size is, field by field', () => {
    const own = parse('classes: {up: {portLabel: {turn: always}}, big: {portLabel: {fontSize: 16}}, free: {portLabel: {turn: auto}}}\nnodes: {}'), s = textSizes(own);
    const of = (node?: string, port?: string) => s.turn({ class: node }, { class: port });
    expect([of('up big'), of('up free'), of('free up'), of('big'), of()]).toEqual(['always', 'auto', 'always', undefined, undefined]);
    expect([of('up', 'free'), of('up', 'big'), of('free', 'up'), of('up', 'other')]).toEqual(['auto', 'always', 'always', 'always']);
    expect(s.port({ class: 'big' }, { class: 'up' })).toBe(16);
    expect(hasNameStyles(parse(classes('{a: {portLabel: {turn: auto}}}')))).toBe(true);
  });
});

describe('the size of one element', () => {
  const doc = parse(`classes:
  big: {title: {fontSize: 20}, portLabel: {fontSize: 18}}
  small: {title: {fontSize: 8}}
  tag: {line: dotted}
nodes: {}`);
  const sizes = textSizes(doc);
  const node = (cls?: string) => ({ group: '', ports: [], class: cls });
  it('comes from the last token of the class text that sets the field, field by field', () => {
    expect(sizes.title(node('big small'))).toBe(8);
    expect(sizes.title(node('small big'))).toBe(20);
    expect(sizes.title(node('small  big\tsmall tag other'))).toBe(8);
    expect(sizes.title(node('small\tbig'))).toBe(20); // a tab alone separates two tokens
    expect(sizes.port(node('big small'), {})).toBe(18);
    expect(sizes.title(node('tag other constructor'))).toBeUndefined();
    expect(sizes.title(node())).toBeUndefined();
  });
  it('takes the class of the port before the class of the node', () => {
    const own = parse('classes: {n: {portLabel: {fontSize: 16}}, p: {portLabel: {fontSize: 12}}, t: {title: {fontSize: 30}}}\nnodes: {}');
    const s = textSizes(own);
    expect(s.port(node('n'), { class: 'p' })).toBe(12);
    expect(s.port(node('n'), { class: 't uplink' })).toBe(16);
    expect(s.port(node('p n'), {})).toBe(16);
    expect(s.title(node('n'))).toBeUndefined();
  });
  it('does not depend on the order of the class map (a saved file can sort its keys)', () => {
    const turned = { ...doc, classes: Object.fromEntries(Object.entries(doc.classes!).reverse()) };
    for (const cls of ['big small', 'small big', 'tag big']) expect(textSizes(turned).title(node(cls))).toBe(sizes.title(node(cls)));
  });
  it('is known to be absent on a sheet with line styles only', () => {
    expect(hasNameStyles(doc)).toBe(true);
    expect(hasNameStyles(parse(classes('{a: {line: solid}}')))).toBe(false);
    expect(hasNameStyles(parse('nodes: {}'))).toBe(false);
  });
});

it('gives a link the last class that has a line style', () => {
  const input = parse(classes('{a: {line: dotted}, b: {title: {fontSize: 20}}, c: {line: long-dashed}, d: {portLabel: {fontSize: 20}}}'));
  const paint = sheetPaint(input), plain = sheetPaint(parse('nodes: {}'));
  expect(paint.link('b a d')).toEqual(paint.link('a'));
  expect(paint.link('c a')).toEqual(paint.link('c'));
  expect(paint.link('b d')).toEqual(plain.link('b d'));
  expect(paint.cablePattern('b')).toEqual(plain.cablePattern('b'));
});

describe('the first difference of two inputs', () => {
  it('names the deepest path that differs', () => {
    const a = { x: 1, nodes: { r1: { ports: [{}, { name: 'q' }] } }, links: [1] };
    expect(firstDifference(a, structuredClone(a))).toBeUndefined();
    expect(firstDifference(a, { ...a, x: 2 })).toEqual({ keys: ['x'], before: 1, after: 2 });
    expect(firstDifference(a, { ...a, nodes: { r1: { ports: [{}, { name: 'z' }] } } })).toEqual({ keys: ['nodes', 'r1', 'ports', 1, 'name'], before: 'q', after: 'z' });
    expect(firstDifference(a, { ...a, links: [1, 2] })).toEqual({ keys: ['links', 1], before: undefined, after: 2 });
    expect(firstDifference(a, { ...a, nodes: {} })).toMatchObject({ keys: ['nodes', 'r1'], after: undefined });
  });
  it('reads as JSON does: key order and an undefined value are no difference, and a map is no list', () => {
    expect(firstDifference({ a: 1, b: { c: 2, d: 3 } }, { b: { d: 3, c: 2 }, a: 1, e: undefined })).toBeUndefined();
    expect(firstDifference({ a: {} }, { a: [] })).toMatchObject({ keys: ['a'] });
    expect(firstDifference(null, { a: 1 })).toMatchObject({ keys: [] });
  });
  it('reads own keys only, and no sign of 0', () => {
    expect(firstDifference({}, { constructor: 1 })).toEqual({ keys: ['constructor'], before: undefined, after: 1 });
    expect(firstDifference({ toString: 1 }, {})).toEqual({ keys: ['toString'], before: 1, after: undefined });
    expect(firstDifference({ a: 0, b: 1 }, { a: -0, b: 2 })).toMatchObject({ keys: ['b'] });
  });
  it('has a text with the path, and with the values only where they are numbers or words of the schema', () => {
    const text = (keys: (string | number)[], before: unknown, after: unknown) => differenceText({ keys, before, after });
    expect(text(['classes', 'a', 'title', 'fontSize'], 16, undefined)).toBe('$.classes.a.title.fontSize is 16 in the saved layout and absent in the input');
    expect(text(['classes', 'a', 'line'], 'dotted', 'solid')).toBe('$.classes.a.line is dotted in the saved layout and solid in the input');
    expect(text(['placement', 2, 'strength'], 'required', 'preferred')).toBe('$.placement[2].strength is required in the saved layout and preferred in the input');
    expect(text(['placement', 2], undefined, ['a', 'b'])).toBe('$.placement[2] differs');
    expect(text(['sheet', 'flow'], undefined, 'TB')).toBe('$.sheet.flow is absent in the saved layout and TB in the input');
    expect(text(['sheet', 'nodeLabelWrap'], 28, 40)).toBe('$.sheet.nodeLabelWrap is 28 in the saved layout and 40 in the input');
    expect(text(['classes', 'a', 'portLabel', 'turn'], 'always', undefined)).toBe('$.classes.a.portLabel.turn is always in the saved layout and absent in the input');
    expect(text(['classes', 'a', 'portLabel', 'turn'], 'private', 'auto')).toBe('$.classes.a.portLabel.turn differs');
    expect(text(['classes', 'a', 'line'], 'private', 'solid')).toBe('$.classes.a.line differs');
    expect(text(['sheet', 'flow'], 'TB', { a: 1 })).toBe('$.sheet.flow differs');
    expect(text(['nodes', 'a', 'ports', 1, 'label'], 'x'.repeat(100), 'y')).toBe('$.nodes.a.ports[1].label differs');
    expect(text(['nodes', 'a', 'meta', 'fontSize'], 5, 6)).toBe('$.nodes.a.meta.fontSize differs');
    expect(text(['meta', 'classes', 'a', 'title', 'fontSize'], 5, 6)).toBe('$.meta.classes.a.title.fontSize differs');
    expect(text([], undefined, {})).toBe('$ differs');
  });
  it('has a safe path of a limited length', () => {
    expect(safeText('a\n\u0085\u2028\u202e\ud800b')).toBe('a\\u000a\\u0085\\u2028\\u202e\\ud800b');
    expect(safeText('é漢😀')).toBe('é漢😀');
    expect(safeText('k'.repeat(40))).toHaveLength(40);
    expect(safeText('k'.repeat(41))).toBe('k'.repeat(37) + '...');
    expect(pathText(Array.from({ length: 100 }, () => 'k'.repeat(99)))).toHaveLength(240);
  });
  it('gives the same answer for sorted keys', () => {
    const now = { b: 1, a: 1 };
    expect(firstDifference({ a: 2, b: 2, d: 1, c: 1 }, now)).toEqual(firstDifference({ c: 1, d: 1, b: 2, a: 2 }, now));
    expect(firstDifference({ d: 1, c: 1 }, {})).toEqual(firstDifference({ c: 1, d: 1 }, {}));
  });
});

describe('a hand layout', () => {
  const input = 'portograph: 3\nclasses: {big: {title: {fontSize: 20}}, dash: {line: dotted}, port: {portLabel: {fontSize: 12}}}\ngroups: {g: {}}\nnodes: {a: {group: g, class: big, ports: [p]}, b: {group: g}}\nlinks: [[a.p, b, {id: l1}]]\n';
  const layout = 'layout: 1\nnodes:\n  a: 1 1\n  b: 1 2\nports:\n  a: E p\nlinks:\n  l1: P W\n';
  const text = 'warning size-not-applied $.classes: ';
  it('reports once that the sizes are not applied', () => {
    const { warnings } = checkLayoutText(parseInput(input), layout);
    expect(warnings.filter(w => w.code === 'size-not-applied')).toEqual([{ severity: 'warning', code: 'size-not-applied', path: '$.classes',
      message: 'the text sizes of the input classes big, port are not applied: a hand layout has fixed fonts' }]);
    expect(checkLayoutText(parseInput(input.replace(/classes: .*\n/, '')), layout).warnings).toEqual([]);
    const turn = (text: string) => checkLayoutText(parseInput(input.replace(/classes: .*/, `classes: ${text}`)), layout).warnings.map(w => [w.code, w.message]);
    expect(turn('{free: {portLabel: {turn: auto}}}')).toEqual([]);
    expect(turn('{up: {portLabel: {turn: always}}}')).toEqual([['size-not-applied',
      'turn: always of the input classes up has no effect: a hand layout already turns each port label on a top or bottom side']]);
    expect(turn('{up: {portLabel: {fontSize: 12, turn: always}}, big: {title: {fontSize: 20}}}')).toEqual([['size-not-applied',
      'the text sizes of the input classes up, big are not applied: a hand layout has fixed fonts; turn: always of the input classes up has no effect: a hand layout already turns each port label on a top or bottom side']]);
  });
  it('reports it in every hand command', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pg-sizes-')), file = (name: string) => join(dir, name);
    writeFileSync(file('a.yaml'), input);
    writeFileSync(file('a.layout.yaml'), layout);
    const run = (...args: string[]) => {
      const r = spawnSync(process.execPath, ['bin/portograph.mjs', ...args], { encoding: 'utf8' });
      return [r.status, (r.stdout + r.stderr).split('\n').filter(l => l.startsWith(text)).length];
    };
    const both = [file('a.yaml'), '--layout', file('a.layout.yaml')];
    expect(run('render', ...both, '-o', file('a.drawio'))).toEqual([0, 1]);
    for (const command of ['check-layout', 'geometry', 'route', 'check']) expect([command, run(command, ...both)]).toEqual([command, [0, 1]]);
    expect(run('import-drawio', file('a.yaml'), file('a.drawio'), '-o', file('b.layout.yaml'))).toEqual([0, 1]);
    expect(readFileSync(file('b.layout.yaml'), 'utf8')).toContain('nodes:');
  });
});
