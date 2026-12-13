import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(d => rm(d, { recursive: true, force: true }))); });
const run = (args: string[]) => spawnSync(process.execPath, ['bin/portograph.mjs', ...args], { encoding: 'utf8' });
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'portograf-render-')); dirs.push(dir);
  const input = join(dir, 'input.yaml'), layout = join(dir, 'layout.yaml');
  await writeFile(input, 'portograf: 1\ngroups: {g: {}}\nnodes: {n: {group: g}}\n');
  await writeFile(layout, 'layout: 1\nnodes: {n: "1 1"}\nlinks: {}\n');
  return { dir, input, layout };
}
describe('render CLI', () => {
  for (const extension of ['svg', 'drawio', 'png']) it(`writes .${extension} from input and layout`, async () => {
    const { dir, input, layout } = await fixture(), output = join(dir, `out.${extension}`);
    const result = run(['render', input, '--layout', layout, '-o', output]);
    expect(result.stderr).toBe(''); expect(result.status).toBe(0);
    const bytes = await readFile(output);
    expect(bytes.length).toBeGreaterThan(50);
    expect(bytes.subarray(0, extension === 'png' ? 4 : 5).toString(extension === 'png' ? 'hex' : 'utf8')).toBe(extension === 'png' ? '89504e47' : '<?xml');
  });
  it('refuses unknown formats and invalid layouts', async () => {
    const { dir, input, layout } = await fixture();
    expect(run(['render', input, '--layout', layout, '-o', join(dir, 'out.txt')]).status).toBe(1);
    await writeFile(layout, 'layout: 1\nnodes: {}\nlinks: {}\n');
    const result = run(['render', input, '--layout', layout, '-o', join(dir, 'out.svg')]);
    expect(result.status).toBe(1); expect(result.stderr).toContain('node-missing');
  });
  it('refuses an output symlink to either source file', async () => {
    const { dir, input, layout } = await fixture();
    for (const [i, source] of [input, layout].entries()) {
      const out = join(dir, `alias-${i}.svg`), before = await readFile(source);
      await symlink(source, out);
      expect(run(['render', input, '--layout', layout, '-o', out]).status).toBe(1);
      expect(await readFile(source)).toEqual(before);
    }
  });
});

it('renders the channel router result instead of a diagonal fallback', async () => {
  const { dir, input, layout } = await fixture(), output = join(dir, 'routed.svg');
  await writeFile(input, 'portograf: 1\ngroups: {g: {}}\nnodes: {a: {group: g}, b: {group: g}}\nlinks: [[a,b]]\n');
  await writeFile(layout, 'layout: 1\nnodes: {a: "1 1", b: "2 2"}\nlinks: {a~b: "S N"}\n');
  const result = run(['render', input, '--layout', layout, '-o', output]);
  expect(result.status).toBe(0);
  const svg = await readFile(output, 'utf8');
  expect(svg).toContain('data-fallback="false"');
  const d = /<path[^>]* d="([^"]+)"/.exec(svg)![1]!;
  const points = [...d.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].map(m => [Number(m[1]), Number(m[2])]);
  expect(points.length).toBeGreaterThan(2);
  for (let i = 1; i < points.length; i++) expect(points[i]![0] === points[i-1]![0] || points[i]![1] === points[i-1]![1]).toBe(true);
});

it('accepts options in any order and an explicit PNG scale', async () => {
  const { dir, input, layout } = await fixture();
  const normal = join(dir, 'normal.png'), scaled = join(dir, 'scaled.png');
  expect(run(['render', '-o', normal, input, '--layout', layout]).status).toBe(0);
  expect(run(['render', input, '--scale', '1', '-o', scaled, '--layout', layout]).status).toBe(0);
  const a = await readFile(normal), b = await readFile(scaled);
  expect([a.readUInt32BE(16), a.readUInt32BE(20)]).toEqual([2 * b.readUInt32BE(16), 2 * b.readUInt32BE(20)]);
});

it('rejects bad scale arguments and reports a missing source clearly', async () => {
  const { dir, input, layout } = await fixture();
  for (const scale of ['0', '-1', 'Infinity', 'bad']) expect(run(['render', input, '--layout', layout, '-o', join(dir, 'out.png'), '--scale', scale]).status).toBe(1);
  const result = run(['render', join(dir, 'missing.yaml'), '--layout', layout, '-o', join(dir, 'out.svg')]);
  expect(result.status).toBe(1); expect(result.stderr).toContain('File not found:');
});

for (const extension of ['svg', 'drawio', 'png']) it(`writes ${extension} and warns with both ids for a remaining label collision`, async () => {
  const { dir, input, layout } = await fixture(), output = join(dir, `out.${extension}`);
  await writeFile(input, 'portograf: 1\ngroups: {g: {}}\nnodes: {a: {group: g}, b: {group: g}}\nlinks: [[a,b,{id: one, label: "first\\nlabel"}], [a,b,{id: two, label: "second\\nlabel"}]]');
  await writeFile(layout, 'layout: 1\nnodes: {a: "1 1", b: "1 2"}\nlinks: {one: "E W", two: "E W"}');
  const result = run(['render', input, '--layout', layout, '-o', output]);
  expect(result.status).toBe(0);
  expect(result.stderr).toContain('warning label-collision: link label two overlaps link label one');
  expect((await readFile(output)).length).toBeGreaterThan(50);
});
