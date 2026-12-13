import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { checkLayoutText, checkPicture, checkSheet, parseInput, routeLayout } from '../src/index.js';
import type { Defect } from '../src/index.js';

const fixture = (name: string) => `test/fixtures/check/${name}.yaml`;
const read = (file: string) => readFileSync(file, 'utf8');
const check = (input: string, layout: string) => checkSheet(parseInput(read(input)), read(layout));
const example = (name: string) => check(fixture(name.split('.')[0] + '.input'), fixture(name + '.layout'));
const cli = (...args: string[]) => spawnSync(process.execPath, ['bin/portograph.mjs', 'check', ...args], { encoding: 'utf8' });

it.each([
  [fixture('s4.input'), fixture('s4.auto.layout')],
  ['testset/hybrid-platform/input.yaml', fixture('hyb-auto.layout')],
])('accepts nudged bare auto ends in %s', async (input, layout) => {
  expect((await check(input, layout)).defects.filter(d => d.code === 'route-attachment')).toEqual([]);
});

it('reports one cause when two link labels cover each other and their links', async () => {
  const { defects } = await example('s5.X');
  expect(defects.filter(d => d.ids.includes('a~f') && d.ids.includes('b~e'))).toHaveLength(1);
  // The larger bold title meets a~e. With the port list, the turned pill of f.p makes row 3 higher, so b~e is clear.
  expect(defects.filter(d => d.ids[0] === 'g2').map(d => d.ids[1])).toEqual(['a~e']);
  expect(defects).toHaveLength(2);
});

it('reports the two blocked nodes once each, including the node with a port pill', async () => {
  const { defects } = await example('s2.A');
  const nodeHits = defects.filter(d => ['b', 'c', 'b.q#1'].some(id => d.ids.includes(id)));
  expect(nodeHits.map(d => [d.code, ...d.ids])).toEqual([
    ['direct-through-node', 'a~d', 'b'], ['direct-through-node', 'a~d', 'c'],
  ]);
  expect(defects[0]!.hint).toMatch(/coarse route/);
});

it.each(['s3.B', 's3.C'])('orders through-node findings before collinear overlaps in %s', async name => {
  const { defects } = await example(name);
  expect(defects.map(d => d.code)).toEqual(['direct-through-node', 'direct-through-node', 'route-overlap']);
});

it('keeps the two frame lines and the independent title crossing', async () => {
  expect((await example('s4.E')).defects.map(d => [d.code, ...d.ids])).toEqual([
    ['frame-line-overlap','g1~g2','g1'], ['frame-line-overlap','g1~g2','g2'],
  ]);
  expect((await example('s1.ok')).defects[0]).toMatchObject({ code: 'label-collision', ids: ['g2','a~d'] });
});

// s5.X: the slot f.p comes before the bare end of a~f on the N side of f (slots first), so "four" crosses "one".
it.each([['s4.D',8,1], ['s2.L',6,1], ['s5.X',0,2]] as const)('preserves the hand-counted metrics for %s', async (name, bends, crossings) => {
  expect((await example(name)).info).toMatchObject({ bends, crossings });
});

it('limits each code in the real 288-link sheet and keeps every cause in JSON and --max 0', () => {
  const input = 'testset/stress-fabric-s08-l32/input.yaml', layout = fixture('g-stress-fabric-s08-l32.layout');
  const args = [input, '--layout', layout];
  const json = cli(...args, '--json', '--max', '1');
  expect(json.status).toBe(1);
  const defects: Defect[] = JSON.parse(json.stdout);
  const codes = [...new Set(defects.map(d => d.code))];
  expect(codes[0]).toBe('direct-through-node');
  const limited = cli(...args, '--max', '2');
  const lines = limited.stdout.trim().split('\n');
  for (const code of codes) {
    const total = defects.filter(d => d.code === code).length;
    expect(lines.filter(l => l.startsWith(code + ' | '))).toHaveLength(Math.min(total,2));
    if (total > 2) expect(limited.stdout).toContain(`${total - 2} more ${code}`);
  }
  expect(cli(...args, '--max', '0').stdout.trim().split('\n')).toHaveLength(defects.length + 2);
});

it('reports one deadline for 280 auto links, keeps every ID in JSON and marks the picture partial', () => {
  const args = ['--fallback-timeout', '1', '--layout=' + fixture('ntp-auto.layout'), 'testset/ntp/input.yaml'];
  const text = cli(...args);
  expect(text.status).toBe(1);
  expect(text.stdout).toContain('partial (280 links not drawn)');
  const timeouts = text.stdout.split('\n').filter(l => l.startsWith('fallback-timeout | '));
  expect(timeouts).toHaveLength(1);
  expect(timeouts[0]!.length).toBeLessThan(600);
  expect(timeouts[0]).toContain('280 auto links');
  const json = cli('--json', ...args);
  const defects: Defect[] = JSON.parse(json.stdout);
  expect(defects.filter(d => d.code === 'fallback-timeout').map(d => d.ids.length)).toEqual([280]);
  expect(defects.some(d => d.code === 'link-missing')).toBe(false);
});

it.each([[], ['input'], ['input','--layout='], ['input','--layout=x','--max','-1'],
  ['input','--layout=x','--max','1.5'], ['input','--layout=x','--fallback-timeout','0'],
  ['input','--layout=x','--max',''], ['--json','--json','input','--layout=x']])('returns usage exit 2 for %j', (...args) => {
  expect(cli(...args).status).toBe(2);
});

it('gives distinct repair fields for a named auto port and the label on its node', async () => {
  const input = parseInput(read(fixture('all-named-auto.input'))), layout = read(fixture('all-named-auto.layout'));
  expect((await checkSheet(input, layout)).defects).toEqual([]);
  // A pill is centred on the side, so the node label is clear of it; move the label onto the pill to see the hint.
  const resolved = checkLayoutText(input, layout).resolved!, routed = await routeLayout(input, resolved);
  const a = routed.geometry.nodes.find(n => n.id === 'a')!, at = routed.routes.ports!.find(p => p.id === 'a.p#1')!.at;
  a.label.box = { x: at[0] - 2, y: at[1] - 2, w: 4, h: 4 };
  const port = checkPicture(input, resolved, routed).defects.find(d => d.ids.includes('a.p#1') && d.ids.includes('a'));
  expect(port?.hint).toBe('Edit ports.a (order or side) or nodes.a.');
});
