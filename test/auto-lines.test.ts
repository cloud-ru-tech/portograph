import { directLines } from '../src/auto/direct-lines.js';
import { compose, enters } from '../src/auto/evaluate.js';
import { center, placeScene } from '../src/auto/place.js';
import type { Candidate, Refusal } from '../src/auto/ranking.js';
import type { Body, Face } from '../src/auto/types.js';
import { drawioOrder, haloParent } from '../src/auto/halo.js';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parse } from '../src/input.js';
import { autoLayout, evaluate, makeNetwork, renderAutoDrawio, renderAutoSvg, restoreAutoLayout, saveAutoLayout } from '../src/auto/index.js';
import { seatChords } from '../src/auto/block-chords.js';
import { assertPreviousGeometry } from '../src/auto/stability.js';

const read=(name:string)=>parse(readFileSync('goldens/synthetic/'+name+'.yaml','utf8'));

it('requires both the group halo and a single segment behind it, including on replay',()=>{
  const doc=read('a-chord-can-pass-behind-a-group-title'),net=makeNetwork(doc);
  const base=autoLayout(doc).recommended.drawing;
  const ids=net.links.map(w=>w.id);
  const drawing=seatChords(base,ids,new Set(ids),'y')!;
  const frame=drawing.items.find(b=>b.kind==='group')!;
  delete frame.titleHalo;
  expect(evaluate(net,drawing).errors).toContainEqual(expect.stringContaining('crosses text garden'));
  frame.titleHalo=true;
  expect(evaluate(net,drawing).errors).toEqual([]);
  const restored=restoreAutoLayout(doc,saveAutoLayout(doc,drawing));
  expect(renderAutoSvg(restored)).toContain('paint-order="stroke"');
  expect(renderAutoDrawio(restored)).toContain('pg-kind="group-title"');
  for(const w of drawing.links) {
    const [a,b]=w.points;
    w.points.splice(1,0,{x:(a!.x+b!.x)/2+1,y:(a!.y+b!.y)/2});
  }
  expect(()=>saveAutoLayout(doc,drawing)).toThrow(/crosses text garden/);
});

it('reseats an entire bank without moving bodies and replays the extra crossings',()=>{
  const doc=read('a-block-reseats-straight-members-for-direct-lines');
  const {recommended:next,alternatives,work}=autoLayout(doc),base=alternatives[0]!;
  expect(next.revisions?.at(-1)).toBe('direct-lines');
  expect(next.drawing.items.map(({x,y,w,h})=>[x,y,w,h])).toEqual(base.drawing.items.map(({x,y,w,h})=>[x,y,w,h]));
  expect(next.drawing.links.every(w=>w.points.length===2)).toBe(true);
  expect(next.metrics.crossings).toBeGreaterThan(base.metrics.crossings);
  expect(next.metrics.bends).toBe(0);
  expect(work!.direct!.changed).toBeGreaterThan(0);
  const reversed=autoLayout({...doc,links:doc.links.slice().reverse(),nodes:Object.fromEntries(Object.entries(doc.nodes).reverse())});
  expect(reversed.recommended.drawing).toEqual(next.drawing);
  expect(restoreAutoLayout(doc,saveAutoLayout(doc,next.drawing))).toEqual(next.drawing);
});

it('never passes a chord behind the label of another link',()=>{
  const doc=parse(['nodes:','  east: {ports: [one]}','  west: {ports: [two]}','  pine: {}','  ash: {}',
    'links:','  - [east.one, west.two, {id: signal}]','  - [pine, ash, {id: feed, label: Feed}]'].join('\n'));
  const net=makeNetwork(doc);
  const positions:Record<string,[number,number,Face]>={
    east:[240,0,'W'],west:[-240,0,'E'],pine:[0,-120,'S'],ash:[0,120,'N'],
  };
  const plan=new Map(net.pins.map(p=>[p.id,{side:positions[p.owner]![2],order:0}]));
  const {items,pins}=placeScene(net,n=>Object.fromEntries(n.items.map(b=>{
    const [x,y]=positions[b.id]!;
    return [b.id,{x:x-b.w/2,y:y-b.h/2,w:b.w,h:b.h}];
  })),0,false,undefined,plan);
  const point=(id:string)=>center(pins.find(t=>t.id===id)!);
  const links=net.links.map(l=>({...l,points:[point(l.from),...(l.label?[]:[{x:100,y:60},{x:-100,y:60}]),point(l.to)],
    labelBox:l.label?{x:-l.label.w/2,y:-l.label.h/2,w:l.label.w,h:l.label.h}:undefined}));
  const drawing=compose(net,{items,pins},links),{errors,metrics}=evaluate(net,drawing);
  expect(errors).toEqual([]);
  const chord=structuredClone(drawing),signal=chord.links.find(w=>w.id==='signal')!;
  signal.points=[signal.points[0]!,signal.points.at(-1)!];
  expect(evaluate(net,chord).errors).toContain('Link signal crosses link feed');
  const base:Candidate={engine:'grid',variant:0,drawing,metrics},ranked=[base],refused:Refusal[]=[];
  const initial=JSON.stringify(base);
  directLines(net,ranked,refused);
  expect(JSON.stringify(base)).toBe(initial);
  // The chord wins only where the label of feed moved to a clear place on feed.
  const next=ranked[0]!.drawing,label=next.links.find(w=>w.id==='feed')!.labelBox!;
  const [a,b]=next.links.find(w=>w.id==='signal')!.points;
  expect(evaluate(net,next).errors).toEqual([]);
  const s={a:a!,b:b!,minX:Math.min(a!.x,b!.x),maxX:Math.max(a!.x,b!.x),minY:Math.min(a!.y,b!.y),maxY:Math.max(a!.y,b!.y)};
  expect(enters(s,label)).toBe(false);
});

it('keeps a group title halo when the old routes survive a deleted link',()=>{
  const lines=['sheet: {flow: TB}','groups:','  top: {}','  mid: {titleSide: top, label: Wide middle station frame along the river}','  bot: {}',
    'nodes:','  a: {group: top, ports: [p, q, r]}','  m1: {group: mid, ports: [u, d]}','  m2: {group: mid, ports: [u, d]}','  b: {group: bot, ports: [p, q, r]}',
    'links:','  - [a.p, m1.u]','  - [a.q, b.q]','  - [a.r, m2.u]','  - [m1.d, b.p]'];
  const doc1=parse([...lines,'  - [m2.d, b.r]'].join('\n'));
  const first=autoLayout(doc1).recommended;
  expect(first.drawing.items.find(b=>b.id==='mid')!.titleHalo).toBe(true);
  const doc2=parse(lines.join('\n'));
  const next=autoLayout(doc2,{previous:saveAutoLayout(doc1,first.drawing)});
  const survived=[next.recommended,...next.alternatives].find(c=>c.strategy==='surviving-routes')!;
  expect(survived.drawing.items.find(b=>b.id==='mid')!.titleHalo).toBe(true);
});

it('accepts a title halo only as true on a group, in a previous drawing and in an export',()=>{
  const doc=read('a-chord-can-pass-behind-a-group-title'),net=makeNetwork(doc);
  const d=autoLayout(doc).recommended.drawing;
  const node=structuredClone(d),item=node.items.find(b=>b.kind==='node')!;
  item.titleHalo=true;
  expect(evaluate(net,node).errors).toContainEqual(expect.stringContaining('Missing or invalid body'));
  expect(()=>renderAutoSvg(node)).toThrow(/title halo/);
  const saved=JSON.parse(saveAutoLayout(doc,d));
  const halo=(value:unknown,kind:'node'|'group')=>{
    const copy=structuredClone(saved);
    copy.drawing.items.find((b:{kind:string})=>b.kind===kind).titleHalo=value;
    return copy.drawing;
  };
  expect(()=>assertPreviousGeometry(halo(true,'node'))).toThrow(/titleHalo/);
  expect(()=>assertPreviousGeometry(halo(false,'group'))).toThrow(/titleHalo/);
  expect(()=>assertPreviousGeometry(halo(true,'group'))).not.toThrow();
  const odd=structuredClone(d);
  (odd.items.find(b=>b.kind==='group')! as {titleHalo?:unknown}).titleHalo=false;
  expect(evaluate(net,odd).errors).toContainEqual(expect.stringContaining('Missing or invalid body'));
});

it('finds a draw.io parent that paints each haloed title above the chord, or none',()=>{
  const box=(id:string,x:number,parent?:string,titleHalo?:true)=>({id,kind:'group' as const,x,y:0,w:100,h:100,parent,
    titleBox:{x:x+10,y:10,w:80,h:20},...(titleHalo?{titleHalo}:{})}) as unknown as Body;
  const chord={points:[{x:-50,y:20},{x:350,y:20}]};
  // Two sibling frames with haloed titles: whichever paints first stays under the chord.
  expect(haloParent({items:[box('one',0,undefined,true),box('two',200,undefined,true)]},chord)).toBeNull();
  // A plain sibling paints first, so the haloed frame can hold the chord.
  expect(haloParent({items:[box('one',0,undefined,true),box('two',200)]},chord)).toBe('one');
  expect(drawioOrder({items:[box('one',0,undefined,true),box('two',200)]}).map(b=>b.id)).toEqual(['two','one']);
  expect(haloParent({items:[box('one',0),box('two',200)]},chord)).toBeUndefined();
});
