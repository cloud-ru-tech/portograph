import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkLayoutText, linkIds, parseInput, stringifyLayout } from '../src/index.js';
import type { IssueCode, LayoutCheck } from '../src/index.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/layout/${name}`, import.meta.url), 'utf8');
const example = (name: string) => readFileSync(new URL(`../docs/examples/layout/${name}`, import.meta.url), 'utf8');

describe('example layout files', () => {
  it('policy-f-orf and hybrid-platform have no errors and no warnings', () => {
    for (const name of ['policy-f-orf', 'hybrid-platform']) {
      const r = checkLayoutText(parseInput(fixture(`${name}.yaml`)), example(`${name}.layout.yaml`));
      expect(r.errors, name).toEqual([]);
      expect(r.warnings, name).toEqual([]);
      expect(r.resolved).toBeDefined();
    }
  });
  it('the partial ntp file has only the 280 missing links', () => {
    const input = parseInput(fixture('ntp.yaml'));
    const r = checkLayoutText(input, example('ntp.partial.layout.yaml'));
    expect(input.links).toHaveLength(312);
    expect(r.errors).toHaveLength(280);
    expect(new Set(r.errors.map(e => e.code))).toEqual(new Set(['link-missing']));
    expect(r.warnings).toEqual([]);
  });
  it('the canonical writer gives a file with the same meaning', () => {
    const input = parseInput(fixture('hybrid-platform.yaml'));
    const first = checkLayoutText(input, example('hybrid-platform.layout.yaml')).resolved!;
    const text = stringifyLayout(first);
    expect(text.startsWith('layout: 1\nnodes:\n  users: 1 1\n')).toBe(true);
    expect(checkLayoutText(input, text).resolved).toEqual(first);
    expect(stringifyLayout(checkLayoutText(input, text).resolved!)).toBe(text);
  });
});

describe('derived link id', () => {
  it('uses the id, the short ends, and @n for repeats', () => {
    const input = parseInput(`portograf: 1
groups: {g: {}}
nodes:
  a: {group: g, ports: [eth, eth]}
  b: {group: g}
links:
  - [a, b]
  - [a, b]
  - [a.eth, b]
  - [a.eth#2, g]
  - [a, b, {id: named}]
  - [b, a]
  - [a, b]
`);
    expect(linkIds(input)).toEqual(['a~b', 'a~b@2', 'a.eth~b', 'a.eth#2~g', 'named', 'b~a', 'a~b@3']);
  });
});

const INPUT = parseInput(`portograf: 1
groups:
  site: {}
  core: {parent: site}
  acc: {parent: site}
  other: {}
  empty: {}
nodes:
  r1: {group: core, ports: [eth, eth]}
  r2: {group: core}
  sw1: {group: acc, ports: [up]}
  sw2: {group: acc}
  x: {group: other}
links:
  - [r1.eth, sw1.up]
  - [r1.eth, sw2]
  - [r2, sw2]
  - [r1, r2]
  - [r1, r2]
  - [r1.eth#2, x, {id: wan}]
`);
const BASE = `layout: 1
nodes:
  r1: 1 1
  r2: 1 2
  sw1: 2 1
  sw2: 2 2
  x: 1 5
ports:
  r1: S eth N eth#2
  sw1: N up
links:
  r1.eth~sw1.up: P P
  r1.eth~sw2: P N
  r2~sw2: S N
  r1~r2: E W
  r1~r2@2: E W
  wan: P N
`;
const check = (text: string): LayoutCheck => checkLayoutText(INPUT, text);
const edit = (pairs: [string, string][]) => pairs.reduce((t, [a, b]) => {
  expect(t).toContain(a);
  return t.replace(a, b);
}, BASE);
const codes = (r: LayoutCheck) => r.errors.map(e => e.code);
const expectError = (r: LayoutCheck, code: IssueCode, path?: string, text?: string) => {
  const hit = r.errors.find(e => e.code === code && (path === undefined || e.path === path));
  expect(hit, `${code} in ${JSON.stringify(r.errors)}`).toBeDefined();
  if (text) expect(hit!.message).toContain(text);
};

describe('layout file checks', () => {
  it('the base file is valid; an empty group gives a warning', () => {
    const r = check(BASE);
    expect(r.errors).toEqual([]);
    expect(r.warnings.map(w => [w.code, w.path])).toEqual([['group-empty', '$.groups.empty']]);
    expect(r.resolved!.groups.map(g => g.id)).toEqual(['site', 'core', 'acc', 'other']);
    expect(r.resolved!.rows).toBe(2);
    expect(r.resolved!.cols).toBe(5);
  });
  it('YAML and root errors', () => {
    expectError(check('layout: 1\nnodes: [\n'), 'yaml', '$');
    expectError(check(`${BASE}extra: 1\n`), 'root-field', '$.extra');
    expectError(check(BASE.replace('layout: 1', 'layout: 2')), 'version', '$.layout');
    expectError(check(BASE.replace(/nodes:[\s\S]*?links:/, 'links:')), 'section', '$.nodes');
    expectError(check(BASE.replace(/links:[\s\S]*$/, 'links: 5\n')), 'section', '$.links');
  });
  it('node errors', () => {
    expectError(check(edit([['  x: 1 5\n', '']])), 'node-missing', '$.nodes.x', 'x: <rows> <cols>');
    expectError(check(edit([['  x: 1 5\n', '  x: 1 5\n  zz: 3 3\n']])), 'node-unknown', '$.nodes.zz');
    expectError(check(edit([['  x: 1 5\n', '  x: 1 5\n  site: 3 3\n']])), 'node-unknown', '$.nodes.site', 'put it under groups');
    expectError(check(edit([['  x: 1 5\n', '  x: 1 5\n  x: 1 4\n']])), 'node-duplicate', '$.nodes.x');
    expectError(check(edit([['  r2: 1 2', '  r2: 1 1']])), 'cell-overlap', '$.nodes.r2', 'cell 1 1');
    expectError(check(edit([['  x: 1 5', '  x: 1 1-5']])), 'cell-overlap', '$.nodes.x');
  });
  it('cell syntax errors', () => {
    for (const bad of ['0 5', '1 2-2', '1 5-3', '1', '1 5 1', 'a b', '1 -5']) {
      const r = check(edit([['  x: 1 5', `  x: ${bad}`]]));
      expectError(r, 'cell-syntax', '$.nodes.x');
      expect(codes(r), bad).not.toContain('node-missing');
    }
  });
  it('group errors', () => {
    expectError(check(`${BASE}groups:\n  core: 1 1\n`), 'group-members', '$.groups.core', 'r2');
    expectError(check(`${BASE}groups:\n  site: 1 1-2\n`), 'group-members', '$.groups.site', 'child group acc');
    expectError(check(`${BASE}groups:\n  core: 1 1-5\n`), 'group-foreign-node', '$.groups.core', 'node x');
    const overlap = check(`${BASE}groups:\n  site: 1-2 1-4\n  other: 1 4-5\n`);
    expect(codes(overlap)).toEqual(['group-overlap']);
    expectError(overlap, 'group-overlap', '$.groups.other');
    expectError(check(`${BASE}groups:\n  nope: 1 1\n`), 'group-unknown', '$.groups.nope');
    expectError(check(`${BASE}groups:\n  core: 1 1-2\n  core: 1 1-3\n`), 'group-duplicate', '$.groups.core');
    const ok = check(`${BASE}groups:\n  other: 1-2 3-5\n  empty: 4 4\n`);
    expect(ok.errors).toEqual([]);
    expect(ok.warnings).toEqual([]);
    expect(ok.resolved!.rows).toBe(4);
  });
  it('a default frame with a foreign node is an error', () => {
    const r = check(edit([['  x: 1 5', '  x: 3 3'], ['  sw2: 2 2', '  sw2: 4 4'], ['wan: P N', 'wan: P N'], ['N eth#2', 'S eth#2']]));
    expectError(r, 'group-foreign-node', '$.groups.site', 'default rectangle');
  });
  it('link key errors', () => {
    expectError(check(edit([['  wan: P N\n', '']])), 'link-missing', '$.links.wan', 'wan: auto');
    const reversed = check(edit([['  r2~sw2: S N', '  sw2~r2: N S']]));
    expectError(reversed, 'link-unknown', '$.links.sw2~r2', 'use the key r2~sw2');
    expectError(reversed, 'link-missing', '$.links.r2~sw2');
    expectError(check(edit([['  wan: P N', '  r1.eth#2~x: P N']])), 'link-unknown', '$.links.r1.eth#2~x', 'id wan');
    expectError(check(edit([['  wan: P N\n', '  wan: P N\n  wan: P N\n']])), 'link-duplicate', '$.links.wan');
  });
  it('link value syntax errors', () => {
    for (const bad of ['E', 'E X', 'E W q4', 'E0 W', 'E W h-1', 'auto S', '"5"']) {
      const r = check(edit([['  r1~r2: E W', `  r1~r2: ${bad}`]]));
      expectError(r, 'link-syntax', '$.links.r1~r2');
      expect(codes(r), bad).not.toContain('link-missing');
    }
  });
  it('route grammar errors', () => {
    expectError(check(edit([['  r2~sw2: S N', '  r2~sw2: S N v9']])), 'channel-range', '$.links.r2~sw2', 'v0 to v5');
    expectError(check(edit([['  r2~sw2: S N', '  r2~sw2: S N h3']])), 'channel-range', '$.links.r2~sw2', 'h0 to h2');
    expectError(check(edit([['  r1~r2: E W', '  r1~r2: E W h0 v1']])), 'channel-repeat', '$.links.r1~r2', 'v1 h0 v1');
    const turn = check(edit([['  r1~r2: E W', '  r1~r2: E W h0 h2 v3']]));
    expectError(turn, 'route-turn', '$.links.r1~r2', 'h0 and h2');
    expect(codes(turn)).not.toContain('jump-blocked');
  });
  it('adjacent channels in via are removed', () => {
    const r = check(edit([['  wan: P N', '  wan: P W v1 h0 v4'], ['N eth#2', 'E eth#2']]));
    expect(r.errors).toEqual([]);
    const route = r.resolved!.links.find(l => l.id === 'wan')!.route!;
    expect(route.via).toEqual([{ axis: 'h', index: 0 }]);
    expect(route.channels.map(c => c.axis + c.index)).toEqual(['v1', 'h0', 'v4']);
  });
  it('a jump across a node is an error; across empty cells it is valid', () => {
    expectError(check(edit([['  wan: P N', '  wan: P W'], ['N eth#2', 'E eth#2']])), 'jump-blocked', '$.links.wan', 'node r2');
    const r = check(edit([['  wan: P N', '  wan: P W h0 v2'], ['N eth#2', 'E eth#2']]));
    expect(r.errors).toEqual([]);
    expect(r.resolved!.links.find(l => l.id === 'wan')!.route!.jumps).toEqual([{ at: 'end', from: { axis: 'v', index: 2 }, to: { axis: 'v', index: 4 } }]);
  });
  it('a segment through a span is an error', () => {
    const r = check(edit([['  x: 1 5', '  x: 3 1-2'], ['  wan: P N', '  wan: P S'], ['N eth#2', 'E eth#2']]));
    expectError(r, 'channel-blocked', '$.links.wan', 'node x');
    expect(check(edit([['  x: 1 5', '  x: 3 1-2'], ['  wan: P N', '  wan: P N'], ['N eth#2', 'E eth#2']])).errors).toEqual([]);
  });
  it('port side and port position errors', () => {
    expectError(check(edit([['  r1.eth~sw2: P N', '  r1.eth~sw2: E N']])), 'port-side', '$.links.r1.eth~sw2', 'write P');
    expectError(check(edit([['  r1~r2: E W', '  r1~r2: P W']])), 'port-side', '$.links.r1~r2', 'in place of P');
    expectError(check(edit([['  r1~r2: E W', '  r1~r2: E3 W']])), 'port-position', '$.links.r1~r2', 'use 1 to 2');
    expectError(check(edit([['  r1~r2: E W', '  r1~r2: E1 W'], ['  r1~r2@2: E W', '  r1~r2@2: E1 W']])), 'port-position', '$.links.r1~r2@2', 'also used');
    // A bare end with a position on a side with slots: the slots come first and keep their numbers.
    expectError(check(edit([['  r2~sw2: S N', '  r2~sw2: S N'], ['  r1~r2: E W', '  r1~r2: S1 W']])), 'port-position', '$.links.r1~r2', 'port r1.eth#1');
    expect(check(edit([['  r1~r2: E W', '  r1~r2: S2 W']])).errors).toEqual([]);
  });
  it('auto gives a warning and no route', () => {
    const r = check(edit([['  wan: P N', '  wan: auto']]));
    expect(r.errors).toEqual([]);
    expect(r.warnings.map(w => w.code)).toContain('link-auto');
    expect(r.resolved!.links.find(l => l.id === 'wan')!.route).toBeUndefined();
  });
  it('a link to a group without a frame is an error', () => {
    const input = parseInput('portograf: 1\ngroups: {g: {}, e: {}}\nnodes: {a: {group: g}}\nlinks: [[a, e]]\n');
    const r = checkLayoutText(input, 'layout: 1\nnodes: {a: 1 1}\nlinks: {a~e: E W}\n');
    expectError(r, 'group-empty', '$.links.a~e');
    expect(checkLayoutText(input, 'layout: 1\nnodes: {a: 1 1}\ngroups: {e: 1 3}\nlinks: {a~e: E W}\n').errors).toEqual([]);
  });
  it('collects all errors in one pass', () => {
    const r = check(edit([['  x: 1 5\n', ''], ['  r2: 1 2', '  r2: 1 1'], ['  r1~r2: E W', '  r1~r2: E Q']]));
    for (const code of ['node-missing', 'cell-overlap', 'link-syntax'] as const) expect(codes(r)).toContain(code);
  });
});
