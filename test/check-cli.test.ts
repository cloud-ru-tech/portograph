import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

it.each([
  ['N E corner', /no corner/],
  ['N W corner', /border of node n/],
])('refuses the inward %s route and writes no file', (route, reason) => {
  const fixture = 'test/fixtures/check/an-inward-corner-runs-along-its-node';
  const source = `${fixture}.input.yaml`, hand = join(dir, `${route}.layout.yaml`);
  writeFileSync(hand, readFileSync(`${fixture}.layout.yaml`, 'utf8').replace('N E corner', route));
  const checked = run(source, hand, '--json');
  const out = join(dir, 'collapsed-corner.svg');
  const rendered = cli(['render', source, '--layout', hand, '-o', out]);
  expect(checked.status).toBe(1);
  expect(JSON.parse(checked.stdout)).toEqual([
    expect.objectContaining({ code: 'corner-sides', ids: ['L'], message: expect.stringMatching(reason) }),
  ]);
  expect(rendered.status).toBe(1);
  expect(rendered.stderr).toMatch(/corner-sides L: link L: /);
  expect(existsSync(out)).toBe(false);
});

it.each([
  ['unnamed', 'groups: {g: {}}', 'g', 'g', '', 'E S corner', [[234, 126], [174, 126], [174, 90]]],
  ['named', 'groups: {g: {ports: [p]}, k: {parent: g}}', 'g.p', 'k', 'ports: {g: E p}\n', 'P S corner', [[272, 192], [180, 192], [180, 130]]],
])('keeps a correct inward corner with an %s group end', (name, groups, from, member, ports, route, points) => {
  const source = join(dir, `correct-${name}.input.yaml`), hand = join(dir, `correct-${name}.layout.yaml`);
  writeFileSync(source, `portograph: 3\n${groups}\nnodes: {n: {group: ${member}}, m: {group: g}}\nlinks: [[${from}, n, {id: L}]]\n`);
  writeFileSync(hand, `layout: 1\nnodes: {n: 1 2, m: 1 1}\ngroups: {g: 1-2 1-2}\n${ports}links: {L: ${route}}\n`);
  const checked = run(source, hand, '--json');
  expect(checked.status).toBe(0);
  expect(JSON.parse(checked.stdout)).toEqual([]);
  const routed = cli(['route', source, '--layout', hand]);
  expect(routed.status).toBe(0);
  expect(JSON.parse(routed.stdout).links).toEqual([expect.objectContaining({ id: 'L', points })]);
});

it.each([
  ['near-corner', 'L5'],
  ['named-corner', 'L0'],
])('refuses the %s fixture before it writes a render', (name, id) => {
  const fixture = `test/fixtures/check/${name}`;
  const source = `${fixture}.input.yaml`, hand = `${fixture}.layout.yaml`;
  const checked = run(source, hand, '--json');
  const out = join(dir, `${name}.svg`);
  const rendered = cli(['render', source, '--layout', hand, '-o', out]);
  expect(checked.status).toBe(1);
  expect(JSON.parse(checked.stdout)).toEqual([
    expect.objectContaining({ code: 'corner-sides', ids: [id], message: expect.stringMatching(/border/) }),
  ]);
  expect(rendered.status).toBe(1);
  expect(rendered.stderr).toContain(`corner-sides ${id}: link ${id}:`);
  expect(existsSync(out)).toBe(false);
});
