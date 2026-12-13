import { expect, it } from 'vitest';
import { adapt } from '../src/auto/adaptive.js';
import { improveCompact, improveMatrix } from '../src/auto/compact.js';
import { improveShortcuts } from '../src/auto/crossing.js';
import { compose, evaluate, finishDrawing } from '../src/auto/evaluate.js';
import { fabricTrials } from '../src/auto/fabric.js';
import { center, placeScene } from '../src/auto/place.js';
import { makeNetwork, parseTopology, type Candidate } from '../src/index.js';

function bank(upper:number,lower:number) {
  const x=Array.from({length:upper},(_,i)=>'violet'+i);
  const y=Array.from({length:lower},(_,i)=>'amber'+i);
  const nodes=Object.fromEntries([...x,...y].map(id=>[id,{group:x.includes(id)?'one':'two'}]));
  const links=x.flatMap((a,i)=>y.map((b,j)=>(i+j)%2?[a,b]:[b,a]));
  return makeNetwork(parseTopology(JSON.stringify({groups:{all:{},one:{parent:'all'},two:{parent:'all'}},nodes,links})));
}

it('turns a dense cut into separated right angles without changing the nesting or cable identities',()=>{
  const net=bank(7,21);
  const trial=fabricTrials(net).find(t=>t.horizontal && t.bands===2)!;
  const drawing=trial.draw(1,'fork');
  const {metrics,errors}=finishDrawing(net,drawing);
  expect(errors).toEqual([]);
  const base:Candidate={engine:'grid',variant:0,drawing,metrics,fabric:trial.layout(1,'fork')};
  const before=structuredClone(base);
  const ranked=[base];
  expect(adapt(net,ranked,undefined,[],{matrix:improveMatrix})).toEqual({matrix:1});
  const winner=ranked[0]!;
  expect(winner.revisions).toEqual(['matrix']);
  expect(winner.metrics).toMatchObject({crossings:metrics.crossings,crowdedBends:0,shallowCrossings:0});
  expect(winner.metrics.length).toBeLessThan(metrics.length);
  expect(winner.drawing.links.every(w=>w.points.length===3)).toBe(true);
  expect(evaluate(net,winner.drawing).errors).toEqual([]);
  expect(ranked[1]).toEqual(before);
});

function line() {
  const net=makeNetwork(parseTopology('nodes: {left: [xx], right: [yy]}\nlinks: [[left.xx,right.yy]]'));
  const scene=placeScene(net,n=>Object.fromEntries(n.items.map(({id,w,h},i)=>[id,{x:600*i,y:0,w,h}])),0);
  const [a,b]=scene.pins.map(center);
  const wire={...net.links[0]!,points:[a!,{x:a!.x+100,y:a!.y+80},{x:b!.x-100,y:b!.y+80},b!]};
  const drawing=compose(net,scene,[wire]);
  const {metrics,errors}=finishDrawing(net,drawing);
  expect(errors).toEqual([]);
  return {net,base:{drawing,metrics}};
}

it('shortens a detour without altering the input or the measured named ports',()=>{
  const {net,base}=line();
  const original=structuredClone(base);
  const result=improveShortcuts(net,base)!;
  expect(result.metrics.bends).toBe(0);
  expect(result.drawing.pins).toEqual(base.drawing.pins);
  expect(evaluate(net,result.drawing).errors).toEqual([]);
  expect(base).toEqual(original);
});

it('stops compression when it recovers a small increase and retains space for measured objects',()=>{
  const {net,base}=line();
  const original=structuredClone(base);
  const mild=improveCompact(net,base,8,base.metrics.length-1)!;
  const stronger=improveCompact(net,base,8)!;
  expect(stronger.metrics.length).toBeLessThan(mild.metrics.length);
  expect(mild.metrics.length).toBeLessThan(base.metrics.length);
  for (const result of [mild,stronger]) {
    expect(result.drawing.pins.map(p=>[p.w,p.h])).toEqual(base.drawing.pins.map(p=>[p.w,p.h]));
    expect(evaluate(net,result.drawing)).toEqual({errors:[],metrics:result.metrics});
  }
  expect(base).toEqual(original);
});

it('keeps a longer matrix for an irregular bank available without forcing it to win',()=>{
  const net=bank(6,14);
  const trial=fabricTrials(net).find(t=>t.horizontal && t.bands===2)!;
  const drawing=trial.draw(1,'fork');
  // Preserve the idle ports left behind after an edit.
  const removed=drawing.links.pop()!;
  net.links=net.links.filter(w=>w.id!==removed.id);
  for (const p of [...net.pins,...drawing.pins])
    if (p.id===removed.from || p.id===removed.to) p.active=false;
  // A measured cable label needs a new seat when the diagonal disappears.
  const labelled=drawing.links[0]!;
  const label={text:'via',w:20,h:14,font:10,lineHeight:12,weight:400 as const};
  const u=labelled.points[0]!,v=labelled.points[1]!;
  net.links.find(w=>w.id===labelled.id)!.label=label;
  labelled.label=label;
  labelled.labelBox={x:(u.x+v.x)/2-10,y:(u.y+v.y)/2-7,w:20,h:14};
  const {metrics,errors}=finishDrawing(net,drawing);
  expect(errors).toEqual([]);
  const base:Candidate={engine:'grid',strategy:'dense',variant:0,drawing,metrics};
  const all=[base];
  adapt(net,all,undefined,[],{matrix:improveMatrix});
  expect(all[1]!.revisions).toEqual(['matrix']);
  expect(all[1]!.metrics.shallowCrossings).toBe(0);
  expect(all[1]!.drawing.links[0]!.labelBox).toBeDefined();
  expect(all[1]!.metrics.length).toBeGreaterThan(metrics.length);
  expect(all[0]!.metrics.length).toBeLessThanOrEqual(metrics.length);
  for (const c of all) expect(evaluate(net,c.drawing).errors).toEqual([]);
});
