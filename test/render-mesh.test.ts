import { expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import { parseInput, checkLayoutText, stringifyLayout, routeLayout, renderSvg, renderDrawio, renderPng } from '../src/index.js';
import { makeScene } from '../src/render/scene.js';
import { overlaps, segmentHitsBox } from '../src/geometry/label-check.js';
const input = parseInput('portograf: 1\ngroups: {g: {}}\nnodes: {a: {group: g, class: router}, b: {group: g, class: rr}}\nlinks: [[a,b,{label: IBGP, class: flow}]]');
const read = (value: string) => checkLayoutText(input, `layout: 1\nnodes: {a: 1 1, b: 3 3}\nlinks: {a~b: "${value}"}`);
for (const value of ['S N direct', 'S N', 'S N h1 v2 h2', 'auto']) it(`round trips label position on ${value}`, () => {
  const result = read(`${value} @0.3`); expect(result.errors).toEqual([]);
  expect(result.resolved!.links[0]!.labelPosition).toBe(.3);
  expect(stringifyLayout(result.resolved!)).toContain('@0.3');
  expect(stringifyLayout(read(`${value} @0.5`).resolved!)).not.toContain('@');
});
for(const suffix of ['@-0.1','@1.1','@NaN','@','@0.2 @0.3','@0.3 direct']) it(`rejects bad label position ${suffix}`,()=>{
  expect(read(`S N direct ${suffix}`).errors.some(e=>e.code==='link-syntax' && e.message.includes('@'))).toBe(true);
});
it('uses the authored fraction and upright rotation for a direct label', async()=>{
  const {geometry,routes}=await routeLayout(input,read('S N direct @0.3').resolved!);
  const scene=makeScene(input,geometry,routes), link=scene.links[0]!, [a,b]=link.points;
  expect(link.label.middle[0]).toBeCloseTo(a![0]+.3*(b![0]-a![0]));
  expect(link.label.middle[1]).toBeCloseTo(a![1]+.3*(b![1]-a![1]));
  expect(link.labelBox!.rotation!).toBeGreaterThan(-120);expect(link.labelBox!.rotation!).toBeLessThanOrEqual(60.5);
  expect(link.labelBox!.rotation).not.toBe(0);
  const svg=renderSvg(input,geometry,routes);
  expect(svg).toContain('rotate('); expect(svg).toContain('link-end');
  const doc=new DOMParser().parseFromString(svg,'text/xml');
  expect(Array.from(doc.getElementsByTagName('circle')).filter(e=>e.getAttribute('class')==='link-end')).toHaveLength(2);
  expect(renderDrawio(input,geometry,routes)).toContain('rotation=');
});
it('checks oriented label boxes rather than their enclosing rectangles',()=>{
  const rotated={x:0,y:0,w:100,h:10,rotation:45};
  expect(overlaps(rotated,{x:5,y:0,w:3,h:3})).toBe(false);
  expect(segmentHitsBox([5,0],[8,3],rotated)).toBe(false);
  expect(overlaps(rotated,{x:48,y:3,w:4,h:4})).toBe(true);
});
it('adds used-class legend entries to all formats and can hide them',async()=>{
  const {geometry,routes}=await routeLayout(input,read('S N direct').resolved!);
  const svg=renderSvg(input,geometry,routes), plain=renderSvg(input,geometry,routes,{legend:false});
  expect(svg).toContain('class="legend"'); expect(plain).not.toContain('class="legend"');
  for(const name of ['Router','Route reflector','Flow'])expect(svg).toContain(`>${name}<`);
  expect(renderDrawio(input,geometry,routes)).toContain('pg:legend:');
  expect(renderDrawio(input,geometry,routes,{legend:false})).not.toContain('pg:legend:');
  expect(renderPng(input,geometry,routes).readUInt32BE(20)).toBeGreaterThan(renderPng(input,geometry,routes,{legend:false}).readUInt32BE(20));
});

it('uses the fraction of the longest channel segment, measured from the source',async()=>{
  const {geometry,routes}=await routeLayout(input,read('S N @0.2').resolved!);
  const link=makeScene(input,geometry,routes).links[0]!;
  const segments=link.points.slice(1).map((b,i)=>({a:link.points[i]!,b,length:Math.hypot(b[0]-link.points[i]![0],b[1]-link.points[i]![1])}));
  const longest=segments.reduce((a,b)=>b.length>a.length?b:a);
  expect(link.label.middle).toEqual([longest.a[0]+.2*(longest.b[0]-longest.a[0]),longest.a[1]+.2*(longest.b[1]-longest.a[1])]);
  expect(link.labelBox!.rotation).toBeUndefined();
});
it('keeps reverse-direction labels upright without reversing their fraction',async()=>{
  const {geometry,routes}=await routeLayout(input,read('S N direct @0.2').resolved!);
  routes.links[0]!.points.reverse();
  const link=makeScene(input,geometry,routes).links[0]!;
  expect(link.labelBox!.rotation).toBeGreaterThan(-120);expect(link.labelBox!.rotation).toBeLessThanOrEqual(60.5);
  const [a,b]=link.points;
  expect(link.label.middle[0]).toBeCloseTo(a![0]+.2*(b![0]-a![0]));
});
it('allows border contact but reports a small positive overlap',()=>{
  const box={x:0,y:0,w:10,h:10};
  expect(overlaps(box,{x:10,y:0,w:10,h:10})).toBe(false);
  expect(overlaps(box,{x:9.9,y:0,w:10,h:10})).toBe(true);
  expect(segmentHitsBox([0,0],[10,0],box)).toBe(false);
  expect(segmentHitsBox([0,.1],[10,.1],box)).toBe(true);
});
it('deduplicates used classes and wraps a long legend within its expanded canvas',async()=>{
  const {geometry,routes}=await routeLayout(input,read('S N direct').resolved!);
  const copy=structuredClone(input);copy.nodes.b!.class='router';copy.links[0]!.class='a very long custom class name '.repeat(4).trim();
  const scene=makeScene(copy,geometry,routes);
  expect(scene.legend!.entries.filter(e=>e.label==='Router')).toHaveLength(1);
  for(const e of scene.legend!.entries)expect(e.x+e.w).toBeLessThanOrEqual(scene.width-12);
  expect(scene.legend!.entries[1]!.y).toBeGreaterThan(scene.legend!.entries[0]!.y);
});

it('gives drawio link legend swatches a visible vertex box',async()=>{
  const {geometry,routes}=await routeLayout(input,read('S N direct').resolved!);
  const xml=new DOMParser().parseFromString(renderDrawio(input,geometry,routes),'text/xml');
  const swatches=Array.from(xml.getElementsByTagName('mxCell')).filter(c=>c.getAttribute('id')?.startsWith('pg:legend:')&&c.getAttribute('style')?.includes('shape=line;'));
  expect(swatches).toHaveLength(1);
  expect(Number(swatches[0]!.getElementsByTagName('mxGeometry')[0]!.getAttribute('height'))).toBeGreaterThan(0);
});

it('allows contact with a rotated border despite trigonometric rounding',async()=>{
  const {turnPoint}=await import('../src/geometry/rotated-box.js');
  const box={x:0,y:0,w:100,h:10,rotation:37};
  const a=turnPoint([0,0],[50,5],37),b=turnPoint([100,0],[50,5],37);
  expect(segmentHitsBox(a,b,box)).toBe(false);
  expect(segmentHitsBox(turnPoint([0,.1],[50,5],37),turnPoint([100,.1],[50,5],37),box)).toBe(true);
});
