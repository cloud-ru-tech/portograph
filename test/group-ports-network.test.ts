import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { autoLayout, evaluate, makeNetwork, viewportWarnings } from '../src/auto/index.js';
import { pinPath } from '../src/auto/appearance.js';
import { correctEndExits } from '../src/auto/end-exit.js';
import { drawingProblems } from '../src/auto/render.js';
import { digest } from '../src/auto/digest.js';
import { outerMidpoint, takesOuterEnd } from '../src/auto/terminal.js';
import type { Body, Network, Terminal } from '../src/auto/types.js';
import { layout, parse, render, saveAutoLayout } from '../src/index.js';

const pin = (net: Network, id: string) => net.pins.find(p => p.id === id)!;
const item = (net: Network, id: string) => net.items.find(b => b.id === id)!;

describe('the pins of a group in the network', () => {
  // The same port list on a node and on a group: only the owner differs.
  const list = '[up, {name: up, label: Transit}, {name: x, label: Same}, {name: y, label: Same}, {name: spare, class: uplink}]';
  const net = makeNetwork(parse(`portograph: 3
groups: {hall: {ports: ${list}}}
nodes: {lamp: {ports: ${list}}, pine: {group: hall}}
links: [[lamp.up, hall.up], [hall.up#2, pine], [lamp.up#2, hall], [hall, pine]]
`));

  it('measures, names and counts the ports as the ones of a node', () => {
    const of = (owner: string) => net.pins.filter(p => p.owner === owner && p.kind === 'named').map(({ id, owner: _, ...rest }) => ({ name: id.slice(owner.length), ...rest }));
    expect(of('hall')).toHaveLength(5);
    expect(of('hall')).toEqual(of('lamp'));
    expect(of('hall').map(p => [p.name, p.label!.text, p.active])).toEqual([
      ['.up', 'up#1', true], ['.up#2', 'Transit#2', true], ['.x', 'Same (x)', false], ['.y', 'Same (y)', false], ['.spare', 'spare', false],
    ]);
    expect(pin(net, 'hall.spare').class).toBe('uplink');
  });

  it('gives all links of a port one pin, and each bare end its own dot', () => {
    expect(net.links.filter(l => l.to === 'hall.up' || l.from === 'hall.up#2')).toHaveLength(2);
    const dots = net.pins.filter(p => p.owner === 'hall' && p.kind === 'frame');
    expect(dots).toHaveLength(2);
    for (const dot of dots) expect(dot).toEqual({ id: dot.id, owner: 'hall', kind: 'frame', w: 6, h: 6, active: true });
  });

  it('measures more ports than one call can take as arguments', () => {
    const list = 'p, '.repeat(130000);
    for (const source of [`nodes: {lamp: {ports: [${list}]}}`, `groups: {hall: {ports: [${list}]}}\nnodes: {}`])
      expect(makeNetwork(parse(source)).pins).toHaveLength(130000);
  });

  it('refuses an end on a group port that the document does not declare', () => {
    const doc = parse('groups: {hall: {ports: [up]}}\nnodes: {lamp: {}}\nlinks: [[lamp, hall.up]]\n');
    delete doc.groups.hall!.ports;
    expect(() => makeNetwork(doc)).toThrow('Unknown terminal hall.up');
  });
});

describe('the fan of a port on a frame', () => {
  const fan = (outward: number, inward: number) => {
    const names = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => prefix + i);
    const out = names('o', outward), within = names('i', inward);
    const net = makeNetwork(parse(`portograph: 3
groups: {hall: {ports: [p]}, room: {parent: hall}}
nodes: {${[...out.map(n => n + ': {}'), ...within.map((n, i) => `${n}: {group: ${i % 2 ? 'room' : 'hall'}}`), 'pine: {group: hall}'].join(', ')}}
links: [${[...out.map(n => `[${n}, hall.p]`), ...within.map(n => `[hall.p, ${n}]`)].join(', ')}]
`));
    return pin(net, 'hall.p').fan;
  };
  // A fan is 4 px and 5 px for each step between two lanes.
  it.each([
    [0, 0, undefined], [1, 0, undefined], [0, 1, undefined], [1, 1, undefined],
    [2, 0, 9], [0, 2, 9], [2, 1, 9], [1, 4, 19], [4, 1, 19], [3, 3, 14], [3, 5, 24], [6, 0, 29], [2, 9, 44],
  ])('%i outward and %i inward links reserve %s', (outward, inward, expected) => {
    expect(fan(outward, inward)).toBe(expected);
  });

  it('is the number of the fixture sheet, and all links of a node port count', () => {
    const net = makeNetwork(parse(readFileSync('test/fixtures/group-ports/a-port-box-reserves-for-its-larger-side.yaml', 'utf8')));
    expect(Object.fromEntries(net.pins.filter(p => p.owner === 'hall').map(p => [p.id, p.fan]))).toEqual({
      'hall.through': undefined, 'hall.comb': 14, 'hall.busy': 9, 'hall.spare': undefined });
    const node = makeNetwork(parse('nodes: {a: {ports: [p]}, b: {}, c: {}}\nlinks: [[a.p, b], [c, a.p], [a.p, b]]\n'));
    expect(pin(node, 'a.p').fan).toBe(14);
  });

  it('counts both ends of a self-link inside, on a node and on a group', () => {
    const net = makeNetwork(parse(`portograph: 3
groups: {hall: {ports: [p]}}
nodes: {a: {ports: [p]}, b: {group: hall}}
links: [[a.p, a.p], [hall.p, hall.p], [a, hall.p]]
`));
    expect([pin(net, 'a.p').fan, pin(net, 'hall.p').fan]).toEqual([9, 9]);
  });

  it('reads the side of a nested port from the group tree', () => {
    // At `yard` the ports of `hall` are inside; at `hall` the port of `yard` is outside.
    const net = makeNetwork(parse(`portograph: 3
groups: {yard: {ports: [p]}, hall: {parent: yard, ports: [p, q]}}
nodes: {a: {}, b: {group: hall}}
links: [[a, yard.p], [yard.p, hall.p], [yard.p, hall.q], [hall.p, b], [hall.q, b]]
`));
    expect(net.pins.filter(p => p.fan).map(p => [p.id, p.fan])).toEqual([['yard.p', 9]]);
  });
});

describe('the class of a group on its own ports', () => {
  const doc = parse(`portograph: 3
sheet: {viewport: {width: 100, height: 100}}
classes:
  big: {title: {fontSize: 20, minScreenPx: 12}, portLabel: {fontSize: 16, turn: always, minScreenPx: 10}}
  quiet: {portLabel: {fontSize: 8, turn: auto}}
groups:
  hall: {class: big, ports: [north, {name: south, class: quiet}]}
nodes:
  pine: {group: hall, ports: [a, b]}
  oak: {ports: [a, b]}
links: [[oak.a, hall.north], [hall.north, pine.a], [oak.b, hall.south], [hall.south, pine.b]]
`);

  it('sets the size and the turn, and the class of the port wins', () => {
    const net = makeNetwork(doc);
    expect(pin(net, 'hall.north')).toMatchObject({ turn: 'always', labelStyle: 'compact', label: { font: 16 } });
    expect(pin(net, 'hall.south').label!.font).toBe(8);
    expect(pin(net, 'hall.south').turn).toBeUndefined();
  });

  it('leaves the title of the group and the ports of the members alone', () => {
    const net = makeNetwork(doc);
    expect(item(net, 'hall').title.font).toBe(12);
    expect(pin(net, 'pine.a')).toMatchObject({ label: { font: 9 } });
    expect(pin(net, 'pine.a').turn).toBeUndefined();
  });

  it('gives the viewport warning for the ports, and none for the title', () => {
    const { drawing } = layout(doc, { fast: true });
    const found = viewportWarnings(drawing, doc);
    expect(found).toMatchObject([{ code: 'VIEWPORT_TEXT_SMALL', class: 'big', field: 'portLabel', names: 2, fontSize: 8, minScreenPx: 10 }]);
    // The second port of one name is measured by itself, not as the first.
    const repeated = parse(`portograph: 3
sheet: {viewport: {width: 100, height: 100}}
classes: {big: {portLabel: {minScreenPx: 10}}, small: {portLabel: {fontSize: 6}}}
groups: {hall: {class: big, ports: [p, {name: p, class: small}]}}
nodes: {pine: {group: hall}}
links: [[hall.p, pine], [hall.p#2, pine]]
`);
    expect(viewportWarnings(layout(repeated, { fast: true }).drawing, repeated)).toMatchObject([{ class: 'big', names: 2, fontSize: 6 }]);
    const screen = parse(`portograph: 3
sheet: {viewport: {width: 100, height: 100}}
classes: {big: {title: {minScreenPx: 12}}}
groups: {hall: {class: big, ports: [p]}}
nodes: {pine: {group: hall}}
links: [[hall.p, pine]]
`);
    expect(viewportWarnings(layout(screen, { fast: true }).drawing, screen)).toEqual([]);
  });

  it('is on the paint path of the port in place of a node class', () => {
    const port = { class: 'uplink' } as Terminal;
    expect(pinPath(port, { kind: 'group', class: 'big' } as Body)).toEqual(['groups', 'group big', 'ports', 'port uplink', 'pill uplink']);
    expect(pinPath(port, { kind: 'node', class: 'big' } as Body, true)).toEqual(['nodes', 'node big', 'ports', 'port uplink', 'pill-label uplink']);
    const css = parse(`portograph: 3
groups: {hall: {class: dark, ports: [p]}}
nodes: {pine: {group: hall, class: dark, ports: [a]}}
links: [[hall.p, pine.a]]
css: |
  .group.dark .pill {fill: #123456}
  .node.dark .pill {fill: #654321}
`);
    const svg = render(layout(css, { fast: true }), { theme: 'light' });
    const fill = (id: string) => new RegExp(`data-id="${id.replace('.', '\\.')}".*?<rect[^>]*? fill="([^"]+)"`).exec(svg)![1];
    expect([fill('hall.p'), fill('pine.a')]).toEqual(['#123456', '#654321']);
  });

  it('puts the role of a group port in the legend, and no class that sets only text', () => {
    const roles = parse(`portograph: 3
classes: {big: {portLabel: {fontSize: 14}}}
groups: {hall: {class: big, ports: [{name: p, class: uplink}, {name: q, class: mgmt}]}}
nodes: {pine: {group: hall}, oak: {}}
links: [[oak, hall.p], [hall.p, pine], [oak, hall.q], [hall.q, pine]]
`);
    const svg = render(layout(roles, { fast: true }));
    expect([...svg.matchAll(/class="pg-legend-row" data-id="([^"]+)"/g)].map(m => m[1])).toEqual(['port:uplink', 'port:mgmt', 'line:default']);
  });

  it('gives the legend sample of a role the paint path of an owner that uses it, a node first', () => {
    const sample = (ports: string, nodePorts: string, reversed = false) => {
      const source = parse(`portograph: 3
groups: {hall: {ports: [${ports}]}}
nodes: {pine: {group: hall, ports: [${nodePorts}]}, oak: {}}
css: |
  .group .pill.uplink {fill: #123456}
  .node .pill.uplink {fill: #abcdef}
`);
      const { drawing } = layout(source, { fast: true });
      if (reversed) drawing.pins.reverse();
      const svg = render({ document: source, drawing }, { theme: 'light' });
      return /data-id="port:uplink".*?<rect[^>]*? fill="([^"]+)"/.exec(svg)![1];
    };
    const role = '{name: p, class: uplink}', other = '{name: q, class: mgmt}';
    expect(sample(`${role}, ${other}`, '')).toBe('#123456');
    expect(sample('', `${role}, ${other}`)).toBe('#abcdef');
    for (const reversed of [false, true]) expect(sample(`${role}, ${other}`, role, reversed)).toBe('#abcdef');
  });
});

describe('outer ends and ports on a frame', () => {
  const doc = parse(`portograph: 3
groups: {hall: {ports: [p]}}
nodes: {lamp: {ports: [a]}, pine: {group: hall, ports: [a, b]}, oak: {group: hall, ports: [a]}}
links: [[lamp.a, hall.p], [hall.p, pine.a], [pine.b, oak.a]]
`);
  const result = autoLayout(doc), { drawing } = result.recommended, net = makeNetwork(doc);

  it('is a decision about the owner: a port on a frame takes none', () => {
    const named = { kind: 'named' } as const;
    expect(takesOuterEnd(named, { kind: 'node' })).toBe(true);
    expect(takesOuterEnd(named, { kind: 'group' })).toBe(false);
    expect(takesOuterEnd({ ...named, fan: 9 }, { kind: 'node' })).toBe(false);
    expect(takesOuterEnd({ kind: 'anonymous' }, { kind: 'node' })).toBe(false);
    // A reader that has no owner cannot decide, so it refuses (R6).
    expect(takesOuterEnd(named, undefined)).toBe(false);
  });

  /** The drawing with a forged outer end of the outside link on the group port. */
  const forged = () => {
    const copy = structuredClone(drawing), wire = copy.links.find(w => w.from === 'lamp.a')!;
    wire.points[wire.points.length - 1] = outerMidpoint(copy.pins.find(p => p.id === 'hall.p')!);
    wire.outerEnds = 'to';
    return copy;
  };

  it('is refused by the check, the renderer and a previous drawing', () => {
    expect(evaluate(net, drawing).errors).toEqual([]);
    expect(evaluate(net, forged()).errors).toContain('Missing or misattached link lamp.a~hall.p');
    expect(drawingProblems(forged()).join()).toContain('has an outer end on terminal hall.p');
    const saved = JSON.parse(saveAutoLayout(doc, drawing));
    const previous = JSON.stringify({ ...saved, drawing: forged(), geometry: digest(forged()) });
    expect(() => autoLayout(doc, { previous })).toThrow(/outerEnds names port hall\.p/);
  });

  it('makes no trial for an end on a frame, and counts what it skipped', () => {
    // Each candidate of the search, with every outer end taken back.
    for (const candidate of [result.recommended, ...result.alternatives]) {
      const { work, candidate: after } = correctEndExits(net, candidate);
      const frames = new Set(net.pins.filter(p => p.owner === 'hall').map(p => p.id));
      for (const wire of after.drawing.links) {
        if (frames.has(wire.from)) expect(wire.outerEnds === 'from' || wire.outerEnds === 'both').toBe(false);
        if (frames.has(wire.to)) expect(wire.outerEnds === 'to' || wire.outerEnds === 'both').toBe(false);
      }
      expect(work.wrongEdge).toBe(work.corrected + Object.values(work.refused).reduce((a, b) => a + b, 0));
    }
    // The inward end leaves the name through its inner edge, which is never the outer edge.
    expect(result.work!.endExit!.onFrame).toBeGreaterThan(0);
  });
});
