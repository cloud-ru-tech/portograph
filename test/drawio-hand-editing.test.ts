/**
 * The draw.io export of a hand layout acts under an edit as the export of an automatic drawing does: a link, a port, an icon
 * and a title stay with the cell that they belong to. The painted sheet is that of the SVG.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { parseInput, parseTopology } from '../src/parse.js';
import { checkLayoutText } from '../src/layout-file/check.js';
import { routeLayout } from '../src/route/index.js';
import { renderDrawio } from '../src/render/drawio.js';
import { makeScene } from '../src/render/scene.js';
import { edgeText } from '../src/render/port-text.js';
import { measureText } from '../src/text/index.js';
import { iconStencilXml } from '../scripts/gen-icon-stencils.mjs';
import { Edit } from './drawio-editor.js';
import { drawioCells, elements, ofKind, read, vertices } from './drawio-export-cells.js';

const FORMS = 'test/fixtures/drawio-import/form-1', GROUP_PORTS = 'test/fixtures/group-ports/import-keeps-frame-slots';
async function sheet(source: string, input = parseInput(readFileSync(`${source}.yaml`, 'utf8')), layout = readFileSync(`${source}.layout.yaml`, 'utf8')) {
  const checked = checkLayoutText(input, layout);
  expect(checked.errors).toEqual([]);
  const { geometry, routes, errors } = await routeLayout(input, checked.resolved!);
  expect(errors).toEqual([]);
  const xml = renderDrawio(input, geometry, routes, { layout }), cells = new Map([...vertices(xml), ...drawioCells(xml, 'edge')].map(c => [c.id, c]));
  return { input, geometry, scene: makeScene(input, geometry, routes), xml, edit: new Edit(xml), cell: (id: string) => cells.get(id)!, cells: [...cells.values()] };
}
const at = (s: string) => JSON.parse(s) as [number, number, number][];
const MESH = 'portograph: 3\ngroups: {g: {}}\nnodes: {a: {group: g}, b: {group: g}, c: {group: g}, d: {group: g}, in: {group: g}}\nlinks:\n'
  + [['a', 'b'], ['a', 'c'], ['a', 'd'], ['b', 'c'], ['b', 'd'], ['c', 'd']].map(ends => `  - [${ends}, {class: sync}]\n`).join('');
/** The ids of the cells in the order in which draw.io paints them: a cell with its own label, then the cells in it. */
function paintOrder(xml: string, from = 'pg:sheet'): string[] {
  const cells = elements(read(xml), 'mxCell').map(c => ({ id: c.getAttribute('id') ?? (c.parentNode as unknown as typeof c).getAttribute('id')!, parent: c.getAttribute('parent') }));
  const under = (id: string): string[] => cells.filter(c => c.parent === id).flatMap(c => [c.id, ...under(c.id)]);
  return under(from);
}

describe('the links of a hand layout in draw.io', () => {
  it('belong to the nearest frame that holds both ends, and keep their line', async () => {
    const { edit, cell, scene } = await sheet(`${FORMS}/every-route`);
    expect(['bent', 'near', 'far', 'up', 'diag', 'trunk'].map(id => cell(id).parent)).toEqual(['rack', 'rack', 'rack', 'west', 'west', 'pg:sheet']);
    for (const link of scene.links) {
      const line = [edit.end(link.id, 'exit'), ...edit.points(link.id), edit.end(link.id, 'entry')];
      expect(line).toHaveLength(link.visible.length);
      line.forEach(([x, y], i) => {
        expect(x).toBeCloseTo(link.visible[i]![0] + scene.offset[0], 6);
        expect(y).toBeCloseTo(link.visible[i]![1] + scene.offset[1], 6);
      });
    }
  });

  it('are square connectors only where the line has square corners', async () => {
    const routes = await sheet(`${FORMS}/every-route`), ports = await sheet('test/fixtures/group-ports/frame-fan-1-4');
    expect(Object.fromEntries(routes.scene.links.map(l => [l.id, routes.cell(l.id).style.edgeStyle])))
      .toEqual({ bent: 'orthogonalEdgeStyle', trunk: 'none', up: 'orthogonalEdgeStyle', diag: 'none', near: 'none', far: 'orthogonalEdgeStyle' });
    expect(ports.scene.links.map(l => ports.cell(l.id).style.edgeStyle)).toContain('orthogonalEdgeStyle');
    for (const { cell, scene } of [routes, ports]) for (const { id, visible } of scene.links) {
      const turns = new Set(visible.map(p => p[0])).size > 1 && new Set(visible.map(p => p[1])).size > 1;
      const square = visible.slice(1).every((p, i) => p[0] === visible[i]![0] || p[1] === visible[i]![1]);
      expect([id, cell(id).style.edgeStyle]).toEqual([id, turns && square ? 'orthogonalEdgeStyle' : 'none']);
    }
  });

  it('attach to the port, paint their own dot at any other end of a node, and have tags', async () => {
    const { cell, edit } = await sheet(`${FORMS}/every-route`);
    expect(edit.cell('bent').getAttribute('source')).toBe('pg:port:sw.p1#1');
    expect(cell('bent').style).toMatchObject({ startArrow: 'none', endArrow: 'oval', endFill: '1', endSize: '10', exitX: '0', exitY: '0.5' });
    expect(cell('bent').attributes.tags).toBe('poe');
    expect(cell('near').attributes.tags).toBe('default');
    expect(cell('gw').attributes.tags).toBe('router');
    expect(edit.ids().filter(id => id.startsWith('pg:dot:'))).toEqual([]);
  });

  it('hold a straight label themselves, and a turned one in a cell', async () => {
    const { cell, cells } = await sheet(`${FORMS}/every-route`);
    expect(cell('trunk').label).toBe('10G');
    expect(cell('diag').label).toBe('');
    expect(ofKind(cells, 'link-label').map(c => [c.id, c.label])).toEqual([['pg:label:diag', 'slanted']]);
    expect(cell('pg:label:diag').style.rotation).not.toBe('0');
  });

  it('turn a label with its link', async () => {
    const { cell, input, scene } = await sheet(`${FORMS}/every-route`);
    for (const id of ['trunk', 'pg:label:diag']) {
      expect(cell(id).style.labelAutoRotate).toBe('1');
      expect(cell(id).geometry.y).toBe(0);
    }
    // The text is in the cell, so its link has no key. A link with no label has none.
    expect(cell('diag').style.labelAutoRotate).toBeUndefined();
    for (const { id, link } of scene.links.filter(l => !l.link.label)) expect([id, link.label, cell(id).style.labelAutoRotate]).toEqual([id, undefined, undefined]);
    // The other way along the link: the same drawn label, and draw.io turns it to the same angle.
    const back = structuredClone(input), diag = back.links.find(l => l.id === 'diag')!;
    [diag.from, diag.to] = [diag.to, diag.from];
    const layout = readFileSync(`${FORMS}/every-route.layout.yaml`, 'utf8').replace('diag: S W direct', 'diag: W S direct');
    expect((await sheet('', back, layout)).cell('pg:label:diag').style.labelAutoRotate).toBe('1');
    // A vertical link, up and down. `rotation` is the drawn angle, from the bottom to the top.
    const vertical = (from: string, to: string, sides: string) => sheet('', parseInput(`portograph: 3\ngroups: {g: {}}\nnodes: {a: {group: g}, b: {group: g}}\nlinks: [{from: ${from}, to: ${to}, id: w, label: 10G}]\n`),
      `layout: 1\nnodes:\n  a: 1 1\n  b: 3 1\nlinks:\n  w: ${sides} direct\n`);
    for (const link of [await vertical('b', 'a', 'N S'), await vertical('a', 'b', 'S N')]) {
      const { style } = link.cell('pg:label:w'), ends = link.cell('w').style;
      expect([style.rotation, style.labelAutoRotate]).toEqual(['-90', '1']);
      // The upper end stands to the right of the lower one, so no zoom turns the text over. The pins do not move.
      expect(Number(ends.exitDx)).toBeCloseTo(ends.exitY === '1' ? 0.0001 : -0.0001, 9);
      expect([ends.exitX, ends.entryX, ends.entryDx]).toEqual(['0.5', '0.5', undefined]);
    }
  });
});

describe('the ports of a hand layout in draw.io', () => {
  it('hang on the side of their node and stay in it, with a connection point at the tip', async () => {
    const { cell, edit, scene } = await sheet(`${FORMS}/every-class`);
    for (const p of scene.ports) {
      const c = cell(`pg:port:${p.id}`), box = edit.box(c.id);
      expect(c.geometry.relative).toBe(true);
      expect(p.side === 'N' || p.side === 'S' ? c.geometry.y : c.geometry.x).toBe(p.side === 'N' || p.side === 'W' ? 0 : 1);
      expect(box.x).toBeCloseTo(p.box.x + scene.offset[0], 6);
      expect(box.y).toBeCloseTo(p.box.y + scene.offset[1], 6);
      expect(c.style).toMatchObject({ targetShapes: 'rectangle', whiteSpace: 'nowrap' });
      expect(c.style.connectable).toBeUndefined();
      expect(at(c.style.points!)).toEqual([{ N: [0.5, 0, 0], S: [0.5, 1, 0], W: [0, 0.5, 0], E: [1, 0.5, 0] }[p.side]]);
    }
  });

  it('have a connection point at both tips on a frame', async () => {
    const { cells } = await sheet(GROUP_PORTS), port = ofKind(cells, 'port').find(c => c.attributes['pg-group'] && c.attributes['pg-side'] === 'right')!;
    expect(at(port.style.points!)).toEqual([[0, 0.5, 0], [1, 0.5, 0]]);
  });
});

describe('the nodes and frames of a hand layout in draw.io', () => {
  it('fold a frame, and keep a node closed to a drop', async () => {
    const { cell, xml } = await sheet(`${FORMS}/every-route`);
    expect(cell('rack').style).toMatchObject({ container: '1', collapsible: '1', recursiveResize: '0', points: '[]' });
    expect(cell('gw').style).toMatchObject({ dropTarget: '0', shape: 'rectangle' });
    // One point where each link attaches; the links on ports attach to the ports.
    expect(at(cell('gw').style.points!)).toEqual([[1, 0.5, 0], [0.5, 1, 0]]);
    expect(at(cell('sw').style.points!)).toEqual([]);
    const model = elements(read(xml), 'mxGraphModel')[0]!;
    expect(['arrows', 'connect', 'fold', 'guides', 'tooltips'].map(k => model.getAttribute(k))).toEqual(['1', '1', '1', '1', '1']);
  });

  it('keep the icon and the description on the node', async () => {
    const { cell, geometry, edit, scene } = await sheet(`${FORMS}/every-class`), edge = geometry.nodes.find(n => n.id === 'edge')!;
    for (const [id, box] of [['pg:icon:edge', edge.icon!], ['pg:description:edge', edge.description!.box]] as const) {
      expect(cell(id)).toMatchObject({ parent: 'edge', geometry: { relative: true, x: 0.5, y: 0.5 }, style: { part: '1', movable: '0', connectable: '0' } });
      expect(edit.box(id).x).toBeCloseTo(box.x + scene.offset[0], 6);
      expect(edit.box(id).y).toBeCloseTo(box.y + scene.offset[1], 6);
    }
  });

  it('draw the icon as a vector with the proportions of the SVG', async () => {
    const { cell, xml } = await sheet(`${FORMS}/every-class`);
    const stencil = (id: string) => inflateRawSync(Buffer.from(/^stencil\((.+)\)$/.exec(cell(id).style.shape!)![1]!, 'base64')).toString();
    expect(stencil('pg:icon:edge')).toBe(iconStencilXml('router', 'hand'));
    expect(stencil('pg:icon:ref')).toBe(iconStencilXml('default', 'hand'));
    expect(cell('pg:icon:edge').style).toMatchObject({ fillColor: expect.stringMatching(/^light-dark\(/) as string, strokeColor: expect.stringMatching(/^light-dark\(/) as string });
    expect(ofKind(vertices(xml), 'node-icon').filter(c => c.style.image)).toEqual([]);
  });

  it('put each name and title on the baseline of the SVG, to half a px', async () => {
    const { cell, geometry } = await sheet(`${FORMS}/every-class`), n = (v: string | undefined) => Number(v ?? 0);
    const mean = (text: string, size: number, weight: 400 | 700, box: { y: number; h: number }) => {
      const m = measureText(text, { fontSize: size, weight }), first = box.y + (box.h - m.height) / 2 + m.ascent;
      return { first, middle: first + (m.lines.length - 1) * m.lineHeight / 2, last: first + (m.lines.length - 1) * m.lineHeight };
    };
    for (const { id, box, label } of geometry.nodes) {
      const { style } = cell(id), size = n(style.fontSize);
      const painted = box.y + box.h / 2 + edgeText.centred(size) + (n(style.spacingTop) - n(style.spacingBottom)) / 2;
      expect(Math.abs(painted - mean(label.text, size, style.fontStyle === '1' ? 700 : 400, label.box).middle)).toBeLessThanOrEqual(0.5);
    }
    for (const { id, box, label, titleAnchor } of geometry.groups) {
      const { style } = cell(id), size = n(style.fontSize), svg = mean(label.text, size, style.fontStyle === '1' ? 700 : 400, label.box);
      const off = titleAnchor?.vertical === 'bottom' ? box.y + box.h - n(style.spacingBottom) - edgeText.bottom - edgeText.drop - svg.last
        : box.y + n(style.spacingTop) + edgeText.top + edgeText.rise(size) - svg.first;
      expect(Math.abs(off)).toBeLessThanOrEqual(0.5);
    }
  });

  it('writes one font that draw.io has, on one line', async () => {
    const { cells } = await sheet(`${FORMS}/every-class`);
    for (const c of cells.filter(c => c.label)) expect([c.id, c.style.fontFamily, c.attributes['pg-kind'] === 'link' ? 'nowrap' : c.style.whiteSpace]).toEqual([c.id, 'Verdana', 'nowrap']);
  });

  it('puts a node without a group on the layer', async () => {
    const bare = parseTopology('portograph: 3\nnodes: {a: {}, b: {}}\nlinks: [[a, b]]\n');
    const { cell } = await sheet('', bare, 'layout: 1\nnodes: {a: 1 1, b: 1 3}\nlinks: {a~b: E W}\n');
    expect([cell('a').parent, cell('b').parent, cell('a~b').parent]).toEqual(['pg:sheet', 'pg:sheet', 'pg:sheet']);
  });
});

describe('the picture of a hand layout in draw.io', () => {
  it('has the caption of a bus over the trunk and the taps', async () => {
    // A straight trunk, and one with a corner.
    const bent = 'layout: 1\nnodes: {a: 1 1, b: 1 4, c: 3 6, d: 6 6, in: 4 2}\nbuses: {mesh: h1 v5 S c=W d=W class sync}\nlinks: {}\n';
    for (const { scene, xml, cells } of [await sheet(`${FORMS}/every-route`), await sheet('', parseInput(MESH), bent)]) {
      const order = paintOrder(xml);
      expect(scene.buses).not.toHaveLength(0);
      for (const bus of scene.buses) {
        const own = order.filter(id => id === bus.id || id.startsWith(`pg:bus:${bus.id}:`));
        expect(own).toHaveLength(2 + bus.trunk.length + bus.taps.length);
        expect(cells.filter(c => c.label === bus.text && own.includes(c.id)).map(c => c.id)).toEqual([own.at(-1)]);
      }
    }
  });

  it('has the dots of the SVG: the same radius for each width of the line, and no outline', async () => {
    const { scene, cell } = await sheet(`${FORMS}/every-route`);
    const radius = (id: string, end: 'start' | 'end') => {
      const { style } = cell(id), outline = style[`${end}StrokeColor`] === 'transparent' ? 0 : Number(style.strokeWidth);
      return style[`${end}Arrow`] === 'oval' ? (Number(style[`${end}Size`]) + outline) / 2 : 0;
    };
    const ends = [...scene.links.flatMap(l => [[`${l.id}:from`, radius(l.id, 'start')], [`${l.id}:to`, radius(l.id, 'end')]]),
      ...scene.buses.flatMap(b => b.taps.map(t => [`${b.id}:${t.node}`, radius(`pg:bus:${b.id}:tap:${t.node}`, 'start')]))];
    expect(ends.filter(([, r]) => r)).toEqual([...scene.dots, ...scene.buses.flatMap(b => b.dots)].map(d => [d.id, d.radius]));
  });
});

describe('a bus and the legend of a hand layout in draw.io', () => {
  it('make a bus one cell in the frame of its nodes, with the taps on it', async () => {
    const { cell, edit, scene } = await sheet(`${FORMS}/every-route`), bus = scene.buses[0]!;
    const wrapper = edit.cell('mesh').parentNode as Element;
    // The caption is a part, so a click on it takes the bus, and a double-click edits its text.
    expect(cell('pg:bus:mesh:caption')).toMatchObject({ parent: 'mesh', label: bus.text, style: { part: '1', movable: '0' } });
    // The pointer finds the caption or a trunk piece, and not the bus, so these have the tooltip.
    for (const id of ['pg:bus:mesh:caption', ...bus.trunk.map((_, i) => `pg:bus:mesh:trunk:${i}`)]) expect(cell(id).attributes.tooltip).toBe(bus.full);
    expect(['pg-kind', 'links'].map(k => wrapper.getAttribute(k))).toEqual(['bus', bus.links.join(' ')]);
    expect(edit.cell('mesh').getAttribute('parent')).toBe('east');
    // Nodes can stand inside the box of a bent trunk, so only the trunk and the caption take a click.
    expect(edit.cell('mesh').getAttribute('style')).toMatch(/fillColor=none;strokeColor=none;pointerEvents=0;dropTarget=0;collapsible=0;points=\[\];/);
    expect(cell('pg:bus:mesh:trunk:0')).toMatchObject({ parent: 'mesh', style: { shape: 'line', part: '1', movable: '0' } });
    for (const tap of bus.taps) {
      const c = cell(`pg:bus:mesh:tap:${tap.node}`);
      expect(c).toMatchObject({ parent: 'east', style: tap.port ? { startArrow: 'none' } : { startArrow: 'oval', startSize: '10' } });
    }
  });

  it('keep the trunk, the caption and the taps together when a person moves the bus', async () => {
    const { edit, scene } = await sheet(`${FORMS}/every-route`), ends = scene.buses[0]!.taps.map(t => `pg:bus:mesh:tap:${t.node}`);
    const before = ends.map(id => edit.end(id, 'entry')), trunk = edit.box('pg:bus:mesh:trunk:0'), caption = edit.box('pg:bus:mesh:caption');
    edit.move('mesh', 0, 25);
    expect(edit.box('pg:bus:mesh:caption')).toEqual({ ...caption, y: caption.y + 25 });
    expect(edit.box('pg:bus:mesh:trunk:0')).toEqual({ ...trunk, y: trunk.y + 25 });
    ends.forEach((id, i) => { expect(edit.end(id, 'entry')).toEqual([before[i]![0], before[i]![1] + 25]); });
  });

  it('make the legend one object, with a row for each symbol', async () => {
    const { cell, edit, scene, cells } = await sheet(`${FORMS}/every-class`);
    expect(cell('pg:legend')).toMatchObject({ parent: 'pg:sheet', style: { fillColor: 'none', dropTarget: '0', collapsible: '0', recursiveResize: '0' } });
    for (const entry of scene.legend!.entries) {
      const row = `pg:legend:${entry.key}:label`, swatch = `pg:legend:${entry.key}:swatch`;
      expect(cell(row)).toMatchObject({ parent: 'pg:legend', label: entry.label, style: { part: '1' } });
      expect(cell(swatch)).toMatchObject({ parent: row, style: { part: '1' } });
      expect([edit.box(row).x, edit.box(row).y]).toEqual([entry.x, entry.y]);
    }
    expect(cells.filter(c => c.style.image)).toEqual([]);
  });
});
