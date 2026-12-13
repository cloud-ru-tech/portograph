import { expect, it } from 'vitest';
import { adapt, borderOnly } from '../src/auto/adaptive.js';
import { compose, evaluate } from '../src/auto/evaluate.js';
import { improveFrameRoutes } from '../src/auto/frame-routes.js';
import { center, placeScene } from '../src/auto/place.js';
import { makeNetwork, parseTopology, type Candidate } from '../src/auto/index.js';
import type { Drawing, Network, Placement, Point } from '../src/auto/types.js';

function candidate(net:Network,drawing:Drawing):Candidate {
  const {metrics,errors}=evaluate(net,drawing);
  expect(errors).toEqual([]);
  return {drawing,metrics,engine:'grid',variant:0,selectionCost:metrics.cost};
}

const g={x:0,y:0,w:240,h:250};
const above={x:180,y:-100,w:120,h:40};
const below={...above,y:330};

it('opens a pair of through lanes around a frame when a single move would cross a neighbor',()=>{
  const net=makeNetwork(parseTopology(`groups: {g: {}}
nodes: {a: {}, b: {}, inner: {group: g}}
links: [[a,b],[a,b]]`));
  const boxes={g,inner:{x:120,y:70,w:115,h:140},a:above,b:below};
  const scene=placeScene(net,()=>boxes,0);
  const links=net.links.map((link,i)=>{
    const point=(id:string)=>{
      const p=scene.pins.find(pin=>pin.id===id)!;
      p.x=(i?247:232)-p.w/2;
      return center(p);
    };
    return {...link,points:[point(link.from),i?{x:246,y:260}:{x:242,y:130},point(link.to)]};
  });
  const base=candidate(net,compose(net,scene,links)), before=structuredClone(base);
  const revised=improveFrameRoutes(net,base)!;
  expect(base).toEqual(before);
  expect(revised.drawing.pins).toEqual(scene.pins);
  for (const w of revised.drawing.links) {
    const turns=w.points.slice(1,-1);
    expect(turns).toHaveLength(2);
    expect(turns[0]!.x).toBe(turns[1]!.x);
    expect(turns[0]!.x).toBeGreaterThanOrEqual(g.w+6);
    expect(turns[0]!.y).toBeLessThan(0);
    expect(turns[1]!.y).toBeGreaterThan(g.h);
  }
  expect(revised.metrics.crossings).toBe(0);
  expect(evaluate(net,revised.drawing)).toEqual({errors:[],metrics:revised.metrics});
});

it('fits the frame around a labelled return without moving the label or the cable',()=>{
  const net=makeNetwork(parseTopology(`groups: {g: {}}
nodes: {a: {group: g}, b: {group: g}}
links: [[a,b,{label: return}]]`));
  const boxes={g,a:{x:20,y:160,w:60,h:40},b:{x:160,y:160,w:60,h:40}};
  const scene=placeScene(net,()=>boxes,0);
  const link=net.links[0]!, {w,h}=link.label!;
  const point=(id:string)=>center(scene.pins.find(p=>p.id===id)!);
  const points=[point(link.from),{x:100,y:247},{x:140,y:252},point(link.to)];
  const labelBox={x:120-w/2,y:256,w,h};
  const base=candidate(net,compose(net,scene,[{...link,points,labelBox}]));
  const result=improveFrameRoutes(net,base)!;
  const frame=result.drawing.items.find(b=>b.id==='g')!;
  expect(frame.y+frame.h).toBeGreaterThan(labelBox.y+labelBox.h);
  expect(result.drawing.links).toEqual(base.drawing.links);
  expect(result.drawing.pins).toEqual(base.drawing.pins);
});

function pass(boxes:Placement,via:Point[],origin='a') {
  const net=makeNetwork(parseTopology(`groups: {g: {}}
nodes: {a: {}, b: {}}
links: [[${origin},b]]`));
  const scene=placeScene(net,()=>boxes,0);
  const link=net.links[0]!;
  const point=(id:string)=>center(scene.pins.find(p=>p.id===id)!);
  const points=[point(link.from),...via,point(link.to)];
  const base=candidate(net,compose(net,scene,[{...link,points}]));
  const ranked=[base];
  adapt(net,ranked,undefined,[],borderOnly);
  return {ranked,base};
}

it('moves the full square run and keeps the original as an alternative',()=>{
  const {ranked,base}=pass({g,a:above,b:below},[{x:242,y:-30},{x:242,y:130},{x:242,y:280}]);
  expect(ranked[0]?.revisions).toEqual(['frame-routes']);
  expect(ranked[1]).toBe(base);
  const turns=ranked[0]!.drawing.links[0]!.points.slice(1,-1);
  expect(new Set(turns.map(p=>p.x)).size).toBe(1);
  expect(Math.abs(turns[0]!.x-g.w)).toBeGreaterThanOrEqual(6);
});

it('does not open a new cut through a group to shorten a near tangent',()=>{
  const {ranked}=pass({g,a:above,b:below},[{x:248,y:-30},{x:242,y:120},{x:248,y:280}]);
  const turns=ranked[0]!.drawing.links[0]!.points.slice(1,-1);
  expect(turns.every(p=>p.x>=g.w+6)).toBe(true);
});

it('leaves through crossings and explicit frame terminals alone',()=>{
  for(const [origin,via] of [['a',[]],['g',[{x:238,y:252}]]] as const) {
    const {ranked,base}=pass({g,a:above,b:below},[...via],origin);
    expect(ranked).toEqual([base]);
  }
});
