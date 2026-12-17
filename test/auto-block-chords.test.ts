import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parse } from '../src/input.js';
import { autoLayout, evaluate, makeNetwork, rankCandidates } from '../src/auto/index.js';
import { adapt } from '../src/auto/adaptive.js';
import { bent, bentMembers, blockWork, detectBlocks } from '../src/auto/blocks.js';
import { chordTrials, improveBlockChords } from '../src/auto/block-chords.js';
import { frameTransitions } from '../src/auto/frame-routes.js';
import { smoothCables } from '../src/auto/smooth.js';

const read=(name:string)=>parse(readFileSync('goldens/synthetic/'+name+'.yaml','utf8'));

it('leaves a refused chord and its terminals in place and tries the other member alone',()=>{
  const doc=read('a-block-routes-only-the-refused-member-around-a-body'),net=makeNetwork(doc);
  const {recommended:next,alternatives,work,refused}=autoLayout(doc);
  expect(next.revisions).toEqual(['block-chords']);
  const base=alternatives.find(c=>c.engine===next.engine && c.variant===next.variant)!;
  const protection=detectBlocks(net);
  expect([...bentMembers(base.drawing,protection.ids)]).toEqual(['ash~elm','pine~birch']);
  expect([...bentMembers(next.drawing,protection.ids)]).toEqual(['pine~birch']);
  expect(work!.blockChords).toMatchObject({changed:1,exhausted:false});
  expect(refused.some(f=>f.revision==='block-chords' && f.errors.includes('Link pine~birch crosses node elm'))).toBe(true);
  expect(evaluate(net,next.drawing).errors).toEqual([]);
  // Stage 7 can centre a title once the old route no longer blocks it.
  const trial=improveBlockChords(net,base,protection,blockWork(),[])!;
  expect(trial.drawing.items).toEqual(base.drawing.items);
  expect(trial.drawing.links).toEqual(next.drawing.links);
  const w=base.drawing.links.find(l=>l.id==='ash~elm')!;
  expect(next.drawing.pins.filter(p=>p.id!==w.from&&p.id!==w.to))
    .toEqual(base.drawing.pins.filter(p=>p.id!==w.from&&p.id!==w.to));
  for(const l of base.drawing.links) if(l!==w) {
    expect(next.drawing.links.find(x=>x.id===l.id)!.points).toEqual(l.points);
  }
  const cap=blockWork();
  cap.attempts=chordTrials-1;
  expect(improveBlockChords(net,base,protection,cap,[])).toBeUndefined();
  expect(cap).toMatchObject({attempts:chordTrials,exhausted:true,changed:0});
});

it('ranks the intact block ahead of cheaper crossings and history and does not undo it',()=>{
  const doc=read('a-mesh-across-a-tier-goes-round-the-outside'),net=makeNetwork(doc);
  const {recommended:next,alternatives,work}=autoLayout(doc);
  const base=alternatives.find(c=>c.variant===next.variant && c.revisions?.at(-1)==='clearance')!;
  expect(work!.blockChords).toMatchObject({checked:1,changed:3,members:9});
  expect(next.metrics.crossings).toBeGreaterThan(base.metrics.crossings);
  expect(next.metrics.cost).toBeGreaterThan(base.metrics.cost);
  const ranked=[base,next];
  rankCandidates(ranked,base.drawing);
  expect(ranked[0]).toBe(next);
  const d=next.drawing,ids=detectBlocks(net).ids;
  expect(bentMembers(d,ids).size).toBe(0);
  expect([...smoothCables(d).keys()].map(l=>l.id)).toContain('c1~s2');
  const wire=d.links.find(w=>w.id==='n3~s3')!;
  expect(bent({...wire,points:[{x:0,y:0},{x:8,y:0},{x:4,y:0}]})).toBe(true);
  for(const f of d.items.filter(i=>i.kind==='group')) expect(frameTransitions(wire.points,f)).toBe(f.id==='core'?0:1);
  const keep=[next];
  const limits=adapt(net,keep,undefined,[],{crossing:()=>base,clearance:()=>base});
  expect(limits.crossing).toBeGreaterThan(0);
  expect(limits.clearance).toBeGreaterThan(0);
  expect(keep).toEqual([next]);
  const reversed=autoLayout({...doc,links:doc.links.slice().reverse()});
  expect(reversed.recommended.drawing).toEqual(d);
  expect(reversed.work!.blockChords).toEqual(work!.blockChords);
});
