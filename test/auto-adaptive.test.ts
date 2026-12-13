import { expect, it, vi } from 'vitest';
import { adapt, allocation } from '../src/auto/adaptive.js';
import { compose, finishDrawing } from '../src/auto/evaluate.js';
import { center, placeScene } from '../src/auto/place.js';
import { improveCrossings } from '../src/auto/crossing.js';
import { autoLayout, makeNetwork, parseTopology, type Candidate, type Refusal } from '../src/index.js';

const doc=parseTopology('nodes: {left: [a,b], right: [c,d]}\nlinks: [[left.a,right.c],[left.b,right.d]]');
const net=makeNetwork(doc);

function pair(crossed:boolean): Candidate {
  const scene=placeScene(net,n=>Object.fromEntries(n.items.map(({id,w,h},i)=>[id,{x:400*i,y:0,w,h}])),0);
  const [a,b]=scene.pins.filter(p=>p.owner==='right');
  if (crossed) [a!.y,b!.y]=[b!.y,a!.y];
  const pins=new Map(scene.pins.map(p=>[p.id,center(p)]));
  const links=net.links.map(w=>({...w,points:[pins.get(w.from)!,pins.get(w.to)!]}));
  const drawing=compose(net,scene,links);
  const {metrics,errors}=finishDrawing(net,drawing);
  expect(errors).toEqual([]);
  expect(metrics.crossings).toBe(crossed?1:0);
  return {drawing,metrics,engine:'grid',variant:0,selectionCost:metrics.cost};
}

it('allocates additional work only when needed and reduces probe counts on expensive geometry',()=>{
  const clear=pair(false), busy=pair(true);
  expect(allocation(clear)).toEqual({});
  const pressure={...busy,metrics:{...busy.metrics,crowdedBends:8}};
  expect(allocation(pressure).crossing!).toBeGreaterThan(allocation(busy).crossing!);
  const large={...pressure,drawing:{...busy.drawing,links:Array(1000).fill(busy.drawing.links[0])}};
  expect(allocation(large).crossing!).toBeLessThan(allocation(busy).crossing!);
  expect(autoLayout(doc,{fast:true}).work?.adaptive).toBeUndefined();
  expect(autoLayout(doc).work?.adaptive).toEqual({});
});

it('keeps competing proposals independent and stops when the accepted placement clears all crossings',()=>{
  const start=pair(true), before=structuredClone(start);
  const ranked=[start], clear=pair(false), crossing=vi.fn(improveCrossings), joint=vi.fn(()=>undefined);
  const limits=adapt(net,ranked,undefined,[],{regional:()=>clear,joint,crossing});
  expect(joint).toHaveBeenCalledWith(net,start,limits.joint,start.metrics.length);
  expect(crossing).not.toHaveBeenCalled();
  expect(ranked[0]?.revisions).toEqual(['regional']);
  expect(ranked[1]).toEqual(before);
});

it('retains the original and diagnoses invalid or failed probes while trying the next move',()=>{
  const start=pair(true), ranked=[start], refused:Refusal[]=[];
  const broken=pair(false);
  broken.drawing.links.pop();
  adapt(net,ranked,undefined,refused,{
    regional:()=>broken, joint:()=>{throw Error('blocked');}, crossing:improveCrossings,
  });
  expect(refused.map(r=>r.revision)).toEqual(['regional','joint']);
  expect(ranked).toHaveLength(2);
  expect(ranked[1]).toBe(start);
  expect(ranked[0]!.revisions).toEqual(['crossing']);
  expect(ranked[0]!.metrics.crossings).toBe(0);
});

it('keeps a valid but excessively expanded proposal as an alternative',()=>{
  const base=pair(true), wide=pair(false), ranked=[base];
  wide.drawing.canvas.w*=100;
  adapt(net,ranked,undefined,[],{regional:()=>wide});
  expect(ranked[0]).toBe(base);
  expect(ranked[1]!.revisions).toEqual(['regional']);
  expect(ranked[1]!.metrics.area).toBeGreaterThan(wide.metrics.area);
});
