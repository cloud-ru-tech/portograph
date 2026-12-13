import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseInput } from '../src/parse.js';
import { checkLayoutText } from '../src/layout-file/check.js';
import { routeLayout } from '../src/route/index.js';
import { makeScene } from '../src/render/scene.js';
import { measureText } from '../src/text/index.js';

it('grows the horizontal gap for the long-label repro without moving cells', async () => {
  const input = parseInput(readFileSync('test/fixtures/render/short-label.input.yaml', 'utf8'));
  const layout = checkLayoutText(input, readFileSync('test/fixtures/render/short-label.layout.yaml', 'utf8')).resolved!;
  const routed = await routeLayout(input, layout);
  const a = routed.geometry.nodes.find(n => n.id === 'a')!, b = routed.geometry.nodes.find(n => n.id === 'b')!;
  expect(b.box.x - a.box.x - a.box.w).toBeGreaterThanOrEqual(measureText(input.links[0]!.label!, { fontSize: 10 }).width + 8);
  for (const node of routed.geometry.nodes) expect(node.cell).toEqual(layout.nodes.find(n => n.id === node.id)!.rect);
  expect(routed.errors).toEqual([]);
  expect(makeScene(input, routed.geometry, routed.routes).collisions).toEqual([]);
});

it('grows the vertical gap for a multiline label', async () => {
  const input = parseInput('portograf: 1\ngroups: {g: {}}\nnodes: {a: {group: g}, b: {group: g}}\nlinks: [[a,b,{label: "one\\ntwo\\nthree\\nfour\\nfive"}]]');
  const layout = checkLayoutText(input, 'layout: 1\nnodes: {a: "1 1", b: "2 1"}\nlinks: {a~b: "S N"}').resolved!;
  const routed = await routeLayout(input, layout);
  const [a,b] = routed.geometry.nodes;
  expect(b!.box.y - a!.box.y - a!.box.h).toBeGreaterThanOrEqual(69);
  expect(routed.errors).toEqual([]);
  expect(makeScene(input, routed.geometry, routed.routes).collisions).toEqual([]);
});

for (const reverse of [false, true]) it(`reserves a long label across several channels, reverse=${reverse}`, async () => {
  const input = parseInput('portograf: 1\ngroups: {g: {}}\nnodes: {a: {group: g}, b: {group: g}}\nlinks: [[a,b,{label: "A very long label with enough text to grow the gap"}]]');
  const layout = checkLayoutText(input, `layout: 1\nnodes: {a: "1 ${reverse ? 4 : 1}", b: "1 ${reverse ? 1 : 4}"}\nlinks: {a~b: "${reverse ? 'W E' : 'E W'}"}`).resolved!;
  const routed = await routeLayout(input, layout);
  expect(routed.errors).toEqual([]);
  expect(makeScene(input, routed.geometry, routed.routes).collisions).toEqual([]);
  for (const node of routed.geometry.nodes) expect(node.cell).toEqual(layout.nodes.find(n => n.id === node.id)!.rect);
});

it('reserves label space beside a node centred in a row span', async () => {
  const input = parseInput('portograf: 1\ngroups: {g: {}}\nnodes: {a: {group: g}, b: {group: g}}\nlinks: [[a,b,{label: "A long label beside the span"}]]');
  const layout = checkLayoutText(input, 'layout: 1\nnodes: {a: "1-3 1", b: "2 2"}\nlinks: {a~b: "E W"}').resolved!;
  const routed = await routeLayout(input, layout);
  expect(routed.errors).toEqual([]);
  expect(makeScene(input, routed.geometry, routed.routes).collisions).toEqual([]);
  for (const node of routed.geometry.nodes) expect(node.cell).toEqual(layout.nodes.find(n => n.id === node.id)!.rect);
});
