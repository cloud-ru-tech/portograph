import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { compare, format } from '../../scripts/gate-compare.mjs';
import { COLUMNS, INCOMPARABLE, readCorpusTsv, worseFlags } from '../../scripts/gate-lib.mjs';
import { rankPairs, caption } from '../../scripts/gate-pairs-lib.mjs';
import { changedSheets, sweepFailures, worseRows } from '../../scripts/gate-rows.mjs';

const script = resolve(__dirname, '../../scripts/gate-compare.mjs');
const header = COLUMNS.join('\t');
const cells = { nodes: '2', links: '1', crossings: '1', maxPerLink: '1', shallow: '0', crowded: '0', bends: '2', length: '100.0', canvas: '200x100', checks: '-', hash: 'aaaaaaaaaaaa' };
const line = (file: string, change: Partial<typeof cells> = {}) => [file, ...COLUMNS.slice(1).map((column) => ({ ...cells, ...change })[column as keyof typeof cells])].join('\t');
let dir: string | undefined;
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined; });

function tsv(name: string, ...lines: string[]) {
  dir ??= mkdtempSync(join(tmpdir(), 'pg-gate-compare-'));
  const path = join(dir, name);
  writeFileSync(path, [header, ...lines, ''].join('\n'));
  return path;
}
const run = (base: string[], head: string[]) => format(compare(readCorpusTsv(tsv('base.tsv', ...base)), readCorpusTsv(tsv('head.tsv', ...head))));

describe('gate:compare', () => {
  it('prints no row for an unchanged passing sheet', () => {
    expect(run([line('goldens/a.yaml')], [line('goldens/a.yaml')])).toBe('0 of 1 sheets changed or failing; worse: none; failing on their own: 0\n0 sheets with a geometry change (hash)\n');
  });

  it('flags every rise of a count WORSE, and prints a fall and a hash change without a flag', () => {
    const out = run([line('goldens/a.yaml')], [line('goldens/a.yaml', { crossings: '2', bends: '1', crowded: '1', hash: 'bbbbbbbbbbbb' })]);
    const rows = worseRows(out);
    expect(rows.map((row) => [row.column, row.base, row.head, row.flag])).toEqual([['crossings', '1', '2', 'WORSE'], ['crowded', '0', '1', 'WORSE']]);
    expect(out).toMatch(/goldens\/a\.yaml\s+bends\s+2\s+1\n/);
    expect(out).toContain('1 sheets with a geometry change (hash)');
    expect(changedSheets(out)).toEqual(['goldens/a.yaml']);
  });

  it('flags a longer length and a larger canvas WORSE (gate:branch fails on them with --strict only)', () => {
    const rows = worseRows(run([line('a.yaml')], [line('a.yaml', { length: '100.5', canvas: '201x100' })]));
    expect(rows.map((row) => row.column)).toEqual(['length', 'canvas']);
  });

  it('flags a failing head sheet FAIL whatever its base, even when it did not change', () => {
    const failing = line('a.yaml', { checks: 'wiring,drawio' });
    const rows = worseRows(run([failing], [failing]));
    expect(rows).toEqual([{ flag: 'FAIL', file: 'a.yaml', column: 'checks', base: 'wiring,drawio', head: 'wiring,drawio' }]);
    const newFailure = worseRows(run([line('a.yaml')], [line('a.yaml', { checks: 'replay' })]));
    expect(newFailure.map((row) => row.flag)).toEqual(['FAIL']);
  });

  it('flags a head sheet that does not lay out FAIL, also when the base failed the same way', () => {
    expect(worseRows(run([line('a.yaml')], ['a.yaml\tERROR NoValidLayout: x'])).map((row) => [row.column, row.head, row.flag])).toEqual([['(sheet)', 'ERROR NoValidLayout: x', 'FAIL']]);
    expect(worseRows(run(['a.yaml\tTIMEOUT after 120 s'], ['a.yaml\tTIMEOUT after 120 s'])).map((row) => row.flag)).toEqual(['FAIL']);
    expect(worseRows(run(['a.yaml\tERROR x'], [line('a.yaml')]))).toEqual([]);
  });

  it('judges a head-only sheet on its own and sends it to R3', () => {
    const out = run([], [line('new.yaml'), line('bad.yaml', { checks: 'geometry' })]);
    expect(worseRows(out).map((row) => [row.file, row.column, row.flag])).toEqual([['bad.yaml', 'checks', 'FAIL']]);
    expect(changedSheets(out)).toEqual(['bad.yaml', 'new.yaml']);
  });

  it('judges every head sheet on its own against a base that is not comparable', () => {
    dir ??= mkdtempSync(join(tmpdir(), 'pg-gate-compare-'));
    const base = join(dir, 'old.tsv');
    writeFileSync(base, `${INCOMPARABLE}dist/index.js has no autoLayout\n`);
    const result = compare(readCorpusTsv(base), readCorpusTsv(tsv('head.tsv', line('a.yaml'), line('b.yaml', { checks: 'svg' }))));
    const out = format(result);
    expect(out.split('\n')[0]).toBe('base not comparable: dist/index.js has no autoLayout; every head sheet is judged on its own');
    expect(worseRows(out).map((row) => row.file)).toEqual(['b.yaml']);
    expect(changedSheets(out)).toEqual(['a.yaml', 'b.yaml']);
  });

  it('refuses a file of the old engine, so only like metrics compare', () => {
    dir ??= mkdtempSync(join(tmpdir(), 'pg-gate-compare-'));
    const old = join(dir, 'old.tsv');
    writeFileSync(old, 'file\tQ\tX\tXf\tW\tgates\na.yaml\t0.9\t1\t0\t10x10\t-\n');
    const result = spawnSync(process.execPath, [script, old, tsv('head.tsv', line('a.yaml'))], { encoding: 'utf8' });
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/not a corpus header of this gate/);
    const usage = spawnSync(process.execPath, [script], { encoding: 'utf8' });
    expect(usage.status).toBe(2);
  });

  it('refuses a row with a cell that is not of its column', () => {
    expect(() => readCorpusTsv(tsv('bad.tsv', line('a.yaml', { checks: 'guess' })))).toThrow(/unknown check/);
    expect(() => readCorpusTsv(tsv('bad.tsv', line('a.yaml', { crossings: '-1' })))).toThrow(/crossings is not a count/);
    expect(() => readCorpusTsv(tsv('bad.tsv', line('a.yaml'), line('a.yaml')))).toThrow(/appears twice/);
  });
});

describe('worseFlags', () => {
  it('judges a new failed check, each count, then length and canvas', () => {
    expect(worseFlags({ ...cells, checks: 'svg' }, { ...cells, checks: 'svg,replay', shallow: '1', canvas: '200x101' })).toEqual(['checks', 'shallow', 'canvas']);
    expect(worseFlags({ ...cells, checks: 'svg' }, cells)).toEqual([]);
  });
});

describe('gate:pairs selection', () => {
  it('ranks the worse and the better sheets by the judgement of gate:compare, a broken sheet first', () => {
    const base = readCorpusTsv(tsv('base.tsv', line('a.yaml'), line('b.yaml'), line('c.yaml', { crossings: '5' }), line('d.yaml')));
    const head = readCorpusTsv(tsv('head.tsv', line('a.yaml', { bends: '3' }), 'b.yaml\tERROR x', line('c.yaml'), line('d.yaml', { crossings: '9' })));
    const ranked = rankPairs(base, head);
    expect(ranked.worse.map((pair) => pair.file)).toEqual(['b.yaml', 'd.yaml', 'a.yaml']);
    expect(ranked.better.map((pair) => pair.file)).toEqual(['c.yaml']);
    expect(caption(ranked.better[0]!)).toBe('checks - to -, crossings 5 to 1, bends 2 to 2, length 100.0 to 100.0, canvas 200x100 to 200x100');
  });

  it('ranks the head sheets by themselves against a base that is not comparable', () => {
    dir ??= mkdtempSync(join(tmpdir(), 'pg-gate-compare-'));
    const old = join(dir, 'old.tsv');
    writeFileSync(old, `${INCOMPARABLE}another engine\n`);
    const ranked = rankPairs(readCorpusTsv(old), readCorpusTsv(tsv('head.tsv', line('a.yaml'), line('b.yaml', { checks: 'svg' }), 'c.yaml\tERROR x', line('d.yaml', { crossings: '7' }))));
    expect(ranked.worse.map((pair) => pair.file)).toEqual(['c.yaml', 'b.yaml', 'd.yaml', 'a.yaml']);
    expect(ranked.better).toEqual([]);
  });
});

describe('sweepFailures', () => {
  it('lists every sweep line that is not ok', () => {
    expect(sweepFailures('a\tok\nb\tFAIL wiring\nc\tERROR x\nd\tTIMEOUT after 120 s\n')).toEqual(['b: FAIL wiring', 'c: ERROR x', 'd: TIMEOUT after 120 s']);
  });
});
