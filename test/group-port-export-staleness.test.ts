import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import type * as pg from '../src/index.js';

const mismatch = expect.objectContaining({ code: 'GROUP_PORT_DRAWING_MISMATCH' });
const passage = `
groups: {grove: {ports: [{name: gate, label: Approach, class: uplink}, {name: gate, label: Spare}]}}
nodes: {ash: {}, fern: {}}
duos: {pair: {nodes: [ash, fern]}}
links: [[grove.gate, ash, {id: approach, label: copper}]]
`;
const edits = [
  ['repeated names', (doc: pg.InputDocument) => { doc.groups.grove!.ports!.reverse(); }],
  ['idle caption', (doc: pg.InputDocument) => { doc.groups.grove!.ports![1]!.label = 'Unused'; }],
  ['port class', (doc: pg.InputDocument) => { doc.groups.grove!.ports![0]!.class = 'downlink'; }],
  ['port size', (doc: pg.InputDocument) => { doc.classes = { uplink: { portLabel: { fontSize: 12 } } }; }],
  ['port turn', (doc: pg.InputDocument) => { doc.classes = { uplink: { portLabel: { turn: 'always' } } }; }],
  ['link class', (doc: pg.InputDocument) => { doc.links[0]!.class = 'backup'; }],
  ['link label', (doc: pg.InputDocument) => { doc.links[0]!.label = 'fibre'; }],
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

  it('allows metadata and CSS rebinding on a supplied copy', async () => {
    const api = await load();
    const document = api.parse(passage);
    const drawing = structuredClone(api.layout(document, { fast: true }).drawing);
    document.groups.grove!.ports![0]!.meta = { zone: 'edge', tooltip_alt: 'a & b' };
    document.css = '.group .pill { fill: #123456 }';
    const svg = api.render({ document, drawing }, { theme: 'light', meta: ['zone'] });
    expect(svg).toContain('data-meta-zone="edge"');
    expect(svg).toContain('fill="#123456"');
    const xml = api.drawio({ document, drawing }, { theme: 'light' });
    expect(xml).toContain('zone="edge"');
    expect(xml).toContain('tooltip_alt="a &amp;amp; b"');
  });
});
