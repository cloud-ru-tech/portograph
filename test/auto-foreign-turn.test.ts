import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parse } from '../src/input.js';
import { autoLayout, evaluate, makeNetwork, restoreAutoLayout, saveAutoLayout, type Refusal } from '../src/auto/index.js';
import { bentMembers, detectBlocks } from '../src/auto/blocks.js';
import { crossingCharge } from '../src/auto/detour-price.js';
import { sizeUnit } from '../src/auto/evaluate.js';
import { foreignTurns, improvesTurns, retryForeignTurn, winsPlacement } from '../src/auto/foreign-turn.js';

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
  const {recommended:next,alternatives,work}=autoLayout(doc);
  const base=alternatives[0]!;
  expect(work!.foreignTurn).toMatchObject({attempts:4,noSlots:1,checked:3,changed:true});
  expect(next.revisions).toEqual(['foreign-turn']);
  expect([...foreignTurns(net,base.drawing).keys()]).toEqual(['fan2~yew']);
  expect(foreignTurns(net,next.drawing).size).toBe(0);
  expect(next.metrics).toMatchObject({crossings:0,bends:0});
  expect(next.metrics.cost).toBeLessThan(base.metrics.cost);
  expect(evaluate(net,next.drawing).errors).toEqual([]);
  const saved=saveAutoLayout(doc,next.drawing);
  expect(saveAutoLayout(doc,restoreAutoLayout(doc,saved))).toEqual(saved);
  const reversed=autoLayout({...doc,links:doc.links.slice().reverse(),nodes:Object.fromEntries(Object.entries(doc.nodes).reverse())});
  expect(reversed.recommended.drawing).toEqual(next.drawing);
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
  const {recommended:next,alternatives}=autoLayout(doc);
  const ids=detectBlocks(net).ids;
  expect(ids.size).toBe(12);
  expect(alternatives[0]!.revisions).toEqual(['block-chords']);
  expect(next.revisions).toEqual(['block-chords','foreign-turn']);
  expect(next.metrics).toMatchObject({crossings:5,bends:0});
  expect(bentMembers(next.drawing,ids).size).toBe(0);
  expect(evaluate(net,next.drawing).errors).toEqual([]);
});
