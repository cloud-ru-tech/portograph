import { expect, it } from 'vitest';
import { improveCrossings } from '../src/auto/crossing.js';
import { compose, evaluate, finishDrawing } from '../src/auto/evaluate.js';
import { center } from '../src/auto/place.js';
import type { Body, Network, Terminal } from '../src/auto/types.js';

function parallel(mixedSizes=false) {
  const title={text:'A',w:12,h:12,font:10,lineHeight:12,weight:400 as const};
  const items: Body[]=[0,700].map(x=>({
    id:String(x),kind:'node',title,margin:8,x,y:0,w:100,h:100,
    titleBox:{x:x+40,y:40,w:12,h:12},
  }));
  const pins: Terminal[]=items.flatMap((b,i)=>[40,60].map((y,j)=>{
    const w=mixedSizes && j?20:16;
    return {id:b.id+'-'+j,owner:b.id,kind:'named' as const,label:title,active:true,
      side:i?'W' as const:'E' as const,w,h:16,x:(i?700:100)-w/2,y:y-8};
  }));
  const links=[0,1].map(i=>{
    const a=pins[i]!,b=pins[3-i]!;
    return {id:String(i)+'-cable',from:a.id,to:b.id,primary:false,points:[center(a),center(b)]};
  });
  const net: Network={items,pins,links,peers:[]};
  const drawing=compose(net,{items,pins},links);
  const {metrics,errors}=finishDrawing(net,drawing);
  expect(errors).toEqual([]);
  expect(metrics.shallowCrossings).toBe(1);
  return {net,base:{drawing,metrics}};
}

it('exchanges two occupied slots without changing parallel cable identities or retaining stale traces',()=>{
  const {net,base}=parallel();
  const original=structuredClone({net,base});
  expect(improveCrossings(net,base,0)).toBeUndefined();
  const result=improveCrossings(net,base,1)!;
  expect(result.metrics).toMatchObject({crossings:0,maxCrossingsPerLink:0,bends:0});
  expect(result.drawing.links.map(w=>w.trace)).toEqual([undefined,undefined]);
  expect(evaluate(net,result.drawing)).toEqual({errors:[],metrics:result.metrics});
  expect(improveCrossings(net,base,1)).toEqual(result);
  expect({net,base}).toEqual(original);
  expect(improveCrossings(net,result,8)).toBeUndefined();
});

it('opens a shallow X with one short bend when slots differ in size',()=>{
  const {net,base}=parallel(true);
  const result=improveCrossings(net,base,8)!;
  expect(result.metrics).toMatchObject({crossings:1,maxCrossingsPerLink:1,shallowCrossings:0,bends:1});
  expect(result.metrics.length).toBeLessThan(base.metrics.length*1.05);
  expect(result.drawing.pins).toEqual(base.drawing.pins);
  expect(evaluate(net,result.drawing)).toEqual({errors:[],metrics:result.metrics});
});
