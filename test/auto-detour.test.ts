import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { parse } from '../src/input.js';
import { autoLayout, makeNetwork, restoreAutoLayout, saveAutoLayout, type Candidate, type Refusal } from '../src/auto/index.js';
import { compose, crossingSine, evaluate, finishDrawing, isBend, missWeight, sizeUnit } from '../src/auto/evaluate.js';
import { center } from '../src/auto/place.js';
import * as graph from '../src/auto/detour-graph.js';
import { smoothCables } from '../src/auto/smooth.js';
import { frameSide, frameTransitions, keepsTransitions } from '../src/auto/frame-routes.js';
import { detourScene } from '../src/auto/detour-scene.js';
import { detourGraph, routeLength, routeSpace, shortEdge } from '../src/auto/detour-graph.js';
import { crossingCharge, paysForCrossings } from '../src/auto/detour-price.js';
import { encounters, outward } from '../src/auto/crossing.js';
import { detourWork, improveDetours, keepsClearance, minimumAngleSine } from '../src/auto/detour.js';
import type { Face, Wire } from '../src/auto/types.js';
import { contested } from './placement-scene.js';

it('shortens the return without spending two crossings for a single bend',()=>{
  const sheet=parse(readFileSync('goldens/synthetic/a-severe-detour-spends-only-crossings-it-can-pay-for.yaml','utf8'));
  const result=autoLayout(sheet);
  expect(result.recommended.revisions?.at(-1)).toBe('direct-lines');
  expect(result.recommended.metrics.bends).toBe(0);
  const after=result.alternatives[0]!;
  expect(after.revisions?.at(-1)).toBe('detour');
  const before=result.alternatives.find(c=>c.engine===after.engine && c.variant===after.variant &&
    c.revisions?.length===after.revisions!.length-1)!;
  const wire=before.drawing.links.find(w=>w.id==='relayB~relayA')!;
  const net=makeNetwork(sheet),unit=sizeUnit(net);
  const shortest=detourGraph(before.drawing,wire,unit)!({probes:0,limit:10000,exhausted:false,scans:0,scanLimit:200000,scanExhausted:false},routeLength(wire),false)!;
  expect(routeLength(wire)-shortest.length).toBeGreaterThanOrEqual(Math.max(2*unit,routeLength(wire)/2));
  const trial={...before.drawing,
    links:before.drawing.links.map(l=>l===wire?{...wire,points:shortest.points}:l),
    pins:before.drawing.pins.map(p=>p.id===wire.from?shortest.start:p.id===wire.to?shortest.end:p)};
  expect(before.metrics).toMatchObject({crossings:1,bends:1,maxCrossingsPerLink:1});
  const direct=evaluate(net,trial);
  expect(direct).toMatchObject({errors:[],metrics:{crossings:3,bends:0,maxCrossingsPerLink:2}});
  expect(direct.metrics.cost).toBeGreaterThan(before.metrics.cost);
  expect(after.metrics.crossings).toBe(1);
  expect(routeLength(after.drawing.links.find(w=>w.id===wire.id)!)).toBeLessThan(routeLength(wire));
  expect(result.work?.detour).toMatchObject({selected:1,checked:2,exhausted:false});
  const reversed=autoLayout({...sheet,links:sheet.links.slice().reverse(),
    nodes:Object.fromEntries(Object.entries(sheet.nodes).reverse())});
  expect(reversed.recommended.drawing).toEqual(result.recommended.drawing);
  expect(reversed.alternatives[0]!.drawing).toEqual(after.drawing);
  expect(reversed.work?.detour).toEqual(result.work?.detour);
});

const doc=parse(`nodes: {left: {}, right: {}, top: {}, bottom: {}, west: {}, east: {}, north: {}, south: {}}
links: [[left, right], [top, bottom], [west, east], [north, south]]`);

// Pin down just the incumbent scene. No placement search is needed to
// reproduce the trade. A separate pair already has one crossing per wire.
// `turned` exchanges x and y.
function fixture(height=2400,offset=0,second=false,turned=false) {
  const net=makeNetwork(doc);
  const centres:Record<string,[number,number,Face]>={
    left:[0,0,'N'],right:[400,0,'N'],top:[200+offset,-120,'S'],bottom:[200+offset,120,'N'],
    west:[800,0,'E'],east:[1100,0,'W'],north:[950,-120,'S'],south:[950,120,'N'],
  };
  if(second) {
    const dy=210*Math.tan(Math.PI/12)+18;
    Object.assign(centres,{east:[1700,0,'W'],north:[1040,-dy,'S'],south:[1460,dy,'N']});
  }
  const faces={N:'W',W:'N',S:'E',E:'S'} as const;
  if(turned) for(const [id,[x,y,side]] of Object.entries(centres)) centres[id]=[y,x,faces[side]];
  const items=net.items.map(b=>{
    const [x,y]=centres[b.id]!;
    return {...b,x:x-b.w/2,y:y-b.h/2,titleBox:{x:x-b.title.w/2,y:y-b.title.h/2,w:b.title.w,h:b.title.h}};
  });
  const pins=net.pins.map(p=>{
    const [x,y,side]=centres[p.owner]!, b=items.find(b=>b.id===p.owner)!;
    return {...p,side,x:x-p.w/2+(side==='E'?b.w/2:side==='W'?-b.w/2:0),
      y:y-p.h/2+(side==='S'?b.h/2:side==='N'?-b.h/2:0)};
  });
  const at=(id:string)=>center(pins.find(p=>p.id===id)!);
  const links:Wire[]=net.links.map(w=>({...w,points:[at(w.from),...(w.id==='left~right'?
    [{x:0,y:-height},{x:400,y:-height}].map(p=>turned?{x:p.y,y:p.x}:p):second && w.id==='west~east'?
    [{x:878,y:-700},{x:1320,y:-700},{x:1320,y:250},{x:1580,y:250}]:[]),at(w.to)]}));
  const drawing=compose(net,{items,pins},links);
  const {metrics,errors}=evaluate(net,drawing);
  expect(errors).toEqual([]);
  const base:Candidate={engine:'grid',variant:0,drawing,metrics};
  return {net,base,wire:links.find(w=>w.id==='left~right')!};
}

it('buys a steep crossing only after checking the whole drawing and both terminal identities',()=>{
  const {net,base,wire}=fixture();
  finishDrawing(net,base.drawing);
  const before=structuredClone(base);
  const work=detourWork(), refused:Refusal[]=[];
  const result=improveDetours(net,base,()=>false,work,refused)!;
  expect(refused).toEqual([]);
  expect(work).toMatchObject({selected:1,exhausted:false});
  expect(work.checked).toBeLessThanOrEqual(2);
  expect(work.probes).toBeGreaterThan(work.checked);
  expect(base.metrics).toMatchObject({crossings:1,bends:2});
  expect(result.metrics).toMatchObject({crossings:2,maxCrossingsPerLink:1,bends:0});
  expect(result.revisions).toEqual(['detour']);
  const next=result.drawing.links.find(w=>w.id===wire.id)!;
  expect(next.trace).toBeDefined();
  const other=result.drawing.links.find(w=>w.id==='top~bottom')!;
  expect(other.trace).toBeDefined();
  expect(next.trace).not.toBe(other.trace);
  expect(next).toMatchObject({from:wire.from,to:wire.to});
  expect(routeLength(next)).toBeLessThan(400);
  expect(evaluate(net,result.drawing)).toEqual({errors:[],metrics:result.metrics});
  const saved=saveAutoLayout(doc,result.drawing);
  const sorted=JSON.stringify(JSON.parse(saved),(_k,v)=>v && typeof v==='object'&&!Array.isArray(v)
    ?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
  expect(restoreAutoLayout(doc,sorted)).toEqual(result.drawing);
  expect(base).toEqual(before);
  expect(improveDetours(net,result,()=>true,detourWork(),[])).toBeUndefined();
});

it('buys no crossing with a preferred relation',()=>{
  // The new route leaves other sides of its two nodes. On the turned sheet their ports then stand above and below them.
  const run=(turned:boolean,want:'lost'|'gained')=>{
    const {net,base}=fixture(20000,0,false,turned),next=improveDetours(net,base,()=>false,detourWork(),[])!;
    expect(next.metrics.crossings).toBeGreaterThan(base.metrics.crossings);
    // The detour is so long that its return is worth more than the miss, so only the veto can refuse it.
    expect(base.metrics.cost-next.metrics.cost).toBeGreaterThan(missWeight);
    const relations=contested(doc,base.drawing,next.drawing),own=relations.with([relations[want]!]);
    const {metrics}=evaluate(own.net,own.drawing);
    return {before:metrics.placementCost,after:improveDetours(own.net,{...base,...own,metrics},()=>false,detourWork(),[])?.metrics.placementCost};
  };
  expect(run(false,'gained')).toEqual({before:missWeight,after:0});
  expect(run(true,'lost')).toEqual({before:0,after:undefined});
});

it('keeps the previous drawing on insufficient savings and on a failed identity check',()=>{
  const {net,base}=fixture(350), before=structuredClone(base);
  expect(improveDetours(net,base,()=>true,detourWork(),[])).toBeUndefined();
  expect(base).toEqual(before);
  const broken=fixture(), refused:Refusal[]=[];
  broken.net.links.find(w=>w.id==='left~right')!.to=broken.wire.from;
  expect(improveDetours(broken.net,broken.base,()=>true,detourWork(),refused)).toBeUndefined();
  expect(refused[0]?.errors).toContain('Missing or misattached link left~right');
});

it('uses the ordinary comparison when the shortcut adds no crossings',()=>{
  const {net,base}=fixture(400,400);
  const wins=vi.fn(()=>false);
  expect(improveDetours(net,base,wins,detourWork(),[])).toBeUndefined();
  expect(wins).toHaveBeenCalled();
  expect(improveDetours(net,base,()=>true,detourWork(),[])?.metrics.crossings).toBe(1);
});

it('reports a cut search without offering a partial path',()=>{
  const {net,base,wire}=fixture();
  const work={probes:0,limit:1,exhausted:false,scans:0,scanLimit:200000,scanExhausted:false};
  const search=detourGraph(base.drawing,wire,sizeUnit(net))!;
  expect(search(work,1000,false)).toBeUndefined();
  expect(work).toMatchObject({probes:1,limit:1,exhausted:true});
});

it('breaks equal excesses by solver rank, counts both trials and compares with the start of the pass',()=>{
  const {base}=fixture(400,400);
  const d=base.drawing,wire=d.links.find(w=>w.id==='left~right')!;
  const copies=Array.from('gfedcba',(id,i)=>{
    const dx=800*i;
    const items=d.items.filter(t=>t.id==='left'||t.id==='right').map(t=>({
      ...t,id:id+t.id,x:t.x+dx,titleBox:{...t.titleBox,x:t.titleBox.x+dx},
    }));
    const pins=d.pins.filter(p=>p.id===wire.from||p.id===wire.to).map(p=>({
      ...p,id:id+p.id,owner:id+p.owner,x:p.x+dx,
    }));
    const link={...wire,id,from:id+wire.from,to:id+wire.to,points:wire.points.map(p=>({...p,x:p.x+dx}))};
    return {items,pins,link};
  });
  const net={items:copies.flatMap(c=>c.items),pins:copies.flatMap(c=>c.pins),links:copies.map(c=>c.link).reverse(),peers:[]};
  const drawing=compose(net,net,net.links.slice().reverse());
  const {metrics,errors}=evaluate(net,drawing);
  expect(errors).toEqual([]);
  const start={...base,drawing,metrics};
  const work=detourWork();
  // Allow every individual shortcut. Veto a second change against the start.
  const result=improveDetours(net,start,(from,to)=>from!==start || to.metrics.bends>=metrics.bends-2,work,[])!;
  expect(work).toMatchObject({selected:6,checked:12,truncated:true,exhausted:false});
  expect(result.drawing.links.filter(l=>l.points.length===2).map(l=>l.id)).toEqual(['a']);
  expect(start.metrics.bends).toBe(14);
});

it('assigns the last of six slots to the same parallel cable after reversal',()=>{
  function chosen(reverse:boolean) {
    const pairs=['a','b','c','d','e','f'];
    const names=pairs.flatMap(k=>[k+'1',k+'2']);
    const list=[...pairs.slice(0,5).map(k=>'['+k+'1,'+k+'2]'),
      '[f1,f2,{class: red}]','[f1,f2,{class: blue}]'];
    const net=makeNetwork(parse('nodes: {'+names.map(k=>k+': {}').join(',')+'}\nlinks: ['+
      (reverse?list.reverse():list).join(',')+']'));
    const x=(id:string)=>400*names.indexOf(id);
    const items=net.items.map(b=>({...b,x:x(b.id)-b.w/2,y:-b.h/2,
      titleBox:{x:x(b.id)-b.title.w/2,y:-b.title.h/2,w:b.title.w,h:b.title.h}}));
    const pins=net.pins.map(p=>{
      const w=net.links.find(l=>l.from===p.id||l.to===p.id)!;
      const sign=w.class==='red'?1:-1;
      const side:Face=sign>0?'S':'N';
      return {...p,x:x(p.owner)-p.w/2,y:sign*items.find(b=>b.id===p.owner)!.h/2-p.h/2,side};
    });
    const at=(id:string)=>center(pins.find(p=>p.id===id)!);
    const links=net.links.map(w=>{
      const a=at(w.from),b=at(w.to),y=w.class==='red'?400:w.class==='blue'?-400:-450;
      return {...w,points:[a,{x:a.x,y},{x:b.x,y},b]};
    });
    const drawing=compose(net,{items,pins},links);
    const {metrics,errors}=evaluate(net,drawing);
    expect(errors).toEqual([]);
    const work=detourWork();
    const result=improveDetours(net,{drawing,metrics,engine:'grid',variant:0},()=>true,work,[])!;
    expect(work).toMatchObject({selected:6,truncated:true});
    const winner=result.drawing.links.filter(l=>l.class && l.points.length===2);
    expect(winner).toHaveLength(1);
    return winner[0]!;
  }
  const first=chosen(false),second=chosen(true);
  expect(first.id).not.toBe(second.id);
  expect(first.class).toBe('blue');
  expect(first.class).toBe(second.class);
  expect(first.points).toEqual(second.points);
});

it('rejects a tangent from named terminals and an unrelated frame cut',()=>{
  const {base,net,wire}=fixture(400,400);
  const scene=structuredClone(base.drawing);
  const budget=()=>({probes:0,limit:10000,exhausted:false,scans:0,scanLimit:200000,scanExhausted:false});
  const link=scene.links.find(l=>l.id===wire.id)!;
  const graph=()=>detourGraph(scene,link,sizeUnit(net))!(budget(),420,false);
  const ends=scene.pins.filter(p=>p.id===wire.from||p.id===wire.to);
  for(const p of ends) p.kind='named';
  // The straight chord on the north edge is tangent at both ends.
  expect(graph()?.points.length).not.toBe(2);
  for(const p of ends) p.kind='anonymous';
  const direct=graph()!;
  expect(direct.start.side).toBe('E');
  expect(direct.end.side).toBe('W');
  expect(direct.points).toHaveLength(2);
  scene.items.push({...scene.items[0]!,kind:'group',id:'sibling',x:150,y:-180,w:100,h:360,
    titleBox:{x:165,y:-168,w:40,h:15}});
  expect(graph()).toBeUndefined();
  // Merely touching the top left corner must not open the interior.
  link.points.splice(2,0,{x:150,y:-180},{x:200,y:-300});
  expect(graph()).toBeUndefined();
});

it('turns outside a sibling frame and samples no outer lane on a common ancestor',()=>{
  const {base,wire}=fixture(400,400);
  const d=base.drawing;
  const frame={...d.items[0]!,kind:'group' as const,id:'sibling',x:150,y:-180,w:100,h:360,
    titleBox:{x:165,y:-168,w:40,h:15}};
  d.items.push(frame,{...frame,id:'both',x:-100,y:-500,w:600,h:800,titleBox:{x:0,y:-480,w:40,h:15}});
  const space=routeSpace(wire,detourScene(d))!;
  const corners=[...space.frameSites(40,false)];
  expect(corners).toHaveLength(4);
  // Corner sites stand rimStrip (6 px) out, clear of the rim strip.
  expect(corners).toContainEqual({x:144,y:-186});
  expect(space.clearSite({x:145,y:0})).toBe(true);
  expect(space.clearSite({x:146,y:0})).toBe(false);
  const lanes=[...space.frameSites(40,true)];
  expect(lanes).toHaveLength(4+4*3*4);
  expect(lanes).toContainEqual({x:285,y:-90});
  const budget={probes:0,limit:10000,exhausted:false,scans:0,scanLimit:200000,scanExhausted:false};
  const route=detourGraph(d,wire,40)!(budget,750,false)!;
  expect(route.points).toContainEqual({x:144,y:-186});
  expect(route.points).toContainEqual({x:256,y:-186});
  expect(frameTransitions(route.points,frame)).toBe(0);
});

it('stops a sparse search on site scans before checking a single edge',()=>{
  const {base,net,wire}=fixture();
  const drawing=base.drawing;
  for(let i=0;i<500;i++) drawing.items.push({...drawing.items[0]!,id:'far'+i,x:5000+i*500});
  const search=detourGraph(drawing,wire,sizeUnit(net))!;
  const work={probes:0,limit:10000,exhausted:false,scans:0,scanLimit:1000,scanExhausted:false};
  expect(search(work,1,false)).toBeUndefined();
  expect(work).toMatchObject({probes:0,scans:1000,scanExhausted:true,exhausted:false});
});

it('reports when scene setup exceeds the frame routing limit',()=>{
  const {base,net}=fixture();
  base.drawing.items=Array(3001).fill(base.drawing.items[0]);
  const work=detourWork();
  expect(improveDetours(net,base,()=>true,work,[])).toBeUndefined();
  expect(work).toMatchObject({sceneTooLarge:true,probes:0,checked:0});
});

it('rejects a 15 degree crossing on a free second step while the pass still spends one crossing',()=>{
  const {net,base}=fixture(6000,0,true);
  const sine=Math.sin(Math.PI/12);
  let seen=false;
  const wins=(a:Candidate,b:Candidate)=>{
    const wire=b.drawing.links.find(l=>l.id==='west~east')!;
    if(wire.points.length!==2) return false;
    const diagonal=b.drawing.links.find(l=>l.id==='north~south')!;
    expect(a.metrics.crossings).toBe(base.metrics.crossings+1);
    expect(b.metrics.crossings).toBe(a.metrics.crossings);
    expect(b.metrics.cost).toBeLessThan(a.metrics.cost);
    encounters(wire.points,diagonal.points,(_,s)=>{
      expect(s).toBeCloseTo(sine,8);
      seen=true;
    });
    // With the angle alone relaxed, every cumulative veto passes.
    expect(paysForCrossings(base.metrics,b.metrics,net.links.length,sizeUnit(net),1)).toBe(true);
    return true;
  };
  const out=improveDetours(net,base,wins,detourWork(),[])!;
  expect(seen).toBe(true);
  expect(out.metrics.crossings).toBe(base.metrics.crossings+1);
  expect(out.drawing.links.find(l=>l.id==='west~east')!.points.length).toBeGreaterThan(2);
});

it('uses the measured turn and tiny-segment rules and the declared corner face',()=>{
  const {base}=fixture();
  const p={x:0,y:0},q={x:1,y:0};
  expect(isBend(p,q,{x:2,y:0})).toBe(false);
  expect(crossingSine(p,q,{x:0.5,y:-1e-7},{x:0.5,y:1e-7})).toBeUndefined();
  const pin=base.drawing.pins[0]!;
  expect(outward({...pin,side:'N'},p,q)).toBe(false);
  expect(outward({...pin,side:'E'},p,q)).toBe(true);
});

it('charges the weighted saving when the changed wire is primary',()=>{
  const {net,base,wire}=fixture(850);
  expect(improveDetours(net,base,()=>false,detourWork(),[])).toBeUndefined();
  wire.primary=true;
  net.links.find(l=>l.id===wire.id)!.primary=true;
  base.metrics=evaluate(net,base.drawing).metrics;
  const result=improveDetours(net,base,()=>false,detourWork(),[])!;
  const delta=routeLength(wire)-routeLength(result.drawing.links.find(l=>l.id===wire.id)!);
  const charge=crossingCharge(base.metrics,net.links.length,sizeUnit(net),1);
  expect(delta).toBeLessThan(charge);
  expect(delta*1.5).toBeGreaterThanOrEqual(charge);
  expect(base.metrics.length-result.metrics.length).toBeCloseTo(delta*1.5,8);
});

it('does not replan a shared, labelled, self, frame or mesh end in isolation',()=>{
  const {net,base,wire}=fixture();
  const scene=base.drawing;
  const pin=scene.pins.find(p=>p.id===wire.from)!;
  const owner=scene.items.find(b=>b.id===pin.owner)!;
  const graph=()=>detourGraph(scene,wire,sizeUnit(net));
  pin.fan=10;
  expect(graph()).toBeUndefined();
  delete pin.fan;
  wire.labelBox=owner.titleBox;
  expect(graph()).toBeUndefined();
  delete wire.labelBox;
  for(const kind of ['group','mesh'] as const) {
    owner.kind=kind;
    expect(graph()).toBeUndefined();
  }
  owner.kind='node';
  wire.to=wire.from;
  expect(graph()).toBeUndefined();
});

it('requires a single 3 px gap between a new port and both neighbours',()=>{
  const {base,net,wire}=fixture(400,400);
  const scene=base.drawing;
  const start=scene.pins.find(p=>p.id===wire.from)!,end=scene.pins.find(p=>p.id===wire.to)!;
  const edge=scene.items.find(b=>b.id==='left')!.w/2;
  const target=scene.items.find(b=>b.id==='right')!;
  Object.assign(end,{side:'W',kind:'named',x:target.x-end.w/2,y:-end.h/2});
  const gap=(px:number)=>{
    const drawing={...scene,pins:scene.pins.concat([-1,1].map(dir=>({
      ...start,id:'idle'+dir,x:edge-start.w/2,y:dir*(start.h+px)-start.h/2,
    })))};
    return detourGraph(drawing,wire,sizeUnit(net))!({
      probes:0,limit:10000,exhausted:false,scans:0,scanLimit:200000,scanExhausted:false,
    },target.x-edge,false);
  };
  expect(gap(4)?.start.side).toBe('E');
  expect(gap(3)?.start.side).toBe('E');
  expect(gap(2)).toBeUndefined();
});

it('preserves the last smooth turn of a neighbour even on a straight shortcut',()=>{
  const {base,wire}=fixture();
  const v={...base.drawing.links.find(l=>l.id!==wire.id)!,points:[{x:-60,y:-120},{x:0,y:0},{x:60,y:-120}]};
  const run={...wire,points:[{x:-200,y:3},{x:-170,y:3},{x:-170,y:500},{x:170,y:500},{x:170,y:3},{x:200,y:3}]};
  const before={...base.drawing,items:[],pins:[],links:[v,run]};
  const after={...before,links:[v,{...run,points:[run.points[0]!,run.points.at(-1)!]}]};
  expect(smoothCables(before).has(v)).toBe(true);
  expect(smoothCables(after).has(v)).toBe(false);
  expect(keepsClearance(before,after,run)).toBe(false);
});

it('orders tiny crossing pairs like the stage 5 sweep in either query direction',()=>{
  const a={x:-0.001,y:0},b={x:0.001,y:0},c={x:0,y:-0.001},d={x:0,y:0.008};
  expect(crossingSine(a,b,c,d)).toBeCloseTo(1);
  expect(crossingSine(c,d,a,b)).toBeCloseTo(1);
});

it('includes the second encounter with the same neighbour in the minimum angle',()=>{
  const {base,wire}=fixture();
  const w={...wire,points:[{x:0,y:0},{x:200,y:0}]};
  const other={...base.drawing.links.find(l=>l.id!==wire.id)!,
    points:[{x:10,y:-10},{x:10,y:10},{x:20,y:10},{x:180,y:-10}]};
  const sines:number[]=[];
  encounters(w.points,other.points,(_,s)=>sines.push(s));
  expect(sines).toHaveLength(2);
  expect(sines[0]).toBe(1);
  expect(sines[1]).toBeLessThan(0.2);
  expect(minimumAngleSine({...base.drawing,links:[other,w]},new Set([w.id]),{links:[w,other]})).toBe(sines[1]);
});

it.each([330,400])('requires the valid second path to prove severity after an invalid shortest path at height %i',height=>{
  const {net,base,wire}=fixture(height,400);
  const start=base.drawing.pins.find(p=>p.id===wire.from)!,end=base.drawing.pins.find(p=>p.id===wire.to)!;
  const trial=(limited:boolean)=>{
    const points=[center(start),...(limited?[{x:0,y:-90},{x:400,y:-90}]:[{x:0,y:0}]),center(end)];
    return {start,end,points,length:routeLength({...wire,points})};
  };
  const limit=routeLength(wire)/2;
  expect(trial(false).length).toBeLessThan(limit);
  expect(trial(true).length<=limit).toBe(height===400);
  const search=vi.spyOn(graph,'detourGraph').mockReturnValue((_budget,_limit,limited)=>trial(limited));
  try {
    const work=detourWork(),refused:Refusal[]=[];
    const result=improveDetours(net,base,()=>true,work,refused);
    expect(work.checked).toBe(2);
    expect(refused).toHaveLength(1);
    expect(refused[0]!.errors).toContain('Link left~right crosses node left');
    expect(!!result).toBe(height===400);
  } finally {
    search.mockRestore();
  }
});

it('orders equal left bounds by network rank when drawing links are reversed',()=>{
  const {base,wire}=fixture(),d=base.drawing;
  const a={...wire,points:[{x:0,y:0},{x:0.002,y:0}]};
  const b={...d.links.find(l=>l.id!==wire.id)!,points:[{x:0,y:-0.001},{x:0.009,y:0.008}]};
  const reversed={...d,links:[b,a]},net={links:[a,b]};
  const space=routeSpace(b,detourScene(reversed,net))!;
  expect(space.crossing(b.points[0]!,b.points[1]!,{w:a,a:a.points[0]!,b:a.points[1]!})).toBeCloseTo(Math.SQRT1_2);
  expect(minimumAngleSine(reversed,new Set([b.id]),net)).toBeCloseTo(Math.SQRT1_2);
});

it('rejects short splices on the independent per-axis tolerance boundary',()=>{
  const a={x:0,y:0};
  expect(shortEdge(a,a)).toBe(true);
  expect(shortEdge(a,{x:1e-5,y:1e-5})).toBe(true);
  expect(shortEdge(a,{x:1.01e-5,y:0})).toBe(false);
});

it('coalesces rim vertices and rejects extra frame crossings in either direction',()=>{
  const frame={x:0,y:0,w:100,h:100},p=(x:number,y:number)=>({x,y});
  const direct=[p(50,-30),p(50,0),p(50,60)];
  const detour=[direct[0]!,p(120,50),direct[2]!];
  expect(frameTransitions(direct,frame)).toBe(1);
  expect(frameTransitions(detour,frame)).toBe(3);
  expect(keepsTransitions(direct,[direct[0]!,direct[2]!],[frame])).toBe(true);
  expect(keepsTransitions(direct,detour,[frame])).toBe(false);
  expect(keepsTransitions([...direct].reverse(),[...detour].reverse(),[frame])).toBe(false);
  expect(keepsTransitions(detour,direct,[frame])).toBe(true);
  expect(frameTransitions([p(-5,5),p(5,-5)],frame)).toBe(0);
  expect(frameTransitions([p(-5,0),p(10,0),p(90,0),p(120,0)],frame)).toBe(0);
  expect(frameTransitions([p(15,5),p(10,0),p(90,0),p(85,10)],frame)).toBe(0);
  expect(frameTransitions([p(-5,0),p(10,0),p(90,0),p(85,10)],frame)).toBe(1);
  expect(frameTransitions([p(-5,10),p(110,10)],frame)).toBe(2);
  expect(frameTransitions([p(-5,0),p(0,0),p(100,100),p(105,100)],frame)).toBe(2);
  expect(frameTransitions([p(50,20),p(120,50),p(50,60)],frame)).toBe(2);
});

it('keeps an illegal through-cut from closing a site needed by an entry route',()=>{
  const {base,wire,net}=fixture(400,400);
  const scene=detourScene(base.drawing,net);
  scene.frames.push({...scene.items.get('right')!,kind:'group',id:'frame',x:300,y:-100,w:200,h:200});
  const space=routeSpace(wire,scene)!;
  const from={x:250,y:-50},past={x:550,y:-50},inside={x:385,y:-50};
  const clear=(a:typeof from,b:typeof from)=>space.clearEdge(a,b,undefined,undefined,()=>false);
  expect(clear(from,past)).toBe(false);
  expect(clear(from,inside)).toBe(true);
  expect(clear(inside,past)).toBe(false);
  expect(clear({x:550,y:-150},past)).toBe(true);
});

it('clips a diagonal to the same numerical rim as a vertex in either direction',()=>{
  const frame={x:0,y:0,w:40,h:40};
  for(const sign of [-1,1]) {
    expect(frameSide({x:sign*1e-5,y:5},frame)).toBe(0);
    expect(frameSide({x:sign*1.01e-5,y:5},frame)).toBe(sign);
  }
  for(const delta of [1e-6,1e-4]) {
    const path=[{x:-10,y:10+delta},{x:10+delta,y:-10}];
    expect(frameTransitions(path,frame)).toBe(delta<2e-5?0:2);
    expect(frameTransitions(path.reverse(),frame)).toBe(delta<2e-5?0:2);
  }
});
