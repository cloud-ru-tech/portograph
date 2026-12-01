import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { layout, parse, parseWithDiagnostics, serializeLayoutModel } from '../../src/index.js';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

const fixture = (name: string) => readFileSync(new URL(`../../goldens/synthetic/${name}`, import.meta.url), 'utf8');

it('stores the authored lines request on eligible tier groups', () => {
  const { groups } = parse(fixture('a-row-without-the-key-keeps-its-bytes.yml'));
  expect(groups.hub).not.toHaveProperty('lines');
  expect(groups.inferred).toMatchObject({ shape: 'ranked', lines: 'auto' });
  expect(groups.inferred).not.toHaveProperty('shapeAuthored');
  expect(groups.ranked).toMatchObject({ shape: 'ranked', shapeAuthored: true, lines: 1 });
  expect(groups.row).toMatchObject({ shape: 'row', shapeAuthored: true, lines: 3 });
  expect(groups.member).toMatchObject({ canton: 'canton', lines: 'auto' });
  expect(groups.parent).toMatchObject({ shape: 'ranked', lines: 2 });
  expect(groups.maximum?.lines).toBe(Number.MAX_SAFE_INTEGER);
});

it.each([
  ['a-lines-key-on-a-bar-is-an-error', 'LINES_SHAPE', ['bar', 'grid']],
  ['a-lines-key-on-a-flank-is-an-error', 'LINES_FLANK', ['flank']],
  ['a-lines-key-on-a-canton-or-child-is-an-error', 'LINES_GROUP', ['canton', 'child']],
  ['an-invalid-lines-value-is-an-error', 'INVALID_TYPE', [
    'zero', 'negative', 'fraction', 'unsafe', 'infinite', 'nan', 'numeric-string', 'other-string',
    'empty-string', 'boolean', 'null', 'blank', 'map', 'list',
  ]],
] as const)('refuses %s at the authored key', (name, code, groups) => {
  const source = fixture(`${name}.yml`);
  const result = parseWithDiagnostics(source);
  expect(result.ok).toBe(false);
  const errors = result.diagnostics.filter(diagnostic => diagnostic.severity === 'error');
  expect(errors.map(({ path, code, stage }) => ({ path, code, stage }))).toEqual(groups.map(group => ({
    path: `$.groups.${group}.lines`, code, stage: 'parse',
  })));
  for (const diagnostic of errors) {
    const location = result.locate(diagnostic);
    expect(location).toBeDefined();
    expect(source.split('\n')[location!.line - 1]?.slice(location!.column - 1)).toMatch(/^lines:/);
  }
});

it('preserves the original error for ring and free', () => {
  const result = parseWithDiagnostics(fixture('a-lines-key-on-an-unsupported-shape-adds-no-error.yml'));
  expect(result.ok).toBe(false);
  expect(result.diagnostics.map(({ path, code, stage, severity }) => ({ path, code, stage, severity }))).toEqual([
    { path: '$.groups.ring.shape', code: 'UNSUPPORTED_SHAPE', stage: 'parse', severity: 'error' },
    { path: '$.groups.free.shape', code: 'UNSUPPORTED_SHAPE', stage: 'parse', severity: 'error' },
  ]);
});

it('publishes the same layout for an absent key and each authored lines form', async () => {
  const source = fixture('a-wide-row-staggers-at-the-default-aim.yaml');
  const options = { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt };
  const baseline = await layout(parse(source), options);
  expect(baseline.groupArrangements?.leaves?.chosen).toBe('stagger');
  const expected = serializeLayoutModel({ ...baseline, runtime: { stages: [] } });
  for (const lines of ['auto', 1, 3] as const) {
    const authored = source.replace('leaves: { tier: 1 }', `leaves: { tier: 1, lines: ${lines} }`);
    const model = await layout(parse(authored), options);
    const leaves = { ...model.document.groups.leaves! };
    expect(leaves.lines).toBe(lines);
    delete leaves.lines;
    const document = { ...model.document, groups: { ...model.document.groups, leaves } };
    expect(serializeLayoutModel({ ...model, document, runtime: { stages: [] } })).toBe(expected);
  }
});
