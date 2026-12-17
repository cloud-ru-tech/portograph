import { expect, it } from 'vitest';
import { makeNetwork, parseTopology } from '../src/index.js';
import { angularCables, spread } from '../src/auto/angular.js';
import { compose, evaluate, finishDrawing } from '../src/auto/evaluate.js';
import { placeGrid } from '../src/auto/grid.js';
import { placeScene } from '../src/auto/place.js';
import { adapt } from '../src/auto/adaptive.js';
import { reviseBlockChords, orderedRoutes } from '../src/auto/block-chords.js';
import { blockWork } from '../src/auto/blocks.js';
import { orderForSearch } from '../src/auto/order.js';
import type { Candidate } from '../src/auto/ranking.js';
import { improveRegional } from '../src/auto/regional.js';
import type { Network } from '../src/auto/types.js';

// A loose but valid starting drawing, independent of finalist search.
function baseline(net:Network,scale=4) {
  const scene=spread(placeScene(net,placeGrid,0),scale);
  const drawing=compose(net,scene,angularCables(net,scene));
  const {errors,metrics}=finishDrawing(net,drawing,true);
  expect(errors).toEqual([]);
  return {drawing,metrics};
}

it('reconnects parallel labeled cables on a framed fan without moving outside devices',()=>{
  const net=makeNetwork(parseTopology(`groups: {g: {}}
nodes:
  h: {group: g, ports: [a,b,c,d,p,q]}
  a: {group: g}
  b: {group: g}
  c: {group: g}
  d: {group: g}
  u: [x,y,z]
  v: []
links: [[h.a,a],[h.b,b],[h.c,c],[h.d,d],[h.p,u.x,{label: primary}],[h.q,u.y,{label: backup}],[u.z,v]]`));
  const base=baseline(net);
  const original=structuredClone({net,base});
  expect(improveRegional(net,base,0)).toBeUndefined();
  const result=improveRegional(net,base,8)!;
  expect(result).toBeDefined();
  expect(orderedRoutes({...result,engine:'grid',variant:0,revisions:['regional']})).toBe(false);
  expect(result.metrics.cost).toBeLessThan(base.metrics.cost);
  expect(evaluate(net,result.drawing)).toEqual({errors:[],metrics:result.metrics});
  expect(result.drawing.links.filter(l=>l.labelBox)).toHaveLength(2);
  expect(result.drawing.items.find(b=>b.id==='u')).toEqual(base.drawing.items.find(b=>b.id==='u'));
  expect(improveRegional(net,base,8)).toEqual(result);
  expect({net,base}).toEqual(original);
});

it('keeps unused terminals idle in a near-complete bank and exports only real wires',()=>{
  const hubs=['a','b','c'];
  const leaves=['p','q','r','s'];
  const links=hubs.flatMap(h=>leaves.map(l=>'['+h+'.'+l+','+l+'.'+h+']')).slice(1);
  const net=makeNetwork(parseTopology(`groups: {rack: {}}
nodes:
  a: [p,q,r,s,u]
  b: [p,q,r,s]
  c: [p,q,r,s]
  p: {group: rack, ports: [a,b,c]}
  q: {group: rack, ports: [a,b,c]}
  r: [a,b,c]
  s: [a,b,c]
  u: []
  v: []
links: [${links.join(',')},[a.u,u],[u,v]]`));
  const base=baseline(net);
  const result=improveRegional(net,base,2)!;
  expect(result).toBeDefined();
  expect(evaluate(net,result.drawing)).toEqual({errors:[],metrics:result.metrics});
  expect(result.drawing.pins.filter(p=>!p.active).map(p=>p.id).sort()).toEqual(['a.p','p.a']);
  expect(result.drawing.links).toHaveLength(net.links.length);
});

it('keeps the fabric arms of an accepted region after port ordering',()=>{
  const hubs=[...'abcdef'],leaves=[...'lmnopqr'];
  const nodes=Object.fromEntries([...hubs,...leaves,'z','zz'].map(id=>[id,{label:'NODE-'+id+'-ext'}]));
  const links=hubs.flatMap(h=>leaves.map(l=>[h,l]));
  links.push(['a','z'],['z','zz']);
  const net=orderForSearch(makeNetwork(parseTopology(JSON.stringify({nodes,links}))));
  const ranked:Candidate[]=[{...baseline(net,5),engine:'grid',variant:0}];
  adapt(net,ranked,undefined,[]);
  const leader=ranked[0]!,work=blockWork();
  expect(leader.revisions).toEqual(['regional','port-order']);
  expect(leader.metrics.crossings).toBe(54);
  reviseBlockChords(net,ranked,[],work);
  expect(work).toMatchObject({ordered:true,attempts:0,changed:0});
  expect(ranked[0]).toBe(leader);
});
