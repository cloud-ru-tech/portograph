import { expect, it } from 'vitest';
import { compose, evaluate, finishDrawing } from '../src/auto/evaluate.js';
import { improveJoint } from '../src/auto/joint.js';
import { center } from '../src/auto/place.js';
import type { Body, Caption, Network, Terminal, Wire } from '../src/auto/types.js';

const caption:Caption={text:'link',font:11,weight:400,lineHeight:14,w:24,h:14};
function node(id:string,x:number,y:number,parent?:string):Body {
  return {id,x,y,parent,w:80,h:80,kind:'node',margin:6,title:caption,titleBox:{x:x+28,y:y+33,w:24,h:14}};
}
function frame(id:string,y:number):Body {
  return {...node(id,0,y),kind:'group',w:160,h:160,titleBox:{x:68,y:y+6,w:24,h:14}};
}
function port(id:string,owner:string,x:number,y:number,side:'E'|'W'):Terminal {
  return {id,owner,x:x-6,y:y-6,w:12,h:12,kind:'named',active:true,side};
}
function wire(p:Terminal,q:Terminal):Wire {
  return {id:p.id+'-'+q.id,from:p.id,to:q.id,primary:false,points:[center(p),center(q)]};
}
function seed(items:Body[],pins:Terminal[],links:Wire[]) {
  const net:Network={items,pins,links,peers:[]};
  const drawing=compose(net,{items,pins},links);
  const {metrics,errors}=finishDrawing(net,drawing);
  expect(errors).toEqual([]);
  return {net,base:{drawing,metrics}};
}

it('exchanges whole sibling frames at a crossing and clears obsolete traces',()=>{
  const a=port('a','left',120,90,'E'), b=port('b','right',120,330,'E');
  const c=port('c','top',520,90,'W'), e=port('e','bottom',520,330,'W');
  const {net,base}=seed([frame('upper',0),frame('lower',240),
    node('left',40,50,'upper'),node('right',40,290,'lower'),
    node('top',520,50),node('bottom',520,290)],[a,b,c,e],[wire(a,e),wire(b,c)]);
  expect(base.metrics.crossings).toBe(1);
  expect(base.drawing.links.every(w=>w.trace!==undefined)).toBe(true);
  const before=structuredClone({net,base});
  expect(improveJoint(net,base,0)).toBeUndefined();
  const result=improveJoint(net,base,1)!;
  expect(result.metrics.crossings).toBe(0);
  expect(result.drawing.items.map(o=>o.y)).toEqual([240,0,290,50,50,290]);
  expect(result.drawing.links.every(w=>w.trace===undefined)).toBe(true);
  expect(evaluate(net,result.drawing)).toEqual({errors:[],metrics:result.metrics});
  expect(improveJoint(net,base,1)).toEqual(result);
  expect({net,base}).toEqual(before);
  expect(improveJoint(net,result,8)).toBeUndefined();
});

it('moves a blocking body off a detour chord and replaces the label on the direct route',()=>{
  const p=port('p','source',80,40,'E'), q=port('q','sink',520,40,'W');
  const link={...wire(p,q),label:caption,labelBox:{x:275,y:-50,w:24,h:14},
    points:[center(p),{x:200,y:-26},{x:400,y:-26},center(q)]};
  const {net,base}=seed([node('source',0,0),node('sink',520,0),node('block',260,0)],[p,q],[link]);
  const result=improveJoint(net,base,2)!;
  expect(result.metrics.bends).toBe(0);
  expect(result.metrics.length).toBeLessThan(base.metrics.length);
  expect(result.drawing.items[2]!.y).not.toBe(0);
  expect(result.drawing.links[0]!.labelBox).not.toEqual(link.labelBox);
  expect(evaluate(net,result.drawing)).toEqual({errors:[],metrics:result.metrics});
});

it('untangles parallel cables without changing their identities or endpoints',()=>{
  const a=port('a','left',80,18,'E'), b=port('b','left',80,62,'E');
  const c=port('c','right',420,18,'W'), e=port('e','right',420,62,'W');
  const {net,base}=seed([node('left',0,0),node('right',420,0)],[a,b,c,e],[wire(a,e),wire(b,c)]);
  const result=improveJoint(net,base,4)!;
  expect(result.metrics.crossings).toBe(0);
  expect(evaluate(net,result.drawing)).toEqual({errors:[],metrics:result.metrics});
});
