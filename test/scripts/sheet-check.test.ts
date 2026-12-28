import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import * as api from '../../src/index.js';
import {
  bendCount, classTokens, contractLinkIds, crossingCount, drawingLinkIds, drawioProblems, framedDuos, geometryProblems, measureSheet, metricProblems, placementProblems,
  replayProblems, svgProblems, wiringProblems,
} from '../../scripts/sheet-check.mjs';

type Point = { x: number; y: number };
type Wire = { id: string; from: string; to: string; points: Point[]; primary: boolean; label?: { text: string } };

/** A frame `g` with node `a` (port `eth` on its east face) and node `b` (an unnamed end on its west face), and one cable between them. */
function sheet() {
  const doc = {
    portograf: 1,
    groups: { g: {} as { parent?: string; class?: string } },
    nodes: {
      a: { group: 'g', ports: [{ name: 'eth' }] as { name: string; class?: string }[], class: undefined as string | undefined },
      b: { group: 'g', ports: [] as { name: string }[] },
    } as Record<string, { group: string; ports: { name: string; class?: string }[]; class?: string }>,
    links: [{ from: { node: 'a', port: 'eth' }, to: { node: 'b' } }] as { id?: string; from: object; to: object; class?: string; label?: string }[],
  };
  const drawing = {
    items: [
      { id: 'g', kind: 'group', x: 0, y: 0, w: 200, h: 100 },
      { id: 'a', kind: 'node', parent: 'g', x: 10, y: 30, w: 50, h: 40 },
      { id: 'b', kind: 'node', parent: 'g', x: 140, y: 30, w: 50, h: 40 },
    ] as { id: string; kind: string; parent?: string; x: number; y: number; w: number; h: number; class?: string; mesh?: [string, string, string][] }[],
    pins: [
      { id: 'a.eth', owner: 'a', kind: 'named', side: 'E', x: 50, y: 45, w: 20, h: 10 },
      { id: 'b:0:to', owner: 'b', kind: 'anonymous', side: 'W', x: 137, y: 47, w: 6, h: 6 },
    ] as { id: string; owner: string; kind: string; side: string; x: number; y: number; w: number; h: number }[],
    links: [{ id: 'a.eth~b', from: 'a.eth', to: 'b:0:to', points: [{ x: 60, y: 50 }, { x: 140, y: 50 }], primary: false }] as Wire[],
    canvas: { x: -16, y: -16, w: 232, h: 132 },
  };
  return { doc, drawing };
}

/** Where the parts of `sheet` and `duoSheet` stand in draw.io: the drawing less the origin (-16, -16) of its canvas. */
const places: Record<string, [x: number, y: number, w: number, h: number]> = {
  '1': [0, 0, 0, 0], 'pg-group~g': [16, 16, 200, 100], 'pg-duo~pair': [21, 41, 190, 50],
  'pg-node~a': [26, 46, 50, 40], 'pg-node~b': [156, 46, 50, 40], 'pg-port~a~eth~1': [66, 61, 20, 10],
};
/** The file with the frame `id` after its sibling `before`, so draw.io paints it over the links of `before`. The export writes it first. */
const paintedAfter = (xml: string, id: string, before: string) => {
  const cell = (group: string) => xml.match(new RegExp(`<object id="pg-group~${group}"[^]*?</object>`))![0];
  return xml.replace(cell(id), '').replace(cell(before), (first) => first + cell(id));
};
/** The `<mxCell>` of a part as a child of `parent`. */
const vertex = (id: string, parent: string) => {
  const [x, y, w, h] = places[id]!, [left, top] = places[parent]!;
  return `<mxCell vertex="1" parent="${parent}"><mxGeometry x="${x - left}" y="${y - top}" width="${w}" height="${h}"/></mxCell>`;
};
const pinned = 'exitX=1;exitY=0.5;entryX=0;entryY=0.5;';

const contract = (edge = 'source="pg-port~a~eth~1" target="pg-node~b"', extra = '') => `<mxfile host="portograph"><diagram id="pg-diagram" name="t"><mxGraphModel><root>
<object id="0" pg-schema="1"><mxCell/></object><mxCell id="1" parent="0"/>
<object id="pg-group~g" label="g" pg-kind="group" pg-id="g">${vertex('pg-group~g', '1')}</object>
<object id="pg-node~a" label="a" pg-kind="node" pg-id="a">${vertex('pg-node~a', 'pg-group~g')}</object>
<object id="pg-node~b" label="b" pg-kind="node" pg-id="b">${vertex('pg-node~b', 'pg-group~g')}</object>
<object id="pg-port~a~eth~1" label="eth" pg-kind="port" pg-id="a:eth" pg-node="a" pg-port="eth" pg-side="right">${vertex('pg-port~a~eth~1', 'pg-node~a')}</object>
<object id="pg-link~a:eth-&gt;b" label="" pg-kind="link" pg-id="a:eth-&gt;b" pg-from="a:eth" pg-to="b"><mxCell edge="1" parent="1" style="${pinned}" ${edge}/></object>
${extra}</root></mxGraphModel></diagram></mxfile>`;

describe('link ids', () => {
  it('derives the drawing ids and the contract ids from the ends, with @k for a repeat and #n for the n-th port of one name', () => {
    const doc = { links: [
      { from: { node: 'a', port: 'eth' }, to: { node: 'b' } },
      { from: { node: 'a', port: 'eth' }, to: { node: 'b' } },
      { from: { node: 'a', port: 'eth', ordinal: 2 }, to: { group: 'g' } },
      { id: 'up', from: { node: 'a' }, to: { node: 'b' } },
    ] };
    expect(drawingLinkIds(doc)).toEqual(['a.eth~b', 'a.eth~b@2', 'a.eth#2~g', 'up']);
    expect(contractLinkIds(doc)).toEqual(['a:eth->b', 'a:eth->b@2', 'a:eth#2->g', 'up']);
  });

  it('writes pg-class as the authored tokens, each once, without pg- tokens', () => {
    expect(classTokens('downlink up downlink pg-x')).toBe('downlink up');
    expect(classTokens('pg-only')).toBeUndefined();
    expect(classTokens(undefined)).toBeUndefined();
  });
});

describe('wiringProblems', () => {
  it('checks both occurrences of a group port and detects a wrong owner attribute or attachment', () => {
    const text = readFileSync(new URL('../../goldens/synthetic/group-port-binding.yaml', import.meta.url), 'utf8');
    const doc = api.parse(text), model = api.layout(doc, { fast: true });
    const xml = api.drawio(model);
    expect(wiringProblems(doc, model.drawing)).toEqual([]);
    expect(drawioProblems(doc, xml, model.drawing)).toEqual([]);
    // The cell of the first port by its own ID: the order of the cells follows the seats of the ports.
    expect(xml).toContain('pg-id="grove:gate" pg-group="grove"');
    expect(drawioProblems(doc, xml.replace('pg-id="grove:gate" pg-group="grove"', 'pg-id="grove:gate" pg-node="grove"'), model.drawing))
      .toContain('port grove:gate must have pg-group=grove and no pg-node');
    expect(drawioProblems(doc, xml.replace('target="pg-port~grove~gate~1"', 'target="pg-group~grove"'), model.drawing))
      .toContain('link approach target binds to group grove, not to grove:gate');
    const missingIdle = { ...model.drawing, pins: model.drawing.pins.filter(pin => pin.id !== 'grove.gate#2') };
    expect(wiringProblems(doc, missingIdle)).toContain('port grove.gate#2 is not drawn');
  });

  it('passes a drawing that carries every node, group, port and link once', () => {
    const { doc, drawing } = sheet();
    expect(wiringProblems(doc, drawing)).toEqual([]);
  });

  it('names a missing link, a cable on the wrong terminal, an undeclared item and an extra cable', () => {
    const { doc, drawing } = sheet();
    expect(wiringProblems(doc, { ...drawing, links: [] })).toEqual(['link a.eth~b is not drawn']);
    const moved = { ...drawing, links: [{ ...drawing.links[0], from: 'b:0:to' }] };
    expect(wiringProblems(doc, moved)).toContain('link a.eth~b: end a.eth is drawn on anonymous b:0:to');
    const extra = { ...drawing, items: [...drawing.items, { id: 'c', kind: 'node', x: 0, y: 0, w: 1, h: 1 }], links: [...drawing.links, { ...drawing.links[0], id: 'x' }] };
    expect(wiringProblems(doc, extra)).toEqual(['node c is drawn but not in the input', 'cable x is not an input link or a mesh tap']);
  });

  it('names a node in another frame, a missing port and a lost label', () => {
    const { doc, drawing } = sheet();
    doc.links[0]!.label = 'uplink';
    const items = drawing.items.map((item) => (item.id === 'b' ? { ...item, parent: undefined } : item));
    const problems = wiringProblems(doc, { ...drawing, items, pins: drawing.pins.filter((pin) => pin.id !== 'a.eth') });
    expect(problems).toContain('node b has parent (none), the input says g');
    expect(problems).toContain('port a.eth is not drawn');
    expect(problems).toContain('link a.eth~b lost its label');
  });

  it('accepts a complete mesh bus with one tap per member node, and names an incomplete one', () => {
    const doc = {
      groups: {},
      nodes: { a: { group: '', ports: [] }, b: { group: '', ports: [] }, c: { group: '', ports: [] } },
      links: [['a', 'b'], ['a', 'c'], ['b', 'c']].map(([from, to]) => ({ from: { node: from }, to: { node: to }, class: 'sync' })),
    };
    const pin = (id: string, owner: string) => ({ id, owner, kind: 'anonymous', side: 'N', x: 0, y: 0, w: 6, h: 6 });
    const drawing = {
      items: [...['a', 'b', 'c'].map((id) => ({ id, kind: 'node', x: 0, y: 0, w: 10, h: 10 })),
        { id: ':mesh:0', kind: 'mesh', class: 'sync', x: 0, y: 0, w: 10, h: 10, mesh: [['a~b', 'a', 'b'], ['a~c', 'a', 'c'], ['b~c', 'b', 'c']] as [string, string, string][] }],
      pins: ['a', 'b', 'c'].flatMap((id, j) => [pin(`:mesh:0:${j}:source`, id), pin(`:mesh:0:${j}:joint`, ':mesh:0')]),
      links: ['a', 'b', 'c'].map((_id, j) => ({ id: `:mesh:0:${j}`, from: `:mesh:0:${j}:source`, to: `:mesh:0:${j}:joint`, points: [], primary: false })),
      canvas: { x: 0, y: 0, w: 10, h: 10 },
    };
    expect(wiringProblems(doc, drawing)).toEqual([]);
    const lost = { ...drawing, links: drawing.links.slice(1) };
    expect(wiringProblems(doc, lost)).toEqual(['mesh :mesh:0 has 0 taps from a, not one']);
    const partial = { ...drawing, items: drawing.items.map((item) => ('mesh' in item ? { ...item, mesh: item.mesh.slice(0, 2) } : item)) };
    expect(wiringProblems(doc, partial)).toEqual(expect.arrayContaining(['mesh :mesh:0 has 2 pairs on 3 nodes, not a complete graph on three or more', 'link b~c is not drawn']));
  });
});

describe('checks of exported group ports', () => {
  const text = readFileSync(new URL('../../goldens/synthetic/group-port-binding.yaml', import.meta.url), 'utf8');

  it('accepts a group class without pg-class on the group cell', () => {
    const result = measureSheet(api, text.replace('  grove:\n', '  grove:\n    class: tall\n'));
    expect(result.problems).toEqual({});
  });

  it.each([
    ['missing port', (xml: string) => xml.replace(/<object id="pg-port~grove~gate~2".*?<\/object>/, '')],
    ['wrong parent', (xml: string) => xml.replace(/(id="pg-port~grove~gate~1".*?parent=")pg-group~grove"/, '$1pg-node~fern"')],
    ['wrong owner kind', (xml: string) => xml.replace('pg-group="grove"', 'pg-node="grove"')],
    ['two owner kinds', (xml: string) => xml.replace('pg-group="grove"', 'pg-group="grove" pg-node="grove"')],
    ['wrong target', (xml: string) => xml.replace('target="pg-port~grove~gate~1"', 'target="pg-port~grove~gate~2"')],
    ['wrong endpoint ID', (xml: string) => xml.replace('pg-to="grove:gate"', 'pg-to="grove:gate#2"')],
    ['wrong face', (xml: string) => xml.replace(/(id="pg-port~grove~gate~1".*?pg-side=")[a-z]+/, '$1unknown')],
    ['wrong scalar metadata', (xml: string) => xml.replace('channel="west"', 'channel="spare"')],
    ['duplicate connector with wrong source', (xml: string) => xml.replace(/<object id="pg-link~approach".*?<\/object>/, edge =>
      edge + edge.replace('id="pg-link~approach"', 'id="duplicate"').replace('source="pg-port~ash~root~1"', 'source="pg-port~grove~gate~2"'))],
  ])('reports %s in draw.io', (_name, fault) => {
    const doc = api.parse(text), model = api.layout(doc, { fast: true }), xml = api.drawio(model);
    const changed = fault(xml);
    expect(changed).not.toBe(xml);
    expect(drawioProblems(doc, changed, model.drawing).length).toBeGreaterThan(0);
  });

  it.each([
    (svg: string) => svg.replace(/<g [^>]*data-id="grove.gate#2".*?<\/g>/, ''),
    (svg: string) => svg.replace('data-owner="grove"', 'data-owner="fern"'),
    (svg: string) => svg.replace('data-to="grove.gate"', 'data-to="grove.gate#2"'),
  ])('reports a dropped port or wrong link end in SVG', fault => {
    const result = measureSheet({
      ...api, renderAutoSvg: (...args: Parameters<typeof api.renderAutoSvg>) => {
        const svg = api.renderAutoSvg(...args), changed = fault(svg);
        expect(changed).not.toBe(svg);
        return changed;
      },
    }, text);
    expect(result.problems.svg?.length).toBeGreaterThan(0);
  });
});

describe('geometryProblems', () => {
  it('passes a drawing whose bodies, terminals and cable ends sit where they belong', () => {
    expect(geometryProblems(sheet().drawing)).toEqual([]);
  });

  it('names a terminal off its face, a node outside its frame and a cable end off its terminal', () => {
    const { drawing } = sheet();
    const pins = drawing.pins.map((pin) => (pin.id === 'a.eth' ? { ...pin, x: pin.x - 5 } : pin));
    const items = drawing.items.map((item) => (item.id === 'b' ? { ...item, x: 180 } : item));
    expect(geometryProblems({ ...drawing, pins, items })).toEqual(expect.arrayContaining([
      'terminal a.eth is off the E face of a',
      'node b leaves its frame g',
      'cable a.eth~b does not end on the centre of a.eth',
      'terminal b:0:to is off the W face of b',
    ]));
  });
});

describe('the independent counts', () => {
  it('counts a turn as a bend, and a straight run through a point, a repeated point and a reversal as none', () => {
    expect(bendCount([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 }])).toBe(0);
    expect(bendCount([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 }])).toBe(1);
    expect(bendCount([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 0, y: 0 }])).toBe(0);
  });

  it('counts proper crossings of two cables, not a shared end and not a cable with itself', () => {
    const wire = (points: [number, number][]) => ({ points: points.map(([x, y]) => ({ x, y })) });
    expect(crossingCount([wire([[0, 5], [10, 5]]), wire([[5, 0], [5, 10]])])).toBe(1);
    expect(crossingCount([wire([[0, 0], [10, 0]]), wire([[10, 0], [10, 10]])])).toBe(0);
    expect(crossingCount([wire([[0, 5], [10, 5], [10, 0], [5, 0], [5, 10]])])).toBe(0);
  });

  it('names a reported metric the restored drawing does not have, and an evaluation that miscounts the polylines', () => {
    const { drawing } = sheet();
    const metrics = { crossings: 0, maxCrossingsPerLink: 0, shallowCrossings: 0, crowdedBends: 0, bends: 0, length: 80 };
    expect(metricProblems(metrics, metrics, drawing)).toEqual([]);
    expect(metricProblems({ ...metrics, length: 90 }, metrics, drawing)).toEqual(['length: the layout reported 90, the restored drawing measures 80']);
    expect(metricProblems({ ...metrics, bends: 2 }, { ...metrics, bends: 2 }, drawing)).toEqual(['bends: evaluate counts 2, the polylines have 0']);
  });
});

describe('drawioProblems', () => {
  it('reports a bus that has no place under the root cell', () => {
    const doc = api.parse(readFileSync(new URL('../../goldens/synthetic/a-full-mesh-on-one-row-draws-as-one-bus.yaml', import.meta.url), 'utf8'));
    const model = api.layout(doc, { fast: true }), xml = api.drawio(model), cell = /(<object id="(pg-bus~[^"]*)"[^>]*><mxCell[^>]* parent=")([^"]*)"/.exec(xml)!;
    expect(drawioProblems(doc, xml, model.drawing)).toEqual([]);
    for (const [parent, what] of [['gone', 'gone, which is no cell'], [cell[2]!, cell[2]!]] as const) {
      const lost = xml.replace(cell[0], `${cell[1]}${parent}"`);
      expect(drawioProblems(doc, lost, model.drawing)).toContain(`cell ${cell[2]} is not under the root cell: its parent is ${what}`);
    }
  });

  it('finds a child that the file puts outside its frame, and accepts one that the layout puts there', async () => {
    const { autoLayout, renderAutoDrawio } = await import('../../src/auto/index.js');
    const doc = api.parse('groups: {g: {}}\nnodes: {a: {group: g}}\nlinks: []'), drawing = autoLayout(doc, { fast: true }).recommended.drawing;
    const xml = renderAutoDrawio(drawing, 'auto', doc), a = drawing.items.find(b => b.id === 'a')!, g = drawing.items.find(b => b.id === 'g')!;
    expect(drawioProblems(doc, xml, drawing)).toEqual([]);
    const at = `<mxGeometry x="${a.x - g.x}" y="${a.y - g.y}" width="${a.w}"`;
    expect(xml).toContain(at);
    for (const [x, y] of [[-0.4, a.y - g.y], [a.x - g.x, -0.4], [g.w - a.w + 0.4, a.y - g.y], [a.x - g.x, g.h - a.h + 0.4]] as const) {
      const moved = xml.replace(at, `<mxGeometry x="${x}" y="${y}" width="${a.w}"`);
      expect(drawioProblems(doc, moved, drawing)).toEqual(['node a is outside its frame group g in draw.io']);
      const outside = { ...drawing, items: drawing.items.map(b => b === a ? { ...a, x: g.x + x, y: g.y + y } : b) };
      expect(drawioProblems(doc, moved, outside)).toEqual([]);
    }
  });

  it('passes a file that keeps the binding contract', () => {
    const { doc, drawing } = sheet();
    expect(drawioProblems(doc, contract(), drawing)).toEqual([]);
  });

  it('accepts an end bound through a junction joint, a child of the port', () => {
    const { doc, drawing } = sheet();
    const joint = '<mxCell id="joint" vertex="1" parent="pg-port~a~eth~1"><mxGeometry x="0" y="0" width="20" height="10"/></mxCell>';
    expect(drawioProblems(doc, contract('source="joint" target="pg-node~b"', joint), drawing)).toEqual([]);
  });

  it('accepts ordered legacy split runs with free points at the break', () => {
    const { doc, drawing } = sheet();
    const xml = contract().replace(/<object id="pg-link[^\n]+/, ordinary => {
      const first = ordinary.replace('label=""', 'label="" pg-run="0" pg-runs="2"')
        .replace(' target="pg-node~b"/>', '><mxGeometry><mxPoint as="targetPoint" x="96" y="66"/></mxGeometry></mxCell>');
      const last = ordinary.replace('label=""', 'label="" pg-run="1" pg-runs="2"')
        .replace('id="pg-link', 'id="second~pg-link')
        .replace(' source="pg-port~a~eth~1"', '')
        .replace(' target="pg-node~b"/>', ' target="pg-node~b"><mxGeometry><mxPoint as="sourcePoint" x="116" y="66"/></mxGeometry></mxCell>');
      return last + first;
    });
    expect(drawioProblems(doc, xml, drawing)).toEqual([]);
    expect(drawioProblems(doc, xml.replace('pg-run="1"', 'pg-run="0"'), drawing))
      .toContain('link a:eth->b must have one connector or a valid set of split runs');
  });

  it('names an end bound to the wrong cell, a missing end and an edge to no cell', () => {
    const { doc, drawing } = sheet();
    expect(drawioProblems(doc, contract('source="pg-node~a" target="pg-node~b"'), drawing)).toEqual(['link a:eth->b source binds to node a, not to a:eth']);
    expect(drawioProblems(doc, contract('target="pg-node~b"'), drawing)).toEqual(['link a:eth->b has no source cell', 'link a:eth->b has an end without a place in draw.io']);
    expect(drawioProblems(doc, contract('source="pg-port~a~eth~1" target="gone"'), drawing)).toEqual(['link a:eth->b has no target cell', 'link a:eth->b has an end without a place in draw.io', 'edge pg-link~a:eth->b has target gone, which is no cell']);
  });

  it('names a port without its cell, a port on another face, a class that is not the authored one and the wrong file header', () => {
    const { doc, drawing } = sheet();
    doc.nodes.a!.class = 'router';
    const moved = { ...drawing, pins: drawing.pins.map((pin) => (pin.id === 'a.eth' ? { ...pin, side: 'N' } : pin)) };
    expect(drawioProblems(doc, contract(), moved)).toEqual(['node a has pg-class (none), the input gives router', 'port a:eth has pg-side right, the drawing puts it on top']);
    const noPort = contract().replace(/<object id="pg-port[^\n]*\n/, '');
    expect(drawioProblems(doc, noPort, drawing)).toEqual(expect.arrayContaining(['port a:eth has 0 bound cells, not one']));
    expect(drawioProblems(sheet().doc, contract().replace('host="portograph"', 'host="other"'), drawing)).toContain('mxfile host is other, not portograph');
    expect(drawioProblems(doc, '<mxfile', drawing)[0]).toMatch(/^the draw.io file is not well formed/);
  });

  it('expects no link cell for a mesh bus member and a link cell for every other link', () => {
    const { doc, drawing } = sheet();
    const meshed = { ...drawing, items: [...drawing.items, { id: ':mesh:0', kind: 'mesh', x: 0, y: 0, w: 1, h: 1, mesh: [['a.eth~b', 'a.eth', 'b']] as [string, string, string][] }] };
    expect(drawioProblems(doc, contract(), meshed)).toEqual(['link a:eth->b is a mesh bus member and has a link cell (section 5: it has none)']);
    const noLink = contract().replace(/<object id="pg-link[^\n]*\n/, '');
    expect(drawioProblems(doc, noLink, meshed)).toEqual([]);
    expect(drawioProblems(doc, noLink, drawing)).toEqual(['link a:eth->b has no link cell']);
  });
});

describe('svgProblems', () => {
  it('passes one well-formed svg with a finite viewBox, and names the rest', () => {
    expect(svgProblems('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>')).toEqual([]);
    expect(svgProblems('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 0 10"/>')).toEqual(['the SVG viewBox is not a finite box: 0 0 0 10']);
    expect(svgProblems('<svg')[0]).toMatch(/^the SVG is not well formed/);
    expect(svgProblems('')).toEqual(['the SVG export is empty']);
  });
});

/** A library double: the saved layout holds the input and the drawing, and a restore refuses any text it did not save. */
function fakeApi(doc: object, drawing: object, { lax = false, svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>', xml = '' } = {}) {
  const metrics = { crossings: 0, maxCrossingsPerLink: 0, shallowCrossings: 0, crowdedBends: 0, bends: 0, length: 80 };
  const save = (value: object) => JSON.stringify({ layout: 1, document: doc, drawing: value });
  const saved = save(drawing);
  const restore = (text: string) => {
    if (!lax && text !== saved) throw new Error('Saved geometry is damaged or modified');
    return JSON.parse(text) as { document: object; drawing: object };
  };
  return {
    parse: () => structuredClone(doc),
    autoLayout: () => ({ recommended: { drawing: structuredClone(drawing), metrics } }),
    saveAutoLayout: (_doc: object, value: object) => save(value),
    restoreAutoLayout: (_doc: object, text: string) => restore(text).drawing,
    restoreFinalLayout: (text: string) => restore(text),
    renderAutoSvg: () => svg,
    renderAutoDrawio: () => xml,
    makeNetwork: () => ({}),
    evaluate: () => ({ errors: [], metrics }),
  };
}

describe('replay', () => {
  it('passes a layout that restores the same with and without the input, saves the same bytes and refuses a moved point', () => {
    const { doc, drawing } = sheet();
    const api = fakeApi(doc, drawing);
    const saved = api.saveAutoLayout(doc, drawing);
    expect(replayProblems(api, doc, drawing, saved, { svg: api.renderAutoSvg() }).problems).toEqual([]);
  });

  it('names a library that restores a damaged layout, with and without the input', () => {
    const { doc, drawing } = sheet();
    const api = fakeApi(doc, drawing, { lax: true });
    expect(replayProblems(api, doc, drawing, api.saveAutoLayout(doc, drawing), {}).problems).toEqual([
      'a saved layout with one moved cable point restores without an error',
      'a saved layout with one moved cable point restores on its own without an error',
    ]);
  });

  it('damages the canvas of a drawing without cables, so the guard is still tested', () => {
    const { doc, drawing } = sheet();
    const bare = { ...drawing, links: [] };
    expect(replayProblems(fakeApi(doc, bare), doc, bare, fakeApi(doc, bare).saveAutoLayout(doc, bare), {}).problems).toEqual([]);
    expect(replayProblems(fakeApi(doc, bare, { lax: true }), doc, bare, fakeApi(doc, bare).saveAutoLayout(doc, bare), {}).problems).toEqual([
      'a saved layout with a wider canvas restores without an error',
      'a saved layout with a wider canvas restores on its own without an error',
    ]);
  });

  it('names a layout that restores on its own to another topology', () => {
    const { doc, drawing } = sheet();
    const api = fakeApi(doc, drawing);
    const other = { ...api, restoreFinalLayout: (text: string) => ({ ...JSON.parse(text), document: { ...doc, links: [] } }) };
    expect(replayProblems(other, doc, drawing, api.saveAutoLayout(doc, drawing), {}).problems[0]).toMatch(/^the saved layout restores on its own to another topology: \$\.links/);
  });
});

describe('measureSheet', () => {
  it('gives the corpus cells and passes every check for a correct sheet', () => {
    const { doc, drawing } = sheet();
    const active = { ...drawing, pins: drawing.pins.map(pin => ({ ...pin, active: true })) };
    const svg = `<svg viewBox="0 0 232 132" data-pg-schema="1">
      <g data-pg-kind="port" data-id="a.eth" data-kind="named" data-owner="a" data-side="E" data-active="true"/>
      <g data-pg-kind="port" data-id="b:0:to" data-kind="anonymous" data-owner="b" data-side="W" data-active="true"/>
      <path data-pg-kind="link" data-id="a.eth~b" data-from="a.eth" data-to="b:0:to"/>
    </svg>`;
    const result = measureSheet(fakeApi(doc, active, { xml: contract(), svg }), '');
    expect(result.problems).toEqual({});
    expect(result.cells).toEqual({ nodes: '2', links: '1', crossings: '0', maxPerLink: '0', shallow: '0', crowded: '0', bends: '0', length: '80.0', canvas: '232x132', checks: '-', hash: expect.stringMatching(/^[0-9a-f]{12}$/) });
  });

  it('names each failed check with its problems, and still measures the sheet', () => {
    const { doc, drawing } = sheet();
    const broken = { ...drawing, links: [] };
    const result = measureSheet(fakeApi(doc, broken, { svg: 'not svg' }), '');
    expect(result.cells.checks).toBe('wiring,svg,drawio');
    expect(result.problems.wiring).toEqual(['link a.eth~b is not drawn']);
    expect(result.problems.drawio).toEqual(['the draw.io export is empty']);
  });
});

/** The sheet with the duo `pair` of `a` and `b`, both in `g`: the drawing frames them in an internal group inside `g`. */
function duoSheet(label: string | null = 'HA') {
  const { doc, drawing } = sheet();
  const withDuo = { ...doc, duos: { pair: { nodes: ['a', 'b'] as [string, string], ...(label === null ? {} : { label }) } } };
  const items = [
    ...drawing.items.map((item) => (item.kind === 'node' ? { ...item, parent: 'duo:pair' } : item)),
    { id: 'duo:pair', kind: 'group', duoId: 'pair', parent: 'g', x: 5, y: 25, w: 190, h: 50 },
  ];
  return { doc: withDuo, drawing: { ...drawing, items } };
}

/** A draw.io file of `duoSheet` that keeps contract section 3.5. Each part can be replaced. */
function duoContract({ duoParent = 'pg-group~g', nodeParent = 'pg-duo~pair', nodeDuo = ' pg-duo="pair"', linkDuo = ' pg-duo="pair"', title = '<object id="pg-duoTitle~pair" label="HA" pg-kind="duo-title" pg-of="pair"><mxCell vertex="1" parent="pg-duo~pair"/></object>' } = {}) {
  return `<mxfile host="portograph"><diagram id="pg-diagram" name="t"><mxGraphModel><root>
<object id="0" pg-schema="1"><mxCell/></object><mxCell id="1" parent="0"/>
<object id="pg-group~g" label="g" pg-kind="group" pg-id="g">${vertex('pg-group~g', '1')}</object>
<object id="pg-duo~pair" label="" pg-kind="duo" pg-id="pair">${vertex('pg-duo~pair', duoParent)}</object>
${title}
<object id="pg-node~a" label="a" pg-kind="node" pg-id="a"${nodeDuo}>${vertex('pg-node~a', nodeParent)}</object>
<object id="pg-node~b" label="b" pg-kind="node" pg-id="b"${nodeDuo}>${vertex('pg-node~b', nodeParent)}</object>
<object id="pg-port~a~eth~1" label="eth" pg-kind="port" pg-id="a:eth" pg-node="a" pg-port="eth" pg-side="right">${vertex('pg-port~a~eth~1', 'pg-node~a')}</object>
<object id="pg-link~a:eth-&gt;b" label="" pg-kind="link" pg-id="a:eth-&gt;b" pg-from="a:eth" pg-to="b"${linkDuo}><mxCell edge="1" parent="1" style="${pinned}" source="pg-port~a~eth~1" target="pg-node~b"/></object>
</root></mxGraphModel></diagram></mxfile>`;
}

describe('duo frames', () => {
  it('frames a duo whose members share a parent, the root included, and leaves a duo across two parents a peer relation', () => {
    const { doc } = duoSheet();
    expect(framedDuos(doc)).toEqual([{ id: 'pair', nodes: ['a', 'b'], label: 'HA', parent: 'g' }]);
    const root = { ...doc, nodes: { a: { ...doc.nodes.a!, group: '' }, b: { ...doc.nodes.b!, group: '' } } };
    expect(framedDuos(root)).toEqual([{ id: 'pair', nodes: ['a', 'b'], label: 'HA', parent: undefined }]);
    const split = { ...doc, groups: { g: {}, h: {} }, nodes: { ...doc.nodes, b: { ...doc.nodes.b!, group: 'h' } } };
    expect(framedDuos(split)).toEqual([]);
  });

  it('passes a drawing that puts exactly the two members in a frame with duoId inside their former parent', () => {
    const { doc, drawing } = duoSheet();
    expect(wiringProblems(doc, drawing)).toEqual([]);
    expect(geometryProblems(drawing)).toEqual([]);
  });

  it('names a missing frame, a frame in another parent, a third body in the frame and a frame for a duo across two parents', () => {
    const { doc, drawing } = duoSheet();
    const plain = sheet().drawing;
    expect(wiringProblems(doc, plain)).toEqual(['duo pair of a and b has no frame']);
    const outside = { ...drawing, items: drawing.items.map((item) => (item.id === 'a' ? { ...item, parent: 'g' } : item)) };
    expect(wiringProblems(doc, outside)).toEqual(['the frame of duo pair holds b, not a and b', 'node a has parent g, the input says duo:pair (its duo frame)']);
    const moved = { ...drawing, items: drawing.items.map((item) => (item.id === 'duo:pair' ? { ...item, parent: undefined } : item)) };
    expect(wiringProblems(doc, moved)).toEqual(['the frame of duo pair has parent (none), its members are in g']);
    const third = { ...drawing, items: [...drawing.items, { id: 'c', kind: 'node', parent: 'duo:pair', x: 0, y: 0, w: 1, h: 1 }] };
    expect(wiringProblems({ ...doc, nodes: { ...doc.nodes, c: { group: 'g', ports: [] } } }, third)).toEqual(expect.arrayContaining(['the frame of duo pair holds a, b, c, not a and b']));
    const split = { ...doc, groups: { g: {}, h: {} }, nodes: { ...doc.nodes, b: { ...doc.nodes.b!, group: 'h' } } };
    expect(wiringProblems(split, drawing)).toEqual(expect.arrayContaining(['frame duo:pair is for duo pair, which has members with two parents and stays a peer relation']));
  });

  it('passes a draw.io file with the duo cell, pg-duo on both members and their mutual link, and the bound title', () => {
    const { doc, drawing } = duoSheet();
    expect(drawioProblems(doc, duoContract(), drawing)).toEqual([]);
  });

  it('names a duo cell outside its parent, members outside the duo cell, a missing pg-duo and a pg-duo where none belongs', () => {
    const { doc, drawing } = duoSheet();
    expect(drawioProblems(doc, duoContract({ duoParent: '1' }), drawing)).toEqual(['duo pair is a child of 1, not of its group cell pg-group~g']);
    expect(drawioProblems(doc, duoContract({ nodeParent: 'pg-group~g' }), drawing)).toEqual([
      'node a of duo pair is a child of pg-group~g, not of the duo cell pg-duo~pair', 'node b of duo pair is a child of pg-group~g, not of the duo cell pg-duo~pair']);
    expect(drawioProblems(doc, duoContract({ linkDuo: '' }), drawing)).toEqual(['link a:eth->b cell pg-link~a:eth->b has pg-duo (none), not pair']);
    const { doc: plain, drawing: plainDrawing } = sheet();
    expect(drawioProblems(plain, contract().replace('pg-id="a">', 'pg-id="a" pg-duo="pair">'), plainDrawing)).toEqual(['node a has pg-duo pair, not (none)']);
  });

  it('requires one title cell with pg-of and the authored text for a titled duo, and none for an untitled one', () => {
    const { doc, drawing } = duoSheet();
    expect(drawioProblems(doc, duoContract({ title: '' }), drawing)).toEqual(['duo pair has 0 duo-title cells, not one']);
    expect(drawioProblems(doc, duoContract({ title: '<object id="t" label="Other" pg-kind="duo-title" pg-of="pair"><mxCell vertex="1" parent="pg-duo~pair"/></object>' }), drawing))
      .toEqual(['the title of duo pair is "Other", the input says "HA"']);
    const untitled = duoSheet(null);
    expect(drawioProblems(untitled.doc, duoContract({ title: '' }), untitled.drawing)).toEqual([]);
    expect(drawioProblems(untitled.doc, duoContract(), untitled.drawing)).toEqual(['duo pair has no title and 1 duo-title cells']);
  });

  it('accepts a duo of root nodes under an unbound cell and names a duo cell for a duo across two parents', () => {
    const { doc, drawing } = duoSheet();
    const root = { ...doc, groups: {}, nodes: { a: { ...doc.nodes.a!, group: '' }, b: { ...doc.nodes.b!, group: '' } } };
    const xml = duoContract({ duoParent: '1' }).replace(/<object id="pg-group~g"[^\n]*\n/, '');
    const rootDrawing = { ...drawing, items: drawing.items.filter((item) => item.id !== 'g').map((item) => (item.id === 'duo:pair' ? { ...item, parent: undefined } : item)) };
    expect(wiringProblems(root, rootDrawing)).toEqual([]);
    expect(drawioProblems(root, xml, rootDrawing)).toEqual([]);
    const split = { ...doc, groups: { g: {}, h: {} }, nodes: { ...doc.nodes, b: { ...doc.nodes.b!, group: 'h' } } };
    expect(drawioProblems(split, duoContract(), drawing)).toEqual(expect.arrayContaining(['duo cell pair is no duo with a frame (its members have two parents)', 'node a has pg-duo pair, not (none)']));
  });
});

describe('group titles in draw.io', () => {
  it('refuses a separate title cell and a wrong title, also where a link crosses the title', async () => {
    const { readFileSync } = await import('node:fs');
    const { parse } = await import('../../src/input.js');
    const { autoLayout, renderAutoDrawio } = await import('../../src/auto/index.js');
    const doc = parse(readFileSync('goldens/synthetic/a-group-title-yields-with-a-halo.yaml', 'utf8'));
    const drawing = autoLayout(doc).recommended.drawing;
    expect(drawing.items.find((b) => b.id === 'access')!.titleHalo).toBe(true);
    const xml = renderAutoDrawio(drawing);
    expect(drawioProblems(doc, xml, drawing)).toEqual([]);
    const cell = '<object id="pg-groupTitle~access" label="Access" pg-kind="group-title" pg-of="access"><mxCell vertex="1" parent="pg-group~access"/></object>';
    expect(drawioProblems(doc, xml.replace('</root>', cell + '</root>'), drawing)).toEqual(['group-title cell pg-groupTitle~access: the title of a group is the label of its cell']);
    const wrong = xml.replace(/(id="pg-group~access" label=")[^"]*"/, '$1Some other words"');
    expect(wrong).not.toBe(xml);
    expect(drawioProblems(doc, wrong, drawing)).toContainEqual(expect.stringMatching(/^group access shows the title "Some other words"/));
  });

  it('names a body that paints over a link', async () => {
    const { readFileSync } = await import('node:fs');
    const { parse } = await import('../../src/input.js');
    const { autoLayout, renderAutoDrawio } = await import('../../src/auto/index.js');
    // Two links of this sheet join members of `core` and go through `site`, which paints first.
    const doc = parse(readFileSync('goldens/synthetic/two-rank-rows-of-one-frame-are-ordered-together.yaml', 'utf8'));
    const drawing = autoLayout(doc).recommended.drawing, xml = renderAutoDrawio(drawing);
    expect(drawioProblems(doc, xml, drawing)).toEqual([]);
    const hidden = paintedAfter(xml, 'site', 'core');
    expect(hidden).not.toBe(xml);
    expect(drawioProblems(doc, hidden, drawing)).toEqual(expect.arrayContaining(['group site paints over link hub-1->rr-1 in draw.io', 'group site paints over link hub-2->pe-3 in draw.io']));
  });

  it('requires the title text of a plain group on its cell', async () => {
    const { readFileSync } = await import('node:fs');
    const { parse } = await import('../../src/input.js');
    const { autoLayout, renderAutoDrawio } = await import('../../src/auto/index.js');
    const doc = parse(readFileSync('goldens/synthetic/a-two-by-two-solid-block-prototype-inside-a-canton.yaml', 'utf8'));
    const drawing = autoLayout(doc).recommended.drawing;
    const xml = renderAutoDrawio(drawing);
    expect(drawioProblems(doc, xml, drawing)).toEqual([]);
    const blank = xml.replace('<object id="pg-group~upper" label="upper"', '<object id="pg-group~upper" label=""');
    expect(blank).not.toBe(xml);
    expect(drawioProblems(doc, blank, drawing)).toContain('group upper shows the title "", not "upper"');
    // A lost line break is a wrong title.
    const lines = structuredClone(drawing), upper = lines.items.find((b) => b.id === 'upper')!;
    upper.title.text = 'upper\nrow';
    const broken = xml.replace('<object id="pg-group~upper" label="upper"', '<object id="pg-group~upper" label="upper&#10;row"');
    expect(drawioProblems(doc, broken, lines)).toEqual([]);
    expect(drawioProblems(doc, broken.replace('upper&#10;row', 'upper row'), lines)).toEqual(['group upper shows the title "upper row", not "upper\\nrow"']);
  });
});

describe('placementProblems', () => {
  const item = (id: string, y: number, h = 40) => ({ id, kind: 'node', x: 0, y, w: 40, h });
  const doc = (placement: object[]) => ({ groups: { g: {}, h: { parent: 'g' } }, nodes: { a: { group: 'h' }, b: { group: 'h' }, c: { group: 'g' }, d: {} }, links: [], placement });
  const drawing = { items: [{ ...item('g', 0, 400), kind: 'group' }, { ...item('h', 20, 200), kind: 'group' }, item('a', 30), item('b', 100), item('c', 300), item('d', 30.4, 40)], pins: [] as object[] };

  it('holds a row up to half a pixel, joins rows that share a node, and skips a preference', () => {
    expect(placementProblems(doc([{ sameRow: ['a', 'd'] }]), drawing)).toEqual([]);
    const moved = { ...drawing, items: drawing.items.map((b) => (b.id === 'c' ? item('c', 30.8) : b)) };
    expect(placementProblems(doc([{ sameRow: ['a', 'd'] }, { sameRow: ['c', 'd'] }]), moved)).toEqual([expect.stringContaining('the centres differ by 0.79')]);
    expect(placementProblems(doc([{ sameRow: ['a', 'b'], strength: 'preferred' }]), drawing)).toEqual([]);
  });

  it('compares a member with the other items of its frame, never with the frames around it, and counts the terminals', () => {
    expect(placementProblems(doc([{ above: ['a', 'g'] }]), drawing)).toEqual([]);
    expect(placementProblems(doc([{ above: ['g', 'a'] }]), drawing)).toEqual([expect.stringContaining('b ends'), expect.stringContaining('c ends')]);
    const port = { ...drawing, pins: [{ id: 'a.p', owner: 'a', x: 0, y: 65, w: 6, h: 36 }] };
    expect(placementProblems(doc([{ above: ['a', 'g'] }]), port)).toEqual(['above [a, g]: a ends 1 px below the top of b']);
    expect(placementProblems(doc([{ above: ['a', 'x'] }]), drawing)).toEqual(['above [a, x]: x is not drawn']);
  });

  it('leaves the contents of a subgroup out, accepts bodies that touch, and refuses a row without one of its nodes', () => {
    // `h` holds `a` and `b`: `h` stands above `c`, the only other item of `g`. Its own contents are not compared with it.
    expect(placementProblems(doc([{ above: ['h', 'g'] }]), drawing)).toEqual([]);
    const touching = { ...drawing, items: drawing.items.map((b) => (b.id === 'b' ? item('b', 70) : b)) };
    expect(placementProblems(doc([{ above: ['a', 'b'] }]), touching)).toEqual([]);
    const without = { ...drawing, items: drawing.items.filter((b) => b.id !== 'd') };
    expect(placementProblems(doc([{ sameRow: ['a', 'd'] }]), without)).toEqual(['sameRow [a, d]: a node is not drawn']);
  });
});

describe('the viewport check', () => {
  const screen = (sheet: string) => `portograph: 3
${sheet}classes: {provider: {portLabel: {fontSize: 16, minScreenPx: 10}}}
nodes: {p: {class: provider, ports: [a_long_provider_name]}, r: {ports: [e1]}}
links: [[p.a_long_provider_name, r.e1]]
`;
  const measured = (text: string, engine: object = api) => measureSheet(engine, text);

  it('passes a sheet whose names are large enough on its screen', () => {
    expect(measured(screen('sheet: {viewport: {width: 2000, height: 2000}}\n')).cells.checks).toBe('-');
  });

  it.each([
    ['VIEWPORT_TEXT_SMALL', 'sheet: {viewport: {width: 100, height: 100}}\n'],
    ['VIEWPORT_MISSING', ''],
  ])('fails a sheet with %s', (code, sheet) => {
    const result = measured(screen(sheet));
    expect(result.cells.checks).toBe('viewport');
    expect(result.problems.viewport).toEqual([expect.stringContaining(`${code}: `)]);
  });

  it('skips the check for a build without viewportWarnings', () => {
    expect(measured(screen(''), { ...api, viewportWarnings: undefined }).cells.checks).toBe('-');
  });
});

describe('the lines and labels of a draw.io file', () => {
  const link = 'link a->b';

  it('names a hidden line, a hidden label and a moved bend, from the file alone', async () => {
    const { hiddenLabelSheet } = await import('../hidden-label-sheet.js');
    const { renderAutoDrawio } = await import('../../src/auto/index.js');
    const { doc, drawing } = hiddenLabelSheet(), xml = renderAutoDrawio(drawing);
    expect(drawioProblems(doc, xml, drawing)).toEqual([]);
    // The points of the edge lose the origin of `g`, its frame. Two of them go under `z`.
    const g = drawing.items.find((b) => b.id === 'g')!, origin = { x: g.x - drawing.canvas.x, y: g.y - drawing.canvas.y };
    const inner = paintedAfter(xml, 'z', 'g');
    expect(inner).not.toBe(xml);
    // The line is free, and its label is under `z`.
    expect(drawioProblems(doc, inner, drawing)).toEqual([`group z paints over the label of ${link} in draw.io`]);
    const bent = inner.replaceAll(`<mxPoint x="${80 - drawing.canvas.x - origin.x}"`, `<mxPoint x="${92 - drawing.canvas.x - origin.x}"`);
    expect(bent).not.toBe(inner);
    expect(drawioProblems(doc, bent, drawing)).toEqual(expect.arrayContaining([`${link} has another line in draw.io than in the drawing`, `group z paints over ${link} in draw.io`]));
  });

  it('names a cell with a missing parent or a loop of parents, and a label at another place', async () => {
    const { hiddenLabelSheet } = await import('../hidden-label-sheet.js');
    const { renderAutoDrawio } = await import('../../src/auto/index.js');
    const { doc, drawing } = hiddenLabelSheet(), xml = renderAutoDrawio(drawing);
    const parent = (to: string) => xml.replace(/(pg-id="a-&gt;b"[^>]*><mxCell edge="1" parent=")[^"]*"/, `$1${to}"`);
    expect(drawioProblems(doc, parent('missing'), drawing)).toContain('cell pg-link~a->b is not under the root cell: its parent is missing, which is no cell');
    expect(drawioProblems(doc, parent('pg-linkLabel~a-&gt;b'), drawing)).toContain('cell pg-link~a->b is not under the root cell: its parent is pg-linkLabel~a->b');
    const moved = xml.replace(/(id="pg-linkLabel~a-&gt;b"[^]*?<mxGeometry x=")[^"]*"/, '$10.9"');
    expect(moved).not.toBe(xml);
    // The other place is on a level run, so draw.io also turns the label another way.
    expect(drawioProblems(doc, moved, drawing).sort()).toEqual(['angle', 'place'].map(what => `the label of ${link} has another ${what} in draw.io than in the drawing`));
  });

  it('names a lost corner', async () => {
    const { parse } = await import('../../src/input.js');
    const { autoLayout, renderAutoDrawio } = await import('../../src/auto/index.js');
    const { readFileSync } = await import('node:fs');
    const doc = parse(readFileSync('goldens/synthetic/drawio-constructs.yaml', 'utf8')), drawing = autoLayout(doc).recommended.drawing, xml = renderAutoDrawio(drawing);
    expect(drawioProblems(doc, xml, drawing)).toEqual([]);
    const lost = xml.replace(/<Array as="points"><mxPoint [^>]*>/, '<Array as="points">');
    expect(lost).not.toBe(xml);
    expect(drawioProblems(doc, lost, drawing)).toContainEqual(expect.stringMatching(/^link .* has another line in draw.io than in the drawing$/));
  });

  it('needs the label as text on its own edge, relative', async () => {
    const { hiddenLabelSheet } = await import('../hidden-label-sheet.js');
    const { renderAutoDrawio } = await import('../../src/auto/index.js');
    const { doc, drawing } = hiddenLabelSheet(), xml = renderAutoDrawio(drawing), chip = xml.match(/<object id="pg-linkLabel~[^]*?<\/object>/)![0];
    for (const [key, value] of [['parent', 'pg-layer~diagram'], ['label', ''], ['label', 'Other'], ['relative', '0']]) {
      const wrong = chip.replace(new RegExp(` ${key}="[^"]*"`), ` ${key}="${value}"`);
      expect(wrong).not.toBe(chip);
      expect(drawioProblems(doc, xml.replace(chip, wrong), drawing), `${key}=${value}`).toEqual([`the label of ${link} is not its text on its own edge and relative`]);
    }
  });

  it('places the label at its distance from the line, and names a wrong side and a wrong turn', async () => {
    const { hiddenLabelSheet } = await import('../hidden-label-sheet.js');
    const { renderAutoDrawio } = await import('../../src/auto/index.js');
    const { doc, drawing } = hiddenLabelSheet(), xml = renderAutoDrawio(drawing), chip = xml.match(/<object id="pg-linkLabel~[^]*?<\/object>/)![0];
    const y = Number(chip.match(/ y="([^"]*)" width/)![1]), other = chip.replace(` y="${y}" width`, ` y="${-y}" width`);
    expect(Math.abs(y)).toBeGreaterThan(5);
    expect(drawioProblems(doc, xml.replace(chip, other), drawing)).toEqual([`the label of ${link} has another place in draw.io than in the drawing`]);
    // The run goes straight down. It leans a little, so draw.io reads the label from the bottom to the top at each zoom.
    const named = (what: string) => `the label of ${link} ${what}`, angle = named('has another angle in draw.io than in the drawing'), fixed = named('does not turn with its link in draw.io');
    const styled = (style: string) => {
      const wrong = chip.replace('rotation=-90;labelAutoRotate=1;', style);
      expect(wrong).not.toBe(chip);
      return drawioProblems(doc, xml.replace(chip, wrong), drawing).sort();
    };
    expect(styled('rotation=-90;')).toEqual([fixed]);
    expect(styled('rotation=-90;labelAutoRotate=0;')).toEqual([fixed]);
    expect(styled('rotation=90;')).toEqual([fixed, angle].sort());
    expect(styled('rotation=45;labelAutoRotate=1;')).toEqual([angle]);
    expect(styled('rotation=-90.009;labelAutoRotate=1;')).toEqual([]);
    expect(styled('rotation=-90.011;labelAutoRotate=1;')).toEqual([angle]);
    // The same place, with the distance in the offset.
    const half = Number(chip.match(/<mxPoint x="([^"]*)"/)![1]);
    const still = chip.replace(` y="${y}" width`, ' y="0" width').replace(`<mxPoint x="${half}"`, `<mxPoint x="${half + y}"`);
    expect(drawioProblems(doc, xml.replace(chip, still), drawing)).toEqual([named('has its distance from the line in the offset, which does not turn')]);
    // Exactly vertical, and leaning to the other side.
    const points = [...xml.matchAll(/<mxPoint x="([^"]*)" y="[^"]*"\/>/g)].map(m => m[1]!), lean = points.find(x => Math.abs(Number(x) - Math.round(Number(x)) - 0.0001) < 1e-6)!;
    expect(lean).toBeDefined();
    const at = (x: number) => drawioProblems(doc, xml.replace(`<mxPoint x="${lean}"`, `<mxPoint x="${x}"`), drawing);
    expect(at(Math.round(Number(lean)))).toEqual([angle]);
    expect(at(Math.round(Number(lean)) + 1e-7)).toEqual([named('can turn over at a zoom of draw.io: its run is exactly vertical')]);
    expect(at(Math.round(Number(lean)) - 0.0001)).toEqual([angle]);
  });

  it('asks for the key on level text beside a level run, and refuses it beside another run', async () => {
    const { parse } = await import('../../src/input.js');
    const { autoLayout, renderAutoDrawio } = await import('../../src/auto/index.js');
    const doc = parse('nodes: {a: {}, b: {}}\nlinks: [[a,b,{label: Loop}]]'), level = autoLayout(doc, { fast: true }).recommended.drawing;
    /** The drawing with its end `b` lower, so that the line slants by `degrees` under its level text. */
    const slanted = (degrees: number) => {
      const d = structuredClone(level), [a, b] = d.links[0]!.points as [{ x: number; y: number }, { x: number; y: number }], down = (b.x - a.x) * Math.tan(degrees * Math.PI / 180);
      const item = d.items.find(i => i.id === 'b')!;
      for (const thing of [b, item, item.titleBox, d.pins.find(pin => pin.owner === 'b')!]) thing.y += down;
      d.links[0]!.labelBox!.y += down / 2;
      return d;
    };
    const problems = (d: typeof level, change: (xml: string) => string) => drawioProblems(doc, change(renderAutoDrawio(d)), d);
    const key = 'labelAutoRotate=1;', on = (xml: string) => xml.replace(/(<object id="pg-link~a-&gt;b"[^]*? style=")/, `$1${key}`), off = (xml: string) => xml.replace(key, '');
    expect(level.links[0]!.points[0]!.y).toBe(level.links[0]!.points[1]!.y);
    for (const degrees of [0, 0.005, -0.009]) {
      expect(problems(slanted(degrees), xml => xml), `${degrees}`).toEqual([]);
      expect(problems(slanted(degrees), off), `${degrees}`).toEqual([`the label of ${link} does not turn with its link in draw.io`]);
    }
    for (const degrees of [0.011, -0.011]) {
      expect(problems(slanted(degrees), xml => xml), `${degrees}`).toEqual([]);
      expect(problems(slanted(degrees), on), `${degrees}`).toEqual([`the label of ${link} has another angle in draw.io than in the drawing`]);
    }
  });

  it('takes the run nearest to the label on whole px, as draw.io does', async () => {
    const { parse } = await import('../../src/input.js');
    const { autoLayout, renderAutoDrawio } = await import('../../src/auto/index.js');
    const doc = parse('nodes: {a: {}, b: {}}\nlinks: [[a,b,{label: Loop}]]'), d = autoLayout(doc, { fast: true }).recommended.drawing;
    const b = d.items.find(i => i.id === 'b')!, pin = d.pins.find(i => i.owner === 'b')!, wire = d.links[0]!, [start, end] = wire.points as [{ x: number; y: number }, { x: number; y: number }];
    for (const thing of [b, b.titleBox, pin, end]) { thing.x += 80; thing.y += 80; }
    d.canvas.w += 80; d.canvas.h += 80;
    // 240 px of line, with corners at 90 and 170 px. The level run is 20.25 px above the label, and the vertical one 20.5 or 20 px beside it.
    wire.points.splice(1, 0, { x: start.x + 90, y: start.y }, { x: start.x + 90, y: start.y + 80 });
    const own = (along: number, down = 20.25) => {
      wire.labelBox = { ...wire.labelBox!, x: start.x + along - wire.labelBox!.w / 2, y: start.y + down - wire.labelBox!.h / 2 };
      const xml = renderAutoDrawio(d);
      return { key: xml.includes('labelAutoRotate=1'), problems: drawioProblems(doc, xml, d), forced: drawioProblems(doc, xml.replace(/(<object id="pg-link~a-&gt;b"[^]*? style=")/, '$1labelAutoRotate=1;'), d) };
    };
    expect(own(69.499999)).toEqual({ key: true, problems: [], forced: [] });
    expect(own(69.4999998)).toEqual({ key: false, problems: [], forced: [`the label of ${link} has another angle in draw.io than in the drawing`] });
    // The vertical run is 20 px beside the label. The level run is as near within 0.001 px, or a little nearer than that.
    for (const down of [20, 20 - 1e-12, 20 - 0.0009]) expect(own(70, down), `${down}`).toEqual({ key: false, problems: [], forced: [`the label of ${link} can take the angle of another run at a zoom of draw.io: both are as near`] });
    expect(own(70, 20 - 0.0011)).toEqual({ key: true, problems: [], forced: [] });
    const xml = renderAutoDrawio(d);
    expect(drawioProblems(doc, xml.replace('labelAutoRotate=1;', ''), d)).toEqual([`the label of ${link} does not turn with its link in draw.io`]);
  });

  it('judges a tie of a turned label on the line that the writer leans', async () => {
    const { parse } = await import('../../src/input.js');
    const { autoLayout, renderAutoDrawio } = await import('../../src/auto/index.js');
    const doc = parse('nodes: {a: {}, b: {}}\nlinks: [[a,b,{label: i}]]'), base = autoLayout(doc, { fast: true }).recommended.drawing;
    /** The text stands 9.5 px beside a vertical run, and the level run is `more` px further away. The lean takes 0.0001 px or so from that. */
    const turned = (more: number) => {
      const d = structuredClone(base), b = d.items.find(i => i.id === 'b')!, pin = d.pins.find(i => i.owner === 'b')!, wire = d.links[0]!;
      const [start, end] = wire.points as [{ x: number; y: number }, { x: number; y: number }];
      for (const thing of [b, b.titleBox, pin, end]) { thing.x += 80; thing.y += 80; }
      d.canvas.w += 80; d.canvas.h += 80;
      const x = start.x + 90.5 - more;
      wire.points.splice(1, 0, { x, y: start.y }, { x, y: start.y + 80 });
      wire.labelSegment = 1;
      wire.labelBox = { x: x - 15, y: start.y + 9.5 + more - wire.labelBox!.w / 2, w: 11, h: wire.labelBox!.w };
      const xml = renderAutoDrawio(d);
      return { key: xml.includes('labelAutoRotate=1'), turned: xml.includes('rotation=-90;'), problems: drawioProblems(doc, xml, d) };
    };
    for (const more of [0.00105, 0.00111]) expect(turned(more), `${more}`).toEqual({ key: false, turned: true, problems: [] });
    for (const more of [0.0012, 0.0015]) expect(turned(more), `${more}`).toEqual({ key: true, turned: true, problems: [] });
  });

  it('follows a line in the order of travel, and lets a straight run have more points', async () => {
    const { parse } = await import('../../src/input.js');
    const { autoLayout, renderAutoDrawio } = await import('../../src/auto/index.js');
    const doc = parse(readFileSync('goldens/synthetic/drawio-constructs.yaml', 'utf8')), drawing = autoLayout(doc).recommended.drawing, xml = renderAutoDrawio(drawing);
    const bends = /(<object id="pg-link~b:alt-&gt;c:up"[^]*?<Array as="points">)<mxPoint x="([^"]*)" y="([^"]*)"\/><mxPoint x="([^"]*)" y="([^"]*)"\/>/;
    const [, head, ...at] = xml.match(bends)!, [x1, y1, x2, y2] = at.map(Number) as [number, number, number, number];
    const run = (...points: [number, number][]) => xml.replace(bends, () => head + points.map(([x, y]) => `<mxPoint x="${x}" y="${y}"/>`).join(''));
    const middle: [number, number] = [(x1 + x2) / 2, (y1 + y2) / 2], wrong = ['link b:alt->c:up has another line in draw.io than in the drawing'];
    expect(drawioProblems(doc, run([x1, y1], middle, middle, [x2, y2]), drawing)).toEqual([]);
    expect(drawioProblems(doc, run([x2, y2], [x1, y1]), drawing)).toEqual(expect.arrayContaining(wrong));
    // There and back again on one straight run: each point is on the line, and the order is wrong.
    expect(drawioProblems(doc, run([x1, y1], [x2, y2], middle, [x2, y2]), drawing)).toEqual(expect.arrayContaining(wrong));
  });

  it('refuses a parent on the root cell, also one that closes a loop', async () => {
    const { hiddenLabelSheet } = await import('../hidden-label-sheet.js');
    const { renderAutoDrawio } = await import('../../src/auto/index.js');
    const { doc, drawing } = hiddenLabelSheet(), xml = renderAutoDrawio(drawing);
    for (const parent of ['missing', 'pg-layer~diagram', '0']) {
      const wrong = xml.replace('pg-schema="1"><mxCell/>', `pg-schema="1"><mxCell parent="${parent}"/>`);
      expect(wrong).not.toBe(xml);
      expect(drawioProblems(doc, wrong, drawing)).toEqual([`the root cell 0 has parent ${parent}, not (none)`]);
    }
  });

  it('covers the taps of a bus', async () => {
    const { parse } = await import('../../src/input.js');
    const { autoLayout, renderAutoDrawio } = await import('../../src/auto/index.js');
    const doc = parse(['groups: {hall: {}}', 'nodes: {a: {group: hall}, b: {group: hall}, c: {group: hall}}',
      'links: [{from: a, to: b, class: sync}, {from: b, to: c, class: sync}, {from: a, to: c, class: sync}]'].join('\n'));
    const drawing = autoLayout(doc, { fast: true }).recommended.drawing, xml = renderAutoDrawio(drawing);
    expect(drawioProblems(doc, xml, drawing)).toEqual([]);
    const first = xml.match(/<object id="pg-busStub~[^]*?<\/object>/)![0], id = first.match(/id="([^"]*)"/)![1]!, tap = `bus tap ${id.slice('pg-busStub~'.length)}`;
    expect(drawioProblems(doc, xml.replace(first, ''), drawing)).toEqual([`${tap} has no cell`]);
    expect(drawioProblems(doc, xml.replace(first, first.replace(/parent="[^"]*"/, 'parent="missing"')), drawing)).toEqual([`cell ${id} is not under the root cell: its parent is missing, which is no cell`]);
    expect(drawioProblems(doc, xml.replace(first, first.replace('edge="1"', 'edge="0"')), drawing)).toEqual([`${tap} is not an edge`]);
    expect(drawioProblems(doc, xml.replace(first, first.replace(/exitX=[^;]*/, 'exitX=0.03')), drawing)).toEqual([`${tap} has another line in draw.io than in the drawing`]);
    // The tap paints before the nodes of its frame, so the node that it ends on hides a line that goes through it.
    const early = xml.replace(first, '').replace(/<object id="pg-node~a"/, first + '$&').replace(/exitX=[^;]*;exitY=[^;]*;(?=exitPerimeter=0;entryX)/, 'exitX=0.5;exitY=0.5;');
    expect(drawioProblems(doc, early, drawing)).toContainEqual(expect.stringMatching(/^node . paints over bus tap .* in draw.io$/));
  });
});
