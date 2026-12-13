import { readFileSync } from 'node:fs';
import { parse } from '../src/input.js';
import { autoLayout } from '../src/auto/index.js';
import { expect, it } from 'vitest';
import { adapt } from '../src/auto/adaptive.js';
import { compose, evaluate, finishDrawing } from '../src/auto/evaluate.js';
import { center } from '../src/auto/place.js';
import { improvePortOrder } from '../src/auto/port-order.js';
import type { Body, Face, Network, Terminal } from '../src/auto/types.js';

it('connects shuffled port banks without a crossing or a detour',()=>{
  const doc=parse(readFileSync('goldens/synthetic/a-shuffled-port-bank-keeps-parallel-links-clear.yaml','utf8'));
  const {drawing,metrics}=autoLayout(doc).recommended;
  expect(drawing.links).toHaveLength(4);
  expect(metrics).toMatchObject({crossings:0,bends:0});
});

// A returning cable crosses three neighbours. Its first bend is above the
// bank, while the rest of the route passes below it.
function returning(side: Face, blocked=false) {
  const title={text:'A',w:12,h:12,font:10,lineHeight:12,weight:400 as const};
  const horizontal=side==='N' || side==='S';
  function point(x: number,y: number) {
    if (side==='E' || side==='S') x=500-x;
    return horizontal?{x:y,y:x}:{x,y};
  }
  const items: Body[]=[400,0].map((x,i)=>{
    const c=point(x+50,50);
    return {id:String(i),kind:'node',title,margin:8,x:c.x-50,y:c.y-50,w:100,h:100,
      titleBox:{x:c.x-6,y:c.y-6,w:12,h:12}};
  });
  if (blocked) items.push({id:'obstacle',kind:'node',title,margin:0,x:290,y:87,w:24,h:24,
    titleBox:{x:296,y:93,w:12,h:12}});
  const opposite={N:'S',S:'N',E:'W',W:'E'} as const;
  const pins: Terminal[]=items.slice(0,2).flatMap((b,i)=>[30,50,70,90].map((y,j)=>{
    const c=point(i?100:400,y);
    return {id:b.id+'-'+j,owner:b.id,kind:'named' as const,label:title,active:true,
      side:i?opposite[side]:side,w:16,h:16,x:c.x-8,y:c.y-8};
  }));
  const links=[7,4,5,6].map((j,i)=>{
    const a=pins[i]!, b=pins[j]!;
    const points=[center(a),...(i?[]:[point(340,10),point(170,104)]),center(b)];
    return {id:String(i),primary:false,...(i%2 || horizontal
      ? {from:b.id,to:a.id,points:points.reverse()} : {from:a.id,to:b.id,points})};
  });
  const net: Network={items,pins,links,peers:[]};
  const drawing=compose(net,{items,pins},links);
  const {metrics,errors}=finishDrawing(net,drawing);
  expect(errors).toEqual([]);
  expect(metrics.crossings).toBe(3);
  return {net,base:{drawing,metrics}};
}

it.each(['N','S','E','W'] as const)('slides through the %s bank and drops the stale approach',side=>{
  const {net,base}=returning(side);
  const before=structuredClone(base);
  const result=improvePortOrder(net,base,1)!;
  expect(result.metrics).toMatchObject({crossings:0,bends:1});
  expect(result.metrics.length).toBeLessThan(base.metrics.length);
  expect(result.drawing.pins.slice(0,4).map(center)).toEqual([3,0,1,2].map(i=>center(base.drawing.pins[i]!)));
  expect(result.drawing.pins.slice(4)).toEqual(base.drawing.pins.slice(4));
  expect(evaluate(net,result.drawing)).toEqual({errors:[],metrics:result.metrics});
  expect(base).toEqual(before);
  expect(improvePortOrder(net,base,1)).toEqual(result);
  expect(improvePortOrder(net,result,8)).toBeUndefined();
});

it('repairs a new obstruction before submitting the order to adaptive selection',()=>{
  const {net,base}=returning('W',true);
  const ranked=[{...base,engine:'grid' as const,variant:0}];
  adapt(net,ranked,undefined,[],{'port-order':improvePortOrder});
  expect(ranked[0]).toMatchObject({revisions:['port-order'],metrics:{crossings:0,bends:2}});
  expect(evaluate(net,ranked[0]!.drawing).errors).toEqual([]);
});

it('respects the work budget and leaves fan attachments fixed',()=>{
  const {net,base}=returning('N');
  expect(improvePortOrder(net,base,0)).toBeUndefined();
  base.drawing.pins[0]!.fan=16;
  expect(improvePortOrder(net,base,8)).toBeUndefined();
});

it('trades approaches when the crossing comes after both first bends',()=>{
  const {net,base}=returning('W');
  const {items,pins}=base.drawing;
  const ends=[pins[0]!,pins[3]!,pins[4]!,pins[7]!];
  const links=[0,1].map(i=>{
    const a=ends[i]!, b=ends[3-i]!;
    return {id:String(i),primary:false,from:a.id,to:b.id,
      points:[center(a),{x:300,y:center(a).y},center(b)]};
  });
  const scene={items,pins:ends};
  const pair={...net,...scene,links};
  const drawing=compose(pair,scene,links);
  const {metrics,errors}=finishDrawing(pair,drawing);
  expect(errors).toEqual([]);
  expect(metrics.crossings).toBe(1);
  const next=improvePortOrder(pair,{drawing,metrics},8)!;
  expect(next.metrics).toMatchObject({crossings:0,bends:0});
  expect(evaluate(pair,next.drawing).errors).toEqual([]);
});

it.each(['clear','full','hairpin'])('checks an opposite face on a crossing-free return (%s)',scenario=>{
  const {net,base}=returning('W');
  const {items,pins}=base.drawing;
  const a={...pins[0]!,side:'N' as const,x:442,y:-8}, b=pins[7]!;
  const links=[{id:'return',primary:false,from:b.id,to:a.id,
    points:[center(b),{x:365,y:scenario==='hairpin'?260:170},{x:365,y:-45},{x:450,y:-45},center(a)]}];
  const idle=scenario==='full'?[404,424,444,464].map(x=>({...a,id:'idle'+x,active:false,x,y:92,side:'S' as const})):[];
  const scene={items,pins:[a,b,...idle]};
  const sheet={...net,...scene,links};
  const drawing=compose(sheet,scene,links);
  const {metrics,errors}=finishDrawing(sheet,drawing);
  expect(errors).toEqual([]);
  expect(metrics).toMatchObject({crossings:0,bends:3});
  const result=improvePortOrder(sheet,{drawing,metrics},8);
  if (scenario!=='clear') expect(result).toBeUndefined();
  else {
    expect(result?.drawing.pins[0]?.side).toBe('S');
    expect(result?.metrics).toMatchObject({crossings:0,bends:1});
    expect(result?.metrics.length).toBeLessThan(metrics.length);
    expect(evaluate(sheet,result!.drawing).errors).toEqual([]);
  }
});
