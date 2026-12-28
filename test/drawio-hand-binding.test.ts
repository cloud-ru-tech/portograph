/**
 * The draw.io export of a hand layout binds the same objects as the export of the automatic engine
 * (GitHub issue 27, docs/drawio-binding-contract.md section 7). The cell ids differ; a reader keys on
 * `pg-kind` and `pg-id` and reads the same meta in both files.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import type { Element as XmlElement } from '@xmldom/xmldom';
import { parseInput } from '../src/parse.js';
import { checkLayoutText } from '../src/layout-file/check.js';
import { routeLayout } from '../src/route/index.js';
import { renderDrawio } from '../src/render/drawio.js';
import { importDrawio } from '../src/drawio-import/index.js';
import { renderFormOne } from '../src/drawio-import/form-one.js';
import { autoLayout } from '../src/auto/index.js';
import { renderAutoDrawio } from '../src/auto/render.js';
import type { InputDocument } from '../src/schema.js';

const SHEET = 'goldens/synthetic/drawio-hand-layout-binds-like-auto.yaml';
const LAYOUT = 'test/fixtures/drawio/hand-layout-binds-like-auto.layout.yaml';

/** Export a hand layout as the render command does: the layout text goes on the root only when it is valid. */
async function handDrawio(input: InputDocument, layoutText: string, carry = true, write: typeof renderDrawio = renderDrawio): Promise<string> {
  const check = checkLayoutText(input, layoutText);
  expect(check.errors).toEqual([]);
  const routed = await routeLayout(input, check.resolved!);
  expect(routed.errors).toEqual([]);
  return write(input, routed.geometry, routed.routes, carry ? { layout: layoutText } : {});
}
/** The same export as version 0.8.0 wrote it. */
const olderDrawio = (input: InputDocument, layoutText: string) => handDrawio(input, layoutText, true, renderFormOne);
const autoDrawio = (input: InputDocument): string =>
  renderAutoDrawio(autoLayout(input, { fast: true }).recommended.drawing, 'auto', input);

function wrappers(text: string): XmlElement[] {
  const errors: string[] = [];
  const xml = new DOMParser({ onError: (level, message) => { errors.push(`${level}: ${message}`); } }).parseFromString(text, 'text/xml');
  expect(errors).toEqual([]);
  return [...Array.from(xml.getElementsByTagName('object')), ...Array.from(xml.getElementsByTagName('UserObject'))];
}
const attributes = (e: XmlElement): Record<string, string> =>
  Object.fromEntries(Array.from({ length: e.attributes.length }, (_, i) => [e.attributes.item(i)!.name, e.attributes.item(i)!.value]));
/** The keys that are not meta: the cell id, its text, the `pg-*` keys, the generated tooltip and the generated tags. */
const NOT_META = /^(?:id|label|tooltip|tags|pg-.*)$/;
const meta = (e: XmlElement) => Object.fromEntries(Object.entries(attributes(e)).filter(([key]) => !NOT_META.test(key)));
/** What a reader binds to: the kind, the id and the meta of each cell with a `pg-id`, sorted. */
const identities = (text: string) => wrappers(text).filter(e => e.hasAttribute('pg-id'))
  .map(e => JSON.stringify([e.getAttribute('pg-kind'), e.getAttribute('pg-id'), meta(e)])).sort();
const linkEnds = (text: string) => wrappers(text).filter(e => e.getAttribute('pg-kind') === 'link')
  .map(e => [e.getAttribute('pg-id'), e.getAttribute('pg-from'), e.getAttribute('pg-to')].join(' ')).sort();
const root = (text: string): Record<string, string> => {
  const found = wrappers(text).filter(e => e.getAttribute('id') === 'pg:root');
  expect(found).toHaveLength(1);
  return attributes(found[0]!);
};

describe('draw.io binding of a hand layout', () => {
  const input = parseInput(readFileSync(SHEET, 'utf8'));
  const layoutText = readFileSync(LAYOUT, 'utf8');

  it('binds the same objects with the same meta and the same link ends as the automatic export', async () => {
    const hand = await handDrawio(input, layoutText), auto = autoDrawio(input);
    expect(identities(hand)).toEqual(identities(auto));
    expect(linkEnds(hand)).toEqual(linkEnds(auto));
    // The fixture has meta on a group, a node, a port and a link, so the comparison is not empty.
    const kinds = identities(hand).map(line => JSON.parse(line) as [string, string, Record<string, string>]).filter(([, , m]) => Object.keys(m).length);
    expect(new Set(kinds.map(([kind]) => kind))).toEqual(new Set(['group', 'node', 'port', 'link']));
  });

  it('keeps the cell ids of the hand writer and binds the label and the icon to their owners', async () => {
    const hand = wrappers(await handDrawio(input, layoutText));
    const byId = new Map(hand.map(e => [e.getAttribute('id'), attributes(e)]));
    expect(byId.get('router')).toMatchObject({ 'pg-kind': 'node', 'pg-id': 'router', 'pg-class': 'router', job: 'node-router' });
    expect(byId.get('core')).toMatchObject({ 'pg-kind': 'group', 'pg-id': 'core', map: 'core-site' });
    expect(byId.get('pg:port:router.eth0#1')).toMatchObject({ 'pg-kind': 'port', 'pg-id': 'router:eth0', 'pg-node': 'router', 'pg-port': 'eth0', 'pg-side': 'bottom', device: 'eth0' });
    expect(byId.get('uplink')).toMatchObject({ 'pg-kind': 'link', 'pg-id': 'uplink', 'pg-from': 'router:eth0', 'pg-to': 'switch:p1', capacity: '10000000000' });
    expect(byId.get('router.eth1~server')).toMatchObject({ 'pg-kind': 'link', 'pg-id': 'router:eth1->server', 'pg-to': 'server' });
    expect(byId.get('pg:label:uplink')).toEqual({ id: 'pg:label:uplink', label: '10G', 'pg-kind': 'link-label', 'pg-of': 'uplink' });
    expect(byId.get('pg:icon:router')).toEqual({ id: 'pg:icon:router', label: '', 'pg-kind': 'node-icon', 'pg-of': 'router' });
  });

  it('writes the schema and the root meta on the root, and the layout keys only when the layout is carried', async () => {
    const carried = root(await handDrawio(input, layoutText));
    expect(Object.keys(carried)).toEqual(['id', 'label', 'pg-schema', 'pg-form', 'pg-layout', 'pg-node-whitespace', 'pg-legend', 'datasource']);
    expect(carried).toMatchObject({ 'pg-schema': '1', 'pg-layout': layoutText, datasource: 'prometheus' });
    const bare = root(await handDrawio(input, layoutText, false));
    expect(bare).toEqual({ id: 'pg:root', label: '', 'pg-schema': '1', datasource: 'prometheus' });
  });

  it('imports its own export with no change', async () => {
    const drawio = await handDrawio(input, layoutText);
    const result = await importDrawio(input, drawio);
    expect(result.reports).toEqual([]);
    expect(checkLayoutText(input, result.layout).errors).toEqual([]);
  });

  it('reports a meta value that the owner changed in drawio', async () => {
    const drawio = (await handDrawio(input, layoutText)).replace('job="node-router"', 'job="other"');
    const result = await importDrawio(input, drawio);
    expect(result.reports.filter(report => report.startsWith('data '))).toEqual(['data router: job changed in drawio; the layout file cannot hold it']);
  });

  it('binds the node of the issue example', async () => {
    const example = parseInput('portograph: 3\ngroups: { site: {} }\nnodes:\n  router: { group: site, meta: { bind: device } }\nlinks: []\n');
    const cells = wrappers(await handDrawio(example, 'layout: 1\nnodes:\n  router: 1 1\nlinks: {}\n'));
    const router = cells.find(e => e.getAttribute('id') === 'router');
    expect(router && attributes(router)).toEqual({ id: 'router', label: 'router', 'pg-kind': 'node', 'pg-id': 'router', bind: 'device' });
  });
});

/** The root keys that the writer before GitHub issue 27 gave: the carried layout and the export options. */
const LEGACY_ROOT = new Set(['id', 'label', 'pg-layout', 'pg-node-whitespace', 'pg-legend']);
const BOUND = new Set(['node', 'port', 'group', 'link', 'link-label', 'node-icon']);

/** A cell in the form of the writer before the binding: an mxCell with its own id and value. */
function bare(wrapper: XmlElement): XmlElement {
  const inner = wrapper.getElementsByTagName('mxCell')[0]!;
  const cell = wrapper.ownerDocument!.createElement('mxCell');
  cell.setAttribute('id', wrapper.getAttribute('id')!);
  cell.setAttribute('value', wrapper.getAttribute('label') ?? '');
  for (const { name, value } of Array.from(inner.attributes)) cell.setAttribute(name, value);
  for (const child of Array.from(inner.childNodes)) cell.appendChild(child);
  wrapper.parentNode!.replaceChild(cell, wrapper);
  return cell;
}

/** A file as the writer before GitHub issue 27 wrote it: bound cells are bare, and the root has no schema and no meta. */
function legacy(text: string): XmlElement {
  const doc = new DOMParser().parseFromString(text, 'text/xml');
  for (const wrapper of Array.from(doc.getElementsByTagName('object'))) if (BOUND.has(wrapper.getAttribute('pg-kind') ?? '')) bare(wrapper);
  const root = Array.from(doc.getElementsByTagName('UserObject')).find(e => e.getAttribute('id') === 'pg:root')!;
  for (const { name } of Array.from(root.attributes)) if (!LEGACY_ROOT.has(name)) root.removeAttribute(name);
  return doc.documentElement!;
}
const text = (e: XmlElement) => new XMLSerializer().serializeToString(e.ownerDocument!);
const byId = (e: XmlElement, id: string) => Array.from(e.getElementsByTagName('*')).find(x => x.getAttribute('id') === id)!;
const dataReports = (reports: string[]) => reports.filter(report => report.startsWith('data '));

describe('import-drawio compares the data of a cell with what its writer wrote', () => {
  const input = parseInput(readFileSync(SHEET, 'utf8'));
  const layoutText = readFileSync(LAYOUT, 'utf8');

  it('reports the tooltip, links and pg-kind that a flattened bus trunk of an older file lost', async () => {
    const mesh = parseInput('portograf: 1\ngroups: {m: {}}\nnodes:\n  x1: {group: m}\n  x4: {group: m}\n  x7: {group: m}\n'
      + 'links:\n  - [x1, x4, {class: sync}]\n  - [x1, x7, {class: sync}]\n  - [x4, x7, {class: sync}]\n');
    const old = legacy(await olderDrawio(mesh, 'layout: 1\nnodes: {x1: 1 1, x4: 1 4, x7: 1 7}\ngroups: {m: 1-3 1-7}\nbuses: {mesh: h3 S class sync @0.25}\nlinks: {}\n'));
    expect(dataReports((await importDrawio(mesh, text(old))).reports)).toEqual([]);
    const trunk = Array.from(old.getElementsByTagName('UserObject')).find(e => e.getAttribute('pg-kind') === 'bus')!;
    const id = trunk.getAttribute('id')!;
    bare(trunk);
    expect(dataReports((await importDrawio(mesh, text(old))).reports)).toEqual([`data ${id}: tooltip, links, pg-kind changed in drawio; the layout file cannot hold it`]);
  });

  it('reports only the data that the owner added to a cell of an older file', async () => {
    const old = legacy(await olderDrawio(input, layoutText));
    expect(dataReports((await importDrawio(input, text(old))).reports)).toEqual([]);
    // drawio Edit Data wraps the bare cell in an object with the text as its label.
    const router = byId(old, 'router');
    const wrapper = old.ownerDocument!.createElement('object');
    wrapper.setAttribute('id', 'router'); wrapper.setAttribute('label', router.getAttribute('value')!); wrapper.setAttribute('custom', 'mine');
    router.parentNode!.replaceChild(wrapper, router);
    router.removeAttribute('id'); router.removeAttribute('value');
    wrapper.appendChild(router);
    expect(dataReports((await importDrawio(input, text(old))).reports)).toEqual(['data router: custom changed in drawio; the layout file cannot hold it']);
  });

  it('keeps a new file whose root lost pg-schema a new file, and reports the deletion', async () => {
    const drawio = (await handDrawio(input, layoutText)).replace(' pg-schema="1"', '');
    expect(drawio).not.toContain('pg-schema');
    expect(dataReports((await importDrawio(input, drawio)).reports)).toEqual(['data pg:root: pg-schema changed in drawio; the layout file cannot hold it']);
  });

  it('compares the data that the owner gave a cell of an older file with the result as it is', async () => {
    const edited = async (job: string) => {
      const old = legacy(await olderDrawio(input, layoutText));
      const router = byId(old, 'router');
      const wrapper = old.ownerDocument!.createElement('object');
      wrapper.setAttribute('id', 'router'); wrapper.setAttribute('label', router.getAttribute('value')!); wrapper.setAttribute('job', job);
      router.parentNode!.replaceChild(wrapper, router);
      router.removeAttribute('id'); router.removeAttribute('value');
      wrapper.appendChild(router);
      return dataReports((await importDrawio(input, text(old))).reports);
    };
    // The result file writes job="node-router" from the input meta, so this value is not lost.
    expect(await edited('node-router')).toEqual([]);
    expect(await edited('other')).toEqual(['data router: job changed in drawio; the layout file cannot hold it']);
  });

  it('keeps an older file legacy when the owner adds a cell with pg-kind', async () => {
    const old = legacy(await olderDrawio(input, layoutText));
    const note = old.ownerDocument!.createElement('object');
    note.setAttribute('id', 'note'); note.setAttribute('label', 'Note'); note.setAttribute('pg-kind', 'node');
    const cell = old.ownerDocument!.createElement('mxCell');
    cell.setAttribute('vertex', '1'); cell.setAttribute('parent', 'pg:sheet');
    note.appendChild(cell);
    old.getElementsByTagName('root')[0]!.appendChild(note);
    const reports = (await importDrawio(input, text(old))).reports;
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatch(/^added note: /);
  });

  it('keeps an older file legacy when the owner types pg-kind on an old cell', async () => {
    const old = legacy(await olderDrawio(input, layoutText));
    const router = byId(old, 'router');
    const wrapper = old.ownerDocument!.createElement('object');
    wrapper.setAttribute('id', 'router'); wrapper.setAttribute('label', router.getAttribute('value')!); wrapper.setAttribute('pg-kind', 'node');
    router.parentNode!.replaceChild(wrapper, router);
    router.removeAttribute('id'); router.removeAttribute('value');
    wrapper.appendChild(router);
    // The result file writes pg-kind="node" on router too, so the typed value is not lost, and no other cell is an edit.
    // The bound pg-kind on a file with no pg-schema gives the one origin report (owner ruling, round 4).
    expect((await importDrawio(input, text(old))).reports).toEqual([ORIGIN]);
  });

  it('reports a root meta value that the owner changed, and keeps the carried layout', async () => {
    const drawio = (await handDrawio(input, layoutText)).replace('datasource="prometheus"', 'datasource="other"');
    const result = await importDrawio(input, drawio);
    expect(dataReports(result.reports)).toEqual(['data pg:root: datasource changed in drawio; the layout file cannot hold it']);
    expect(checkLayoutText(input, result.layout).errors).toEqual([]);
  });
});

const ORIGIN = 'origin pg:root: the file has binding cells but no pg-schema; it may be an old export, or binding data was deleted in drawio; binding edits may be missing from this report';
const origin = (reports: string[]) => reports.filter(report => report.startsWith('origin '));

describe('import-drawio reports a file of ambiguous origin', () => {
  const input = parseInput(readFileSync(SHEET, 'utf8'));
  const layoutText = readFileSync(LAYOUT, 'utf8');

  it('reports a new file whose pg-schema, pg-id and pg-of were deleted', async () => {
    const stripped = (await handDrawio(input, layoutText)).replace(/ pg-(?:schema|id|of)="[^"]*"/g, '');
    expect(stripped).toContain('pg-kind="node"');
    expect(origin((await importDrawio(input, stripped)).reports)).toEqual([ORIGIN]);
  });

  it('reports an older file whose router has a pg-kind and a pg-id typed by hand', async () => {
    const old = legacy(await olderDrawio(input, layoutText));
    const router = byId(old, 'router');
    const wrapper = old.ownerDocument!.createElement('object');
    wrapper.setAttribute('id', 'router'); wrapper.setAttribute('label', router.getAttribute('value')!);
    wrapper.setAttribute('pg-kind', 'node'); wrapper.setAttribute('pg-id', 'router');
    router.parentNode!.replaceChild(wrapper, router);
    router.removeAttribute('id'); router.removeAttribute('value');
    wrapper.appendChild(router);
    expect(origin((await importDrawio(input, text(old))).reports)).toEqual([ORIGIN]);
  });

  it('gives no origin report for an authentic older export', async () => {
    const fixture = 'test/fixtures/review-07/fill-order-ab';
    const doc = parseInput(readFileSync(`${fixture}.input.yaml`, 'utf8'));
    const reports = (await importDrawio(doc, readFileSync('test/fixtures/drawio-import/pre-wrap.drawio', 'utf8'))).reports;
    expect(origin(reports)).toEqual([]);
    expect(origin((await importDrawio(input, text(legacy(await olderDrawio(input, layoutText))))).reports)).toEqual([]);
  });

  it('gives no origin report for a new file', async () => {
    expect(origin((await importDrawio(input, await handDrawio(input, layoutText))).reports)).toEqual([]);
  });
});
