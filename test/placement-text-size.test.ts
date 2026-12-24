import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { autoLayout, renderAutoDrawio, renderAutoSvg, restoreAutoLayout, saveAutoLayout } from '../src/auto/index.js';
import { center } from '../src/auto/place.js';
import { checkSheet } from '../src/check/index.js';
import { importDrawio } from '../src/drawio-import/index.js';
import { restoreFinalLayout, score } from '../src/index.js';
import { parse } from '../src/input.js';
import { parseInput } from '../src/parse.js';
import type { InputDocument } from '../src/schema.js';

const source = `portograph: 3
classes:
  provider: {title: {fontSize: 20}, portLabel: {fontSize: 16}}
groups: {}
nodes:
  ash: {class: provider, ports: [north, south]}
  elm: {class: provider, ports: [east]}
  oak: {ports: [a, b, c]}
links: [[ash.north, oak.a], [ash.south, oak.b], [elm.east, oak.c]]
placement:
  - sameRow: [ash, elm]
  - above: [oak, ash]
  - {above: [oak, elm], strength: preferred}
`;
const doc = parse(source), drawing = autoLayout(doc).recommended.drawing, saved = saveAutoLayout(doc, drawing);
const sorted = (v: unknown): unknown => Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sorted((v as Record<string, unknown>)[k])])) : v;
const refusal = (next: InputDocument, text = saved) => { try { restoreAutoLayout(next, text); return undefined; } catch (e) { return e as Error & { code?: string }; } };
const prefix = 'Saved layout belongs to a different topology: ', advice = '. Run portograph layout again.';

describe('relative placement with text sizes', () => {
  it('lays out larger names and holds the relations of their boxes', () => {
    const at = (id: string) => drawing.items.find(b => b.id === id)!;
    expect(['ash', 'elm', 'oak'].map(id => at(id).title.font)).toEqual([20, 20, 11]);
    expect(Math.abs(center(at('ash')).y - center(at('elm')).y)).toBeLessThanOrEqual(0.5);
    expect(at('oak').y + at('oak').h).toBeLessThan(at('ash').y);
    expect(score({ document: doc, drawing }).errors).toEqual([]);
  });
  it('replays with sorted keys and with the statements and the row in another order', () => {
    const [row, over, wish] = doc.placement!;
    const other: InputDocument = { ...doc, placement: [wish!, { sameRow: ['elm', 'ash'] }, { ...over!, strength: 'required' }] };
    expect(row).toEqual({ sameRow: ['ash', 'elm'] });
    for (const text of [saved, JSON.stringify(sorted(JSON.parse(saved)))]) for (const input of [doc, other]) {
      const again = restoreAutoLayout(input, text);
      expect(again).toEqual(drawing);
      expect(renderAutoSvg(again, 'light', {}, doc)).toBe(renderAutoSvg(drawing, 'light', {}, doc));
      expect(renderAutoDrawio(again, 'light', doc)).toBe(renderAutoDrawio(drawing, 'light', doc));
    }
    expect(restoreFinalLayout(JSON.stringify(sorted(JSON.parse(saved)))).drawing).toEqual(drawing);
  });
  it('names a changed size, also when the statements stand in another order', () => {
    const next = parse(source.replace('fontSize: 16', 'fontSize: 14'));
    for (const placement of [next.placement!, [...next.placement!].reverse()]) {
      const error = refusal({ ...next, placement }, JSON.stringify(sorted(JSON.parse(saved))))!;
      expect(error.message).toBe(prefix + '$.classes.provider.portLabel.fontSize is 16 in the saved layout and 14 in the input' + advice);
      expect(error.code).toBeUndefined();
    }
  });
  it('compares the canonical relations: another order is no difference, also before a field that only the saved layout has', () => {
    const { classes: _classes, ...plain } = doc, placement = [...doc.placement!].reverse();
    for (const input of [{ ...plain, placement }, { placement, ...plain, title: 'Sheet' }])
      expect(refusal({ ...input, placement })!.message).toBe(prefix + ('title' in input ? '$.title' : '$.classes') + ' differs' + advice);
  });
  it('names a changed strength at its authored place, with the code of a changed relation', () => {
    const [row, over, wish] = doc.placement!;
    const error = refusal({ ...doc, placement: [{ ...wish!, strength: 'required' }, over!, row!] })!;
    expect(error.message).toBe(prefix + '$.placement[0].strength is preferred in the saved layout and required in the input' + advice);
    expect(error.code).toBe('PLACEMENT_MISMATCH');
    // A changed relation comes before a changed size.
    expect(refusal({ ...parse(source.replace('fontSize: 16', 'fontSize: 14')), placement: [row!, over!] })!.message).toBe(prefix + '$.placement differs' + advice);
    // A damaged saved strength is author text: the input of the file is damaged.
    const file = JSON.parse(saved);
    file.document.placement[0].strength = 'private words';
    expect(refusal({ ...doc, placement: [row!] }, JSON.stringify(file))!.message).toBe(prefix + 'its input is absent or damaged' + advice);
  });
});

describe('a hand layout of a sheet with text sizes and relations', () => {
  const layout = 'layout: 1\nnodes:\n  ash: 2 1\n  elm: 2 2\n  oak: 1 1\nports:\n  ash: N north south\n  elm: N east\n  oak: S a b c\nlinks:\n  l1: P P\n  l2: P P\n  l3: P P\n';
  // A hand layout needs a group for each node.
  const input = source.replace('groups: {}', 'groups: {site: {}}').replaceAll(', ports:', ', group: site, ports:').replace('oak: {ports', 'oak: {group: site, ports').replace(/links: .*/, 'links: [[ash.north, oak.a, {id: l1}], [ash.south, oak.b, {id: l2}], [elm.east, oak.c, {id: l3}]]');
  const codes = ['size-not-applied', 'placement-not-applied'];
  it('gives both warnings in one list, and keeps the JSON of `check`', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pg-both-')), file = (name: string) => join(dir, name);
    writeFileSync(file('a.yaml'), input);
    writeFileSync(file('a.layout.yaml'), layout);
    writeFileSync(file('plain.yaml'), input.replace(/classes:\n.*\n/, '').replace(/placement:\n(.*\n)+$/, '').replaceAll('class: provider, ', ''));
    const run = (...args: string[]) => spawnSync(process.execPath, ['bin/portograph.mjs', ...args], { encoding: 'utf8' });
    const named = (text: string) => codes.map(code => text.split('\n').filter(l => l.startsWith(`warning ${code} `)).length);
    expect((await checkSheet(parseInput(input), layout)).warnings?.map(w => w.code)).toEqual(codes);
    expect(run('render', file('a.yaml'), '--layout', file('a.layout.yaml'), '-o', file('a.drawio')).status).toBe(0);
    const checked = run('check', file('a.yaml'), '--layout', file('a.layout.yaml'), '--json');
    const plain = run('check', file('plain.yaml'), '--layout', file('a.layout.yaml'), '--json');
    expect([checked.stdout, named(checked.stderr), named(plain.stderr)]).toEqual([plain.stdout, [1, 1], [0, 0]]);
    const imported = run('import-drawio', file('a.yaml'), file('a.drawio'), '-o', file('b.layout.yaml'));
    expect([imported.status, imported.stdout, named(imported.stderr)]).toEqual([0, '', [1, 1]]);
    expect((await importDrawio(parseInput(input), readFileSync(file('a.drawio'), 'utf8'))).warnings?.map(w => w.split(' ')[1])).toEqual(codes);
  });
});
