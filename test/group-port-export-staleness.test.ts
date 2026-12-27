import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import type * as pg from '../src/index.js';

const mismatch = expect.objectContaining({ code: 'GROUP_PORT_DRAWING_MISMATCH' });
const passage = `
groups: {grove: {ports: [{name: gate, label: Approach, class: uplink}, {name: gate, label: Spare}]}}
nodes: {ash: {}, fern: {}}
duos: {pair: {nodes: [ash, fern]}}
links: [[grove.gate, ash, {id: approach, label: copper, class: custom}]]
`;
const edits = [
  ['repeated names', (doc: pg.InputDocument) => { doc.groups.grove!.ports!.reverse(); }],
  ['idle caption', (doc: pg.InputDocument) => { doc.groups.grove!.ports![1]!.label = 'Unused'; }],
  ['port class', (doc: pg.InputDocument) => { doc.groups.grove!.ports![0]!.class = 'downlink'; }],
  ['port size', (doc: pg.InputDocument) => { doc.classes = { uplink: { portLabel: { fontSize: 12 } } }; }],
  ['port turn', (doc: pg.InputDocument) => { doc.classes = { uplink: { portLabel: { turn: 'always' } } }; }],
  ['link class', (doc: pg.InputDocument) => { doc.links[0]!.class = 'backup'; }],
  ['link label', (doc: pg.InputDocument) => { doc.links[0]!.label = 'fibre'; }],
  ['link dash', (doc: pg.InputDocument) => { doc.classes = { custom: { line: 'dashed' } }; }],
  ['link solid override', (doc: pg.InputDocument) => { doc.classes = { custom: { line: 'solid' } }; }],
  ['link primary flag', (doc: pg.InputDocument) => { doc.primaryPath = ['approach']; }],
  ['direction through a duo', (doc: pg.InputDocument) => { doc.nodes.ash!.group = doc.nodes.fern!.group = 'grove'; }],
] as const;

describe.each(['index', 'browser'])('group port binding on %s', file => {
  const load = async () => await import(pathToFileURL(`dist/${file}.js`).href) as typeof pg;

  it.each(edits)('refuses stale %s in both directions', async (_name, edit) => {
    const api = await load();
    const before = api.parse(passage), after = api.parse(passage);
    edit(after);
    const first = api.layout(before, { fast: true }).drawing, second = api.layout(after, { fast: true }).drawing;
    for (const [document, source] of [[after, first], [before, second]] as const) {
      const drawing = structuredClone(source);
      for (const run of [
        () => api.render({ document, drawing }), () => api.drawio({ document, drawing }),
        () => api.renderAutoSvg(drawing, 'light', { meta: ['zone'] }, document),
        () => api.autoSvgDiagnostics(drawing, ['zone'], document), () => api.autoDrawioDiagnostics(drawing, document),
      ]) expect(run).toThrow(mismatch);
      if (file === 'index') expect(() => api.renderAutoPng(drawing, 1, 'light', {}, document)).toThrow(mismatch);
      expect(api.autoSvgDiagnostics(drawing, [], document)).toEqual([]);
    }
  });

  it('checks direction at the unnamed frame end of a link on another group port', async () => {
    const api = await load();
    const yaml = 'groups: {grove: {ports: [gate]}, edge: {}}\nnodes: {}\nlinks: [[grove.gate, edge]]';
    const before = api.parse(yaml), after = api.parse(yaml.replace('grove: {ports:', 'grove: {parent: edge, ports:'));
    for (const [source, document] of [[before, after], [after, before]] as const) {
      const { drawing } = api.layout(source, { fast: true });
      expect(() => api.drawio({ document, drawing })).toThrow(expect.objectContaining({
        code: 'GROUP_PORT_DRAWING_MISMATCH', path: '$.links[0].to',
      }));
    }
  });

  it('uses the labels and classes stated by a binding-only document', async () => {
    const api = await load();
    const document = api.parse(passage);
    const drawing = structuredClone(api.layout(document, { fast: true }).drawing);
    const binding = { groups: document.groups, nodes: document.nodes, links: document.links };
    expect(api.renderAutoDrawio(drawing, 'light', binding)).toContain('label="Approach#1"');
    const changed = structuredClone(binding);
    changed.groups.grove!.ports![1]!.label = 'Unused';
    expect(() => api.renderAutoDrawio(drawing, 'light', changed)).toThrow(mismatch);
    changed.groups = binding.groups;
    changed.links[0]!.class = 'backup';
    expect(() => api.renderAutoSvg(drawing, 'light', {}, changed)).toThrow(mismatch);
  });

  it('allows the visible qualifier of a label when a binding-only source omits the label that caused it', async () => {
    const api = await load();
    const document = api.parse(passage);
    document.groups.grove!.ports![1]!.label = 'Approach';
    const drawing = structuredClone(api.layout(document, { fast: true }).drawing);
    const binding = { groups: document.groups, nodes: document.nodes, links: document.links };
    delete binding.groups.grove!.ports![1]!.label;
    expect(api.renderAutoDrawio(drawing, 'light', binding)).toContain('label="Approach (gate#1)"');
  });

  it.each([
    ['first port', [], 'Approach [gate]'],
    ['later port without a collision', [{ name: 'lead', label: 'Different' }], 'Approach [gate]'],
    ['later port without an intermediate collision', [{ name: 'lead', label: 'Approach' }], 'Approach [gate] [gate]'],
  ] as const)('rejects a literal collision suffix on a %s', async (_name, earlier, label) => {
    const api = await load();
    const doc = api.parse('groups: {grove: {ports: [gate, spare]}}\nnodes: {ash: {}}\nlinks: [[grove.gate, ash]]');
    doc.groups.grove!.ports = [...earlier, { name: 'gate', label }, { name: 'spare' }];
    const drawing = structuredClone(api.layout(doc, { fast: true }).drawing);
    const ports = [...earlier.map(port => ({ name: port.name })), { name: 'gate', label: 'Approach' }, { name: 'spare' }];
    const binding = { groups: { grove: { ports } }, nodes: doc.nodes, links: doc.links };
    expect(() => api.renderAutoSvg(drawing, 'light', {}, binding)).toThrow(mismatch);
    expect(() => api.renderAutoDrawio(drawing, 'light', binding)).toThrow(mismatch);
  });

  it('accepts each suffix supported by the drawn caption of an earlier port with an omitted label', async () => {
    const api = await load();
    const doc = api.parse('groups: {grove: {ports: [lead, second, gate]}}\nnodes: {ash: {}}\nlinks: [[grove.gate, ash]]');
    doc.groups.grove!.ports = [
      { name: 'lead', label: 'Approach ' }, { name: 'second', label: 'Approach [gate]' }, { name: 'gate', label: 'Approach' },
    ];
    const drawing = structuredClone(api.layout(doc, { fast: true }).drawing);
    const expected = api.renderAutoDrawio(drawing, 'light', doc);
    expect(expected).toContain('label="Approach [gate] [gate]"');
    const ports = [{ name: 'lead' }, { name: 'second' }, { name: 'gate', label: 'Approach' }];
    const binding = { groups: { grove: { ports } }, nodes: doc.nodes, links: doc.links };
    expect(api.renderAutoDrawio(drawing, 'light', binding)).toBe(expected);
    expect(api.renderAutoSvg(drawing, 'light', {}, binding)).toBe(api.renderAutoSvg(drawing, 'light', {}, doc));
  });

  it('keeps the existing line flag binding for a link with no group port', async () => {
    const api = await load();
    const doc = api.parse('groups: {grove: {ports: [gate]}}\nnodes: {ash: {}, fern: {}}\nlinks: [[grove.gate, ash], [ash, fern, {id: local, class: custom}]]');
    const { drawing } = api.layout(doc, { fast: true });
    const svg = api.renderAutoSvg(drawing), xml = api.renderAutoDrawio(drawing);
    const document = { ...doc, classes: { custom: { line: 'dashed' } } as const, primaryPath: ['local'] };
    expect(api.render({ document, drawing })).toBe(svg);
    expect(api.drawio({ document, drawing })).toBe(xml);
  });

  it('allows metadata and CSS rebinding on a supplied copy', async () => {
    const api = await load();
    const document = api.parse(passage);
    const drawing = structuredClone(api.layout(document, { fast: true }).drawing);
    document.groups.grove!.ports![0]!.meta = { zone: 'edge', tooltip_alt: 'a & b' };
    document.css = '.group .pill { fill: #123456 }\n.link .link-line { stroke-dasharray: 6 2 }';
    const svg = api.render({ document, drawing }, { theme: 'light', meta: ['zone'] });
    expect(svg).toContain('data-meta-zone="edge"');
    expect(svg).toContain('fill="#123456"');
    expect(svg).toContain('stroke-dasharray="6 2"');
    const xml = api.drawio({ document, drawing }, { theme: 'light' });
    expect(xml).toContain('zone="edge"');
    expect(xml).toContain('tooltip_alt="a &amp;amp; b"');
  });
});
