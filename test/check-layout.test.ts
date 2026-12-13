import { expect, it } from 'vitest';
import { checkSheet, parseInput } from '../src/index.js';
import type { IssueCode } from '../src/index.js';

const input = parseInput(`portograf: 1
groups: {g: {}, h: {}, empty: {}}
nodes: {a: {group: g, ports: [p]}, b: {group: g}, c: {group: h}}
links: [[a.p, b, {id: first}], [a.p, c, {id: second}]]
`);
const base = `layout: 1
nodes:
  a: 1 1
  b: 1 2
  c: 1 4
links:
  first: E W
  second: E N h0
`;
const edit = (before: string, after: string) => base.replace(before, after);
const cases: [IssueCode, string][] = [
  ['yaml', '['],
  ['root-field', base + 'other: 1'],
  ['version', edit('layout: 1', 'layout: 2')],
  ['section', edit('nodes:', 'unknown:')],
  ['node-unknown', edit('  a: 1 1', '  a: 1 1\n  zz: 2 2')],
  ['node-missing', edit('  a: 1 1\n', '')],
  ['node-duplicate', edit('  a: 1 1', '  a: 1 1\n  a: 2 2')],
  ['cell-syntax', edit('b: 1 2', 'b: 1')],
  ['cell-overlap', edit('b: 1 2', 'b: 1 1')],
  ['group-title', base + 'groups: {g: top north}'],
  ['group-unknown', base + 'groups: {zz: 2 2}'],
  ['group-duplicate', base + 'groups:\n  g: 1 1-2\n  g: 1 1-3'],
  ['group-members', base + 'groups: {g: 1 1}'],
  ['group-foreign-node', base + 'groups: {g: 1 1-4}'],
  ['group-overlap', base + 'groups: {g: 1 1-3, h: 1 3-4}'],
  ['link-missing', edit('  first: E W\n', '')],
  ['link-unknown', edit('  first: E W', '  nope: E W')],
  ['link-duplicate', edit('  first: E W', '  first: E W\n  first: S N')],
  ['link-syntax', edit('first: E W', 'first: E Q')],
  ['channel-range', edit('first: E W', 'first: E W v9')],
  ['channel-repeat', edit('first: E W', 'first: E W h0 v1')],
  ['route-turn', edit('first: E W', 'first: E W h0 h1 v3')],
  ['jump-blocked', edit('second: E N h0', 'second: E W')],
  ['channel-blocked', edit('c: 1 4', 'c: 3 1-2').replace('second: E N h0', 'second: E S')],
  ['port-side', edit('first: E W', 'first: S N')],
  ['port-position', edit('first: E W', 'first: E9 W')],
];
const affected: Partial<Record<IssueCode, string[]>> = {
  yaml: [], 'root-field': [], version: [], section: [],
  'node-unknown': ['zz'], 'node-missing': ['a'], 'node-duplicate': ['a'], 'cell-syntax': ['b'], 'cell-overlap': ['b', 'a'],
  'group-title': ['g'], 'group-unknown': ['zz'], 'group-duplicate': ['g'], 'group-members': ['g', 'b'],
  'group-foreign-node': ['g', 'c'], 'group-overlap': ['h', 'g'], 'link-missing': ['first', 'a', 'b'],
  'link-unknown': ['nope'], 'link-duplicate': ['first'], 'link-syntax': ['first'], 'channel-range': ['first'],
  'channel-repeat': ['first'], 'route-turn': ['first'], 'jump-blocked': ['second', 'b'], 'channel-blocked': ['second', 'c'],
  'port-side': ['second', 'a.p', 'first'], 'port-position': ['first', 'a'],
};
it.each(cases)('forwards layout-file %s with a location and repair field', async (code, text) => {
  expect((await checkSheet(input, base)).defects.filter(d => d.code === code)).toEqual([]);
  const r = await checkSheet(input, text);
  expect(r.defects.find(d => d.code === code)).toMatchObject({
    location: expect.any(String), ids: affected[code], message: expect.any(String), hint: expect.any(String),
  });
  expect(r.info).toBeUndefined();
});
it('reports group-empty only for a link to an undrawn group', async () => {
  const input = parseInput('portograf: 1\ngroups: {g: {}, empty: {}}\nnodes: {a: {group: g}}\nlinks: [[a, empty]]');
  const yaml = 'layout: 1\nnodes: {a: 1 1}\nlinks: {a~empty: E W}\n';
  expect((await checkSheet(input, yaml)).defects).toContainEqual(expect.objectContaining({ code: 'group-empty', ids: ['a~empty', 'empty'] }));
  expect((await checkSheet(input, yaml + 'groups: {empty: 1 3}')).defects).toEqual([]);
});

it('keeps related IDs and the channel when the diagnostic wording changes', async () => {
  const { parseLayout, checkLayout } = await import('../src/index.js');
  const { layoutDefect } = await import('../src/check/diagnostics.js');
  const parsed = parseLayout(edit('c: 1 4', 'c: 3 1-2').replace('second: E N h0', 'second: E S'));
  const source = checkLayout(input, parsed).errors.find(e => e.code === 'channel-blocked')!;
  expect(layoutDefect({ ...source, message: 'Different wording.' }, parsed.file, new Map())).toMatchObject({
    ids: ['second', 'c'], location: 'v1', message: 'Different wording.',
  });
});
