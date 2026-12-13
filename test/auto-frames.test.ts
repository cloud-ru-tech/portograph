import { expect, it } from 'vitest';
import { autoLayout, makeNetwork, parseTopology, renderAutoDrawio, renderAutoSvg,
  restoreAutoLayout, saveAutoLayout } from '../src/auto/index.js';
import { compose, evaluate } from '../src/auto/evaluate.js';
import { fitFrames } from '../src/auto/frames.js';
import { center, placeScene } from '../src/auto/place.js';
import type { Placement, Point } from '../src/auto/types.js';

function example(source:string,boxes:Placement,via:Point[]=[]) {
  const net=makeNetwork(parseTopology(source));
  const scene=placeScene(net,()=>boxes,0);
  const link=net.links[0]!;
  const point=(id:string)=>center(scene.pins.find(p=>p.id===id)!);
  const drawing=compose(net,scene,[{...link,points:[point(link.from),...via,point(link.to)]}]);
  expect(evaluate(net,drawing).errors).toEqual([]);
  return {net,drawing};
}

const g={x:0,y:0,w:240,h:200};
const a={x:40,y:80,w:60,h:40};
const b={...a,x:320};

it('leaves straight crossings and deliberate frame attachments alone',()=>{
  for (const origin of ['a','g']) {
    const {net,drawing}=example(`groups: {g: {}}
nodes: {a: {group: g}, b: {}}
links: [[${origin}, b]]`,{a,b,g});
    expect(fitFrames(net,drawing)).toBeUndefined();
  }
});

it('separates a long tangent with both ends beyond the frame, without capturing the cable',()=>{
  const {net,drawing}=example(`groups: {g: {}}
nodes: {a: {}, b: {}}
links: [[a,b]]`,{a:{...a,x:-160,y:180},b:{...b,y:180},g});
  const before=structuredClone(drawing);
  const fitted=fitFrames(net,drawing)!;
  const frame=fitted.drawing.items.find(i=>i.id==='g')!;
  expect(frame.y+frame.h).toBeLessThanOrEqual(195);
  expect(fitted.drawing.links).toEqual(drawing.links);
  expect(fitted.drawing.pins).toEqual(drawing.pins);
  expect(drawing).toEqual(before);
});

it('keeps an internal bend in its nested frame and does not displace a sibling',()=>{
  const outer={x:-60,y:-100,w:650,h:400};
  const {net,drawing}=example(`groups: {outer: {}, g: {parent: outer}, other: {parent: outer}}
nodes: {a: {group: g}, b: {group: g}}
links: [[a,b]]`,{a,b:{...b,x:150},g,outer,other:{...g,x:290}},[{x:125,y:200}]);
  const fitted=fitFrames(net,drawing)!;
  const frame=fitted.drawing.items.find(i=>i.id==='g')!;
  expect(frame.y+frame.h).toBeGreaterThanOrEqual(205);
  expect(fitted.drawing.items.filter(i=>i.id!=='g')).toEqual(drawing.items.filter(i=>i.id!=='g'));
  expect(evaluate(net,fitted.drawing)).toEqual({errors:[],metrics:fitted.metrics});
});

it('finds space for the heading when moving the top edge over a horizontal return',()=>{
  const {net,drawing}=example(`groups: {g: {}}
nodes: {a: {group: g}, b: {group: g}}
links: [[a,b]]`,{a,b:{...b,x:170},g:{...g,w:280}},[{x:110,y:0},{x:160,y:0}]);
  const fitted=fitFrames(net,drawing)!;
  const frame=fitted.drawing.items.find(i=>i.id==='g')!;
  expect(frame.y).toBeLessThanOrEqual(-5);
  expect(frame.titleBox.x).not.toBe(drawing.items.find(i=>i.id==='g')!.titleBox.x);
  expect(evaluate(net,fitted.drawing).errors).toEqual([]);
});

it('keeps the labelled return and the adjacent detour inside their common frame on the routed sheet',()=>{
  // Five cards in a group, two uplinks and a labelled internal path.
  const cards=['n1','n2','n3','n4','n5'];
  const doc=parseTopology(JSON.stringify({
    sheet:{nodeContent:'card'},
    groups:{top:{label:'Top'},row:{label:'Row'},aside:{label:'Aside'}},
    nodes:{core:{label:'Core',class:'router',group:'top'},
      ...Object.fromEntries(cards.map(id=>[id,{label:id.toUpperCase(),class:'router',group:'row'}])),
      s:{label:'S',class:'router',group:'aside'}},
    links:[['core','n1'],['core','n5'],['core','s'],
      ...cards.flatMap((a,i)=>cards.slice(i+1)
        .map(b=>[a,b,{class:'sync',label:a==='n2' && b==='n4'?'backup':undefined}]))],
  }));
  const {drawing,metrics}=autoLayout(doc).recommended;
  const r=drawing.items.find(i=>i.id==='row')!;
  const internal=drawing.links.filter(l=>l.id==='n2~n4'||l.id==='n2~n5');
  expect(internal).toHaveLength(2);
  for (const l of internal) for (const p of l.points) {
    expect(Math.min(p.x-r.x,p.y-r.y,r.x+r.w-p.x,r.y+r.h-p.y)).toBeGreaterThanOrEqual(5);
  }
  expect(evaluate(makeNetwork(doc),drawing)).toEqual({errors:[],metrics});
  const replay=restoreAutoLayout(doc,saveAutoLayout(doc,drawing));
  expect(renderAutoSvg(replay)).toBe(renderAutoSvg(drawing));
  expect(renderAutoDrawio(replay)).toBe(renderAutoDrawio(drawing));
});
