/**
 * The draw.io export as a document that a person edits: tags, folding, and the legend, the bus and a turned link label
 * as one object each. Each test reads the exported XML.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { autoLayout, renderAutoDrawio, renderAutoSvg } from '../src/auto/index.js';
import { parse } from '../src/input.js';
import { edgeText } from '../src/render/port-text.js';
import { drawioCells, elements, ofKind, read, vertices, type Cell } from './drawio-export-cells.js';

function sheet(text: string, icons?: 'cisco19') {
  const doc = parse(text), drawing = autoLayout(doc, { fast: true }).recommended.drawing;
  const xml = renderAutoDrawio(drawing, 'auto', doc, icons ? { icons } : {});
  return { doc, drawing, xml, cells: vertices(xml), edges: drawioCells(xml, 'edge') };
}
const fixture = (name: string) => readFileSync(`goldens/synthetic/${name}.yaml`, 'utf8');
const nested = sheet(fixture('drawio-nested-groups'));
const duo = sheet(fixture('drawio-duo-title'));
const classes = sheet(fixture('drawio-class-tokens'));
const mesh = sheet(fixture('a-full-mesh-on-one-row-draws-as-one-bus'));
const turned = sheet(fixture('a-link-label-takes-a-free-stretch-of-its-cable'));
const starts = (cells: Cell[], prefix: string) => cells.filter(c => c.id.startsWith(prefix));

describe('the tags of a draw.io cell', () => {
  const tagsOf = (cells: Cell[]) => Object.fromEntries(cells.map(c => [c.attributes['pg-id']!, c.attributes.tags]));

  it('are the class tokens of a node or a link, in the order of the author', () => {
    expect(tagsOf(ofKind(classes.cells, 'node'))).toEqual({ 'extra-router': 'router extra', 'plain-router': 'router', border: 'tbr' });
    expect(tagsOf(ofKind(classes.edges, 'link'))).toEqual({ 'extra-router:down->border:one': 'dashed extra', 'plain-router:down->border:two': 'dashed' });
    // draw.io splits the value at each space, so no token is empty and none is there twice.
    const doubled = sheet('nodes: {a: {class: "one  two one", ports: []}, b: []}\nlinks: [[a, b, {class: "x   y x"}]]\n');
    expect(tagsOf([...ofKind(doubled.cells, 'node'), ...doubled.edges])).toEqual({ a: 'one two', b: undefined, 'a->b': 'x y' });
  });

  it('are `default` for a link with no class, as its legend row says, and absent for a node with none', () => {
    expect(tagsOf(ofKind(nested.edges, 'link'))['isp->gw']).toBe('default');
    const plain = sheet('nodes: {a: [], b: []}\nlinks: [[a, b]]\n');
    for (const node of ofKind(plain.cells, 'node')) expect(node.attributes).not.toHaveProperty('tags');
  });

  it('give way to `meta: tags` of the author, in any letter case', () => {
    const own = sheet(`nodes:
  a: {class: router, meta: {tags: "rack-1 spare"}, ports: []}
  b: {class: router, meta: {Tags: mine}, ports: []}
links:
  - {from: a, to: b, class: dashed, meta: {TAGS: theirs}}
  - {from: a, to: b, meta: {tags: 7}}
`);
    const written = [...ofKind(own.cells, 'node'), ...ofKind(own.edges, 'link')]
      .map(c => Object.entries(c.attributes).filter(([key]) => key.toLowerCase() === 'tags'));
    expect(written).toEqual([[['tags', 'rack-1 spare']], [['Tags', 'mine']], [['TAGS', 'theirs']], [['tags', '7']]]);
  });

  it('are on nodes and links only', () => {
    for (const s of [nested, duo, classes, mesh, turned]) for (const cell of [...s.cells, ...s.edges])
      if (!['node', 'link'].includes(cell.attributes['pg-kind'] ?? '')) expect(cell.attributes, cell.id).not.toHaveProperty('tags');
  });
});

describe('folding in draw.io', () => {
  it('is on for each group frame, with no stored folded size', () => {
    const groups = ofKind(nested.cells, 'group');
    expect(groups.length).toBeGreaterThan(3);
    for (const group of groups) {
      expect(group.style).toMatchObject({ container: '1', collapsible: '1' });
      expect(group.style.alternateBounds).toBeUndefined();
    }
    for (const s of [nested, duo, mesh]) {
      expect(s.xml).not.toContain('alternateBounds');
      expect(s.xml).not.toContain('collapsed=');
      expect(s.xml).toContain(' fold="1" ');
    }
  });

  it('is off for a duo, a node, the legend and a bus', () => {
    expect(ofKind(duo.cells, 'duo').map(c => c.style.collapsible)).toEqual(['0']);
    expect(ofKind(duo.cells, 'group').every(c => c.style.collapsible === '1')).toBe(true);
    // Not a container and no key: draw.io shows no fold icon.
    for (const node of ofKind(duo.cells, 'node')) expect([node.style.container, node.style.collapsible]).toEqual([undefined, undefined]);
    for (const cell of [...mesh.cells.filter(c => c.id === 'pg-legend'), ...starts(mesh.cells, 'pg-bus~')])
      expect(cell.style.collapsible !== '1' && cell.style.container === undefined, cell.id).toBe(true);
  });
});

describe('the legend in draw.io', () => {
  it('is a plain group that takes no drop, so a drag of a row moves all of it', () => {
    const legend = classes.cells.find(c => c.id === 'pg-legend')!, rows = starts(classes.cells, 'pg-legendRow~');
    expect(legend.style.container).toBeUndefined();
    expect(legend.style).toMatchObject({ dropTarget: '0', collapsible: '0', recursiveResize: '0' });
    expect(rows.length).toBeGreaterThan(2);
    // A row is a part, so a drag moves the legend also when a click has selected the row before.
    for (const row of rows) expect(row.style).toMatchObject({ dropTarget: '0', part: '1' });
  });

  it('has swatches that are parts of their row and that a person can recolour', () => {
    // The Cisco cloud stands on a tile of its own.
    const cisco = sheet(fixture('drawio-nested-groups'), 'cisco19');
    const parts = [...classes.cells, ...cisco.cells].filter(c => /^pg-legend(Swatch|Tile)~/.test(c.id));
    expect(new Set(parts.map(c => c.id.split(':')[0]))).toEqual(new Set(['pg-legendSwatch~symbol', 'pg-legendSwatch~port', 'pg-legendSwatch~line', 'pg-legendTile~symbol']));
    for (const part of parts) {
      expect(part.style, part.id).toMatchObject({ part: '1', movable: '0', resizable: '0', rotatable: '0', connectable: '0' });
      expect(part.style.editable, part.id).toBeUndefined();
    }
  });
});

describe('a mesh bus in draw.io', () => {
  const bus = mesh.cells.find(c => c.id === 'pg-bus~:mesh:2')!, [bar, ...teeth] = starts(mesh.cells, 'pg-bus~:mesh:2~');
  const taps = starts(mesh.edges, 'pg-busStub~');

  it('is one object: each piece is a part of it, and it takes no drop and starts no link', () => {
    expect(bus.style).toMatchObject({ dropTarget: '0', points: '[]' });
    expect(teeth).toHaveLength(5);
    for (const piece of [bar!, ...teeth]) {
      expect(piece.parent).toBe(bus.id);
      expect(piece.style).toMatchObject({ part: '1', connectable: '0', rotatable: '0' });
    }
  });

  it('keeps each tap on its tooth, and the teeth on the bar, when a person changes its size', () => {
    expect(taps).toHaveLength(5);
    // A tooth hangs on the same fraction of the bus as the end of its tap.
    const ends = taps.map(t => Number(t.style.entryX ?? t.style.exitX)).sort((a, b) => a - b);
    const held = teeth.map(t => t.geometry.x).sort((a, b) => a - b);
    held.forEach((x, i) => expect(x).toBeCloseTo(ends[i]!, 6));
    for (const tooth of teeth) expect(tooth.geometry.offset.x).toBeCloseTo(-tooth.geometry.w / 2, 6);
    // The bar hangs on the middle line. draw.io scales a relative cell only along the side that its style names.
    expect(bar!.geometry.y).toBe(0.5);
    for (const piece of [bar!, ...teeth]) {
      expect(piece.geometry.relative).toBe(true);
      expect([piece.style.movable, piece.style.resizable]).toEqual(['0', undefined]);
      expect([piece.style.resizeWidth, piece.style.resizeHeight]).toEqual(piece === bar ? ['1', undefined] : [undefined, '1']);
    }
  });

  it('stands with its pieces where the SVG has them', () => {
    const g = elements(read(renderAutoSvg(mesh.drawing, 'light', {}, mesh.doc)), 'g').find(e => e.getAttribute('data-pg-kind') === 'bus')!;
    const body = mesh.drawing.items.find(b => b.mesh)!;
    const drawn = elements(g, 'rect').map(r => ['x', 'y', 'width', 'height'].map(k => Number(r.getAttribute(k))));
    const stored = [bar!, ...teeth].map(({ geometry: { x, y, w, h, relative, offset } }) =>
      [body.x + (relative ? x * bus.geometry.w + offset.x : x), body.y + (relative ? y * bus.geometry.h + offset.y : y), w, h]);
    expect(stored).toHaveLength(drawn.length);
    stored.forEach((piece, i) => piece.forEach((v, k) => expect(v).toBeCloseTo(drawn[i]![k]!, 3)));
  });

  it('has each line of its caption centred where the SVG has it, in a box of its own at the left end', () => {
    // Three members with one two-line label: the caption has a short line above a longer one.
    const two = sheet(`groups: {hall: {}}
nodes: {a: {group: hall}, b: {group: hall}, c: {group: hall}}
links: [${['a, b', 'b, c', 'a, c'].map(ends => `[${ends}, {class: sync, label: "X\\nSecond line"}]`).join(', ')}]
`);
    for (const s of [mesh, two]) {
      const cell = s.cells.find(c => /^pg-bus~[^~]*$/.test(c.id))!, body = s.drawing.items.find(b => b.mesh)!;
      const g = elements(read(renderAutoSvg(s.drawing, 'light', {}, s.doc)), 'g').find(e => e.getAttribute('data-pg-kind') === 'bus')!;
      const spans = elements(g, 'tspan'), lines = spans.length ? spans : elements(g, 'text');
      expect(lines).toHaveLength(cell.label.split('\n').length);
      const size = Number(cell.style.fontSize), n = (key: string) => Number(cell.style[key] ?? 0);
      // draw.io puts a text box of `labelWidth` at the left of the cell. The offset moves it in, and no width of the bus is in that sum.
      expect(cell.style).toMatchObject({ labelPosition: 'left', align: 'center', verticalAlign: 'middle' });
      const width = n('labelWidth'), left = cell.geometry.offset.x - width;
      const middle = left + width / 2 + (n('spacingLeft') - n('spacingRight')) / 2;
      for (const line of lines) {
        const x = line.getAttribute('x') ?? elements(g, 'text')[0]!.getAttribute('x');
        expect(Math.abs(middle - (Number(x) - body.x))).toBeLessThanOrEqual(0.5);
      }
      const ys = lines.map(line => Number(line.getAttribute('y')) - body.y), mean = ys.reduce((a, y) => a + y, 0) / ys.length;
      const drawn = cell.geometry.h / 2 + edgeText.centred(size) + (n('spacingTop') - n('spacingBottom')) / 2 + cell.geometry.offset.y;
      expect(Math.abs(drawn - mean)).toBeLessThanOrEqual(0.5);
      // The box holds the widest line, and ends before the bar begins.
      const first = s.cells.find(c => c.id === cell.id + '~0')!;
      expect(left).toBeGreaterThanOrEqual(0);
      expect(left + width).toBeLessThanOrEqual(first.geometry.x * cell.geometry.w + first.geometry.offset.x);
    }
    expect(two.cells.find(c => /^pg-bus~[^~]*$/.test(c.id))!.label).toContain('X\nSecond line');
  });
});

describe('a turned link label in draw.io', () => {
  it('has its chip as the background of the text, so the chip fits a longer text and stays centred', () => {
    const chips = ofKind(turned.cells, 'link-label');
    expect(chips.length).toBeGreaterThan(0);
    for (const chip of chips) {
      expect(chip.style.rotation).toBeDefined();
      expect(chip.style.labelBackgroundColor).toMatch(/^light-dark\(/);
      expect(chip.style).toMatchObject({ fillColor: 'none', strokeColor: 'none', align: 'center', verticalAlign: 'middle' });
      // The same chip as the text of an ordinary link has.
      const link = turned.edges.find(e => e.id === chip.parent)!;
      expect(chip.style.labelBackgroundColor).toBe(link.style.labelBackgroundColor);
    }
  });

  it('fades only its glyphs with an opacity of the author, turned or flat: the chip stays opaque, as in the SVG', () => {
    const text = fixture('a-vertical-link-label-reads-bottom-to-top');
    const fontColor = (rule: string, theme: 'auto' | 'dark' = 'auto') => {
      const doc = parse(text + `css: ".link-label { ${rule} }"\n`), drawing = autoLayout(doc, { fast: true }).recommended.drawing;
      const flat = structuredClone(drawing);
      for (const w of flat.links) delete w.labelSegment;
      const label = ofKind(vertices(renderAutoDrawio(drawing, theme, doc)), 'link-label')[0]!;
      const edge = drawioCells(renderAutoDrawio(flat, theme, doc), 'edge').find(c => c.label === label.label)!;
      for (const { style } of [label, edge]) {
        expect(style).not.toHaveProperty('textOpacity');
        expect(style.labelBackgroundColor).toMatch(/^light-dark\(#[0-9a-f]{6},#[0-9a-f]{6}\)$/);
      }
      expect(edge.style.fontColor).toBe(label.style.fontColor);
      return label.style.fontColor!;
    };
    expect(fontColor('fill: #cc1133; opacity: 0.3;')).toBe('light-dark(#cc11334d,#cc11334d)');
    expect(fontColor('fill: #cc1133; fill-opacity: 0.5; opacity: 0.5;')).toBe('light-dark(#cc113340,#cc113340)');
    expect(fontColor('fill: #cc1133;')).toBe('light-dark(#cc1133,#cc1133)');
    // The colour of the theme, with the opacity in both modes.
    const plain = fontColor('font-weight: 400;');
    expect(fontColor('opacity: 0.3;')).toBe(plain.replace(/#[0-9a-f]{6}/g, '$&4d'));
    expect(fontColor('opacity: 0.3;', 'dark')).toMatch(/^light-dark\((#[0-9a-f]{6}4d),\1\)$/);
  });
});
