import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { layout, parse, parseWithDiagnostics, serializeLayoutModel } from '../../src/index.js';
import { comparable, firstDifference, reversed } from '../../scripts/r3-lib.mjs';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

const fixture = (name: string) => readFileSync(new URL(`../../goldens/synthetic/${name}`, import.meta.url), 'utf8');
const validFixture = 'a-row-without-the-key-keeps-its-bytes.yaml';
// These parser fixtures have no links to reverse.
const reverseDeclarations = (source: string) => reversed(reversed(source, 'groups'), 'nodes');
const run = (source: string) => layout(parse(source), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt });

it('stores the authored lines value on eligible tier groups in either declaration order', () => {
  const source = fixture(validFixture);
  const { groups, nodes } = parse(source);
  expect(groups.hub).not.toHaveProperty('lines');
  expect(groups.inferred).toMatchObject({ shape: 'ranked', lines: 'auto' });
  expect(groups.inferred).not.toHaveProperty('shapeAuthored');
  expect(groups.ranked).toMatchObject({ shape: 'ranked', shapeAuthored: true, lines: 1 });
  expect(groups.row).toMatchObject({ shape: 'row', shapeAuthored: true, lines: 3 });
  expect(groups.member).toMatchObject({ canton: 'canton', lines: 'auto' });
  expect(groups.parent).toMatchObject({ shape: 'ranked', lines: 2 });
  expect(groups.maximum?.lines).toBe(Number.MAX_SAFE_INTEGER);
  expect(groups.rounded?.lines).toBe(1);
  const twin = parse(reverseDeclarations(source));
  expect(twin.groups).toEqual(groups);
  expect(twin.nodes).toEqual(nodes);
});

it('allows lines on a ranked parent with a child in either declaration order', () => {
  const source = fixture('a-lines-key-on-a-canton-or-child-is-an-error.yml')
    .replace(', lines: auto', '')
    .replace('parent: member, lines: 2', 'parent: member')
    .replace('tier: 0, canton: canton', 'tier: 0, canton: canton, lines: 2');
  const { groups } = parse(source);
  expect(groups.member).toMatchObject({ shape: 'ranked', lines: 2 });
  expect(groups.child).toMatchObject({ parent: 'member' });
  expect(parse(reverseDeclarations(source)).groups).toEqual(groups);
});

it.each([
  ['a-lines-key-on-a-bar-is-an-error', 'lines', 'LINES_SHAPE', ['bar', 'grid']],
  ['a-lines-key-on-a-flank-is-an-error', 'lines', 'LINES_FLANK', ['flank']],
  ['a-lines-key-on-a-canton-or-child-is-an-error', 'lines', 'LINES_GROUP', ['canton', 'child']],
  ['a-lines-key-on-an-unsupported-shape-adds-no-error', 'shape', 'UNSUPPORTED_SHAPE', [
    'ring', 'free', 'ring-zero', 'free-list', 'ring-flank',
  ]],
  ['an-invalid-lines-value-is-an-error', 'lines', 'INVALID_TYPE', [
    'zero', 'negative', 'fraction', 'unsafe', 'infinite', 'nan', 'numeric-string', 'other-string',
    'empty-string', 'boolean', 'null', 'blank', 'map', 'list',
  ]],
] as const)('refuses %s in either declaration order', (name, key, code, groups) => {
  const source = fixture(`${name}.yml`);
  const expected = groups.map(group => ({ path: `$.groups.${group}.${key}`, code, stage: 'parse', severity: 'error' }));
  for (const text of [source, reverseDeclarations(source)]) {
    const result = parseWithDiagnostics(text);
    expect(result.ok).toBe(false);
    const errors = result.diagnostics.map(({ path, code, stage, severity }) => ({ path, code, stage, severity }));
    expect(errors).toHaveLength(expected.length);
    expect(errors).toEqual(expect.arrayContaining(expected));
    const lines = text.split('\n');
    for (const diagnostic of result.diagnostics) {
      const location = result.locate(diagnostic);
      expect(location).toBeDefined();
      expect(lines[location!.line - 1]?.slice(location!.column - 1).startsWith(`${key}:`)).toBe(true);
    }
  }
});

it('keeps the valid fixture layout when group and node declarations are reversed (R3)', async () => {
  const source = fixture(validFixture), api = { serializeLayoutModel };
  const written = comparable(api, await run(source));
  const twin = comparable(api, await run(reverseDeclarations(source)));
  expect(firstDifference(written, twin)).toBeUndefined();
});

it('keeps the stagger with no key and records a one-line request for each authored form', async () => {
  const source = fixture('a-wide-row-staggers-at-the-default-aim.yaml');
  const baseline = await run(source);
  expect(baseline.groupArrangements?.leaves?.chosen).toBe('stagger');
  expect(baseline.wrapRequests).toBeUndefined();
  for (const [lines, decision] of [
    ['auto', { state: 'one-line', why: 'no-budget' }],
    [1, { state: 'one-line', why: 'key' }],
    [3, { state: 'declined', reason: 'unbuilt-routed-end' }],
  ] as const) {
    const authored = source.replace('leaves: { tier: 1 }', 'leaves: { tier: 1, lines: ' + lines + ' }');
    const model = await run(authored);
    expect(model.document.groups.leaves?.lines).toBe(lines);
    expect(model.staggerRows).toBeUndefined();
    expect(model.wrapRequests).toEqual([expect.objectContaining({ source: 'leaves', requested: lines, cells: ['leaves'], ...decision })]);
  }
});
