import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { parse } from '../src/input.js';
import { autoLayout, evaluate, makeNetwork, restoreAutoLayout, saveAutoLayout, type Refusal } from '../src/auto/index.js';
import { center } from '../src/auto/place.js';
import { retryNearSlot } from '../src/auto/near-slots.js';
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
