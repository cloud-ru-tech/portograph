import {readFileSync} from 'node:fs';
import {expect,it} from 'vitest';
import {DOMParser} from '@xmldom/xmldom';
import {convertV2,parseInput,stringifyInput,checkLayoutText,routeLayout,renderSvg,renderDrawio,renderPng} from '../src/index.js';
import {sheetPaint} from '../src/render/paint.js';
import { bareCells } from './drawio-cells.js';
const source=readFileSync('test/fixtures/content-style/source.v2.yaml','utf8');
const layout=readFileSync('test/fixtures/content-style/sheet.layout.yaml','utf8');
it('converts card style and exact supported dash patterns while preserving root css without css drop warnings',()=>{
 const {document,dropped}=convertV2(source);
 expect(document.sheet).toMatchObject({nodeContent:'card'});
 expect(document).toMatchObject({classes:{stub:{line:'short-dashed'},unverified:{line:'long-dashed'}}});
 expect(document.css).toContain('.link-line.stub');
 expect(dropped.some(d=>d.path.startsWith('$.css'))).toBe(false);
 expect(dropped.some(d=>d.path==='$.layout.nodeContent')).toBe(false);
 expect(parseInput(stringifyInput(document))).toEqual(document);
});
for(const arrangement of ['card','stacked'] as const)it(`measures and draws descriptions and class icons in ${arrangement}`,async()=>{
 const input=convertV2(source).document;
 input.sheet={...input.sheet,nodeContent:arrangement};
 const r=await routeLayout(input,checkLayoutText(input,layout).resolved!);
 expect(r.errors).toEqual([]);
 const core=r.geometry.nodes.find(n=>n.id==='core')!;
 expect(core.description?.text).toBe('PE router');expect(core.icon).toBeDefined();
 expect(core.description!.box.y).toBeGreaterThan(core.label.box.y);
 // The older profile has icons for backbone, rr, router and provider; edge has none.
 for(const n of r.geometry.nodes)expect(n.icon!==undefined).toBe(n.id!=='edge');
 if(arrangement==='card')expect(core.icon!.x+core.icon!.w).toBeLessThan(core.label.box.x);
 else expect(core.icon!.y+core.icon!.h).toBeLessThanOrEqual(core.label.box.y);
 const svg=renderSvg(input,r.geometry,r.routes),drawio=renderDrawio(input,r.geometry,r.routes);
 expect(svg).toContain('class="node-description"');expect(svg).toContain('PE router');expect(svg).toContain('stroke-dasharray="2 3"');expect(svg).toContain('stroke-dasharray="6 4"');
 const cells=Array.from(bareCells(new DOMParser().parseFromString(drawio,'text/xml')).getElementsByTagName('mxCell'));
 expect(cells.find(c=>c.getAttribute('id')==='pg:description:core')!.getAttribute('parent')).toBe('core');
 expect(cells.find(c=>c.getAttribute('id')==='stub1')!.getAttribute('style')).toContain('dashPattern=2 3;');
 expect(cells.find(c=>c.getAttribute('id')==='stub1')!.getAttribute('style')).toContain('fixDash=1;');
 expect(cells.find(c=>c.getAttribute('id')==='pg:icon:core')).toBeDefined();
 const png=renderPng(input,r.geometry,r.routes);expect(png.readUInt32BE(16)).toBeGreaterThan(0);
 const noDescription=structuredClone(r.geometry);delete noDescription.nodes.find(n=>n.id==='core')!.description;
 expect(png.equals(renderPng(input,noDescription,r.routes))).toBe(false);
 expect(sheetPaint(input).link('stub')).not.toEqual(sheetPaint(input).link());
});
for(const value of ['bogus',4])it(`rejects unknown line style ${value}`,()=>{
 expect(()=>parseInput(`portograf: 1\ngroups: {}\nnodes: {}\nclasses: {stub: {line: ${value}}}`)).toThrow('$.classes.stub.line');
});
it('rejects unknown content arrangement',()=>{
 expect(()=>parseInput('portograf: 1\nsheet: {nodeContent: automatic}\ngroups: {}\nnodes: {}')).toThrow('$.sheet.nodeContent');
});
it('uses explicit icons, including an explicit empty icon, before class defaults',async()=>{
 const {resolveNodeIcon}=await import('../src/node-style.js');
 expect(resolveNodeIcon({class:'rr router'})).toBe(resolveNodeIcon({class:'router rr'}));
 expect(resolveNodeIcon({class:'router',icon:'cloud'})).toBe('cloud');
 expect(resolveNodeIcon({class:'router',icon:''})).toBeUndefined();
 expect(resolveNodeIcon({class:'database'})).toBeUndefined();
 for(const name of ['switch','edge','route-reflector'])expect(resolveNodeIcon({class:name})).toBeUndefined();
 expect(resolveNodeIcon({class:'provider router'})).toBe('router');
 expect(resolveNodeIcon({class:'rr provider'})).toBe('server');
 expect(resolveNodeIcon({class:'internet backbone'})).toBe('cloud');
 expect(resolveNodeIcon({class:'backbone internet'})).toBe('router');
});
it('grows for multiline descriptions and exposes their boxes to the collision check',async()=>{
 const input=convertV2(source).document;
 input.nodes.core!.description='A much longer description than the node name\nSecond description line';
 const r=await routeLayout(input,checkLayoutText(input,layout).resolved!);
 const node=r.geometry.nodes.find(n=>n.id==='core')!;
 expect(node.description!.box.w).toBeGreaterThan(node.label.box.w);
 expect(node.box.w).toBeGreaterThan(node.description!.box.w);
 expect(node.description!.box.y+node.description!.box.h).toBeLessThan(node.box.y+node.box.h);
 const {pictureLabelCollisions}=await import('../src/geometry/picture-collisions.js');
 const geometry={...r.geometry,nodes:[node],groups:[]};
 const labelBox={...node.description!.box};
 const collisions=pictureLabelCollisions(input,geometry,{links:[{id:'foreign',link:input.links[0]!,points:[],labelBox,fallback:false,direct:false}],ports:[],dots:[]});
 expect(collisions.some(c=>c.ids.includes('core'))).toBe(true);
});
it('does not import nested selectors, unknown patterns, importance or arbitrary CSS',async()=>{
 const {convertLineCss}=await import('../src/convert-css.js');
 for(const css of ['@media screen {.link-line.stub {stroke-dasharray:2 3}}','.link-line.stub:hover {stroke-dasharray:2 3}', '.link-line.stub {stroke-dasharray:20 30}', '.link-line.stub {stroke-dasharray:2 3 !important}', '.link-line.stub {stroke:url(PRIVATE_VALUE)}']){
  const result=convertLineCss(css);expect(result.classes).toEqual({});expect(result.dropped.length).toBeGreaterThan(0);expect(JSON.stringify(result.dropped)).not.toContain('PRIVATE_VALUE');
 }
});
it('keeps supported CSS source order, including repeated class rules',async()=>{
 const {convertLineCss}=await import('../src/convert-css.js');
 const result=convertLineCss('.link-line.a {stroke-dasharray:2,3;} .link-line.b {stroke-dasharray:6 4;} .link-line.a {stroke-dasharray:none;}');
 expect(Object.keys(result.classes)).toEqual(['b','a']);
 const input=convertV2(source).document;input.classes=result.classes;
 expect(sheetPaint(input).link('a b').dash).toBeUndefined();
});
it('writes the sheet style and the class line styles before the content',()=>{
 const text=stringifyInput(convertV2(source).document);
 expect(text.indexOf('sheet:')).toBeLessThan(text.indexOf('groups:'));
 expect(text.indexOf('classes:')).toBeLessThan(text.indexOf('groups:'));
});
it('keeps classes with different line styles as separate legend entries',async()=>{
 const {makeLegend}=await import('../src/render/legend.js');
 const input=convertV2(source).document;
 const links=makeLegend(input,600,0)!.entries.filter(e=>e.kind==='link').map(e=>e.label);
 expect(links).toEqual(['Stub','Unverified','Default link']);
 delete input.classes;
 expect(makeLegend(input,600,0)!.entries.filter(e=>e.kind==='link').map(e=>e.label)).toEqual(['Stub, Unverified, Default link']);
});
// Node heights of the older tool on this fixture (card): core 50, edge 47, rr 47, router 44, provider 44.
it('keeps card nodes no taller than the older tool, except for port pills',async()=>{
 const input=convertV2(source).document;
 const r=await routeLayout(input,checkLayoutText(input,layout).resolved!);
 const h=Object.fromEntries(r.geometry.nodes.map(n=>[n.id,n.box.h]));
 // core has a turned pill on S; half of it is inside the box, as before this feature (44 without description).
 expect(h).toEqual({core:59,edge:47,rr:47,router:40,provider:40});
 const stacked={...input,sheet:{nodeContent:'stacked' as const}};
 const s=await routeLayout(stacked,checkLayoutText(stacked,layout).resolved!);
 expect(Object.fromEntries(s.geometry.nodes.map(n=>[n.id,n.box.h]))).toEqual({core:91,edge:47,rr:79,router:64,provider:64});
});
