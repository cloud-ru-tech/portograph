import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { bendCount } from '../scripts/sheet-check.mjs';
import { adapt } from '../src/auto/adaptive.js';
import { parse } from '../src/input.js';
import { autoLayout, makeNetwork, restoreAutoLayout, saveAutoLayout, type Candidate, type Refusal } from '../src/auto/index.js';
import { compose, evaluate } from '../src/auto/evaluate.js';
import { center } from '../src/auto/place.js';
import { closeRuns, endShape, ends, improvesEnds, preservesGaps } from '../src/auto/end-shape.js';
import { improveShape, shapeWork } from '../src/auto/shape.js';
import { frameLimits, frameTransitions } from '../src/auto/frame-routes.js';
import { detourScene } from '../src/auto/detour-scene.js';
import type { Face, Terminal, Wire } from '../src/auto/types.js';

const p=(x:number,y:number)=>({x,y});
const origin=p(0,0);
const plain={away:false,hairpin:false,hook:false};
const hook={...plain,hook:true};
const hairpin={away:true,hairpin:true,hook:false};

it('requires a short visible lead, negative progress and a turn over 120 degrees together',()=>{
  const shape=(length:number,turn:number,x=200)=>endShape(origin,p(-length,0),
    p(-length-Math.cos(turn*Math.PI/180),Math.sin(turn*Math.PI/180)),p(x,40),'W');
  expect(shape(79,121)).toEqual(hairpin);
  expect(shape(80,121).hairpin).toBe(false);
  expect(shape(79,120).hairpin).toBe(false);
  expect(shape(79,119).hairpin).toBe(false);
  expect(shape(79,121,0).hairpin).toBe(false);
  const a=pin('a',0,0),b=pin('b',200,40);
  // Only 79 of the first 82 px are outside the terminal.
  expect(ends(wire('a','b',[origin,p(-82,0),p(200,40)]),a,b)?.[0]).toEqual(hairpin);
});

it('detects a glancing hook on either axis and isolates its limits',()=>{
  const test=(x=16,y=8,dx=-20,dy=200)=>endShape(origin,p(x,y),p(x-5,y+30),p(dx,dy),'S');
  expect(test()).toEqual(hook);
  // Rotate the (16,8) lead by exactly 60 degrees.
  expect(endShape(origin,p(16,8),p(24-4*Math.sqrt(3),12+8*Math.sqrt(3)),p(-20,200),'S')).toEqual(hook);
  expect(endShape(origin,p(8,16),p(38,11),p(200,-20),'E')).toEqual(hook);
  expect(test(15,7).hook).toBe(false);
  expect(test(16,9).hook).toBe(false);
  expect(test(16,8,20).hook).toBe(false);
  expect(test(16,8,-20,10).hook).toBe(false);
  expect(test(80,20,-10).hook).toBe(false);
  expect(endShape(origin,p(16,8),p(30,18),p(-20,200),'S').hook).toBe(false);
});

it('rejects a new hairpin or hook even if the total falls',()=>{
  expect(improvesEnds([hook,hairpin],[plain,hairpin])).toBe(true);
  expect(improvesEnds([hook,hairpin],[hairpin,plain])).toBe(false);
  expect(improvesEnds([hook,hairpin],[plain,hook])).toBe(false);
  expect(improvesEnds([hook,plain],[hook,plain])).toBe(false);
});

function pin(id:string,x:number,y:number):Terminal {
  return {id,owner:id,x:x-3,y:y-3,w:6,h:6,kind:'anonymous',active:true,side:'W'};
}
function wire(from:string,to:string,points:Wire['points']):Wire {
  return {id:from+to,from,to,primary:false,points};
}

it('counts only sustained same-side contact of unrelated visible strokes',()=>{
  const a=pin('a',0,0),b=pin('b',100,0),w=wire('a','b',[origin,p(100,0)]);
  function measure(length:number,y:number,end=y,owner='c') {
    const other=wire('c','d',[p(10,y),p(16+length,end)]);
    const pins=[a,b,{...pin('c',10,y),owner},pin('d',16+length,end)];
    const scene=detourScene({items:[],links:[w,other],pins,canvas:{x:0,y:-10,w:100,h:20}});
    return closeRuns(w,a,b,scene)(w,a,b);
  }
  // After clipping, separation rises from 0.25 px at 1/16 px per px.
  // The strokes share exactly 16 px of ink within a 64 px close run.
  expect(measure(70,0.0625,4.8125).get('cd')).toEqual({length:64,overlap:64});
  expect(measure(64,2).get('cd')).toEqual({length:64,overlap:0});
  expect(measure(63,2).size).toBe(0);
  expect(measure(64,4.25).size).toBe(0);
  expect(measure(72,2,-2).size).toBe(0);
  expect(measure(64,2,2,'a').size).toBe(0);
  expect(preservesGaps(measure(70,2),measure(69,2))).toBe(true);
  expect(preservesGaps(measure(70,2),measure(71,2))).toBe(false);
  expect(preservesGaps(measure(70,2),measure(69,1))).toBe(false);
  expect(preservesGaps(new Map(),measure(64,2))).toBe(false);
});

function fixture(count:number,hookOnly=false) {
  const links=Array.from({length:count},(_,i)=>['a'+i,'b'+i]);
  const net=makeNetwork(parse(JSON.stringify({nodes:Object.fromEntries(links.flat().map(id=>[id,{}])),links})));
  const items=net.items.map(b=>{
    const goal=b.id[0]==='b';
    const x=Number(b.id.slice(1))*400+(goal?(hookOnly?-32:100):0),y=goal?300:0;
    return {...b,x:x-b.w/2,y:y-b.h/2,titleBox:{x:x-b.title.w/2,y:y-b.title.h/2,w:b.title.w,h:b.title.h}};
  });
  const pins=net.pins.map(t=>{
    const b=items.find(r=>r.id===t.owner)!,q=center(b);
    const side:Face=t.owner[0]==='b'?'N':hookOnly?'S':'W';
    return {...t,side,x:(side==='W'?b.x:q.x)-t.w/2,y:(side==='N'?b.y:side==='S'?b.y+b.h:q.y)-t.h/2};
  });
  const at=(id:string)=>center(pins.find(t=>t.id===id)!);
  const wires=net.links.map(w=>{
    const a=at(w.from),b=at(w.to);
    const bends=hookOnly?[p(a.x+48,a.y+18),p(a.x+50,182)]:[p(a.x-24,-20),p(a.x+44,140)];
    return {...w,points:[a,...bends,b]};
  });
  const drawing=compose(net,{items,pins},wires);
  const {metrics,errors}=evaluate(net,drawing);
  expect(errors).toEqual([]);
  const base:Candidate={drawing,metrics,engine:'grid',variant:0};
  return {base,net};
}

it('selects a hook alone and keeps the incumbent after a veto or a failed check',()=>{
  const {base,net}=fixture(1,true),copy=structuredClone(base);
  const wins=vi.fn(()=>false),work=shapeWork();
  expect(improveShape(net,base,wins,work,[])).toBeUndefined();
  expect(work.selected).toBe(1);
  expect(wins).toHaveBeenCalled();
  expect(improveShape(net,base,()=>true,shapeWork(),[])?.revisions).toEqual(['shape']);
  const refused:Refusal[]=[];
  net.links[0]!.to=net.links[0]!.from;
  expect(improveShape(net,base,()=>true,shapeWork(),refused)).toBeUndefined();
  expect(refused[0]?.revision).toBe('shape');
  expect(refused[0]?.errors[0]).toContain('misattached');
  expect(base).toEqual(copy);
});

it('reserves three independent shape slots in content order and checks the aggregate',()=>{
  const {base,net}=fixture(4);
  function run(reverse:boolean) {
    const start=structuredClone(base);
    if(reverse) start.drawing.links.reverse();
    const work=shapeWork();
    const result=improveShape(net,start,(from,next)=>from!==start || next.metrics.bends>=start.metrics.bends-1,work,[])!;
    expect(work).toMatchObject({selected:3,truncated:true,trialLimit:true,exhausted:false});
    expect(work.checked).toBeLessThanOrEqual(12);
    expect(result.metrics.bends).toBe(start.metrics.bends-1);
    return result.drawing.links.filter(l=>l.points.length===3);
  }
  expect(run(false)).toEqual(run(true));
  expect(run(false)[0]!.id).toBe(net.links[0]!.id);
});

it('moves the reversing elbow beside the port, survives reversal and replays the saved winner',()=>{
  const sheet=parse(readFileSync('goldens/synthetic/a-short-lead-does-not-reverse-beside-its-port.yaml','utf8'));
  const r=autoLayout(sheet),winner=r.alternatives[0]!;
  expect(r.recommended.revisions?.at(-1)).toBe('direct-lines');
  expect(winner.revisions?.at(-1)).toBe('shape');
  const before=r.alternatives.find(c=>c.engine===winner.engine && c.variant===winner.variant &&
    c.revisions?.length===winner.revisions!.length-1)!;
  function end(d:Candidate['drawing']) {
    const w=d.links.find(w=>w.id==='relayA~relayH')!;
    return ends(w,d.pins.find(t=>t.id===w.from)!,d.pins.find(t=>t.id===w.to)!)![1];
  }
  expect(end(before.drawing)).toEqual(hairpin);
  expect(end(winner.drawing).hairpin).toBe(false);
  expect(winner.drawing.pins).toEqual(before.drawing.pins);
  expect(winner.metrics.crossings).toBe(before.metrics.crossings);
  expect(winner.metrics.cost).toBeLessThan(before.metrics.cost);
  expect(evaluate(makeNetwork(sheet),winner.drawing).errors).toEqual([]);
  expect(restoreAutoLayout(sheet,saveAutoLayout(sheet,winner.drawing))).toEqual(winner.drawing);
  const reversed=autoLayout({...sheet,links:sheet.links.slice().reverse(),
    nodes:Object.fromEntries(Object.entries(sheet.nodes).reverse())});
  expect(reversed.recommended.drawing).toEqual(r.recommended.drawing);
  expect(reversed.alternatives[0]!.drawing).toEqual(winner.drawing);
  expect(reversed.work?.shape).toEqual(r.work?.shape);
});

it('counts the real turn when a sampled elbow coincides with the retained turn',()=>{
  const net=makeNetwork(parse(`nodes: {a: {ports: [{name: p}]}, b: {ports: [{name: q}]}}
links: [[a.p, b.q]]`));
  const items=net.items.map(n=>{
    const x=n.id==='a'?-24:200,y=n.id==='a'?0:30,w=48,h=60;
    return {...n,x,y,w,h,titleBox:{x:x+(w-n.title.w)/2,y:y+(h-n.title.h)/2,w:n.title.w,h:n.title.h}};
  });
  const pins=net.pins.map(t=>{
    const side:Face=t.owner==='a'?'N':'W';
    return {...t,x:(side==='N'?0:200)-t.w/2,y:(side==='N'?0:60)-t.h/2,side};
  });
  const link={...net.links[0]!,points:[origin,p(-40,-30),p(40,-16),p(200,60)]};
  const drawing=compose(net,{items,pins},[link]);
  const {metrics,errors}=evaluate(net,drawing);
  expect(errors).toEqual([]);
  const candidates:Candidate[]=[{drawing,metrics,engine:'grid',variant:0,selectionCost:metrics.cost}];
  adapt(net,candidates,undefined,[]);
  const winner=candidates[0]!,points=winner.drawing.links[0]!.points;
  expect(winner.revisions).toContain('shape');
  expect(winner.metrics.bends).toBe(bendCount(points));
  expect(winner.metrics.bends).toBe(1);
  expect(points).toEqual([origin,p(40,-16),p(200,60)]);
});

it('measures equal-length close runs identically from either wire',()=>{
  const t=36+Math.sqrt(9996);
  const a=pin('a',0,-50),b=pin('b',100,-50),c=pin('c',36,50),d=pin('d',t,50);
  const first=wire('a','b',[p(0,-50),origin,p(100,0),p(100,-50)]);
  const second=wire('c','d',[p(36,50),p(36,2),p(t,4),p(t,50)]);
  const scene=detourScene({items:[],links:[first,second],pins:[a,b,c,d],canvas:{x:0,y:-50,w:140,h:100}});
  const left=closeRuns(first,a,b,scene)(first,a,b),right=closeRuns(second,c,d,scene)(second,c,d);
  expect(left.get(second.id)).toEqual({length:64,overlap:0});
  expect(right.get(first.id)).toEqual(left.get(second.id));
  expect(preservesGaps(new Map(),right)).toBe(false);
});

it('clears a title and the opposite frame corner without transferring a re-entry',()=>{
  const sheet=parse(readFileSync('goldens/synthetic/a-mesh-across-a-tier-goes-round-the-outside.yaml','utf8'));
  const r=autoLayout(sheet);
  // Inspect the shape winner before the two structural revisions.
  expect(r.alternatives[0]!.revisions?.at(-1)).toBe('block-chords');
  const d=r.alternatives[1]!.drawing;
  expect(r.alternatives[1]!.revisions?.at(-1)).toBe('shape');
  const w=d.links.find(w=>w.id==='n3~s3')!;
  expect(w.points.length).toBeGreaterThan(2);
  const scene=detourScene(d);
  const a=scene.pins.get(w.from)!,b=scene.pins.get(w.to)!;
  expect(ends(w,a,b)).toEqual([plain,plain]);
  for(const frame of scene.frames) expect(frameTransitions(w.points,frame)).toBe(frame.id==='core'?0:1);
  expect(r.work?.shape).toMatchObject({scanExhausted:false,exhausted:false});
  expect(evaluate(makeNetwork(sheet),d).errors).toEqual([]);
});

// Keep the frame coordinates independent of the router. These are valid
// stage 6 inputs with fixed named ports, in both link directions.
function framedLead(reverse:boolean,top?:number) {
  const sibling=top===undefined,group=sibling?undefined:'f';
  const net=makeNetwork(parse(JSON.stringify({
    title:sibling?undefined:'Test',groups:{f:{}},
    nodes:{a:{group,ports:[{name:'p'}]},b:{group,ports:[{name:'q'}]},c:sibling?{group:'f'}:undefined},
    links:[reverse?['b.q','a.p']:['a.p','b.q']],
  })));
  const boxes:Record<string,number[]>=sibling
    ?{a:[-24,-60,48,60],b:[-44,200,48,60],c:[-80,78,56,28],f:[-90,55,90,55]}
    :{a:[-24,115,48,60],b:[200,110,48,60],f:[-90,top,400,120]};
  const items=net.items.map(n=>{
    const [x,y,w,h]=boxes[n.id]! as [number,number,number,number];
    const titleBox={x:x+(w-n.title.w)/2,y:y+(h-n.title.h)/2,w:n.title.w,h:n.title.h};
    if(n.id==='f') Object.assign(titleBox,sibling?{y:59}:{x:270,y:108});
    return {...n,x,y,w,h,titleBox};
  });
  const points=sibling?[origin,p(46,20),p(-20,200)]:[p(0,115),p(-40,100.6),p(200,140)];
  const pins=net.pins.map(t=>{
    const start=t.owner==='a',q=points[start?0:2]!;
    const side:Face=sibling?(start?'S':'N'):(start?'N':'W');
    return {...t,x:q.x-t.w/2,y:q.y-t.h/2,side};
  });
  const link={...net.links[0]!,points:reverse?points.reverse():points};
  const drawing=compose(net,{items,pins},[link]);
  const {metrics,errors}=evaluate(net,drawing);
  expect(errors).toEqual([]);
  const base:Candidate={drawing,metrics,engine:'grid',variant:0};
  const work=shapeWork();
  const next=improveShape(net,base,(a,b)=>b.metrics.cost<a.metrics.cost,work,[]);
  return {net,base,points:link.points,frame:items.find(n=>n.id==='f')!,work,next};
}

it.each([false,true])('keeps a wire inside after a rounded rim touch, reversed %s',reverse=>{
  for(const top of [100.6,100.2+0.4]) {
    const {points,frame,next}=framedLead(reverse,top);
    expect(frameTransitions(points,frame)).toBe(0);
    expect(frameLimits(points,[frame]).inside).toEqual([frame]);
    expect(next).toBeUndefined();
  }
});

it.each([false,true])('offers a frame lane to a one-bend hook, reversed %s',reverse=>{
  const {net,next,base,work}=framedLead(reverse);
  expect(work).toMatchObject({selected:1,exhausted:false,scanExhausted:false});
  expect(next?.metrics.cost).toBeLessThan(base.metrics.cost);
  const d=next!.drawing,w=d.links[0]!;
  expect(w.points).toHaveLength(3);
  expect(w.points[1]!.x).toBeCloseTo(15.98483803552272);
  expect(w.points[1]!.y).toBe(82.5);
  const scene=detourScene(d);
  expect(ends(w,scene.pins.get(w.from)!,scene.pins.get(w.to)!)).toEqual([plain,plain]);
  expect(evaluate(net,d).errors).toEqual([]);
});
