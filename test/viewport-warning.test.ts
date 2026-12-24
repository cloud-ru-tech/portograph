import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sizesNotApplied } from '../src/class-style.js';
import { autoLayout, renderAutoPng, renderAutoSvg, restoreAutoLayout, saveAutoLayout, viewportWarnings } from '../src/auto/index.js';
import { digest } from '../src/auto/digest.js';
import { topologyDigest } from '../src/auto/topology.js';
import * as browser from '../src/browser.js';
import { parse } from '../src/input.js';
import { parseTopology } from '../src/parse.js';
import type { InputDocument, Viewport } from '../src/schema.js';

const source = `portograph: 3
classes:
  provider: {title: {fontSize: 16, minScreenPx: 10}, portLabel: {fontSize: 16, minScreenPx: 10}}
  quiet: {portLabel: {fontSize: 8}}
groups: {}
nodes:
  ash: {class: provider, ports: [north, {name: south, class: quiet}]}
  oak: {ports: [a, b]}
links: [[ash.north, oak.a], [ash.south, oak.b]]
`;
const doc = parse(source), drawing = autoLayout(doc).recommended.drawing;
const plain = parse(source.replace(/, minScreenPx: 10/g, ''));
const svg = renderAutoSvg(drawing, 'auto', {}, doc);
const [, rootWidth, rootHeight] = svg.match(/^<svg[^>]*? width="([\d.]+)" height="([\d.]+)"/)!.map(Number) as [number, number, number];
const on = (viewport?: Viewport, input: InputDocument = doc) =>
  viewportWarnings(drawing, { ...input, sheet: { ...input.sheet, ...(viewport ? { viewport } : {}) } });
const small = (viewport: Viewport) => on(viewport).flatMap(w => w.code === 'VIEWPORT_TEXT_SMALL' ? [w] : []);

describe('the minScreenPx warning', () => {
  it('scales by the width of the SVG root, and names the size that is enough', () => {
    const viewport = { width: Math.floor(rootWidth / 2), height: 16000 };
    const found = small(viewport);
    expect(found.map(w => [w.class, w.field, w.limit, w.names])).toEqual([['provider', 'portLabel', 'width', 2], ['provider', 'title', 'width', 1]]);
    for (const w of found) {
      // The port `south` has its own size 8 and takes `minScreenPx` from the class of its node.
      expect(w.fontSize).toBe(w.field === 'portLabel' ? 8 : 16);
      expect(w.reachedPx).toBe(Math.floor(w.fontSize * viewport.width / rootWidth * 10) / 10);
      expect(w.enough).toEqual(w.fontSize < 10 ? undefined : { width: Math.floor(viewport.width * 1.6), height: 25600 });
    }
    expect(found[0]!.message).toContain('set fontSize to at least 10');
  });
  it('scales by the height of the SVG root', () => {
    const viewport = { width: 16000, height: Math.floor(rootHeight / 2) };
    const title = small(viewport).find(w => w.field === 'title')!;
    expect([title.limit, title.reachedPx]).toEqual(['height', Math.floor(16 * viewport.height / rootHeight * 10) / 10]);
    expect(title.message).toContain('limited by the height');
    // A screen of the size that the message asks for is enough for this name.
    const factor = rootHeight / title.enough!.height;
    expect(small({ width: 16000, height: Math.ceil(viewport.height * factor) }).map(w => w.field)).toEqual(['portLabel']);
  });
  it('never enlarges the picture, so a large screen warns only for a font below the wanted size', () => {
    const found = small({ width: 16000, height: 16000 });
    expect(found.map(w => [w.field, w.fontSize, w.reachedPx, w.limit])).toEqual([['portLabel', 8, 8, 'fontSize']]);
    const fine = parse(source.replace('fontSize: 8', 'fontSize: 12'));
    const laid = autoLayout(fine).recommended.drawing;
    expect(viewportWarnings(laid, { ...fine, sheet: { viewport: { width: 16000, height: 16000 } } })).toEqual([]);
  });
  it('warns without a viewport, and says nothing without minScreenPx', () => {
    expect(on().map(w => w.code)).toEqual(['VIEWPORT_MISSING']);
    expect(on({ width: 100, height: 100 }, plain)).toEqual([]);
  });
  it('changes no byte of the drawing, the SVG or the PNG scale check', () => {
    const other = parse(source.replace(/, minScreenPx: 10/g, '') + 'sheet: {viewport: {width: 100, height: 100}}\n');
    const again = autoLayout(other).recommended.drawing;
    expect(again).toEqual(drawing);
    expect(renderAutoSvg(again, 'auto', {}, other)).toBe(renderAutoSvg(autoLayout(plain).recommended.drawing, 'auto', {}, plain));
    const viewport = { width: 400, height: 400 };
    const before = on(viewport);
    renderAutoPng(drawing, 4);
    expect(on(viewport)).toEqual(before);
    expect(browser.viewportWarnings).toBe(viewportWarnings);
  });
  it('replays a saved layout after a change of the two fields, and keeps them in the document', () => {
    const authored = parse(source + 'sheet: {viewport: {width: 800, height: 600}}\n');
    const saved = saveAutoLayout(authored, drawing);
    expect(JSON.parse(saved).document.sheet.viewport).toEqual({ width: 800, height: 600 });
    expect(JSON.parse(saved).document.classes.provider.title.minScreenPx).toBe(10);
    expect(JSON.parse(saved).topology).toBe(topologyDigest(plain));
    for (const next of [authored, plain, { ...plain, sheet: {} },
      parse(source.replace(/minScreenPx: 10/g, 'minScreenPx: 12') + 'sheet: {viewport: {width: 900, height: 600}}\n')])
      expect(restoreAutoLayout(next, saved)).toEqual(drawing);
    // A class that holds only `minScreenPx` leaves nothing behind.
    expect(topologyDigest({ ...plain, classes: { ...plain.classes, extra: { title: { minScreenPx: 5 } } } })).toBe(topologyDigest(plain));
    const moved = parse(source.replace('fontSize: 8', 'fontSize: 9'));
    expect(() => restoreAutoLayout(moved, saved)).toThrow('$.classes.quiet.portLabel.fontSize is 8 in the saved layout and 9 in the input');
  });
  it('replays a saved layout of a document with an authored empty sheet', () => {
    const empty = parse(source + 'sheet: {}\n');
    const saved = JSON.parse(saveAutoLayout(empty, drawing));
    // The digest that 0.7 wrote: the document as authored.
    saved.topology = digest(empty);
    expect(restoreAutoLayout(empty, JSON.stringify(saved))).toEqual(drawing);
  });
  it('reports the fields as not applied to a hand layout, in the one warning', () => {
    expect(sizesNotApplied({ sheet: { viewport: { width: 800, height: 600 } } })?.message)
      .toBe('sheet.viewport is not applied: a hand layout has fixed fonts');
    expect(sizesNotApplied({ classes: { a: { title: { minScreenPx: 8 } } }, sheet: { viewport: { width: 800, height: 600 } } })?.message)
      .toBe('the text sizes of the input classes a and sheet.viewport are not applied: a hand layout has fixed fonts');
  });
  it('refuses a value out of its limits and an unknown key; v2 drops the field as an unknown key', () => {
    const sheet = (value: string) => () => parseTopology(`nodes: {a: [p]}\nsheet: {viewport: ${value}}\n`);
    for (const value of ['{width: 99, height: 600}', '{width: 800, height: 16385}', '{width: 800.5, height: 600}', '{width: 800}'])
      expect(sheet(value)).toThrow('CSS pixels');
    expect(sheet('{width: 800, height: 600, depth: 1}')).toThrow('$.sheet.viewport.depth');
    const title = (value: string) => () => parseTopology(`nodes: {a: [p]}\nclasses: {x: {title: ${value}}}\n`);
    for (const value of ['{minScreenPx: 0.5}', '{minScreenPx: 73}', '{minScreenPx: .nan}', '{}'])
      expect(title(value)).toThrow('$.classes.x.title');
    expect(title('{minScreenPx: 7.5}')).not.toThrow();
  });
  it('prints the warning on layout, render and replay, and changes neither stdout nor the exit code', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pg-viewport-'));
    const run = (...args: string[]) => spawnSync(process.execPath, ['bin/portograph.mjs', ...args, '--diagnostics', 'json'], { encoding: 'utf8' });
    const input = join(dir, 'in.yaml'), saved = join(dir, 'saved.json'), bare = join(dir, 'plain.yaml');
    writeFileSync(input, source + 'sheet: {viewport: {width: 100, height: 100}}\n');
    writeFileSync(bare, source.replace(/, minScreenPx: 10/g, ''));
    const codes = (stderr: string) => stderr.trim().split('\n').map(line => JSON.parse(line)).filter(d => String(d.code).startsWith('VIEWPORT'));
    const laid = run('layout', input, '--output', saved);
    expect([laid.status, codes(laid.stderr).length]).toEqual([0, 2]);
    const rendered = run('render', input), replay = run('render', saved), other = run('render', bare);
    for (const result of [rendered, replay]) {
      expect([result.status, result.stdout]).toEqual([0, other.stdout]);
      expect(codes(result.stderr)[0]).toMatchObject({ severity: 'warning', code: 'VIEWPORT_TEXT_SMALL', class: 'provider', limit: 'width' });
    }
    expect(codes(other.stderr)).toEqual([]);
    expect(codes(run('render', input, '--layout', saved).stderr).length).toBe(2);
    expect(readFileSync(saved, 'utf8')).toContain('"viewport"');
  }, 120_000);
});
