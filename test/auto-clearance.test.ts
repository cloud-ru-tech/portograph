import { describe,expect,it } from 'vitest';
import { autoLayout, evaluate, makeNetwork, parseTopology, saveAutoLayout } from '../src/index.js';
import { compose, finishDrawing } from '../src/auto/evaluate.js';
import { center, placeScene } from '../src/auto/place.js';
import { mergedRun } from '../src/auto/strokes.js';
import { smoothCables } from '../src/auto/smooth.js';

function lanes(gap:number,primary=false) {
  const doc=parseTopology('nodes: {a: [], b: [], c: [], d: []}\nlinks: [[a,b,{id: top}],[d,c]]'+
    (primary?'\nprimaryPath: [top]':''));
  const net=makeNetwork(doc);
  const scene=placeScene(net,n=>Object.fromEntries(n.items.map(({id,w,h},i)=>
    [id,{x:(i%2)*400,y:i<2?0:160,w,h}])),0);
  const pins=new Map(scene.pins.map(p=>[p.id,center(p)]));
  const links=net.links.map((l,i)=>{
    const a=pins.get(l.from)!, b=pins.get(l.to)!, y=100+gap*i;
    const left=90+i*30,right=350-i*30;
    return {...l,points:[a,{x:i?right:left,y:a.y},{x:i?right:left,y},
      {x:i?left:right,y},{x:i?left:right,y:b.y},b]};
  });
  return {doc,net,drawing:compose(net,scene,links)};
}

function diagonal(reverse:boolean,blocked=false) {
  const doc=parseTopology(`nodes: {a: [], b: [], c: [], d: []${blocked?', obstacle: []':''}}
links: ${reverse?'[[b,a],[c,d]]':'[[a,b],[d,c]]'}`);
  const net=makeNetwork(doc);
  const scene=placeScene(net,n=>Object.fromEntries(n.items.map(({id,w,h},i)=>
    [id,id==='obstacle'?{x:200,y:66-h,w,h}:{x:(i%2)*400,y:i<2?0:160,w,h}])),0);
  const pins=new Map(scene.pins.map(p=>[p.id,center(p)]));
  const links=net.links.map((link,i)=>{
    const bends=i ? [{x:340,y:178},{x:340,y:142},{x:160,y:58},{x:160,y:178}]
      : [{x:190,y:18},{x:190,y:70},{x:340,y:130},{x:340,y:18}];
    if(reverse) bends.reverse();
    return {...link,points:[pins.get(link.from)!,...bends,pins.get(link.to)!]};
  });
  return {net,drawing:compose(net,scene,links)};
}

describe('visible cable clearance',()=>{
  it.each([false,true])('opens a near-junction before rounding a diagonal (reverse=%s)',reverse=>{
    const {net,drawing}=diagonal(reverse);
    const original=structuredClone(drawing);
    const before=evaluate(net,drawing);
    expect(before.errors).toEqual([]);
    expect(before.metrics.crowdedBends).toBe(1);
    expect(drawing).toEqual(original);
    const after=finishDrawing(net,drawing,true);
    expect(after.errors).toEqual([]);
    expect(after.metrics.crowdedBends).toBe(0);
    expect(after.metrics.crossings).toBe(0);
    const top=drawing.links[0]!, bend=top.points[reverse?3:2]!;
    expect(bend.x).toBe(190);
    expect(bend.y).toBeLessThan(65);
    expect(smoothCables(drawing).get(top)?.steps.some(s=>s.via===bend)).toBe(true);
    expect(drawing.links[1]!.points).toEqual(original.links[1]!.points);
  });

  it('retains the old route if opening the corner would clip a device',()=>{
    const {net,drawing}=diagonal(false,true);
    const original=structuredClone(drawing);
    const result=finishDrawing(net,drawing,true);
    expect(result.errors).toEqual([]);
    expect(result.metrics.crowdedBends).toBe(1);
    expect(drawing).toEqual(original);
  });

  it('rejects a merged run during validation and separates interior segments only during generation',()=>{
    const {drawing,net,doc}=lanes(1);
    const before=structuredClone(drawing);
    expect(evaluate(net,drawing).errors).toContainEqual(expect.stringContaining('Overlapping cable strokes'));
    expect(()=>saveAutoLayout(doc,drawing)).toThrow(/Overlapping cable strokes/);
    expect(drawing).toEqual(before);
    const result=finishDrawing(net,drawing,true);
    expect(result.errors).toEqual([]);
    expect(result.metrics.crossings).toBe(0);
    expect(drawing.pins).toEqual(before.pins);
    expect(drawing.items).toEqual(before.items);
    expect(Math.abs(drawing.links[0]!.points[2]!.y-drawing.links[1]!.points[2]!.y)).toBeGreaterThan(1.25);
    expect(evaluate(net,drawing).errors).toEqual([]);
    expect(()=>saveAutoLayout(doc,drawing)).not.toThrow();
  });

  it('accounts for the wider primary stroke',()=>{
    const clear=lanes(1.6),thick=lanes(1.6,true);
    expect(evaluate(clear.net,clear.drawing).errors).toEqual([]);
    expect(evaluate(thick.net,thick.drawing).errors).toContainEqual(expect.stringContaining('Overlapping cable strokes'));
  });

  it('recognises drifting diagonals in either direction but leaves visible crossings alone',()=>{
    const a={x:0,y:0},b={x:120,y:160},c={x:90.7,y:120},d={x:30.6,y:40};
    expect(mergedRun(a,b,c,d,1.25)).toBe(true);
    expect(mergedRun(d,c,b,a,1.25)).toBe(true);
    expect(mergedRun(a,b,{x:20,y:80},{x:80,y:20},1.25)).toBe(false);
    expect(mergedRun(a,b,{x:240,y:320},{x:300,y:400},1.25)).toBe(false);
  });

  it('does not let an idle port from another device enter a frame',()=>{
    const doc=parseTopology('groups: {g: {}}\nnodes: {a: [verylongportname]}');
    const net=makeNetwork(doc),d=autoLayout(doc).recommended.drawing;
    const group=d.items.find(b=>b.id==='g')!,pin=d.pins[0]!;
    const x=center(pin).x+2, y=center(pin).y-group.h+10;
    group.titleBox.x+=x-group.x;
    group.titleBox.y+=y-group.y;
    group.x=x; group.y=y;
    d.canvas={x:-400,y:-400,w:900,h:900};
    expect(evaluate(net,d).errors).toEqual(['Port '+pin.id+' overlaps unrelated frame g']);
  });
});
