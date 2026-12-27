/** Edits that draw.io permits on a file with foldable frames and relative ports: `import-drawio` reads or names each one. */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseInput } from '../src/parse.js';
import { checkLayoutText } from '../src/layout-file/check.js';
import { stringifyLayout } from '../src/layout-file/serialize.js';
import { routeLayout } from '../src/route/index.js';
import { renderDrawio } from '../src/render/drawio.js';
import { importDrawio } from '../src/drawio-import/index.js';
import { Edit } from './drawio-editor.js';

const SHEET = 'test/fixtures/drawio-import/form-1/every-route', PORTS = 'test/fixtures/group-ports/import-keeps-frame-slots';
const open = async (source: string) => {
  const input = parseInput(readFileSync(`${source}.yaml`, 'utf8')), layout = readFileSync(`${source}.layout.yaml`, 'utf8');
  const resolved = checkLayoutText(input, layout).resolved!, routed = await routeLayout(input, resolved);
  const edit = new Edit(renderDrawio(input, routed.geometry, routed.routes, { layout }));
  return { input, edit, canonical: stringifyLayout(resolved), read: () => importDrawio(input, edit.text()) };
};
/** Fold a frame as drawio does: the cell gets the size of its title, and `alternateBounds` keeps the open size. */
function fold(edit: Edit, id: string) {
  const g = edit.geometry(id), open = edit.doc.createElement('mxRectangle');
  for (const [k, v] of [['x', g.getAttribute('x')], ['y', g.getAttribute('y')], ['width', g.getAttribute('width')], ['height', g.getAttribute('height')], ['as', 'alternateBounds']]) open.setAttribute(k!, v!);
  g.appendChild(open);
  g.setAttribute('width', '110'); g.setAttribute('height', '22');
  edit.cell(id).setAttribute('collapsed', '1');
}
/** Put a port in another cell as drawio does when a person drops it there: it stays relative, so it jumps. */
const drop = (edit: Edit, id: string, parent: string) => edit.cell(id).setAttribute('parent', parent);

describe('import-drawio reads a folded frame at its open size', () => {
  it.each(['rack', 'west'])('names the fold of %s and keeps the layout', async id => {
    const s = await open(SHEET);
    fold(s.edit, id);
    expect(await s.read()).toEqual({ layout: s.canonical, reports: [`folded ${id}: the frame is folded in drawio; the layout file holds no fold state, so the next export opens it`], errors: [] });
  });

  it('reads the move of a folded frame as the move of the open one', async () => {
    const moved = await open(SHEET), folded = await open(SHEET);
    moved.edit.move('rack', 0, 60);
    folded.edit.move('rack', 0, 60);
    fold(folded.edit, 'rack');
    const a = await moved.read(), b = await folded.read();
    expect(a.layout).not.toBe(moved.canonical);
    expect(b.layout).toBe(a.layout);
    expect(b.reports.filter(r => !r.startsWith('folded '))).toEqual(a.reports);
  });
});

describe('import-drawio reads a port that left its cell', () => {
  const port = 'pg:port:sw.p1#1';
  it('keeps the side of a node port that jumped to another cell, with one report', async () => {
    const s = await open(SHEET);
    drop(s.edit, port, 'west');
    s.edit.move(port, -90, 170);
    expect(await s.read()).toEqual({ layout: s.canonical, reports: [`parent ${port}: the cell is in west in drawio, but in sw in the input file`], errors: [] });
  });

  it('reads the side of a node port in another cell that a person put back on its node', async () => {
    const s = await open(SHEET), b = s.edit.box('sw');
    drop(s.edit, port, 'rack');
    s.edit.centreAt(port, b.x + 20, b.y + b.h);
    const result = await s.read();
    expect(result.layout).toContain('  sw: N p3 E p2 S p1\n');
    expect(result.reports.map(r => r.split(':')[0])).toEqual(['parent pg']);
  });
});

describe('import-drawio and a deleted port', () => {
  it('keeps the route of the link that ended on it', async () => {
    const s = await open(PORTS), cell = s.edit.cell('pg:port:rack.feed#1').parentNode!;
    cell.parentNode!.removeChild(cell);
    s.edit.cell('supply').removeAttribute('target');
    s.edit.cell('branch').removeAttribute('source');
    const result = await s.read();
    expect(result.layout).toBe(readFileSync(`${PORTS}.layout.yaml`, 'utf8'));
    expect(result.reports).toEqual([expect.stringMatching(/^missing pg:port:rack\.feed#1:/)]);
  });

  it('still names a link end that a person took off a port that is there', async () => {
    const s = await open(PORTS);
    s.edit.cell('supply').removeAttribute('target');
    expect((await s.read()).reports).toContainEqual(expect.stringMatching(/^auto supply: the edge has other ends/));
  });
});

describe('import-drawio and the whole px of a relative port on a frame', () => {
  const port = 'pg:port:rack.jack#1';
  // draw.io writes the offset of a relative child in whole px after each move, so a port ends up to half a px off the line.
  it.each([[0.5, 0.4], [-0.9, 0], [0, 0.9]])('takes a port %f, %f px from its place as not moved', async (dx, dy) => {
    const s = await open(PORTS);
    s.edit.move(port, dx, dy);
    expect((await s.read()).reports).toEqual([]);
  });

  it('names a port more than 1 px off the line', async () => {
    const s = await open(PORTS);
    s.edit.move(port, 1.2, 0);
    expect((await s.read()).reports).toEqual([expect.stringMatching(/^port .*off the frame line/)]);
  });
});

describe('import-drawio reads a link in its frame and on its ports', () => {
  it('keeps the route of a bent link in a frame that a person moved', async () => {
    const s = await open(SHEET), before = s.edit.points('bent');
    expect(before.length).toBeGreaterThan(1);
    s.edit.move('west', 0, 70);
    expect(s.edit.points('bent')).toEqual(before.map(([x, y]) => [x, y + 70]));
    const result = await s.read(), route = (layout: string) => /^ {2}bent: .*$/m.exec(layout)![0];
    expect(result.reports).toEqual([]);
    expect(route(result.layout)).toBe(route(s.canonical));
  });

  it('gives no label report for a link without a label', async () => {
    const s = await open(SHEET);
    for (const id of ['bent', 'trunk']) s.edit.geometry(id).setAttribute('x', '-0.2');
    expect((await s.read()).reports).toEqual([expect.stringMatching(/^label trunk:/)]);
  });

  it('reads a link that drawio put in another cell by its place on the sheet', async () => {
    const s = await open(SHEET), points = s.edit.points('bent');
    s.edit.cell('bent').setAttribute('parent', 'pg:sheet');
    s.edit.waypoints('bent', points);
    expect(await s.read()).toEqual({ layout: s.canonical, reports: [], errors: [] });
  });

  it('keeps a direct link whose port moved to another side', async () => {
    const input = parseInput('portograph: 3\ngroups: {g: {}}\nnodes:\n  a: {group: g, ports: [p]}\n  b: {group: g}\nlinks:\n  - {from: a.p, to: b, id: l}\n');
    const layout = 'layout: 1\nnodes: {a: 1 1, b: 2 3}\nports: {a: S p}\nlinks: {l: P W direct}\n';
    const resolved = checkLayoutText(input, layout).resolved!, routed = await routeLayout(input, resolved);
    const edit = new Edit(renderDrawio(input, routed.geometry, routed.routes, { layout })), a = edit.box('a');
    edit.centreAt('pg:port:a.p#1', a.x + a.w, a.y + a.h / 2);
    const result = await importDrawio(input, edit.text());
    expect(result.layout).toContain('  a: E p\n');
    expect(result.layout).toContain('  l: P W direct\n');
    expect(result.reports).toEqual([]);
  });

  it('names a link that a person put on another port of the same node', async () => {
    const s = await open(SHEET);
    s.edit.cell('bent').setAttribute('source', 'pg:port:sw.p2#1');
    expect((await s.read()).reports).toEqual([expect.stringMatching(/^auto bent: the edge has other ends/)]);
  });

  it('names a file that lost its form', async () => {
    const s = await open(SHEET), text = s.edit.text();
    expect(text).toContain(' pg-form="2"');
    const { layout, reports } = await importDrawio(s.input, text.replace(' pg-form="2"', ''));
    expect(reports[0]).toMatch(/^origin pg:root: the file has cells of a newer form but no pg-form/);
    expect(checkLayoutText(s.input, layout).errors).toEqual([]);
  });
});

describe('import-drawio and a resized frame with ports', () => {
  it('does not take the ports as moved, which keep their fraction of the frame', async () => {
    const s = await open(PORTS), before = s.edit.box('pg:port:rack.feed#1'), g = s.edit.geometry('rack');
    g.setAttribute('height', String(s.edit.box('rack').h + 6));
    expect(s.edit.box('pg:port:rack.feed#1').y).not.toBe(before.y);
    expect((await s.read()).reports).toEqual([expect.stringMatching(/^frame rack: the bottom edge snapped back/)]);
  });
});

describe('import-drawio and a moved legend or bus', () => {
  it('gives one report for a bus that a person drops outside its frame', async () => {
    const s = await open(SHEET), b = s.edit.box('mesh');
    // draw.io puts the bus in the cell under the pointer, and its taps in the frame that then holds both of their ends.
    s.edit.cell('mesh').setAttribute('parent', 'pg:sheet');
    s.edit.move('mesh', b.x - s.edit.box('mesh').x, b.y + 30 - s.edit.box('mesh').y);
    for (const id of s.edit.ids()) if (id.startsWith('pg:bus:mesh:tap:')) s.edit.cell(id).setAttribute('parent', 'pg:sheet');
    expect((await s.read()).reports).toEqual([expect.stringMatching(/^moved mesh:/)]);
  });

  it.each(['pg:legend', 'mesh'])('gives one report for %s', async id => {
    const s = await open(SHEET);
    s.edit.move(id, 12, 25);
    expect(await s.read()).toEqual({ layout: s.canonical, reports: [`moved ${id}: the cell moved in drawio; the import does not read it, code places it`], errors: [] });
  });
});
