import { directLines } from '../src/auto/direct-lines.js';
import { compose } from '../src/auto/evaluate.js';
import { center, placeScene } from '../src/auto/place.js';
import type { Candidate } from '../src/auto/ranking.js';
import type { Face } from '../src/auto/types.js';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parse } from '../src/input.js';
import { autoLayout, evaluate, makeNetwork, renderAutoDrawio, renderAutoSvg, restoreAutoLayout, saveAutoLayout } from '../src/auto/index.js';
import { seatChords } from '../src/auto/block-chords.js';

const read=(name:string)=>parse(readFileSync('goldens/synthetic/'+name+'.yaml','utf8'));

it('requires both the group halo and a single segment behind it, including on replay',()=>{
  const doc=read('a-chord-can-pass-behind-a-group-title'),net=makeNetwork(doc);
  const base=autoLayout(doc).recommended.drawing;
  const ids=net.links.map(w=>w.id);
  const drawing=seatChords(base,ids,new Set(ids),'y')!;
  const frame=drawing.items.find(b=>b.kind==='group')!;
  delete frame.titleHalo;
  expect(evaluate(net,drawing).errors).toContainEqual(expect.stringContaining('crosses text garden'));
  frame.titleHalo=true;
  expect(evaluate(net,drawing).errors).toEqual([]);
  const restored=restoreAutoLayout(doc,saveAutoLayout(doc,drawing));
  expect(renderAutoSvg(restored)).toContain('paint-order="stroke"');
  expect(renderAutoDrawio(restored)).toContain('pg-kind="group-title"');
  for(const w of drawing.links) {
    const [a,b]=w.points;
    w.points.splice(1,0,{x:(a!.x+b!.x)/2+1,y:(a!.y+b!.y)/2});
  }
  expect(()=>saveAutoLayout(doc,drawing)).toThrow(/crosses text garden/);
});

it('reseats an entire bank without moving bodies and replays the extra crossings',()=>{
  const doc=read('a-block-reseats-straight-members-for-direct-lines');
  const {recommended:next,alternatives,work}=autoLayout(doc),base=alternatives[0]!;
  expect(next.revisions?.at(-1)).toBe('direct-lines');
  expect(next.drawing.items.map(({x,y,w,h})=>[x,y,w,h])).toEqual(base.drawing.items.map(({x,y,w,h})=>[x,y,w,h]));
  expect(next.drawing.links.every(w=>w.points.length===2)).toBe(true);
  expect(next.metrics.crossings).toBeGreaterThan(base.metrics.crossings);
  expect(next.metrics.bends).toBe(0);
  expect(work!.direct!.changed).toBeGreaterThan(0);
  const reversed=autoLayout({...doc,links:doc.links.slice().reverse(),nodes:Object.fromEntries(Object.entries(doc.nodes).reverse())});
  expect(reversed.recommended.drawing).toEqual(next.drawing);
  expect(restoreAutoLayout(doc,saveAutoLayout(doc,next.drawing))).toEqual(next.drawing);
});

it('keeps named terminals fixed and puts the foreign label over a single segment',()=>{
  const doc=read('a-ported-chord-passes-under-another-links-label'),net=makeNetwork(doc);
  const positions:Record<string,[number,number,Face]>={
    east:[240,0,'W'],west:[-240,0,'E'],pine:[0,-120,'S'],ash:[0,120,'N'],
  };
  const plan=new Map(net.pins.map(p=>[p.id,{side:positions[p.owner]![2],order:0}]));
  const {items,pins}=placeScene(net,n=>Object.fromEntries(n.items.map(b=>{
    const [x,y]=positions[b.id]!;
    return [b.id,{x:x-b.w/2,y:y-b.h/2,w:b.w,h:b.h}];
  })),0,false,undefined,plan);
  const point=(id:string)=>center(pins.find(t=>t.id===id)!);
  const links=net.links.map(l=>({...l,points:[point(l.from),...(l.label?[]:[{x:100,y:60},{x:-100,y:60}]),point(l.to)],
    labelBox:l.label?{x:-l.label.w/2,y:-l.label.h/2,w:l.label.w,h:l.label.h}:undefined}));
  const drawing=compose(net,{items,pins},links),{errors,metrics}=evaluate(net,drawing);
  expect(errors).toEqual([]);
  const base:Candidate={engine:'grid',variant:0,drawing,metrics},ranked=[base];
  const initial=JSON.stringify(base);
  expect(directLines(net,ranked,[]).changed).toBe(1);
  const next=ranked[0]!.drawing;
  expect(JSON.stringify(base)).toBe(initial);
  expect(next.pins).toEqual(pins);
  expect(next.links.find(w=>w.id==='signal')!.points).toHaveLength(2);
  expect(evaluate(net,next).errors).toEqual([]);
  expect(renderAutoSvg(next)).toContain('pg-cable-chip');
  delete next.links.find(w=>w.id==='signal')!.underLabels;
  expect(evaluate(net,next).errors).toContain('Link signal crosses link feed');
});
