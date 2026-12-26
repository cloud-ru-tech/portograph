import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as pg from '../src/index.js';
import { DOMParser } from '@xmldom/xmldom';
import { exportDrawing } from '../src/auto/cli.js';
import { digest } from '../src/auto/digest.js';
import { makeNetwork } from '../src/auto/network.js';

/** Small sheets, each with one case of a port on a frame. */
const sheets: Record<string, string> = {
  passage: `
groups: {hall: {ports: [p]}}
nodes: {lamp: {ports: [a]}, pine: {group: hall, ports: [a, b]}, oak: {group: hall, ports: [a]}}
links: [[lamp.a, hall.p], [hall.p, pine.a], [pine.b, oak.a]]`,
  'an idle port': `
groups: {hall: {ports: [p, spare]}}
nodes: {lamp: {}, pine: {group: hall}}
links: [[lamp, hall.p], [hall.p, pine]]`,
  'an empty group': `
groups: {hall: {ports: [p, q, spare]}}
nodes: {lamp: {ports: [a]}, mast: {}}
links: [[lamp.a, hall.p], [mast, hall.q], [lamp, mast]]`,
  'only groups': `
groups: {hall: {ports: [p]}, yard: {ports: [p]}}
links: [[hall.p, yard.p]]
nodes: {}`,
  'a self-link': `
groups: {hall: {ports: [p]}}
nodes: {lamp: {}, pine: {group: hall}}
links: [[hall.p, hall.p], [lamp, hall.p], [hall.p, pine]]`,
  'a self-link alone': `
groups: {hall: {ports: [p]}}
nodes: {pine: {group: hall}}
links: [[hall.p, hall.p]]`,
  'two ports of one group': `
groups: {hall: {ports: [p, q]}}
nodes: {lamp: {}, mast: {}, pine: {group: hall}}
links: [[hall.p, hall.q], [lamp, hall.p], [mast, hall.q], [hall.p, pine]]`,
  'turned names': `
classes: {tall: {portLabel: {turn: always, fontSize: 12}}}
sheet: {flow: TB}
groups: {hall: {class: tall, ports: [uplink-one, uplink-two]}}
nodes: {lamp: {ports: [a, b]}, pine: {group: hall}, oak: {group: hall}}
links: [[lamp.a, hall.uplink-one], [lamp.b, hall.uplink-two], [hall.uplink-one, pine], [hall.uplink-two, oak]]`,
  'a bottom title': `
groups: {hall: {label: Hall of trees, titleSide: bottom, ports: [p]}}
nodes: {lamp: {}, pine: {group: hall}, oak: {group: hall}}
links: [[lamp, hall.p], [hall.p, pine], [hall.p, oak]]`,
  'a duo': `
groups: {hall: {ports: [p]}}
nodes: {lamp: {}, pine: {group: hall, ports: [a]}, oak: {group: hall, ports: [a]}}
duos: {trees: {nodes: [pine, oak], label: Trees}}
links: [[lamp, hall.p], [hall.p, pine.a], [hall.p, oak.a], [pine, oak]]`,
  'a mesh': `
groups: {hall: {ports: [p]}}
nodes: {lamp: {}, pine: {group: hall}, oak: {group: hall}, elm: {group: hall}}
links:
  - [pine, oak, {class: sync}]
  - [oak, elm, {class: sync}]
  - [elm, pine, {class: sync}]
  - [lamp, hall.p]
  - [hall.p, pine, {class: sync}]`,
  'nested groups': `
groups: {yard: {ports: [p]}, hall: {parent: yard, ports: [p]}}
nodes: {lamp: {}, pine: {group: hall}, oak: {group: yard}}
links: [[lamp, yard.p], [yard.p, hall.p], [hall.p, pine], [yard.p, oak]]`,
  'a placement relation': `
groups: {hall: {ports: [p]}}
nodes: {lamp: {}, pine: {group: hall}, oak: {group: hall}}
placement: [{above: [lamp, hall]}, {sameRow: [pine, oak]}]
links: [[lamp, hall.p], [hall.p, pine], [hall.p, oak]]`,
};
const read = (name: string) => pg.parse('portograph: 3' + sheets[name]!);

const sorted = (v: unknown): unknown => Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sorted((v as Record<string, unknown>)[k])])) : v;

describe('a sheet with ports on a frame, laid out', () => {
  describe.each(Object.keys(sheets))('%s', name => {
    const doc = read(name), net = makeNetwork(doc);
    it.each(([
      [undefined, true], [undefined, false], ['free', true], ['grid', false], ['general', false],
    ] as const).filter(([engine]) => !doc.placement || engine === undefined || engine === 'grid'))('gives valid drawings with engine %s, fast %s', (engine, fast) => {
      const result = pg.autoLayout(doc, { engine, fast });
      for (const c of [result.recommended, ...result.alternatives]) expect(pg.evaluate(net, c.drawing).errors).toEqual([]);
      const { drawing } = result.recommended;
      const declared = Object.entries(doc.groups).flatMap(([id, g]) => (g.ports ?? []).map(p => id + '.' + p.name));
      expect(drawing.pins.filter(p => p.kind === 'named' && doc.groups[p.owner]).map(p => p.id).sort()).toEqual(declared.sort());

      // Save and replay: the same drawing, also from a file with sorted keys (R11).
      const saved = pg.saveAutoLayout(doc, drawing);
      expect(pg.restoreAutoLayout(doc, saved)).toEqual(JSON.parse(saved).drawing);
      const restored = pg.restoreFinalLayout(JSON.stringify(sorted(JSON.parse(saved))));
      expect(restored.drawing).toEqual(JSON.parse(saved).drawing);
      expect(pg.serializeLayoutModel(pg.restoreFinalLayout(saved))).toBe(saved);
      expect(pg.score(restored).errors).toEqual([]);
      expect(pg.render(restored)).toBe(pg.render({ document: doc, drawing }));
    });
  });

  it('is the same drawing for each order of the records, and in workers', async () => {
    for (const name of ['nested groups', 'two ports of one group']) {
      const doc = read(name), reversed = <T>(v: Record<string, T>) => Object.fromEntries(Object.entries(v).reverse());
      const { drawing } = pg.autoLayout(doc, { fast: true }).recommended;
      const other = { ...doc, groups: reversed(doc.groups), nodes: reversed(doc.nodes), links: [...doc.links].reverse() };
      const byId = (d: pg.Drawing) => ({ ...d, items: [...d.items].sort((a, b) => a.id < b.id ? -1 : 1), pins: [...d.pins].sort((a, b) => a.id < b.id ? -1 : 1), links: [...d.links].sort((a, b) => a.id < b.id ? -1 : 1) });
      expect(byId(pg.autoLayout(other, { fast: true }).recommended.drawing)).toEqual(byId(drawing));
      // The workers load the built files.
      const built = await import(pathToFileURL('dist/index.js').href) as typeof pg;
      expect((await built.autoLayoutParallel(doc, { fast: true })).recommended.drawing).toEqual(drawing);
    }
  });

  it('takes a previous drawing with ports on a frame', () => {
    const doc = read('passage'), { drawing } = pg.layout(doc, { fast: true });
    const previous = pg.saveAutoLayout(doc, drawing);
    const edited = pg.parse('portograph: 3' + sheets.passage!.replace(', [pine.b, oak.a]', ''));
    for (const next of [doc, edited]) {
      const result = pg.autoLayout(next, { previous, fast: true });
      expect(pg.evaluate(makeNetwork(next), result.recommended.drawing).errors).toEqual([]);
    }
  });

  it('refuses a saved layout with a port of another box, side or owner', () => {
    const doc = read('passage'), { drawing } = pg.layout(doc, { fast: true });
    const saved = pg.saveAutoLayout(doc, drawing);
    const forge = (edit: (p: pg.Terminal) => void) => {
      const copy = JSON.parse(saved);
      edit(copy.drawing.pins.find((p: pg.Terminal) => p.id === 'hall.p'));
      return JSON.stringify({ ...copy, geometry: digest(copy.drawing) });
    };
    for (const edit of [
      (p: pg.Terminal) => { p.w += 4; }, (p: pg.Terminal) => { p.owner = 'pine'; }, (p: pg.Terminal) => { p.kind = 'frame'; },
      (p: pg.Terminal) => { p.side = p.side === 'N' ? 'S' : 'N'; },
    ]) expect(() => pg.restoreAutoLayout(doc, forge(edit))).toThrow('Invalid saved geometry');
  });
});

describe('the exports of a sheet with ports on a frame', () => {
  const doc = read('passage');
  doc.groups.hall!.ports = [
    { name: 'p', class: 'boundary', meta: { zone: 'edge' } },
    { name: 'p', meta: { zone: 'spare' } },
  ];
  doc.css = '.group .port.boundary .pill { fill: #123456 }';
  let model: pg.LayoutModel;
  beforeAll(() => { model = pg.layout(doc, { fast: true }); });

  it('writes named ports, class and selected metadata in SVG, and uses the supplied CSS for detached SVG and PNG', () => {
    const drawing = structuredClone(model.drawing);
    const options = { theme: 'light', meta: ['zone'] } as const;
    const svg = pg.render({ document: doc, drawing }, options);
    expect(svg).toBe(pg.render(model, options));
    expect(svg).toMatch(/data-pg-kind="port" data-id="hall\.p" data-owner="hall" data-side="[NESW]" data-kind="named" data-active="true" data-meta-zone="edge"/);
    expect(svg).toMatch(/data-pg-kind="port" data-id="hall\.p#2" data-owner="hall" data-side="[NESW]" data-kind="named" data-active="false" data-meta-zone="spare"/);
    expect(pg.render(model, { theme: 'light', meta: [] })).toContain('fill="#123456"');
    expect(pg.render({ document: doc, drawing }, { theme: 'light' })).toContain('fill="#123456"');
    expect(exportDrawing(drawing, '.png', 1, 'light', {}, doc)).toEqual(pg.renderAutoPng(model.drawing, 1, 'light'));
    expect(pg.autoSvgDiagnostics(drawing, ['zone', 'missing'], doc)).toMatchObject([
      { code: 'SVG_META_KEY_UNUSED', message: expect.stringMatching(/Keys: missing$/) },
    ]);
  });

  it('binds both sides of the passage and the repeated idle port to the group in draw.io', () => {
    const drawing = structuredClone(model.drawing);
    const inspect = (xml: string, meta: boolean) => {
      const file = new DOMParser().parseFromString(xml, 'text/xml');
      const objects = Array.from(file.getElementsByTagName('object'));
      const byId = (id: string) => objects.find(object => object.getAttribute('pg-id') === id)!;
      const root = objects.find(object => object.getAttribute('id') === '0')!;
      expect(root.getAttribute('pg-schema')).toBe('1');
      for (const [id, zone] of [['hall:p', 'edge'], ['hall:p#2', 'spare']]) {
        const port = byId(id!);
        expect(port.getAttribute('pg-kind')).toBe('port');
        expect(port.getAttribute('pg-group')).toBe('hall');
        expect(port.hasAttribute('pg-node')).toBe(false);
        expect(port.getAttribute('pg-port')).toBe('p');
        if (meta) expect(port.getAttribute('zone')).toBe(zone);
        else expect(port.hasAttribute('zone')).toBe(false);
        expect(port.getElementsByTagName('mxCell')[0]!.getAttribute('parent')).toBe(byId('hall').getAttribute('id'));
      }
      const port = byId('hall:p');
      expect(port.getAttribute('pg-class')).toBe('boundary');
      for (const [id, end, terminal] of [['lamp:a->hall:p', 'pg-to', 'target'], ['hall:p->pine:a', 'pg-from', 'source']]) {
        const link = byId(id!);
        expect(link.getAttribute(end!)).toBe('hall:p');
        expect(link.getElementsByTagName('mxCell')[0]!.getAttribute(terminal!)).toBe(port.getAttribute('id'));
      }
    };
    inspect(pg.drawio(model), true);
    inspect(pg.renderAutoDrawio(drawing), false);
    expect(exportDrawing(drawing, '.drawio', undefined, 'auto', {}, doc)).toBe(pg.drawio(model));
    expect(pg.autoDrawioDiagnostics(drawing, doc)).toEqual([]);
  });

  it('refuses removed or added group ports and changes to either end of a link on a group port', () => {
    const drawing = structuredClone(model.drawing);
    const older = pg.parse('groups: {hall: {}}\nnodes: {}');
    const edits = [
      { document: older, drawing },
      { document: doc, drawing: pg.layout(older, { fast: true }).drawing },
      { document: { ...doc, links: doc.links.slice(1) }, drawing },
      { document: { ...doc, links: [...doc.links, doc.links[0]!] }, drawing },
    ];
    const linked = structuredClone(doc);
    linked.links[0]!.id = 'entry';
    const moved = structuredClone(linked);
    moved.links[0]!.from = { node: 'lamp' };
    edits.push({ document: moved, drawing: pg.layout(linked, { fast: true }).drawing });
    for (const { document, drawing } of edits) for (const run of [
      () => pg.render({ document, drawing }), () => pg.drawio({ document, drawing }),
      () => pg.autoSvgDiagnostics(drawing, ['zone'], document), () => pg.autoDrawioDiagnostics(drawing, document),
      () => exportDrawing(drawing, '.png', 1, 'light', {}, document),
    ]) expect(run).toThrow(expect.objectContaining({ code: 'GROUP_PORT_DRAWING_MISMATCH' }));
  });

  it('preserves the existing behavior for a stale binding unrelated to a group port', () => {
    const source = 'nodes: {lamp: [a], pine: {}}\nlinks: [[lamp.a, pine, {id: entry}]]';
    for (const groups of ['', '\ngroups: {hall: {ports: [idle]}}']) {
      const drawing = pg.layout(pg.parse(source + groups), { fast: true }).drawing;
      const document = pg.parse(source.replace('[a]', '[b]').replace('lamp.a', 'lamp.b') + groups);
      expect(pg.render({ document, drawing })).toContain('data-id="lamp.a"');
      expect(pg.drawio({ document, drawing })).toContain('pg-from="lamp:b"');
      expect(exportDrawing(drawing, '.png', 1, 'light', {}, document)).toEqual(pg.renderAutoPng(drawing, 1, 'light'));
    }
  });

  describe('in the command line', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pg-group-ports-auto-')), input = join(dir, 'in.yaml');
    writeFileSync(input, 'portograph: 3' + sheets.passage + '\n');
    afterAll(() => rmSync(dir, { recursive: true, force: true }));
    const cli = (...args: string[]) => spawnSync(process.execPath, ['bin/portograph.mjs', ...args, '--diagnostics', 'json'], { encoding: 'utf8' });

    it('renders SVG and PNG and replays the saved layout', () => {
      const out = join(dir, 'a.svg'), again = join(dir, 'b.svg');
      expect(cli('render', input, '--fast', '-o', out).status).toBe(0);
      expect(cli('render', join(dir, 'a.layout.json'), '-o', again).status).toBe(0);
      expect(cli('render', join(dir, 'a.layout.json'), '-o', join(dir, 'c.png')).status).toBe(0);
      expect(cli('score', join(dir, 'a.layout.json')).status).toBe(0);
    });

    it.each([['drawio', []], ['svg', ['--meta', 'zone']]])('writes and replays %s', (format, flags) => {
      const out = join(dir, `binding-${format}.${format}`), again = join(dir, `replay.${format}`);
      expect(cli('render', input, '--fast', '--format', format, ...flags, '-o', out).status).toBe(0);
      expect(cli('render', join(dir, `binding-${format}.layout.json`), '--format', format, ...flags, '-o', again).status).toBe(0);
      expect(readFileSync(again)).toEqual(readFileSync(out));
    });
  });
});
