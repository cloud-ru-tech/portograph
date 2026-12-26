import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import type { Defect } from '../src/index.js';

const dir = mkdtempSync(join(tmpdir(), 'portograf-check-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const input = join(dir, 'input.yaml'), layout = join(dir, 'layout.yaml');
writeFileSync(input, 'portograf: 1\ngroups: {g: {}}\nnodes: {a: {group: g}, b: {group: g}}\nlinks: [[a,b]]');
writeFileSync(layout, 'layout: 1\nnodes: {a: 1 1, b: 1 2}\nlinks: {a~b: auto}');
const cli = (args: string[]) => spawnSync(process.execPath, ['bin/portograph.mjs', ...args], { encoding: 'utf8' });
const run = (i: string, l: string, ...opts: string[]) => cli(['check', i, '--layout', l, ...opts]);

it('returns 0 and writes only a JSON array to stdout on a clear picture', () => {
  const r = run(input, layout, '--json');
  expect(r.status).toBe(0);
  expect(JSON.parse(r.stdout)).toEqual([]);
  expect(r.stderr).toMatch(/canvas \d+ x \d+ px.*aspect.*bends 0.*crossings 0.*direct 0.*channel 0.*auto 1/);
});
it('prints all layout defects and exits 1', () => {
  const bad = join(dir, 'bad.yaml');
  writeFileSync(bad, 'layout: 2\nnodes: {a: 1 1, b: 1 1}\nlinks: {}');
  const r = run(input, bad);
  expect(r.status).toBe(1);
  expect(r.stdout.trim().split('\n').map(s => s.split(' | ')[0])).toEqual(['defects 3', 'version', 'link-missing', 'cell-overlap', 'info']);
  expect(r.stdout).toContain('cell-overlap | b, a | at cell 1 1');
  expect(r.stdout).toContain('$.links.a~b');
});
it('returns a structured defect for a readable, invalid input', () => {
  const r = run(layout, layout, '--json');
  expect(r.status).toBe(1);
  expect(JSON.parse(r.stdout)[0].code).toBe('input-invalid');
});
it('returns 2 for a missing file or a directory in either file position', () => {
  for (const p of [dir, join(dir, 'missing')]) {
    expect(run(p, layout).status).toBe(2);
    expect(run(input, p).status).toBe(2);
  }
});
it('lists the command in help and rejects invalid flags', () => {
  expect(cli(['--help']).stdout).toContain('portograph check <input.yaml> --layout <layout.yaml> [--json]');
  expect(run(input, layout, '--json', '--json').status).toBe(2);
});
const spine = ['fw1~spine1','fw2~spine1'], leaf = ['spine1~leaf1','spine1~leaf2','spine2~leaf1','spine2~leaf2'];
const cases: { file: string; direct: number; channel: number; hits: Record<string, string[]> }[] = [
  { file: 'docs/examples/layout/hybrid-platform.layout.yaml', direct: 0, channel: 33,
    hits: { edge: ['api~fw1'], spine, leaf: [...leaf, 'spine1~leaf3','spine2~leaf3'], apps: ['leaf1~app1','leaf2~app1','leaf1~app2','leaf2~app2'], data: ['app1~primary_db','app2~primary_db'] } },
  { file: 'test/fixtures/check/hybrid-direct.layout.yaml', direct: 26, channel: 7,
    hits: { edge: ['api~fw2'], spine: [...spine, 'fw1~spine2'], leaf: [...leaf, 'spine1~leaf3','spine2~leaf3'], apps: ['app3~cache','app4~cache','app3~backup'] } },
];
it.each(cases)('lists the title collisions in $file', ({ file, hits, direct, channel }) => {
  const r = run('testset/hybrid-platform/input.yaml', file, '--json');
  expect(r.status).toBe(1);
  const defects = JSON.parse(r.stdout) as Defect[];
  expect(defects.map(d => [d.code, ...d.ids])).toEqual(Object.entries(hits).flatMap(([title, ids]) =>
    ids.map(id => ['label-collision', title, id])).sort());
  expect(defects.every(d => d.hint.includes('groups.') && d.hint.includes('links.'))).toBe(true);
  expect(r.stderr).toContain(`direct ${direct} | channel ${channel} | auto 0`);
});

it('reports a missed node port as an attachment error without a second label collision', () => {
  const fixture = 'test/fixtures/check/an-auto-link-misses-its-node-port';
  const r = run(`${fixture}.input.yaml`, `${fixture}.layout.yaml`, '--json');
  expect(r.status).toBe(1);
  const defects = JSON.parse(r.stdout) as Defect[];
  expect(defects.filter(d => d.ids.includes('L2'))).toEqual([
    expect.objectContaining({ code: 'route-attachment', message: 'The from end misses its port point on side S.' }),
  ]);
});

it('refuses an inward corner that runs along its own node border', () => {
  const fixture = 'test/fixtures/check/an-inward-corner-runs-along-its-node';
  const source = `${fixture}.input.yaml`, hand = `${fixture}.layout.yaml`;
  const checked = run(source, hand, '--json');
  const out = join(dir, 'collapsed-corner.svg');
  const rendered = cli(['render', source, '--layout', hand, '-o', out]);
  expect(checked.status).toBe(1);
  expect(JSON.parse(checked.stdout)).toEqual([
    expect.objectContaining({ code: 'corner-sides', ids: ['L'], message: expect.stringMatching(/^link L: /) }),
  ]);
  expect(rendered.status).toBe(1);
  expect(rendered.stderr).toMatch(/corner-sides L: link L: /);
  expect(existsSync(out)).toBe(false);
});
