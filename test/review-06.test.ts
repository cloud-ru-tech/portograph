import {expect,it} from 'vitest';
import {readFileSync} from 'node:fs';
import {parseInput,checkLayoutText,stringifyLayout,routeLayout,checkSheet,renderSvg,renderDrawio} from '../src/index.js';
import {checkRenderLabelCollisions} from '../src/render/scene.js';
const input=parseInput('portograf: 1\ngroups: {g: {}}\nnodes: {a: {group: g}, b: {group: g}}\nlinks: [[a,b,{label: Link}]]');
const layout=(route:string)=>`layout: 1\nnodes: {a: 1 1, b: 3 2}\ngroups: {g: bottom right}\nlinks: {a~b: "${route}"}`;
for(const fraction of ['0.00000001','0.3333333333333333'])for(const route of ['S N direct','S N h1 v1 h2','auto'])it(`round trips ${route} @${fraction}`,()=>{
 const checked=checkLayoutText(input,layout(`${route} @${fraction}`));expect(checked.errors).toEqual([]);
 const canonical=stringifyLayout(checked.resolved!);expect(canonical).not.toMatch(/@\d+e-/);
 expect(canonical).toContain(fraction==='0.00000001'?'@0':'@0.333');
 expect(checkLayoutText(input,canonical).resolved).toEqual(checked.resolved);
});
it('uses the same complete label list for render and check',async()=>{
 const input=parseInput(readFileSync('testset/fabric-s02-l04-ibgp/input.yaml','utf8'));
 const text=readFileSync('layouts/fabric-s02-l04-ibgp/sol-1.layout.yaml','utf8').replace(/ @[^\s]+/g,'');
 const r=await routeLayout(input,checkLayoutText(input,text).resolved!);
 const check=await checkSheet(input,text),warnings=checkRenderLabelCollisions(input,r.geometry,r.routes);
 expect(warnings.length).toBeGreaterThan(0);
 expect(warnings.map(c=>c.ids.slice().sort().join('|')).sort()).toEqual(check.defects.filter(d=>d.code==='label-collision').map(c=>c.ids.slice().sort().join('|')).sort());
});
it('reports a link label over its own endpoint dot with useful advice',async()=>{
 const r=await routeLayout(input,checkLayoutText(input,layout('S N direct @0')).resolved!);
 const collisions=checkRenderLabelCollisions(input,r.geometry,r.routes);
 expect(collisions.some(c=>c.obstacle.startsWith('dot ')&&c.message.includes('@fraction'))).toBe(true);
});
it('does not import rendering code from the check or geometry pipeline',()=>{
 for(const file of ['src/check/labels.ts','src/check/index.ts','src/check/diagnostics.ts','src/check/picture.ts'])expect(readFileSync(file,'utf8')).not.toContain('../render/');
});
it('renders larger bold titles, larger labels, and five-pixel dots',async()=>{
 const r=await routeLayout(input,checkLayoutText(input,layout('S N direct')).resolved!);
 const svg=renderSvg(input,r.geometry,r.routes),xml=renderDrawio(input,r.geometry,r.routes);
 expect(svg).toMatch(/class="group-label"[^>]*font-size="16"[^>]*font-weight="700"/);
 expect(svg).toContain('r="5"');expect(xml).toContain('fontStyle=1;');
 expect(r.geometry.style!.framePad).toBeGreaterThan(12);
});

it('keeps geometry boxes available without rendering and excludes the legend from check size',async()=>{
 const {placeLabels}=await import('../src/geometry/place-labels.js');
 const text=layout('S N direct @0.3'),r=await routeLayout(input,checkLayoutText(input,text).resolved!);
 const placed=placeLabels(input,r.geometry,r.routes);
 expect(placed.linkLabels['a~b']!.box).toEqual(placed.links[0]!.labelBox);
 expect((await checkSheet(input,text)).info).toMatchObject({width:placed.width,height:placed.height});
 expect(renderSvg(input,r.geometry,r.routes,{legend:false})).toContain(`height="${placed.height}"`);
});
for(const value of ['S N direct@0.3','auto@0.4'])it(`explains missing space in ${value}`,()=>{
 expect(checkLayoutText(input,layout(value)).errors[0]!.message).toContain('space before @fraction');
});
it('uses human legend names and icons with stable class IDs',async()=>{
 const content=structuredClone(input);content.nodes.a!.class='rr';content.nodes.b!.class='router';
 const r=await routeLayout(content,checkLayoutText(content,layout('S N direct')).resolved!);
 expect(renderSvg(content,r.geometry,r.routes)).toContain('Route reflector');
 expect(renderSvg(content,r.geometry,r.routes)).toContain('class="legend-icon"');
 expect(renderDrawio(content,r.geometry,r.routes)).toContain('pg:legend:node:rr:icon');
});
it('keeps physical and sync classes visually distinct across exporters and the legend',async()=>{
 const {sheetPaint}=await import('../src/render/paint.js');
 const content=structuredClone(input);content.links[0]!.class='physical';content.links.push({...content.links[0]!,id:'sync-link',class:'sync'});
 const checked=checkLayoutText(content,layout('S N direct').replace('a~b: "S N direct"','a~b: "S N direct", sync-link: "S N direct"'));
 const r=await routeLayout(content,checked.resolved!),paint=sheetPaint(content);
 expect(paint.link('sync')).toEqual(paint.link('flow'));expect(paint.link('physical')).not.toEqual(paint.link('sync'));
 expect(paint.link('sync')).toMatchObject({stroke:'#7b7fc4',opacity:.7});
 expect(paint.link('signal')).toMatchObject({stroke:'#4d5190',dash:'4 4',opacity:.7});
 for(const xml of [renderSvg(content,r.geometry,r.routes),renderDrawio(content,r.geometry,r.routes)]){
  expect(xml).toContain('#7b7fc4');expect(xml).toContain('#2c455d');
 }
 expect(renderSvg(content,r.geometry,r.routes)).toContain('Sync');
});

it('explains numeric garbage after a group rectangle',()=>{
 expect(checkLayoutText(input,layout('S N direct').replace('bottom right','1 2 3')).errors[0]!.message).toContain('after a rectangle only');
});
it('joins legend classes with identical paint',async()=>{
 const {makeLegend}=await import('../src/render/legend.js');
 const content=structuredClone(input);content.links.push({...content.links[0]!,id:'peer-link',class:'peer'});
 const entries=makeLegend(content,500,400)!.entries.filter(e=>e.kind==='link');
 expect(entries).toHaveLength(1);expect(entries[0]!.label).toContain('Peer');expect(entries[0]!.label).toContain('Default link');
});
it('uses circle geometry for dot contact instead of the enclosing square',async()=>{
 const {pictureLabelCollisions}=await import('../src/geometry/picture-collisions.js');
 const r=await routeLayout(input,checkLayoutText(input,layout('S N direct')).resolved!);
 const geometry={...r.geometry,nodes:[],groups:[]};
 const links=[{id:'caption',link:input.links[0]!,points:[] as [number,number][],fallback:false,direct:true,labelBox:{x:0,y:0,w:10,h:10}}];
 const dot=(x:number,y:number)=>({id:'dot:from',link:'dot',owner:'a',point:[x,y] as [number,number],radius:5,box:{x:x-5,y:y-5,w:10,h:10}});
 expect(pictureLabelCollisions(input,geometry,{links,ports:[],dots:[dot(15,5),dot(14,14)]})).toEqual([]);
 expect(pictureLabelCollisions(input,geometry,{links,ports:[],dots:[dot(14.9,5)]})).toHaveLength(1);
});
