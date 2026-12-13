import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { convertV2, parseInput, stringifyInput } from '../src/index.js';

const regional = `portograph: 2
groups:
  na: {label: North America}
  emea: {label: Europe}
  apac: {label: Asia}
  loc4: {tier: 0, canton: na}
  loc5: {tier: 1, canton: na}
  loc6: {tier: 2, canton: emea}
  loc7: {tier: 3, canton: apac}
  rack: {parent: loc4}
nodes:
  a: {group: rack, ports: [p, p]}
  b: {group: loc5}
  c: {group: loc6}
  d: {group: loc7}
links: [[a.p#2, b], [a.p#1, c], [c, d]]
`;

describe('issue 01 review regressions', () => {
  it('B1 keeps regional membership and existing child groups', () => {
    const {document, dropped} = convertV2(regional);
    expect(Object.fromEntries(Object.entries(document.groups).map(([id,g])=>[id,g.parent]))).toEqual({na: undefined, emea: undefined, apac: undefined, loc4: 'na', loc5: 'na', loc6: 'emea', loc7: 'apac', rack: 'loc4'});
    expect(dropped.find(d => d.path === '$.groups.loc4.canton')?.reason).toBe('Moved to parent');
    expect(parseInput(stringifyInput(document))).toEqual(document);
  });
  it('B1 rejects conflicting parent and canton references at the source field', () => {
    expect(() => convertV2('portograph: 2\ngroups: {a: {}, b: {}, c: {parent: a, canton: b}}\nnodes: {}')).toThrow('$.groups.c.canton');
    expect(() => convertV2('portograph: 2\ngroups: {c: {canton: missing}}\nnodes: {}')).toThrow('$.groups.c.canton');
  });
  it('S1 leaves mixed member classes out of group roles', () => {
    const {document} = convertV2('portograph: 2\ngroups: {mid: {tier: 1, label: Middle}}\nnodes: {a: {group: mid, class: rr}, b: {group: mid, class: provider}, c: {group: mid, class: router}}');
    expect(document.groups.mid?.role).toBeUndefined();
  });
  it.each(['left-column','row-2','top','custom-role'])('S2 rejects the unsupported role %s on nodes and groups', role => {
    expect(() => parseInput(`portograf: 1\ngroups: {g: {role: ${role}}}\nnodes: {}`)).toThrow('$.groups.g.role');
    expect(() => parseInput(`portograf: 1\ngroups: {g: {}}\nnodes: {a: {group: g, role: ${role}}}`)).toThrow('$.nodes.a.role');
  });
  it.each(['core','aggregation','access','external'])('S2 accepts semantic role %s', role => {
    const doc = parseInput(`portograf: 1\ngroups: {g: {role: ${role}}}\nnodes: {a: {group: g, role: ${role}}}`);
    expect(doc.groups.g?.role).toBe(role);
    expect(doc.nodes.a?.role).toBe(role);
  });
  it('S3 emits short links and group and node maps', () => {
    const text = stringifyInput(convertV2(regional).document);
    expect(text).toMatch(/^ {2}loc4: \{parent: na\}$/m);
    expect(text).toMatch(/^ {2}b: \{group: loc5\}$/m);
    expect(text.match(/^ {2}- \[.*\]$/gm)).toHaveLength(3);
  });
  it('S4 preserves authored link order while allocating in v2 order', () => {
    const {document} = convertV2('portograph: 2\ngroups: {g: {}}\nnodes: {a: {group: g}, b: {group: g}}\nlinks: [[b, b, {id: second}], [a, a, {id: first}]]');
    expect(document.links.map(l=>l.id)).toEqual(['second','first']);
  });
  it('S4 reports duplicate IDs at the actual source options field', () => {
    expect(() => convertV2('portograph: 2\ngroups: {g: {}}\nnodes: {a: {group: g}, z: {group: g}}\nlinks: [[z, z, {id: x}], [a, a, {id: x}], [a, a], [a, a]]')).toThrow('$.links[1][2].id');
  });
  it('S5 accepts node peers and rejects group peers and redundant', () => {
    const base = 'portograf: 1\ngroups: {g: {}, h: {}}\nnodes: {a: {group: g}, b: {group: h}}\n';
    expect(parseInput(base + 'peers: [[a, b]]').peers).toEqual([['a','b']]);
    expect(() => parseInput(base + 'peers: [[g, h]]')).toThrow('$.peers[0][0]');
    expect(() => parseInput(base + 'redundant: [[a, b]]')).toThrow('$.redundant');
  });
  it('S6 validates a primary path traversed in reverse link direction', () => {
    const doc = parseInput('portograf: 1\ngroups: {g: {}}\nnodes: {a: {group: g}, b: {group: g}, c: {group: g}}\nlinks: [[b, a, {id: ab}], [c, b, {id: bc}]]\nprimaryPath: [ab, bc]');
    expect(doc.primaryPath).toEqual(['ab','bc']);
  });
  it.each(['a.p#2','g.p'])('S6 rejects invalid named endpoint %s', end => {
    expect(() => parseInput(`portograf: 1\ngroups: {g: {}}\nnodes: {a: {group: g, ports: [p]}}\nlinks: [[${end}, a]]`)).toThrow('$.links[0].from');
  });
  it('N6 normalizes aspect and reports invalid source aspect at layout.aspect', () => {
    expect(parseInput('portograf: 1\ngroups: {}\nnodes: {}\nsheet: {aspect: " 16 : 9 "}').sheet?.aspect).toBe('16:9');
    expect(() => convertV2('portograph: 2\ngroups: {}\nnodes: {}\nlayout: {aspect: 16}')).toThrow('$.layout.aspect');
  });
});

const ntp = new URL('../goldens/real/ntp.yaml', import.meta.url);
it.skipIf(!existsSync(ntp))('S3 makes the reference NTP input shorter without losing content', () => {
  const source = readFileSync(ntp, 'utf8');
  const converted = convertV2(source).document;
  const output = stringifyInput(converted);
  expect(output.split('\n').length).toBeLessThan(source.split('\n').length);
  expect(Buffer.byteLength(output)).toBeLessThan(Buffer.byteLength(source));
  expect(parseInput(output)).toEqual(converted);
  expect(output.match(/^ {2}- \[.*\]$/gm)).toHaveLength(converted.links.length);
});
