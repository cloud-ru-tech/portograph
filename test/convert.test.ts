import { describe, expect, it } from 'vitest';
import { convertV2, parseInput, stringifyInput } from '../src/index.js';
import { stringify } from 'yaml';

describe('v2 conversion', () => {
  it('keeps numeric IDs in declaration order through conversion and YAML round trips', () => {
    const {document} = convertV2(`portograph: 2
groups: {g: {}, "7": {}}
nodes: {z: {group: g}, "42": {group: g}, "2": {group: "7"}}
`);
    const text = stringifyInput(document);
    expect(text).toContain('  g: {}\n  "7": {}');
    expect(text).toContain('  z: {group: g}\n  "42": {group: g}\n  "2": {group: "7"}');
    expect(stringifyInput(parseInput(text))).toBe(text);
    delete document.nodes['42'];
    document.nodes.extra = { group: 'g', ports: [] };
    expect(stringifyInput(document)).toContain('  z: {group: g}\n  "2": {group: "7"}\n  extra: {group: g}');
  });
  it('preserves content, maps semantic tier roles, and reports every dropped field', () => {
    const result = convertV2(`portograph: 2
profile: network
title: Example
layout: {aspect: "4:3", maxWidth: 900, feedOrder: false}
css: '.router {fill: red}'
groups:
  core: {tier: 2, shape: row}
  other: {tier: 0, align: left, of: core, collapsed: false, layout: {x: 1}}
nodes:
  a: {group: core, class: router, label: A, description: Text, size: {width: 100, height: 20}, ports: {side: left, list: [{name: eth, side: top, order: 4, class: up, meta: {vlan: 4}}]}}
  b: {group: other}
links: [[a.eth, b, {id: wire, class: physical, label: WAN, route: straight, weight: 2}]]
`);
    const doc = parseInput(stringifyInput(result.document));
    expect(doc.groups.core?.role).toBe('core');
    expect(doc.groups.other?.role).toBeUndefined();
    expect(doc.css).toBe('.router {fill: red}');
    expect(doc.nodes.a?.description).toBe('Text');
    expect(doc.nodes.a?.ports[0]?.meta).toEqual({ vlan: 4 });
    expect(doc.sheet?.aspect).toBe('4:3');
    expect(result.dropped.map(x => x.path)).toEqual(expect.arrayContaining([
      '$.profile', '$.layout.maxWidth', '$.layout.feedOrder', '$.groups.core.tier', '$.groups.core.shape',
      '$.groups.other.align', '$.groups.other.of', '$.groups.other.tier', '$.groups.other.collapsed', '$.groups.other.layout.x',
      '$.nodes.a.size.width', '$.nodes.a.size.height', '$.nodes.a.ports.side', '$.nodes.a.ports.list[0].side',
      '$.nodes.a.ports.list[0].order', '$.links[0][2].route', '$.links[0][2].weight',
    ]));
    expect(result.dropped.map(x => x.path)).not.toContain('$.css');
    expect(result.dropped.map(x => x.path)).not.toContain('$.nodes.a.ports.list[0].meta.vlan');
  });
  it('reserves numbered and named ports before wildcards', () => {
    const {document} = convertV2(`portograph: 2
groups: {g: {}}
nodes: {a: {group: g, ports: [p, p, q]}, b: {group: g}, c: {group: g}}
links: [[a.*, b], [a.p#1, c], [a.p, b], [a.*, c]]
`);
    expect(document.links).toEqual([
      {from: {node: 'a', port: 'q', ordinal: 1}, to: {node: 'b'}},
      {from: {node: 'a', port: 'p', ordinal: 1}, to: {node: 'c'}},
      {from: {node: 'a', port: 'p', ordinal: 2}, to: {node: 'b'}},
      {from: {node: 'a'}, to: {node: 'c'}},
    ]);
  });
  it('keeps wildcard wiring when source links are permuted', () => {
    const base = {portograph: 2, groups: {g: {}}, nodes: {a: {group: 'g', ports: ['p', 'p']}, b: {group: 'g'}}};
    const links = [['a.*', 'b', {route: 'straight', id: 's'}], ['a.*', 'b', {route: 'orthogonal', id: 'o'}]];
    expect(convertV2(stringify({...base, links})).document.links).toEqual(convertV2(stringify({...base, links: [...links].reverse()})).document.links.reverse());
  });
  it('keeps parent nesting and converts canton membership', () => {
    const {document, dropped} = convertV2('portograph: 2\ngroups: {c: {}, g: {canton: c}, child: {parent: g}}\nnodes: {}');
    expect(document.groups.child?.parent).toBe('g');
    expect(document.groups.g).toEqual({parent: 'c'});
    expect(dropped.map(x => x.path)).toContain('$.groups.g.canton');
  });
  it('rejects other source versions and bad references', () => {
    expect(() => convertV2('diagram: {}')).toThrow('$.portograph');
    expect(() => convertV2('portograph: 2\ngroups: {}\nnodes: {a: {group: missing}}')).toThrow('$.nodes.a.group');
  });
});

describe('conversion boundaries', () => {
  it.each([
    ['g', 'provider', 'external'],
    ['g', 'backbone', 'core'],
    ['dist', 'distribution', 'aggregation'],
    ['access-east', 'switch', 'access'],
    ['g', 'router', undefined],
    ['core', 'provider', undefined],
  ])('maps only clear roles for %s with class %s', (group, cls, expected) => {
    const result = convertV2(stringify({portograph: 2, groups: {[group]: {tier: 7, class: cls}}, nodes: {a: {group}}}));
    expect(result.document.groups[group]?.role).toBe(expected);
    expect(result.dropped.find(f => f.path.endsWith('.tier'))?.reason).toContain(expected ? `role ${expected}` : 'no unambiguous');
  });
  it('uses declaration order for numeric IDs when it resolves v2 wildcards', () => {
    const result = convertV2(`portograph: 2
groups: {g: {}}
nodes:
  hub: {group: g, ports: [p, q]}
  10: {group: g}
  2: {group: g}
links: [[hub.*, "2"], [hub.*, "10"]]
`);
    expect(result.document.links[1]).toEqual({from: {node: 'hub', port: 'p', ordinal: 1}, to: {node: '10'}});
    expect(result.document.links[0]).toEqual({from: {node: 'hub', port: 'q', ordinal: 1}, to: {node: '2'}});
  });
  it('reports unknown source fields without their values', () => {
    const result = convertV2('portograph: 2\ngroups: {}\nnodes: {}\ncustom: {nested: PRIVATE_VALUE}');
    expect(result.dropped.map(f => f.path)).toEqual(['$.custom', '$.custom.nested']);
    expect(JSON.stringify(result.dropped)).not.toContain('PRIVATE_VALUE');
  });
  it('rejects a cyclic YAML alias with a field path', () => {
    expect(() => convertV2('portograph: 2\ngroups: {}\nnodes: {}\ncustom: &loop {next: *loop}')).toThrow('$.custom.next');
  });
});
