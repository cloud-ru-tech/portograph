import { describe, expect, it } from 'vitest';
import { parseInput } from '../src/index.js';

const minimal = 'portograf: 1\ngroups: {site: {}}\nnodes: {a: {group: site}, b: {group: site}}\n';

describe('input parser', () => {
  it('reads nested groups, content, and semantic intent', () => {
    const doc = parseInput(`portograf: 1
sheet: {flow: LR, aspect: "16:9"}
groups: {site: {label: Site}, core: {parent: site, role: core}}
nodes:
  a: {group: core, role: core, class: router active, ports: [eth, {name: eth, label: WAN, class: uplink}]}
  b: {group: core, ports: [eth]}
  c: {group: site}
links:
  - [a.eth#2, b.eth, {id: ab, label: WAN}]
  - {from: b, to: c, id: bc}
peers: [[a, b]]
primaryPath: [ab, bc]
`);
    expect(doc.groups.core).toEqual({parent: 'site', role: 'core'});
    expect(doc.links[0]?.from).toEqual({node: 'a', port: 'eth', ordinal: 2});
    expect(doc.primaryPath).toEqual(['ab', 'bc']);
  });
  it.each([
    ['version', minimal.replace('portograf: 1', 'portograf: 2'), '$.portograf'],
    ['unknown key', minimal + 'layout: {}', '$.layout'],
    ['geometry', minimal.replace('group: site}', 'group: site, side: left}'), '$.nodes.a.side'],
    ['missing group', minimal.replace('group: site', 'group: missing'), '$.nodes.a.group'],
    ['cycle', minimal.replace('site: {}', 'site: {parent: site}'), '$.groups.site.parent'],
    ['bad port', minimal + 'links: [[a.eth, b]]', '$.links[0].from'],
    ['wildcard', minimal + 'links: [[a.*, b]]', '$.links[0].from'],
    ['pair member', minimal + 'peers: [[a, missing]]', '$.peers[0][1]'],
    ['self pair', minimal + 'peers: [[a, a]]', '$.peers[0][1]'],
    ['pair size', minimal + 'peers: [[a]]', '$.peers[0]'],
    ['path reference', minimal + 'primaryPath: [missing]', '$.primaryPath[0]'],
    ['bad flow', minimal + 'sheet: {flow: sideways}', '$.sheet.flow'],
    ['bad aspect', minimal + 'sheet: {aspect: "0:1"}', '$.sheet.aspect'],
    ['duplicate YAML key', minimal + 'nodes: {}', '$'],
    ['duplicate link ID', minimal + 'links: [[a, b, {id: x}], [b, a, {id: x}]]', '$.links[1].id'],
  ])('rejects %s with a field path', (_name, source, path) => {
    expect(() => parseInput(source)).toThrow(path);
  });
  it('supports numeric and prototype-like IDs without inherited references', () => {
    expect(parseInput('portograf: 1\ngroups: {0: {}}\nnodes: {constructor: {group: "0"}}').nodes.constructor).toEqual({group: '0', ports: []});
    expect(() => parseInput(minimal + 'links: [[toString, b]]')).toThrow('Unknown node');
  });
  it('rejects a disconnected primary path', () => {
    expect(() => parseInput(minimal + 'links: [[a, a, {id: x}], [b, b, {id: y}]]\nprimaryPath: [x, y]')).toThrow('$.primaryPath[1]');
  });
});

describe('input boundaries', () => {
  it.each([
    ['port side', 'nodes: {a: {group: g, ports: [{name: eth, side: left}]}}', '$.nodes.a.ports[0].side'],
    ['port order', 'nodes: {a: {group: g, ports: [{name: eth, order: 2}]}}', '$.nodes.a.ports[0].order'],
    ['node size', 'nodes: {a: {group: g, size: {width: 50}}}', '$.nodes.a.size'],
    ['link route', 'nodes: {a: {group: g}}\nlinks: [[a, a, {route: straight}]]', '$.links[0][2].route'],
    ['endpoint geometry', 'nodes: {a: {group: g}}\nlinks: [[{node: a, side: left}, a]]', '$.links[0].from.side'],
    ['mixed endpoint', 'nodes: {a: {group: g}}\nlinks: [[{node: a, group: g}, a]]', '$.links[0].from'],
    ['zero ordinal', 'nodes: {a: {group: g, ports: [p]}}\nlinks: [[{node: a, port: p, ordinal: 0}, a]]', '$.links[0].from.ordinal'],
    ['ordinal without port', 'nodes: {a: {group: g}}\nlinks: [[{node: a, ordinal: 1}, a]]', '$.links[0].from.ordinal'],
    ['mixed relation', 'nodes: {a: {group: g}}\npeers: [[a, g]]', '$.peers[0][1]'],
    ['duplicate relation', 'nodes: {a: {group: g}, b: {group: g}}\npeers: [[a, b], [b, a]]', '$.peers[1]'],
    ['namespace collision', 'nodes: {g: {group: g}}', '$.nodes.g'],
    ['bad aspect type', 'nodes: {}\nsheet: {aspect: 16}', '$.sheet.aspect'],
    ['infinite aspect', 'nodes: {}\nsheet: {aspect: "1:0"}', '$.sheet.aspect'],
    ['empty primary path', 'nodes: {}\nprimaryPath: []', '$.primaryPath'],
    ['bad link arity', 'nodes: {a: {group: g}}\nlinks: [[a]]', '$.links[0]'],
  ])('rejects %s', (_name, fields, path) => {
    expect(() => parseInput(`portograf: 1\ngroups: {g: {}}\n${fields}`)).toThrow(path);
  });
  it('supports deep groups, group links, shared ports, and YAML merge keys', () => {
    const doc = parseInput(`portograf: 1
groups: {root: {}, g: {parent: root}, child: {parent: g}}
nodes:
  a: &node {group: child, ports: [p, p]}
  b: {<<: *node, label: B}
links: [[a.p, b.p], [a.p, b.p], [g, child]]
`);
    expect(doc.nodes.b?.label).toBe('B');
    expect(doc.links[0]?.from).toEqual(doc.links[1]?.from);
    expect(doc.links[2]?.to).toEqual({group: 'child'});
  });
});
