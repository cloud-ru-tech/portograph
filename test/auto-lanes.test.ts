import { it, expect } from 'vitest';
import { makeNetwork, parseTopology } from '../src/index.js';
import { compose, evaluate } from '../src/auto/evaluate.js';
import { center, placeScene } from '../src/auto/place.js';
import { clearanceDebt, improveClearance } from '../src/auto/clearance.js';

// Opposite directions along a narrow channel, with a third cable crossing both.
function channel(gap:number) {
  const net=makeNetwork(parseTopology(`nodes: {a: [], b: [], c: [], d: [], e: [], f: []}
links: [[a,b],[d,c],[e,f]]`));
  const scene=placeScene(net,n=>Object.fromEntries(n.items.map(({id,w,h},i)=>
    [id,{x:i<4?(i%2)*400:200,y:i<4?(i<2?0:160):i===4?-160:320,w,h}])),0);
  const pins=new Map(scene.pins.map(p=>[p.id,center(p)]));
  const links=net.links.map((l,i)=>{
    const a=pins.get(l.from)!, b=pins.get(l.to)!, y=100+gap*i;
    const x=i?320:90, end=i?120:350;
    return {...l,trace:5,points:i===2?[a,b]:[a,{x,y:a.y},{x,y},{x:end,y},{x:end,y:b.y},b]};
  });
  const drawing=compose(net,scene,links);
  const {metrics,errors}=evaluate(net,drawing);
  expect(errors).toEqual([]);
  return {net,base:{drawing,metrics}};
}

it.each([2,4])('opens a %i px gap without penalizing separate crossings',gap=>{
  const {net,base}=channel(gap);
  const original=structuredClone(base);
  expect(base.metrics.crossings).toBe(2);
  expect(base.metrics.crowdedBends).toBe(gap===2?2:0);
  expect(clearanceDebt(base.drawing)).toBeGreaterThan(0);
  expect(improveClearance(net,base,0)).toBeUndefined();
  const next=improveClearance(net,base,8)!;
  expect(evaluate(net,next.drawing)).toEqual({errors:[],metrics:next.metrics});
  expect(next.metrics.crossings).toBe(2);
  expect(next.metrics.crowdedBends).toBe(0);
  expect(next.metrics.bends).toBe(base.metrics.bends);
  expect(clearanceDebt(next.drawing)).toBe(0);
  expect(next.drawing.links.every(w=>w.trace!==5)).toBe(true);
  expect(next.drawing.pins).toEqual(base.drawing.pins);
  expect(next.drawing.items).toEqual(base.drawing.items);
  expect(improveClearance(net,base,8)).toEqual(next);
  expect(improveClearance(net,next,8)).toBeUndefined();
  expect(base).toEqual(original);
});

it('ignores shallow crossings, terminal ink and shared exits',()=>{
  const {base:{drawing:d}}=channel(8);
  const [a,b]=d.links;
  const first={...a!,points:[{x:0,y:0},{x:100,y:0}]};
  const second={...b!,points:[{x:0,y:-2},{x:100,y:2}]};
  const sample={...d,pins:[],links:[first,second]};
  expect(clearanceDebt(sample)).toBe(0);
  second.points=[{x:0,y:2},{x:100,y:2}];
  expect(clearanceDebt(sample)).toBeGreaterThan(0);
  const pin={...d.pins[0]!,id:first.from,x:-95,y:-5,w:190,h:10};
  expect(clearanceDebt({...sample,pins:[pin]})).toBe(0);
  second.from=first.from;
  second.points[0]={x:0,y:0};
  expect(clearanceDebt({...sample,pins:[{...pin,x:-5,w:10}]})).toBe(0);
});

it('opens several independent gaps in a single dense validation',()=>{
  const {base:{drawing:d}}=channel(2);
  const copies=Array.from({length:74},(_,i)=>i);
  const items=copies.flatMap(i=>d.items.map(b=>({...b,id:i+'-'+b.id,x:b.x+600*i,
    titleBox:{...b.titleBox,x:b.titleBox.x+600*i}})));
  const pins=copies.flatMap(i=>d.pins.map(p=>({...p,id:i+'-'+p.id,owner:i+'-'+p.owner,x:p.x+600*i})));
  const links=copies.flatMap(i=>d.links.map(w=>({...w,id:i+'-'+w.id,from:i+'-'+w.from,to:i+'-'+w.to,
    points:w.points.map(p=>({...p,x:p.x+600*i}))})));
  const net={items,pins,links,peers:[]};
  const drawing=compose(net,{items,pins},links);
  const {metrics,errors}=evaluate(net,drawing);
  expect(errors).toEqual([]);
  const next=improveClearance(net,{drawing,metrics},1)!;
  expect(evaluate(net,next.drawing)).toEqual({errors:[],metrics:next.metrics});
  expect(next.metrics.crossings).toBe(metrics.crossings);
  expect(next.metrics.crowdedBends).toBeLessThan(metrics.crowdedBends-2);
});
