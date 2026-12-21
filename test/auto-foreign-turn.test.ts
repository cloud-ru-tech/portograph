import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { parse } from '../src/input.js';
import { autoLayout, evaluate, makeNetwork, restoreAutoLayout, saveAutoLayout, type Candidate, type Drawing, type Network, type Proposal, type Refusal } from '../src/auto/index.js';
import * as chords from '../src/auto/block-chords.js';
import * as blocks from '../src/auto/blocks.js';
import { bentMembers, detectBlocks } from '../src/auto/blocks.js';
import { crossingCharge } from '../src/auto/detour-price.js';
import * as evaluation from '../src/auto/evaluate.js';
import { compose, finishDrawing, sizeUnit } from '../src/auto/evaluate.js';
import { chooseBranches, foreignPairs, foreignTurns, improvesTurns, retryForeignTurn, winsPlacement } from '../src/auto/foreign-turn.js';
import { finalLabels } from '../src/auto/final-labels.js';
import { keepsLabelBorders } from '../src/auto/link-labels.js';
import { orderForSearch } from '../src/auto/order.js';
import { beforeFreeAlign } from './free-align-stage.js';


const read=(name:string)=>parse(readFileSync('goldens/synthetic/'+name+'.yaml','utf8'));
const small='a-turn-in-another-group-repacks-the-feeds';

it('counts actual turns strictly inside unrelated frames once, even in nested groups',()=>{
  const doc=read(small),net=makeNetwork(doc),d=autoLayout(doc).recommended.drawing;
  const wire=d.links.find(w=>w.id==='fan2~yew')!;
  const den=d.items.find(b=>b.id==='den')!,bay=d.items.find(b=>b.id==='bay')!;
  const x=den.x+den.w/2,y=den.y+den.h/2;
  const turns=()=>foreignTurns(net,d).get(wire.id)?.count??0;
  wire.points=[{x:x-100,y},{x,y},{x:x+100,y}];
  expect(turns()).toBe(0);
  wire.points[1]={x:den.x,y:y-5};
  expect(turns()).toBe(0);
  wire.points[1]={x,y:y-5};
  expect(turns()).toBe(1);
  Object.assign(bay,{x:den.x-1,y:den.y-1,w:den.w+2,h:den.h+2});
  den.parent=bay.id;
  expect(turns()).toBe(1);
  d.items.find(b=>b.id==='fan')!.parent=den.id;
  expect(turns()).toBe(0);
});

it('tries four sides on the winner alone, keeps the incumbent and replays the winning geometry',()=>{
  const doc=read(small),net=makeNetwork(doc);
  const full=autoLayout(doc),{recommended:next,alternatives,work}=beforeFreeAlign(full);
  const base=alternatives[0]!;
  expect(work!.foreignTurn).toMatchObject({attempts:4,noSlots:1,checked:3,changed:true});
  expect(next.revisions).toEqual(['foreign-turn']);
  // Free alignment then moves a block of the retried drawing; the foreign turn stays gone.
  expect(full.recommended.revisions).toEqual(['foreign-turn','free-align']);
  expect(foreignTurns(net,full.recommended.drawing).size).toBe(0);
  const final=saveAutoLayout(doc,full.recommended.drawing);
  expect(saveAutoLayout(doc,restoreAutoLayout(doc,final))).toEqual(final);
  expect([...foreignTurns(net,base.drawing).keys()]).toEqual(['fan2~yew']);
  expect(foreignTurns(net,next.drawing).size).toBe(0);
  expect([foreignPairs(base.drawing),foreignPairs(next.drawing)]).toEqual([1,1]);
  expect(next.metrics).toMatchObject({crossings:0,bends:0});
  expect(next.metrics.cost).toBeLessThan(base.metrics.cost);
  expect(evaluate(net,next.drawing).errors).toEqual([]);
  const saved=saveAutoLayout(doc,next.drawing);
  expect(saveAutoLayout(doc,restoreAutoLayout(doc,saved))).toEqual(saved);
  const reversed=autoLayout({...doc,links:doc.links.slice().reverse(),nodes:Object.fromEntries(Object.entries(doc.nodes).reverse())});
  expect(reversed.recommended.drawing).toEqual(full.recommended.drawing);
  expect(reversed.work!.foreignTurn).toEqual(work!.foreignTurn);
  expect(retryForeignTurn(net,[next],[]).skip).toBe('no-turn');
  expect(retryForeignTurn(net,[{...base,paired:true}],[]).skip).toBe('ordered');
  expect(autoLayout(doc,{fast:true}).work!.foreignTurn).toBeUndefined();
});

it('leaves the incumbent byte for byte intact when both valid proposals lose',()=>{
  const doc=read('a-foreign-turn-cannot-buy-a-crossing'),net=makeNetwork(doc);
  const {recommended:base,work}=autoLayout(doc);
  expect(work!.foreignTurn).toMatchObject({turns:3,attempts:4,checked:4,lost:2,changed:false});
  expect(base.metrics.crossings).toBe(0);
  const initial=JSON.stringify(base),ranked=[base],refused:Refusal[]=[];
  expect(retryForeignTurn(net,ranked,refused)).toEqual(work!.foreignTurn);
  expect(refused.map(r=>r.revision)).toEqual(['foreign-turn','foreign-turn']);
  expect(ranked).toHaveLength(1);
  expect(JSON.stringify(ranked[0])).toBe(initial);
});

it('cannot move a turn to another wire or increase its count there',()=>{
  const before=new Map([['ash',{count:3}],['elm',{count:1}]]);
  expect(improvesTurns(before,before)).toBe(false);
  expect(improvesTurns(before,new Map([['bay',{count:1}]]))).toBe(false);
  expect(improvesTurns(before,new Map([['elm',{count:2}]]))).toBe(false);
  expect(improvesTurns(before,new Map([['elm',{count:1}]]))).toBe(true);
});

it('charges the whole sheet for an extra crossing and requires a bend and a clear angle',()=>{
  const doc=read(small),net=makeNetwork(doc),base=autoLayout(doc).recommended;
  // Isolate the admission boundary from the placement generator.
  const m={...base.metrics,crossings:1,maxCrossingsPerLink:1,bends:1,length:5000};
  const price=crossingCharge(m,net.links.length,sizeUnit(net),1);
  const n={...m,crossings:2,bends:0,cost:m.cost-1,length:m.length-price-1};
  const d=base.drawing,[a,b]=d.links;
  a!.points=[{x:0,y:0},{x:10,y:0}];
  b!.points=[{x:5,y:-1},{x:5,y:1}];
  const accept=()=>winsPlacement(net,{...base,metrics:m},{...base,metrics:n},new Set([a!.id]));
  expect(accept()).toBe(true);
  for(const field of ['maxCrossingsPerLink','shallowCrossings','crowdedBends','traceTurns','area','againstFlow','cost'] as const) {
    const saved=n[field];
    n[field]=m[field]+1;
    expect(accept(),field).toBe(false);
    n[field]=saved;
  }
  n.length+=2;
  expect(accept()).toBe(false);
  n.length-=2;
  n.bends=1;
  expect(accept()).toBe(false);
  n.bends=0;
  b!.points=[{x:0,y:-1},{x:10,y:1}];
  expect(accept()).toBe(false);
});

it('starts from the settled block decision and preserves every protected chord',()=>{
  const doc=read('a-step-keeps-the-vertical-it-reached'),net=makeNetwork(doc);
  const {recommended:next,alternatives,refused}=autoLayout(doc);
  const ids=detectBlocks(net).ids;
  expect(ids.size).toBe(12);
  expect(alternatives[0]!.revisions).toEqual(['block-chords']);
  expect(next.revisions).toEqual(['block-chords','foreign-turn']);
  expect(next.metrics).toMatchObject({crossings:5,bends:0});
  expect(bentMembers(next.drawing,ids).size).toBe(0);
  expect(evaluate(net,next.drawing).errors).toEqual([]);
  const base=alternatives[0]!;
  expect([foreignPairs(base.drawing),foreignPairs(next.drawing)]).toEqual([1,1]);
  // North cannot consume the 36 px between zone3 and stationary zone1.
  const north=refused.find(r=>r.errors[0]?.startsWith('N:'))!;
  expect(north.errors).toContain('N: Overlapping bodies zone4 and zone2');
  expect(north.errors.join(' ')).not.toMatch(/Overlapping bodies (zone3 and zone1|zone1 and zone3)/);
  const prior=[base];
  expect(retryForeignTurn(net,prior,[],base.drawing)).toMatchObject({changed:false,lost:1});
  expect(prior).toEqual([base]);
});

// Extend the small incumbent with measured bodies. Every retry below
// starts with a complete drawing that passes the strict stage 5 check.
function scene() {
  const doc=read(small),d=beforeFreeAlign(autoLayout(doc)).alternatives[0]!.drawing;
  function add(net:Network,id:string,x:number,y:number,w:number,h:number) {
    const b=net.items.find(i=>i.id===id)!,t=b.title;
    const top=b.kind==='group'?(b.titleSide==='bottom'?h-t.h-6:6):(h-t.h)/2;
    d.items.push({...b,x,y,w,h,titleBox:{x:x+(w-t.w)/2,y:y+top,w:t.w,h:t.h}});
  }
  function shift(group:string,dx:number) {
    for(const b of d.items) if(b.id===group || b.parent===group) {b.x+=dx;b.titleBox.x+=dx;}
    for(const p of d.pins) if(p.owner.startsWith(group)) p.x+=dx;
    for(const w of d.links) if(w.id.startsWith(group)) w.points[0]!.x+=dx;
  }
  function checked(net:Network):Candidate {
    const drawing=compose(net,d,d.links);
    const {errors,metrics}=finishDrawing(net,drawing);
    expect(errors).toEqual([]);
    return {drawing,metrics,engine:'general',variant:0};
  }
  return {doc,d,add,shift,checked};
}

it('counts both turns and tries the later separable frame after a sibling inside the source',()=>{
  const {doc,d,add,checked}=scene();
  doc.groups.aux={parent:'fan'};
  doc.nodes.v={ports:[],group:'aux'};
  const net=orderForSearch(makeNetwork(doc));
  add(net,'aux',1,97,128,134);
  add(net,'v',70,184,48,36);
  const fan=d.items.find(b=>b.id==='fan')!;
  Object.assign(fan,{x:-8,w:235,h:237});
  fan.titleBox.x=90;
  d.links.find(w=>w.id==='fan2~yew')!.points[1]!.y=220;
  const base=checked(net);
  expect(foreignTurns(net,d).get('fan2~yew')).toMatchObject({count:2,plan:{frame:{id:'den'}}});
  expect(retryForeignTurn(net,[base],[])).toMatchObject({turns:2,attempts:4});
});

it('skips the retry when no turn separates the three branches',()=>{
  expect(autoLayout(read('wrap-duo')).work!.foreignTurn).toMatchObject({turns:1,attempts:0,skip:'no-branches'});
});

it('refuses a retry that trades two foreign turns for one on a different wire',()=>{
  const {doc,d,add,checked}=scene();
  doc.nodes.za={group:'',ports:[]};
  doc.nodes.zb={group:'',ports:[]};
  doc.links.push({from:{node:'za'},to:{node:'zb'}});
  const net=orderForSearch(makeNetwork(doc));
  const wire=net.links.find(w=>w.id==='za~zb')!;
  add(net,'za',-47,530,48,36);
  add(net,'zb',78,58,48,36);
  const a=net.pins.find(p=>p.id===wire.from)!,b=net.pins.find(p=>p.id===wire.to)!;
  d.pins.push({...a,side:'N',x:-23-a.w/2,y:530-a.h/2},{...b,side:'S',x:102-b.w/2,y:94-b.h/2});
  d.links.push({...wire,points:[{x:-23,y:530},{x:-23,y:284},{x:102,y:284},{x:102,y:94}]});
  d.links.find(w=>w.id==='fan2~yew')!.points[1]={x:15,y:269};
  const base=checked(net),ranked=[base],refused:Refusal[]=[];
  const turns=(drawing:Drawing)=>[...foreignTurns(net,drawing)].map(([id,t])=>[id,t.count]);
  expect(turns(base.drawing)).toEqual([['fan2~yew',2]]);
  // Observe the only complete trial. West moves Den across a bend of
  // the stationary wire without increasing the number of foreign pairs.
  const check=vi.spyOn(evaluation,'finishDrawing');
  try {
    const work=retryForeignTurn(net,ranked,refused);
    expect(check).toHaveBeenCalledTimes(1);
    const west=check.mock.calls[0]![1],result=evaluate(net,west);
    expect(result.errors).toEqual([]);
    expect(result.metrics.cost).toBeLessThan(base.metrics.cost);
    expect(turns(west)).toEqual([['za~zb',1]]);
    expect([foreignPairs(base.drawing),foreignPairs(west)]).toEqual([2,2]);
    expect(work).toMatchObject({checked:1,guarded:1,lost:0,changed:false});
    expect(refused).toEqual([]);
    expect(ranked).toEqual([base]);
  } finally {check.mockRestore();}
});

it('refuses three straight foreign pairs in place of one bent pair',()=>{
  const {doc,d,add,shift,checked}=scene();
  doc.groups.hi={};
  doc.groups.lo={titleSide:'bottom'};
  doc.nodes.v={group:'hi',ports:[]};
  doc.nodes.w={group:'lo',ports:[]};
  const net=orderForSearch(makeNetwork(doc));
  add(net,'hi',67,185,64,108);
  add(net,'lo',67,396,64,108);
  add(net,'v',75,217,48,36);
  add(net,'w',75,435,48,36);
  shift('den',-40);
  for(const p of d.links.find(w=>w.id==='fan2~yew')!.points.slice(1,-1)) p.x-=40;
  const base=checked(net),ranked=[base],refused:Refusal[]=[];
  expect(foreignPairs(d)).toBe(1);
  expect(retryForeignTurn(net,ranked,refused)).toMatchObject({guarded:1,changed:false});
  expect(refused[0]!.errors).toEqual(['W: Foreign wire/frame pairs increased from 1 to 3']);
  expect(ranked).toEqual([base]);
});

function caption(label:string,x:number) {
  const {doc,d,add,shift,checked}=scene();
  doc.groups.hi={};
  doc.nodes.v={ports:[],group:'hi'};
  doc.nodes.za={ports:[],group:''};
  doc.nodes.zb={ports:[],group:''};
  doc.links.push({from:{node:'za'},to:{node:'zb'},label});
  const net=orderForSearch(makeNetwork(doc));
  const wire=net.links.find(w=>w.label)!,{w,h}=wire.label!;
  add(net,'hi',245,450,x-w/2-4-245,160);
  add(net,'v',280,520,48,36);
  add(net,'za',x-24,470,48,36);
  add(net,'zb',x-24,551,48,36);
  for(const p of net.pins) if(p.owner==='za' || p.owner==='zb') {
    d.pins.push({...p,side:p.owner==='za'?'S':'N',x:x-3,y:p.owner==='za'?503:548});
  }
  d.links.push({...wire,points:[{x,y:506},{x,y:551}],labelBox:{x:x-w/2,y:528.5-h/2,w,h}});
  shift('bay',8);
  return {net,base:checked(net)};
}

it('keeps a tight opposite gutter and checks stationary labels against moving frames',()=>{
  const {net,base}=caption('sample channel',410),ranked=[base];
  const align=finalLabels(net),before=align(base.drawing);
  expect(retryForeignTurn(net,ranked,[]).changed).toBe(true);
  const after=align(ranked[0]!.drawing);
  const box=(d:Drawing)=>d.links.find(w=>w.label)!.labelBox!;
  expect(box(after)).toEqual(box(before));
  const moved=structuredClone(after);
  moved.items.find(b=>b.id==='hi')!.w+=16;
  expect(keepsLabelBorders(before,moved)).toBe(false);
  expect(keepsLabelBorders(moved,structuredClone(moved))).toBe(true);
  const translated=structuredClone(before);
  box(translated).x-=16;
  expect(keepsLabelBorders(before,translated)).toBe(false);
});

it('rejects a translated caption on the final aligned drawings even when the nodes have room',()=>{
  const {net,base}=caption('sample channel between two leaves',480);
  const refused:Refusal[]=[],ranked=[{...base,portOrientation:'outward' as const}];
  const align=vi.fn(finalLabels(net));
  expect(retryForeignTurn(net,ranked,refused,undefined,align)).toMatchObject({guarded:1,changed:false});
  expect(align).toHaveBeenCalledWith(base.drawing);
  expect(align).toHaveBeenCalledTimes(2);
  expect(refused[0]).toMatchObject({portOrientation:'outward',errors:['W: New link label collision with a frame border']});
});

it('uses content rank for equal excess even when public ids sort in reverse',()=>{
  const {d,doc}=scene(),net=orderForSearch(makeNetwork(doc));
  const first=d.links.find(w=>w.id==='bay1~oak')!,last=d.links.find(w=>w.id==='fan2~yew')!;
  first.points=last.points;
  // Reverse the lexical order of the public ids after assigning solver ranks.
  for(const [w,id] of [[first,'zzz'],[last,'aaa']] as const) {
    net.links.find(l=>l.id===w.id)!.id=id;
    w.id=id;
  }
  const issues=foreignTurns(net,d);
  expect([...issues.keys()]).toEqual(['zzz','aaa']);
  expect(chooseBranches(issues)!.outer.id).toBe('bay');
});

it('counts fixed routes against the trial cap',()=>{
  const {net:labelNet,base}=caption('sample channel',410);
  const frame=base.drawing.items.find(b=>b.id==='fan')!;
  // A shared terminal in the rebuilt branch prevents reseating.
  const owner=base.drawing.items.find(b=>b.parent===frame.id)!;
  base.drawing.pins.find(p=>p.owner===owner.id)!.fan=2;
  expect(retryForeignTurn(labelNet,[base],[])).toMatchObject({attempts:4,fixedRoute:4,checked:0});
});

it.each([
  {rows:84,triples:30,links:120,parts:450,attempts:4},
  {rows:81,triples:34,links:121,parts:450,attempts:0},
  {rows:85,triples:29,links:120,parts:451,attempts:0},
])('bounds the retry at $links links and $parts items plus pins',({rows,triples,links,parts,attempts})=>{
  const {doc,d,add,checked}=scene();
  // Disconnected rows of two or three nodes let each limit vary alone
  // while keeping the original turn and its three branches intact.
  const positions=new Map<string,{x:number;y:number}>();
  for(let row=0;row<rows;row++) {
    let last:string|undefined;
    for(let col=0;col<(row<triples?3:2);col++) {
      const id='z'+row+'n'+col;
      doc.nodes[id]={group:'',ports:[]};
      positions.set(id,{x:800+col*200,y:100*row});
      if(last) doc.links.push({from:{node:last},to:{node:id}});
      last=id;
    }
  }
  const net=orderForSearch(makeNetwork(doc));
  for(const item of net.items) {
    const pos=positions.get(item.id);
    if(pos) add(net,item.id,pos.x,pos.y,item.w,item.h);
  }
  const bodies=new Map(d.items.map(b=>[b.id,b])),pins=new Map(net.pins.map(p=>[p.id,p]));
  function seat(id:string,side:'E'|'W') {
    const pin=pins.get(id)!,body=bodies.get(pin.owner)!;
    const x=body.x+(side==='E'?body.w:0),y=body.y+body.h/2;
    d.pins.push({...pin,side,x:x-pin.w/2,y:y-pin.h/2});
    return {x,y};
  }
  for(const wire of net.links) if(positions.has(pins.get(wire.from)!.owner)) {
    d.links.push({...wire,points:[seat(wire.from,'E'),seat(wire.to,'W')]});
  }
  const base=checked(net);
  expect([d.links.length,d.items.length+d.pins.length]).toEqual([links,parts]);
  expect(foreignTurns(net,d).size).toBe(1);
  const work=retryForeignTurn(net,[base],[]);
  expect(work.attempts).toBe(attempts);
  expect(work.skip).toBe(attempts===0?'large':undefined);
});

it('respects every ordered family and an incomplete block catalogue',()=>{
  const {doc,checked}=scene(),net=makeNetwork(doc),base=checked(net);
  const ordered:Partial<Proposal>[]=[{paired:true},{regionalFabric:true},{strategy:'shared-hubs'},
    {revisions:['matrix','clearance']},{fabric:{axis:'horizontal',bands:2,rows:2,columns:2,compact:false}}];
  for(const family of ordered) {
    expect(retryForeignTurn(net,[{...base,...family}],[])).toMatchObject({skip:'ordered',attempts:0});
  }
  const spy=vi.spyOn(blocks,'detectBlocks').mockImplementationOnce((_,work)=>{
    work!.scanExhausted=true;
    return {blocks:[],ids:new Set()};
  });
  try {
    expect(retryForeignTurn(net,[base],[])).toMatchObject({skip:'block-limit',attempts:0});
  } finally {spy.mockRestore();}
});

it('vetoes a checked attempt that bends a straight protected member',()=>{
  const doc=read('a-step-keeps-the-vertical-it-reached'),net=makeNetwork(doc);
  const base=autoLayout(doc).alternatives[0]!,ranked=[base],refused:Refusal[]=[];
  // Simulate a later router returning a valid bend on a member. The normal
  // chord generator cannot make this mistake, so exercise the actual veto.
  const seat=chords.seatChords;
  const spy=vi.spyOn(chords,'seatChords').mockImplementationOnce((...args)=>{
    const draft=seat(...args)!;
    const wire=draft.links.find(w=>w.id==='ct1~core-cloud')!,[a,b]=wire.points;
    wire.points.splice(1,0,{x:(a!.x+b!.x)/2,y:(a!.y+b!.y)/2+1});
    return draft;
  });
  try {
    expect(retryForeignTurn(net,ranked,refused)).toMatchObject({guarded:1,changed:false});
    expect(refused[0]!.errors).toEqual(['W: Revision bends a straight block member']);
    expect(ranked).toEqual([base]);
  } finally {spy.mockRestore();}
});
