import { readFileSync } from 'node:fs';
import { parse } from '../src/input.js';
import { expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import { autoLayout, evaluate, makeNetwork, renderAutoDrawio, renderAutoSvg,
  restoreAutoLayout, saveAutoLayout } from '../src/auto/index.js';
import { alignLinkLabels, labelArea } from '../src/auto/link-labels.js';
import { labelAngle } from '../src/geometry/link-label.js';
import type { Drawing, Point } from '../src/auto/types.js';

it.each([[1,0,0],[0,2,-90],[1,1,45],[-1,1,-45],[0.000002,40,-90],[100,0.000001,0]] as const)(
  'keeps text upright for (%d,%d) in either direction',(dx,dy,degrees)=>{
    expect(labelAngle(dx,dy)).toBeCloseTo(degrees);
    expect(labelAngle(-dx,-dy)).toBeCloseTo(degrees);
  });

function sample(points:Point[]):Drawing {
  return {canvas:{x:-100,y:-100,w:400,h:400},items:[],pins:[],links:[
    {id:'a',from:'u',to:'v',primary:false,points,
      label:{text:'line',font:9,weight:400,w:32,h:12,lineHeight:12},
      labelBox:{x:52,y:44,w:32,h:12}},
  ]};
}

it('follows the local run beside the label, independent of endpoint order',()=>{
  const points=[{x:0,y:0},{x:100,y:100},{x:240,y:100}];
  const d=sample(points);
  const a=alignLinkLabels(d).links[0]!, b=alignLinkLabels(sample([...points].reverse())).links[0]!;
  expect(a.labelSegment).toBe(0);
  expect(b.labelSegment).toBe(1);
  const box=labelArea(a)!;
  expect(box.rotation).toBe(45);
  expect(labelArea(b)!.rotation).toBe(45);
  expect(box.x).toBeCloseTo(labelArea(b)!.x);
  expect(a.labelBox!.w).toBeCloseTo((32+12)/Math.SQRT2);
  expect(d.links[0]!.labelSegment).toBeUndefined();
});

it('switches sides to keep clear of an unrelated wire and a group rim',()=>{
  for (const frame of [false,true]) {
    const d=sample([{x:50,y:0},{x:50,y:100}]);
    if (frame) d.items.push({id:'group',kind:'group',x:60,y:-40,w:100,h:200,margin:0,
      title:d.links[0]!.label!,titleBox:{x:70,y:-30,w:32,h:12}});
    else d.links.push({id:'other',primary:false,from:'m',to:'n',points:[{x:60,y:0},{x:60,y:100}]});
    const result=alignLinkLabels(d).links[0]!;
    expect(result.labelSegment).toBe(0);
    expect(result.labelBox!.x+result.labelBox!.w).toBeLessThan(50);
  }
});

it('retains the safe original when the run is too short or degenerate',()=>{
  const d=sample([{x:50,y:40},{x:50,y:40},{x:50,y:60}]);
  expect(alignLinkLabels(d)).toBe(d);
});

const vertical=parse(readFileSync('goldens/synthetic/a-vertical-link-label-reads-bottom-to-top.yaml','utf8'));
it('stores and checks rotated bounds, with editable, bound draw.io text and byte-identical replay',()=>{
  const d=autoLayout(vertical).recommended.drawing;
  const wire=d.links[0]!;
  expect(wire.labelSegment).toBe(0);
  expect(wire.labelBox).toMatchObject({w:wire.label!.h,h:wire.label!.w});
  expect(evaluate(makeNetwork(vertical),d).errors).toEqual([]);
  const svg=renderAutoSvg(d);
  expect(svg).toMatch(/class="pg-cable-label" data-pg-kind="link-label" data-cable="named" transform="rotate\(-90 /);
  const xml=renderAutoDrawio(d);
  const cells=Array.from(new DOMParser().parseFromString(xml,'text/xml').getElementsByTagName('object'));
  const child=cells.find(c=>c.getAttribute('pg-kind')==='link-label')!;
  expect(child.getAttribute('pg-of')).toBe('named');
  expect(child.getAttribute('label')).toBe('Hello');
  const cell=child.getElementsByTagName('mxCell')[0]!;
  expect(cell.getAttribute('parent')).toBe('pg-link~named');
  expect(cell.getAttribute('style')).toContain('rotation=-90;');
  expect(cells.filter(c=>c.getAttribute('label')==='Hello')).toHaveLength(1);
  const restored=restoreAutoLayout(vertical,saveAutoLayout(vertical,d));
  expect(renderAutoSvg(restored)).toBe(svg);
  expect(renderAutoDrawio(restored)).toBe(xml);
  wire.labelBox!.w++;
  expect(()=>saveAutoLayout(vertical,d)).toThrow(/Invalid label segment/);
  wire.labelSegment=20;
  expect(()=>renderAutoSvg(d)).toThrow(/invalid label segment/);
});

it('leaves old drawings with horizontal labels unchanged at replay',()=>{
  const d=structuredClone(autoLayout(vertical).recommended.drawing);
  const w=d.links[0]!,r=w.labelBox!,c=w.label!;
  delete w.labelSegment;
  w.labelBox={x:r.x+(r.w-c.w)/2,y:r.y+(r.h-c.h)/2,w:c.w,h:c.h};
  const restored=restoreAutoLayout(vertical,saveAutoLayout(vertical,d));
  expect(renderAutoSvg(restored)).not.toContain('transform="rotate(');
  expect(renderAutoDrawio(restored)).not.toContain('pg-kind="link-label"');
});
