import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { parse } from '../src/input.js';
import { autoLayout, evaluate, makeNetwork, restoreAutoLayout, saveAutoLayout, type Refusal } from '../src/auto/index.js';
import { center } from '../src/auto/place.js';
import { centreLines, placeSlot, retryNearSlot } from '../src/auto/near-slots.js';
import * as graph from '../src/auto/detour-graph.js';
import { keepsClearance } from '../src/auto/detour.js';
import { routeLength } from '../src/auto/detour-graph.js';
import * as evaluation from '../src/auto/evaluate.js';
import { orderForSearch } from '../src/auto/order.js';

const doc=parse(readFileSync('goldens/synthetic/a-free-slot-closes-the-outer-line.yaml','utf8'));

it('removes the lone outer column with a shorter link and replays the checked winner',()=>{
  const {recommended:c,alternatives:[base],work}=autoLayout(doc),d=c.drawing;
  expect(work!.nearSlot!.changed).toBe(true);
  expect(c.revisions).toContain('near-slot');
  const body=(id:string)=>d.items.find(b=>b.id===id)!;
  const node=body('twig-10'),sibling=body('twig-13');
  expect(center(node).x).toBe(center(sibling).x);
  expect(node.y).toBeGreaterThan(sibling.y+sibling.h);
  expect(base!.drawing.items.find(b=>b.id===node.id)!.x).toBeLessThan(node.x);
  const wire=d.links.find(w=>w.id==='twig-10~oak-2')!;
  expect(routeLength(wire)).toBeLessThan(routeLength(base!.drawing.links.find(w=>w.id===wire.id)!));
  expect(c.metrics.bends).toBeLessThanOrEqual(base!.metrics.bends);
  expect(c.metrics.crossings).toBeLessThanOrEqual(base!.metrics.crossings);
  expect(c.metrics.area).toBeLessThan(base!.metrics.area);
  expect(c.metrics.cost).toBeLessThan(base!.metrics.cost);
  expect(evaluate(makeNetwork(doc),d).errors).toEqual([]);
  const saved=saveAutoLayout(doc,d);
  expect(saveAutoLayout(doc,restoreAutoLayout(doc,saved))).toEqual(saved);
});

it('leaves the incumbent untouched if the new placement fails a geometry check',()=>{
  const net=orderForSearch(makeNetwork(doc)),base=autoLayout(doc).alternatives[0]!,ranked=[base],refused:Refusal[]=[];
  const old=JSON.stringify(base);
  const check=vi.spyOn(evaluation,'finishDrawing').mockReturnValue({errors:['blocked'],metrics:base.metrics});
  try {
    expect(retryNearSlot(net,[{...base,paired:true}],refused)).toMatchObject({skip:'ordered'});
    const work=retryNearSlot(net,ranked,refused);
    expect(work.checked).toBeGreaterThan(0);
    expect(work.changed).toBe(false);
    expect(refused).toHaveLength(work.checked);
    expect(refused[0]).toMatchObject({revision:'near-slot',errors:['blocked']});
    expect(ranked).toHaveLength(1);
    expect(JSON.stringify(base)).toBe(old);
  } finally {check.mockRestore();}
});

const prepared=()=>({net:orderForSearch(makeNetwork(doc)),base:structuredClone(autoLayout(doc).alternatives[0]!)});
const rescore=(net:ReturnType<typeof makeNetwork>,c:{drawing:Parameters<typeof evaluate>[1];metrics:unknown;selectionCost?:number})=>{
  const {errors,metrics}=evaluate(net,c.drawing);
  expect(errors).toEqual([]);
  Object.assign(c,{metrics,selectionCost:metrics.cost});
};

it('keeps the frame padding beside the turns of a wire that stays',()=>{
  const {net,base}=prepared();
  // A stationary wire turns at x=125, inside the column the move empties.
  const w=base.drawing.links.find(l=>l.id==='twig-12~oak-2')!;
  w.points=[{x:217,y:354},{x:228,y:354},{x:228,y:400},{x:125,y:400},{x:125,y:425},{x:380,y:425},{x:380,y:354},{x:403,y:354}];
  rescore(net,base);
  const ranked=[base];
  expect(retryNearSlot(net,ranked,[]).changed).toBe(true);
  const grove=ranked[0]!.drawing.items.find(b=>b.id==='grove')!;
  expect(125-grove.x).toBeGreaterThanOrEqual(16);
});

it('keeps an off-centre frame title inside the trimmed frame',()=>{
  const {net,base}=prepared();
  const g=base.drawing.items.find(b=>b.id==='grove')!;
  g.titleBox={...g.titleBox,x:g.x+g.w-g.titleBox.w-6};
  rescore(net,base);
  const ranked=[base],refused:Refusal[]=[];
  expect(retryNearSlot(net,ranked,refused).changed).toBe(true);
  expect(refused).toEqual([]);
  const box=ranked[0]!.drawing.items.find(b=>b.id==='grove')!;
  expect(box.titleBox.x).toBeGreaterThanOrEqual(box.x);
  expect(box.titleBox.x+box.titleBox.w).toBeLessThanOrEqual(box.x+box.w);
});

it('takes centres within the owned tolerance as one slot line',()=>{
  const body=(x:number)=>({x,y:0,w:70,h:36} as Parameters<typeof centreLines>[0][number]);
  expect(centreLines([body(143),body(143+3e-14),body(143+6e-14),body(259)],'x')).toEqual([178,294]);
});

it('reports a route search cut short on the last slot as truncated',()=>{
  const {net,base}=prepared();
  const search=vi.spyOn(graph,'detourGraph').mockReturnValue(((work:{exhausted:boolean})=>{work.exhausted=true;return undefined;}) as never);
  try {
    const work=retryNearSlot(net,[base],[]);
    expect(work.attempts).toBe(1);
    expect(work.truncated).toBe(true);
  } finally {search.mockRestore();}
});

it('skips the near slot retry in fast mode',()=>{
  expect(autoLayout(doc,{fast:true}).work!.nearSlot).toBeUndefined();
});

it('compares a moved frame with every wire, not only the changed ones',()=>{
  const {net,base}=prepared();
  const w=base.drawing.links.find(l=>l.id==='twig-12~oak-2')!;
  w.points=[{x:217,y:354},{x:228,y:354},{x:228,y:400},{x:125,y:400},{x:125,y:425},{x:380,y:425},{x:380,y:354},{x:403,y:354}];
  rescore(net,base);
  const after=structuredClone(base.drawing),grove=after.items.find(b=>b.id==='grove')!;
  // The left border closes onto the stationary run at x=125.
  Object.assign(grove,{x:123,w:grove.w-123});
  expect(keepsClearance(base.drawing,after,[])).toBe(false);
  expect(keepsClearance(base.drawing,structuredClone(base.drawing),[])).toBe(true);
});

it('slides a title off a wire when the top ledge moves down',()=>{
  const {net,base}=prepared();
  const d=base.drawing,i=d.items.findIndex(b=>b.id==='grove'),frame=d.items[i]!;
  // Give the frame 60 px of slack above its members, then trim that edge.
  const grown={...frame,y:frame.y-60,h:frame.h+60,titleBox:{...frame.titleBox,y:frame.titleBox.y-60}};
  d.items[i]=grown;
  const t=frame.titleBox,mid=t.x+t.w/2,y=t.y+t.h/2;
  // A stationary diagonal clear of the old ledge crosses the title where the ledge lands.
  const other=d.links.find(w=>!w.from.startsWith('twig-1:') && !w.to.startsWith('twig-1:'))!;
  other.points=[{x:mid-20,y:y-80},{x:mid+20,y:y+80}];
  const node=d.items.find(b=>b.id==='twig-1')!,wire=d.links.find(w=>w.from.startsWith('twig-1:')||w.to.startsWith('twig-1:'))!;
  const placed=placeSlot(net,d,{node,frame:grown,wire,axis:'y',sign:1,dx:0,dy:0});
  expect(placed).toBeDefined();
  const box=placed!.box.titleBox;
  expect(box.y).toBeGreaterThan(grown.titleBox.y);
  const at=(v:number)=>mid-20+40*(v-(y-80))/160;
  expect(Math.max(at(box.y),at(box.y+box.h))<box.x-3 || Math.min(at(box.y),at(box.y+box.h))>box.x+box.w+3).toBe(true);
});
