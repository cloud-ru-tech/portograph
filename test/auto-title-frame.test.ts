import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { keepsClearance } from '../src/auto/detour.js';
import { shiftFrame } from '../src/auto/direct-lines.js';
import { compose } from '../src/auto/evaluate.js';
import { separation } from '../src/auto/frames.js';
import { GAP } from '../src/auto/grid/layout.js';
import { autoLayout, makeNetwork } from '../src/auto/index.js';
import type { Body, Drawing, Face, Network, Rect, Terminal, Wire } from '../src/auto/types.js';
import { parse } from '../src/input.js';

// Form 2 of a title turn (the frame moves round its content) keeps what
// placement and fitFrames guarantee. The scene is placed by hand so that
// each guarantee is the only one at stake.
const net=makeNetwork(parse(`portograph: 2
title: Sheet
groups:
  outer: { label: Outer }
  top: { label: Top, parent: outer }
  bot: { label: Bot }
  west: { label: West }
  east: { label: East }
nodes:
  n1: { group: top }
  n2: { group: bot }
  w1: { group: west }
  w2: { group: east }
links:
  - { from: w1, to: w2, label: Rail }
  - { from: outer, to: n2 }
`));

type Place={x:number;y:number;w:number;h:number;bottom?:boolean};
const overlaps=(a:Rect,b:Rect)=>a.x<b.x+b.w && b.x<a.x+a.w && a.y<b.y+b.h && b.y<a.y+a.h;

/** Bodies at `at`, terminals at `pins`, links at `links`, composed as stage 4 does. */
function scene(at:Record<string,Place>,pins:Record<string,[number,number,Face]>,links:Record<string,{points:[number,number][];label?:[number,number]}>):Drawing {
  const items:Body[]=net.items.map(item=>{
    const {x,y,w,h,bottom}=at[item.id]!,t=item.title;
    return {...item,x,y,w,h,titleBox:{x:x+(w-t.w)/2,y:bottom?y+h-6-t.h:y+6,w:t.w,h:t.h}};
  });
  const terminals:Terminal[]=net.pins.map(p=>{
    const [x,y,side]=pins[p.id]!;
    return {...p,x:x-3,y:y-3,w:6,h:6,side};
  });
  const wires:Wire[]=net.links.map(c=>{
    const {points,label}=links[c.id]!;
    return {...c,points:points.map(([x,y])=>({x,y})),...(label && c.label ? {labelBox:{x:label[0],y:label[1],w:c.label.w,h:c.label.h}}:{})};
  });
  return compose(net as Network,{items,pins:terminals},wires);
}

// Outer holds Top, whose title is at the top and whose content sits low:
// form 2 moves Top down 24 px and Outer grows 24 px at the bottom.
// Each refusal below changes one thing in this scene; the first test
// shows that the scene itself passes.
const at:Record<string,Place>={
  outer:{x:0,y:0,w:400,h:174}, top:{x:16,y:30,w:368,h:120}, n1:{x:176,y:84,w:48,h:36},
  bot:{x:480,y:0,w:120,h:100}, n2:{x:516,y:40,w:48,h:36},
  west:{x:0,y:240,w:120,h:100}, w1:{x:36,y:280,w:48,h:36},
  east:{x:520,y:240,w:120,h:100}, w2:{x:556,y:280,w:48,h:36},
};
const pins:Record<string,[number,number,Face]>={
  'outer:0:from':[400,40,'E'], 'n2:0:to':[516,58,'W'], 'w1:1:from':[84,298,'E'], 'w2:1:to':[556,298,'W'],
};
const links=(rail=298,label=270)=>({
  'outer~n2':{points:[[400,40],[516,58]] as [number,number][]},
  'w1~w2':{points:[[84,rail],[556,rail]] as [number,number][],label:[180,label] as [number,number]},
});
const frame=(d:Drawing,id:string)=>d.items.find(b=>b.id===id)!;

it('moves the frame round its content and grows the ancestor by what the content needs',()=>{
  const d=scene(at,pins,links()),out=shiftFrame(net,d,'top')!;
  expect(out).toBeDefined();
  expect(frame(out,'top').y).toBe(54);
  expect(frame(out,'n1').y).toBe(84);
  // Outer keeps the 24 px it had below Top, no more.
  expect(frame(out,'outer').y+frame(out,'outer').h).toBe(198);
  // The canvas is composed again, as stage 4 composes it.
  expect(out.canvas).toEqual(compose(net,{items:out.items,pins:out.pins},out.links).canvas);
});

it('grows an ancestor once for two children that shift, only past its content',()=>{
  // Two child frames side by side in Outer: each would need the same 24 px.
  const two=makeNetwork(parse(`portograph: 2
groups:
  outer: { label: Outer }
  left: { label: Left, parent: outer }
  right: { label: Right, parent: outer }
nodes:
  a: { group: left }
  b: { group: right }
`));
  const place:Record<string,Rect>={outer:{x:0,y:0,w:420,h:174},left:{x:16,y:30,w:180,h:120},right:{x:224,y:30,w:180,h:120},
    a:{x:82,y:84,w:48,h:36},b:{x:290,y:84,w:48,h:36}};
  const items=two.items.map(item=>{
    const r=place[item.id]!;
    return {...item,...r,titleBox:{x:r.x+(r.w-item.title.w)/2,y:r.y+6,w:item.title.w,h:item.title.h}};
  });
  let d=compose(two,{items,pins:[]},[]);
  d=shiftFrame(two,d,'left')!;
  d=shiftFrame(two,d,'right')!;
  expect(frame(d,'left').y).toBe(54);
  expect(frame(d,'right').y).toBe(54);
  expect(frame(d,'outer').y+frame(d,'outer').h).toBe(198);
});

it('keeps the sibling gap of placement, and leaves a tighter gap as it was',()=>{
  // Bot 46 px below Outer: after the move it would be 22 px away.
  const below={...at,bot:{x:100,y:220,w:120,h:100},n2:{x:136,y:260,w:48,h:36}};
  const d=scene(below,{...pins,'n2:0:to':[160,260,'N']},{...links(),'outer~n2':{points:[[400,40],[160,260]]}});
  expect(separation(frame(d,'outer'),frame(d,'bot'))).toBeGreaterThan(GAP);
  expect(shiftFrame(net,d,'top')).toBeUndefined();
  // Bot 20 px beside Outer: the move does not change that gap.
  const beside={...at,bot:{x:420,y:0,w:120,h:100},n2:{x:456,y:40,w:48,h:36}};
  const e=scene(beside,{...pins,'n2:0:to':[456,58,'W']},{...links(),'outer~n2':{points:[[400,40],[456,58]]}});
  expect(separation(frame(e,'outer'),frame(e,'bot'))).toBeLessThan(GAP);
  expect(shiftFrame(net,e,'top')).toBeDefined();
});

it('never moves a frame edge over the label of a link that passes outside it',()=>{
  // The rail runs 56 px below Outer; its label stands 5 px below Outer.
  const d=scene(at,pins,links(230,179));
  expect(shiftFrame(net,d,'top')).toBeUndefined();
});

it('takes no room for the label of a link that was just straightened: it still stands at the removed route',()=>{
  // The same label, but the rail is a new chord: its label waits for the
  // label search, so it neither refuses the move nor widens the canvas.
  const d=scene(at,pins,links(230,179)),out=shiftFrame(net,d,'top',new Set(['w1~w2']))!;
  expect(out).toBeDefined();
  expect(out.links.find(w=>w.id==='w1~w2')!.labelBox).toEqual(d.links.find(w=>w.id==='w1~w2')!.labelBox);
  const far=scene(at,pins,{...links(),'w1~w2':{points:[[84,298],[556,298]],label:[-300,298]}});
  expect(shiftFrame(net,far,'top',new Set(['w1~w2']))!.canvas.x).toBeGreaterThan(-300);
});

it('does not grow an ancestor that owns a terminal on that side',()=>{
  const d=scene(at,{...pins,'outer:0:from':[200,174,'S']},{...links(),'outer~n2':{points:[[200,174],[516,58]]}});
  expect(shiftFrame(net,d,'top')).toBeUndefined();
});

it('keeps the sheet title clear when a frame moves up',()=>{
  // Top has its title at the bottom and its content high: form 2 moves it up.
  const up={...at,top:{...at.top!,bottom:true},n1:{x:176,y:44,w:48,h:36}};
  const out=shiftFrame(net,scene(up,pins,links()),'top')!;
  expect(out).toBeDefined();
  expect(frame(out,'top').y).toBe(-26);
  for(const b of out.items) expect(overlaps(b,out.titleBox!)).toBe(false);
  expect(out.canvas).toEqual(compose(net,{items:out.items,pins:out.pins},out.links).canvas);
});

it('compares a frame that moved with every cable near it, also one that stayed',()=>{
  // The rail stays; Outer grows to 2 px above it along its whole width.
  const d=scene(at,pins,links(200,268));
  const grown={...d,items:d.items.map(b=>b.id==='outer'?{...b,h:b.h+24}:b)};
  expect(keepsClearance(d,grown,[])).toBe(false);
  expect(keepsClearance(d,d,[])).toBe(true);
});

it('keeps the margin an ancestor had past its content on a corpus sheet',()=>{
  const {recommended,alternatives}=autoLayout(parse(readFileSync(
    'goldens/synthetic/a-refused-close-up-of-card-nodes-keeps-the-node-labels-in-order.yaml','utf8')));
  const before=alternatives.find(c=>!(c.revisions??[]).includes('direct-lines'))!.drawing,d=recommended.drawing;
  const low=(x:Drawing,id:string)=>{
    const kids=x.items.filter(b=>{
      for(let p=b.parent;p!==undefined;p=x.items.find(q=>q.id===p)!.parent) if(p===id) return true;
      return false;
    });
    const f=frame(x,id);
    return f.y+f.h-Math.max(...kids.map(b=>b.y+b.h));
  };
  for(const b of d.items) if(b.kind==='group' && b.titleBox.y<b.y+b.h/2) expect(low(d,b.id)).toBeLessThanOrEqual(low(before,b.id)+1e-6);
});
