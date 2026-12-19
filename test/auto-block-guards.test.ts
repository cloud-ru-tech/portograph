import { expect, it } from 'vitest';
import { parse } from '../src/input.js';
import { makeNetwork, type Candidate, type Network, type Wire } from '../src/auto/index.js';
import { adapt } from '../src/auto/adaptive.js';
import { orderForSearch } from '../src/auto/order.js';
import { shapeWork } from '../src/auto/shape.js';
import { blockWork, detectBlocks } from '../src/auto/blocks.js';
import { labelSpot } from '../src/auto/angular.js';
import { alignLinkLabels } from '../src/auto/link-labels.js';
import { detourWork, keepsClearance } from '../src/auto/detour.js';
import { smoothCables } from '../src/auto/smooth.js';
import { improveBlockChords, reviseBlockChords } from '../src/auto/block-chords.js';
import { compose, evaluate, finishDrawing } from '../src/auto/evaluate.js';
import { center } from '../src/auto/place.js';
import { closeRuns } from '../src/auto/end-shape.js';
import { detourScene } from '../src/auto/detour-scene.js';
import type { Face, Pin, Point } from '../src/auto/types.js';

// Fix the placement so that these tests isolate chord admission.
function fixture(net:Network,centres:Record<string,[number,number,Face]>,height:number|((id:string)=>number),
  offset:(p:Pin)=>number,elbows:Record<string,Point[]>) {
  const size=(id:string)=>typeof height==='number'?height:height(id);
  const items=net.items.map(n=>{
    const [x,y]=centres[n.id]!,h=size(n.id);
    const titleBox={x:x-n.title.w/2,y:y-n.title.h/2,w:n.title.w,h:n.title.h};
    return {...n,x:x-24,y:y-h/2,w:48,h,titleBox};
  });
  const pins=net.pins.map(p=>{
    const [x,y,side]=centres[p.owner]!;
    return {...p,side,x:x+(side==='E'?24:side==='W'?-24:0)-p.w/2,
      y:y+(side==='S'?size(p.owner)/2:offset(p))-p.h/2};
  });
  const point=(id:string)=>center(pins.find(p=>p.id===id)!);
  const links:Wire[]=net.links.map(l=>({...l,points:[point(l.from),...elbows[l.id]??[],point(l.to)]}));
  for(const w of links) if(w.label) w.labelBox=labelSpot(w.label,w.points,()=>true);
  const drawing=compose(net,{items,pins},links);
  const {metrics,errors}=evaluate(net,drawing);
  expect(errors).toEqual([]);
  const base:Candidate={engine:'grid',variant:0,drawing,metrics};
  const work=blockWork(),next=improveBlockChords(net,base,detectBlocks(net),work,[]);
  if(next) expect(evaluate(net,next.drawing).errors).toEqual([]);
  return {drawing,next,work,base};
}

it.each([-4,-4.25])('measures a 200 px parallel run at centre offset %s px',y=>{
  const net=makeNetwork(parse(`nodes: {a: [p,q], b: [p,q], x: [p,q], y: [p,q], u: [p], v: [p]}
links: [[a.p,x.p],[a.q,y.q],[b.q,x.q],[b.p,y.p],[u.p,v.p]]`));
  const {drawing,next,work}=fixture(net,{
    a:[-24,0,'E'],b:[-24,150,'E'],x:[424,0,'W'],y:[424,150,'W'],u:[100,-166,'S'],v:[300,-166,'S'],
  },72,p=>p.id.endsWith('q')?('ax'.includes(p.owner)?22:-22):0,{
    'a.p~x.p':[{x:200,y:-80}],'u.p~v.p':[{x:100,y},{x:300,y}],
  });
  const w=drawing.links.find(l=>l.from==='a.p')!;
  const chord={...w,points:[w.points[0]!,w.points.at(-1)!]};
  const trial={...drawing,links:drawing.links.map(l=>l===w?chord:l)};
  expect(evaluate(net,trial).errors).toEqual([]);
  function near(d:typeof drawing,wire:Wire) {
    const scene=detourScene(d),a=scene.pins.get(wire.from)!,b=scene.pins.get(wire.to)!;
    return closeRuns(wire,a,b,scene)(wire,a,b).get('u.p~v.p');
  }
  expect(near(drawing,w)).toBeUndefined();
  if(y===-4) {
    expect(near(trial,chord)).toEqual({length:200,overlap:0});
    expect(next).toBeUndefined();
    expect(work.guarded).toBe(1);
  } else {
    expect(near(trial,chord)).toBeUndefined();
    expect(next).toBeDefined();
  }
});

it.each([[1,false],[-1,false],[1,true],[-1,true]] as const)(
  'keeps a moved seat beyond both inverted fixed seats, reflection %i reverse %s',(sign,reverse)=>{
    const links=['a','b'].flatMap(u=>['x','y','z'].map(v=>reverse?[v,u]:[u,v]));
    const net=makeNetwork(parse(JSON.stringify({nodes:{a:{},b:{},x:{},y:{},z:{}},links})));
    const moved=reverse?'z~a':'a~z';
    const {drawing,next}=fixture(net,{
      a:[-24,0,'E'],b:[-24,350*sign,'E'],x:[524,-215*sign,'W'],y:[524,0,'W'],z:[524,215*sign,'W'],
    },180,p=>{
      const w=net.links.find(l=>l.from===p.id || l.to===p.id)!;
      const far=net.pins.find(q=>q.id===(p.id===w.from?w.to:w.from))!.owner;
      if(far==='a' || far==='b') return sign*(far==='a'?-15:15);
      return sign*(p.owner==='a'?[60,-25,75]:[-40,0,40])['xyz'.indexOf(far)]!;
    },{[moved]:[{x:210,y:110*sign}]});
    expect(next).toBeDefined();
    const result=next!.drawing.links.find(l=>l.id===moved)!;
    expect(result.points).toHaveLength(2);
    expect(sign*result.points[reverse?1:0]!.y).toBeGreaterThan(60);
    expect(next!.metrics.crossings).toBe(4);
    for(const w of drawing.links) if(w.id!==moved) {
      expect(next!.drawing.links.find(l=>l.id===w.id)!.points).toEqual(w.points);
    }
  });

it('keeps the rounded turn that appears when the final caption moves',()=>{
  const net=makeNetwork(parse(`nodes: {a: [p,q], b: [p,q], x: [p,q], y: [p,q], u: [p], v: [p], g: [p], h: [p]}
links: [[a.p,x.p],[a.q,y.q],[b.q,x.q],[b.p,y.p],[u.p,v.p],[h.p,g.p,{label: test}]]`));
  const {base,next}=fixture(net,{
    a:[-24,0,'E'],b:[-24,300,'E'],x:[424,0,'W'],y:[424,300,'W'],
    u:[100,-166,'S'],v:[300,-166,'S'],g:[100,28,'E'],h:[300,24,'W'],
  },id=>'abxy'.includes(id)?240:36,p=>{
    if('gh'.includes(p.owner)) return -5;
    return p.id.endsWith('q')?('ax'.includes(p.owner)?100:-100):0;
  },{'a.p~x.p':[{x:200,y:-80}],'u.p~v.p':[{x:200,y:3}]});
  expect(keepsClearance(base.drawing,next!.drawing,[])).toBe(true);
  const before=alignLinkLabels(base.drawing),after=alignLinkLabels(next!.drawing);
  for(const d of [before,after]) expect(evaluate(net,d).errors).toEqual([]);
  const rounded=(d:typeof before)=>smoothCables(d).has(d.links.find(l=>l.id==='u.p~v.p')!);
  expect(rounded(before)).toBe(true);
  expect(rounded(after)).toBe(false);
  const ranked=[base],work=blockWork(),original=structuredClone(base);
  reviseBlockChords(net,ranked,[],work);
  expect(ranked).toHaveLength(1);
  expect(ranked[0]).toEqual(original);
  expect(work).toMatchObject({guarded:1,changed:0});
});

// The long excursion selects detour. The short glancing return selects
// only shape. In both cases an unrelated caption masks the loss of a curve.
it.each(['detour','shape'] as const)('checks the final captions before accepting a %s pass',revision=>{
  const net=orderForSearch(makeNetwork(parse(`sheet: {aspect: "1:2"}
nodes: {j: {}, a: [p,q], b: [p,q], x: [p,q], y: [p,q], u: [p], v: [p], g: [p], h: [p]}
links: [[a.p,x.p],[a.q,y.q],[b.q,x.q],[b.p,y.p],[u.p,v.p,{label: u}],[h.p,g.p,{label: test}]]`)));
  const hook=revision==='shape';
  const {base}=fixture(net,{
    j:[200,99,'S'],a:[-24,0,'E'],b:[-24,410,'E'],x:[424,0,'W'],y:[424,410,'W'],
    u:[100,-166,'S'],v:[300,-166,'S'],g:[100,28,'E'],h:[300,24,'W'],
  },id=>'abxy'.includes(id)?240:id==='j'?120:36,p=>{
    if(hook && p.id==='a.p') return -1;
    if('gh'.includes(p.owner)) return -5;
    return p.id.endsWith('q')?('ax'.includes(p.owner)?100:-100):0;
  },{
    'a.p~x.p':hook?[{x:15,y:-60}]:[
      {x:20,y:-150},{x:22,y:-250},{x:24,y:-350},{x:30,y:-450},{x:50,y:-450},
      {x:55,y:-350},{x:60,y:-250},{x:65,y:-150},{x:70,y:-28},{x:200,y:-80},
    ],
    'u.p~v.p':[{x:200,y:3}],
  });
  const d=base.drawing;
  expect(finishDrawing(net,d).errors).toEqual([]);
  const chord={...d,links:d.links.map(w=>w.from==='a.p'?{...w,points:[w.points[0]!,w.points.at(-1)!]}:w)};
  expect(keepsClearance(d,chord,[])).toBe(true);
  const parent=alignLinkLabels(d),trial=alignLinkLabels(chord);
  for(const drawing of [parent,trial]) {
    expect(evaluate(net,drawing)).toMatchObject({errors:[],metrics:{crossings:3,crowdedBends:0}});
  }
  expect(keepsClearance(parent,trial,[])).toBe(false);
  for(const strategy of [undefined,'shared-hubs'] as const) {
    const start={...base,strategy},ranked:Candidate[]=[start],original=structuredClone(start);
    const detour=detourWork(),shape=shapeWork();
    adapt(net,ranked,undefined,[],undefined,detour,shape);
    expect(ranked[0]).toBe(start);
    expect(start).toEqual(original);
    expect(hook?shape:detour).toMatchObject({selected:1,guarded:1});
  }
});

it('uses the chord tolerance even when a short reversal has no measured turn',()=>{
  const net=makeNetwork(parse(`nodes: {a: [p,q], b: [p,q], x: [p,q], y: [p,q]}
links: [[a.p,x.p],[a.q,y.q],[b.q,x.q],[b.p,y.p]]`));
  const {base,next}=fixture(net,{
    a:[-24,0,'E'],b:[-24,150,'E'],x:[424,0,'W'],y:[424,150,'W'],
  },72,p=>p.id.endsWith('q')?('ax'.includes(p.owner)?22:-22):0,{
    'a.p~x.p':[{x:240,y:0},{x:239.999992,y:0}],
  });
  expect(base.metrics.bends).toBe(0);
  expect(next).toBeDefined();
  const ranked=[base],work=blockWork();
  reviseBlockChords(net,ranked,[],work);
  expect(work.changed).toBe(1);
  expect(ranked[0]).toEqual(next);
});
