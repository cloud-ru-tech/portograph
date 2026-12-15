/**
 * The opt-in export of user `meta:` in the native SVG (docs/svg-binding-contract.md, section 5).
 * The tests read the file through an XML parser and select by the documented attributes only.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import type { Element as XmlElement } from '@xmldom/xmldom';
import { layout, render, serializeLayoutModel, type LayoutModel } from '../src/api.js';
import { parse } from '../src/input.js';
import { autoMain } from '../src/auto/cli.js';
import { renderAutoPng, renderAutoSvg } from '../src/auto/render.js';
import { autoSvgDiagnostics } from '../src/auto/svg-meta.js';
import type { Drawing } from '../src/auto/types.js';
import type { InputDocument } from '../src/schema.js';

const fixture = readFileSync(new URL('./fixtures/svg-contract/selected-meta-travels-with-its-object.yaml', import.meta.url), 'utf8');
const model = (yaml: string): LayoutModel => layout(parse(yaml), { fast: true });

function reader(svg: string) {
  const errors: string[] = [];
  const xml = new DOMParser({ onError: (level, message) => { errors.push(`${level}: ${message}`); } }).parseFromString(svg, 'image/svg+xml');
  expect(errors).toEqual([]);
  const all = Array.from(xml.getElementsByTagName('*'));
  const kind = (name: string) => all.filter(e => e.getAttribute('data-pg-kind') === name);
  const one = (name: string, id: string): XmlElement => {
    const found = kind(name).filter(e => e.getAttribute('data-id') === id);
    expect(found, `${name} ${id}`).toHaveLength(1);
    return found[0]!;
  };
  return { root: xml.documentElement!, all, kind, one };
}
const attributes = (e: XmlElement): Record<string, string> =>
  Object.fromEntries(Array.from({ length: e.attributes.length }, (_, i) => [e.attributes.item(i)!.name, e.attributes.item(i)!.value]));
/** The metadata attributes of an element: `data-meta-<key>` and the member metadata of a bus. */
const exported = (e: XmlElement): Record<string, string> =>
  Object.fromEntries(Object.entries(attributes(e)).filter(([name]) => name.startsWith('data-meta-') || name === 'data-member-meta'));
/** The file text with each metadata attribute removed. */
const withoutMeta = (svg: string): string => svg.replace(/ data-(?:meta-[A-Za-z0-9_-]+|member-meta)="[^"]*"/g, '');
const anyMeta = (svg: string): boolean => reader(svg).all.some(e => Object.keys(exported(e)).length > 0);

/** Each object that can have `meta:`, a mesh bus, a label and an unnamed port. */
const full = `
portograph: 3
meta: {site: lab-1, owner: team-a}
groups:
  lab: {meta: {zone: west, map: lab-map}}
nodes:
  n1:
    group: lab
    meta: {zone: west, rack: 12, spare: true}
    ports:
      - {name: sync, meta: {zone: west, ifname: eth0}}
      - idle
  n2: {group: lab}
  n3: {group: lab, meta: {zone: east}}
  n4: {meta: {Zone: upper}}
duos:
  pair: {nodes: [n2, n3], label: Pair, meta: {zone: west, kind: ha}}
links:
  - [n1.sync, n2, {class: sync, id: s-12, meta: {category: clock, zone: west}}]
  - [n1.sync, n3, {class: sync}]
  - [n2, n3, {class: sync, meta: {category: clock}}]
  - [n4, lab, {label: up, id: uplink, meta: {category: transit, capacity: 1e9}}]
  - [n4, n1, {meta: {category: spare}}]
`;

describe('opt-in export of user meta in native SVG', () => {
  it('the selected key travels with its object, and a key that is not selected is absent', () => {
    const sheet = model(fixture);
    const zone = render(sheet, { meta: ['zone'] });
    expect(reader(zone).one('node', 'A').getAttribute('data-meta-zone')).toBe('blue & green');
    expect(zone).toContain('data-meta-zone="blue &amp; green"');
    expect(exported(reader(zone).one('link', 'wire-7'))).toEqual({});
    expect(zone).not.toContain('sample');
    expect(exported(reader(zone).one('node', 'B'))).toEqual({});

    const both = reader(render(sheet, { meta: ['category', 'zone'] }));
    expect(exported(both.one('link', 'wire-7'))).toEqual({ 'data-meta-category': 'sample' });
    expect(exported(both.one('node', 'A'))).toEqual({ 'data-meta-zone': 'blue & green' });
  });

  it('the export is off by default: no option and an empty list give the same bytes, with no metadata', () => {
    for (const yaml of [fixture, full]) {
      const sheet = model(yaml);
      const off = render(sheet);
      expect(render(sheet, { meta: [] })).toBe(off);
      expect(renderAutoSvg(sheet.drawing)).toBe(off);
      expect(anyMeta(off)).toBe(false);
      expect(off).not.toContain('data-meta-');
      expect(off).not.toContain('data-member-meta');
    }
  });

  it('geometry, routing and IDs are the same with the export on and off', () => {
    for (const [yaml, keys] of [[fixture, ['zone', 'category']], [full, ['zone', 'category', 'site', 'Zone', 'capacity']]] as const) {
      const sheet = model(yaml), saved = serializeLayoutModel(sheet);
      const off = render(sheet), on = render(sheet, { meta: keys });
      expect(anyMeta(on)).toBe(true);
      expect(withoutMeta(on)).toBe(off);
      expect(serializeLayoutModel(sheet)).toBe(saved);
      expect(render(sheet)).toBe(off);
    }
  });

  it('a value is XML data: a parser returns it intact', () => {
    const values = ['blue & green', '<b>"quoted" & \'single\'</b>', 'a\tb\nc\rd', '  two  spaces  ', ']]> &amp; &#10;', 'data-id="A"'];
    const doc = parse(fixture);
    values.forEach((value, i) => { doc.nodes['A']!.meta = { ...doc.nodes['A']!.meta, [`v${i}`]: value }; });
    doc.nodes['A']!.meta = { ...doc.nodes['A']!.meta, count: 1e9, ratio: 0.5, up: true, down: false };
    const svg = render(layout(doc, { fast: true }), { meta: [...values.map((_, i) => `v${i}`), 'count', 'ratio', 'up', 'down'] });
    const node = reader(svg).one('node', 'A');
    values.forEach((value, i) => expect(node.getAttribute(`data-meta-v${i}`)).toBe(value));
    expect(exported(node)).toMatchObject({ 'data-meta-count': '1000000000', 'data-meta-ratio': '0.5', 'data-meta-up': 'true', 'data-meta-down': 'false' });
    // The injected text did not make an attribute or an element.
    expect(node.getAttribute('data-id')).toBe('A');
    expect(reader(svg).kind('node')).toHaveLength(2);
  });

  it('a key cannot replace an identity attribute', () => {
    const doc = parse(fixture);
    const keys = ['id', 'data-id', 'pg-kind', 'data-pg-kind', 'owner', 'kind', 'from', 'to', 'side', 'parent', 'class', 'members', 'member-meta', 'meta-zone'];
    // The parser refuses `id` and `pg-kind`; the other names are valid meta keys.
    const valid = keys.filter(key => key !== 'id' && key !== 'pg-kind');
    const meta = Object.fromEntries(valid.map(key => [key, 'forged']));
    doc.nodes['A']!.meta = meta;
    doc.nodes['A']!.ports[0]!.meta = meta;
    doc.links[0]!.meta = meta;
    const sheet = layout(doc, { fast: true });
    const off = reader(render(sheet)), on = reader(render(sheet, { meta: valid }));
    for (const [kind, id] of [['node', 'A'], ['port', 'A.p1'], ['link', 'wire-7']] as const) {
      const before = attributes(off.one(kind, id)), after = attributes(on.one(kind, id));
      // Each attribute of the export without metadata is there, with the same value.
      expect(after).toMatchObject(before);
      expect(Object.keys(after).filter(name => !(name in before)).sort()).toEqual(valid.map(key => `data-meta-${key}`).sort());
      for (const key of valid) expect(after[`data-meta-${key}`]).toBe('forged');
    }
    expect(withoutMeta(render(sheet, { meta: valid }))).toBe(render(sheet));
  });

  it.each([
    ['id'], ['ID'], ['label'], ['placeholders'], ['pg-kind'], ['PG-id'], ['xmlns'], ['xml-lang'],
    ['bad key'], ['1st'], ['-x'], ['a:b'], ['a.b'], ['a=b'], ['zone"'], ['zöne'], [''], [' zone'],
  ])('a selected key that is not a valid meta key is refused: %j', key => {
    const sheet = model(fixture);
    expect(() => render(sheet, { meta: ['zone', key] })).toThrow(`The SVG export cannot write the meta key ${JSON.stringify(key)}`);
    expect(() => autoSvgDiagnostics(sheet.drawing, [key], sheet.document)).toThrow('The SVG export cannot write the meta key');
  });

  it('a selected key is refused when it is not a string, and a selected value when it is not a scalar', () => {
    const sheet = model(fixture);
    expect(() => render(sheet, { meta: [7 as unknown as string] })).toThrow('The SVG export cannot write the meta key 7: Expected a string');
    const doc = parse(fixture);
    // A document that did not come from the parser. The value is on a link: the legend already reads the meta of each node.
    (doc.links[0]!.meta as Record<string, unknown>)['zone'] = { nested: true };
    const forged = layout(doc, { fast: true });
    expect(() => render(forged, { meta: ['zone'] })).toThrow('The SVG export cannot write the meta value of zone of link wire-7: Expected a string, a finite number or a boolean');
    // The value is not read when the key is not selected.
    expect(exported(reader(render(forged, { meta: ['category'] })).one('link', 'wire-7'))).toEqual({ 'data-meta-category': 'sample' });
    expect(anyMeta(render(forged))).toBe(false);
  });

  it('a valid key is written as it is, and two keys that differ in case stay two attributes', () => {
    const doc = parse(fixture);
    doc.nodes['A']!.meta = { zone: 'low', Zone: 'high', _under: 'u', 'with-hyphen_9': 'h' };
    const node = reader(render(layout(doc, { fast: true }), { meta: ['Zone', 'zone', '_under', 'with-hyphen_9', 'zone'] })).one('node', 'A');
    expect(exported(node)).toEqual({ 'data-meta-Zone': 'high', 'data-meta-zone': 'low', 'data-meta-_under': 'u', 'data-meta-with-hyphen_9': 'h' });
  });

  it('each object that has the selected key carries it: the root, a group, a duo, a node, a port and a link', () => {
    const file = reader(render(model(full), { meta: ['zone', 'site', 'capacity'] }));
    expect(exported(file.root)).toEqual({ 'data-meta-site': 'lab-1' });
    expect(exported(file.one('group', 'lab'))).toEqual({ 'data-meta-zone': 'west' });
    expect(exported(file.one('duo', 'pair'))).toEqual({ 'data-meta-zone': 'west' });
    expect(exported(file.one('node', 'n1'))).toEqual({ 'data-meta-zone': 'west' });
    expect(exported(file.one('node', 'n3'))).toEqual({ 'data-meta-zone': 'east' });
    expect(exported(file.one('port', 'n1.sync'))).toEqual({ 'data-meta-zone': 'west' });
    expect(exported(file.one('link', 'uplink'))).toEqual({ 'data-meta-capacity': '1000000000' });
    // No object inherits a value, and a key with another case is another key.
    for (const [kind, id] of [['node', 'n2'], ['node', 'n4'], ['port', 'n1.idle'], ['link', 'n4~n1']] as const) expect(exported(file.one(kind, id))).toEqual({});
    // An unnamed port and a group endpoint have no meta.
    for (const port of file.kind('port').filter(port => port.getAttribute('data-kind') !== 'named')) expect(exported(port)).toEqual({});
  });

  it('a link drawn as a line and a label carries its metadata on the link element only', () => {
    const file = reader(render(model(full), { meta: ['category', 'capacity'] }));
    expect(exported(file.one('link', 'uplink'))).toEqual({ 'data-meta-capacity': '1000000000', 'data-meta-category': 'transit' });
    const labels = file.kind('link-label');
    expect(labels.map(label => label.getAttribute('data-cable'))).toEqual(['uplink']);
    expect(exported(labels[0]!)).toEqual({});
    // No other element of the file has the value.
    expect(file.all.filter(e => Object.values(exported(e)).includes('transit'))).toHaveLength(1);
  });

  it('a bus carries the metadata of its member links, by link ID', () => {
    const sheet = model(full);
    const file = reader(render(sheet, { meta: ['category', 'zone'] }));
    expect(file.kind('bus')).toHaveLength(1);
    const bus = file.kind('bus')[0]!;
    expect(Object.keys(exported(bus))).toEqual(['data-member-meta']);
    expect(JSON.parse(bus.getAttribute('data-member-meta')!)).toEqual({ 's-12': { category: 'clock', zone: 'west' }, 'n2~n3': { category: 'clock' } });
    // Each key of the object is a member of the bus, and the member list is the same as without the option.
    const members = (JSON.parse(bus.getAttribute('data-members')!) as string[][]).map(entry => entry[0]);
    expect(members).toEqual(expect.arrayContaining(['s-12', 'n2~n3', 'n1.sync~n3']));
    expect(bus.getAttribute('data-members')).toBe(reader(render(sheet)).kind('bus')[0]!.getAttribute('data-members'));
    for (const tap of file.kind('bus-tap')) expect(exported(tap)).toEqual({});
    expect(file.kind('link').some(link => link.getAttribute('data-id') === 's-12')).toBe(false);
    // A bus whose members have no selected key has no attribute.
    expect(exported(reader(render(sheet, { meta: ['site'] })).kind('bus')[0]!)).toEqual({});
  });

  it('a duo with no frame has no element, and a diagnostic names it', () => {
    const doc = parse(full.replace('n2: {group: lab}', 'n2: {}'));
    const sheet = layout(doc, { fast: true });
    const file = reader(render(sheet, { meta: ['kind'] }));
    expect(file.kind('duo')).toEqual([]);
    expect(file.all.filter(e => Object.keys(exported(e)).length > 0)).toEqual([]);
    expect(autoSvgDiagnostics(sheet.drawing, ['kind'], sheet.document)).toEqual([expect.objectContaining({ code: 'SVG_DUO_META_DROPPED', severity: 'warning', message: expect.stringContaining('Duos: pair') })]);
    expect(autoSvgDiagnostics(sheet.drawing, ['site'], sheet.document)).toEqual([]);
    expect(autoSvgDiagnostics(sheet.drawing, undefined, sheet.document)).toEqual([]);
    expect(autoSvgDiagnostics(model(full).drawing, ['kind'])).toEqual([]);
  });

  it('a drawing with no topology refuses selected keys and still renders without them', () => {
    const sheet = model(fixture);
    const copy = JSON.parse(JSON.stringify(sheet.drawing)) as Drawing;
    expect(() => renderAutoSvg(copy, 'auto', { meta: ['zone'] })).toThrow('The SVG export needs the topology of the drawing to write meta');
    expect(renderAutoSvg(copy, 'auto', { meta: [] })).toBe(renderAutoSvg(copy));
    expect(renderAutoSvg(copy, 'auto', { meta: ['zone'] }, sheet.document)).toBe(render(sheet, { meta: ['zone'] }));
    // The drawing of autoLayout keeps its topology, so the short call works too.
    expect(renderAutoSvg(sheet.drawing, 'auto', { meta: ['zone'] })).toBe(render(sheet, { meta: ['zone'] }));
    expect(render({ document: sheet.document as InputDocument, drawing: copy }, { meta: ['zone'] })).toBe(render(sheet, { meta: ['zone'] }));
  });

  it('a PNG is the same with and without the option', () => {
    const sheet = model(fixture);
    expect(renderAutoPng(sheet.drawing, 1, 'light', { meta: ['zone'] }).equals(renderAutoPng(sheet.drawing, 1, 'light'))).toBe(true);
  });
});

describe('portograph render --meta', () => {
  let dir: string | undefined;
  afterEach(() => {
    vi.restoreAllMocks();
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });
  const run = async (...args: string[]) => {
    dir ??= mkdtempSync(join(tmpdir(), 'svg-meta-'));
    writeFileSync(join(dir, 'in.yaml'), fixture);
    let stderr = '';
    vi.spyOn(process.stderr, 'write').mockImplementation(text => { stderr += String(text); return true; });
    const code = await autoMain(['render', join(dir, 'in.yaml'), '--fast', ...args.map(arg => arg.startsWith('out.') ? join(dir!, arg) : arg)]);
    return { code, stderr, read: (name: string) => readFileSync(join(dir!, name), 'utf8') };
  };

  it('writes the selected keys, and none by default', async () => {
    const off = await run('-o', 'out.off.svg');
    expect(off.code, off.stderr).toBe(0);
    const zone = await run('--meta', 'zone', '-o', 'out.zone.svg');
    expect(zone.code, zone.stderr).toBe(0);
    const both = await run('--meta', 'category,zone', '-o', 'out.both.svg');
    expect(both.code, both.stderr).toBe(0);
    expect(anyMeta(off.read('out.off.svg'))).toBe(false);
    const file = reader(zone.read('out.zone.svg'));
    expect(file.one('node', 'A').getAttribute('data-meta-zone')).toBe('blue & green');
    expect(exported(file.one('link', 'wire-7'))).toEqual({});
    expect(exported(reader(both.read('out.both.svg')).one('link', 'wire-7'))).toEqual({ 'data-meta-category': 'sample' });
    expect(withoutMeta(both.read('out.both.svg'))).toBe(off.read('out.off.svg'));
    expect(both.read('out.both.layout.json')).toBe(off.read('out.off.layout.json'));
    // A saved layout keeps the topology, so a replay exports the same metadata.
    const replay = await autoMain(['render', join(dir!, 'out.off.layout.json'), '--meta', 'zone', '-o', join(dir!, 'replay.svg')]);
    expect(replay).toBe(0);
    expect(readFileSync(join(dir!, 'replay.svg'), 'utf8')).toBe(zone.read('out.zone.svg'));
  });

  it('refuses a bad key and a format that is not SVG, as a usage error', async () => {
    const bad = await run('--meta', 'zone,pg-kind', '-o', 'out.bad.svg');
    expect(bad.code).toBe(2);
    expect(bad.stderr).toContain('The SVG export cannot write the meta key "pg-kind"');
    const empty = await run('--meta', 'zone,', '-o', 'out.empty.svg');
    expect(empty.code).toBe(2);
    for (const name of ['out.x.drawio', 'out.x.png']) {
      const other = await run('--meta', 'zone', '-o', name);
      expect(other.code).toBe(2);
      expect(other.stderr).toContain('Expected --meta for SVG only');
    }
  });
});
