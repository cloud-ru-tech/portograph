import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parse } from '../src/input.js';
import { autoLayout, evaluate, makeNetwork, renderAutoDrawio, renderAutoSvg, restoreAutoLayout, saveAutoLayout } from '../src/auto/index.js';
import { seatChords } from '../src/auto/block-chords.js';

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
