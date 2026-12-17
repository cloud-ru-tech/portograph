import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parse } from '../src/input.js';
import { autoLayout, evaluate, makeNetwork, rankCandidates, type Refusal } from '../src/auto/index.js';
import { adapt } from '../src/auto/adaptive.js';
import { bent, bentMembers, blockWork, detectBlocks } from '../src/auto/blocks.js';
import { chordTrials, improveBlockChords, orderedRoutes } from '../src/auto/block-chords.js';
import { frameTransitions } from '../src/auto/frame-routes.js';
import { smoothCables } from '../src/auto/smooth.js';

const read=(name:string)=>parse(readFileSync('goldens/synthetic/'+name+'.yaml','utf8'));

it('leaves a refused chord and its terminals in place and tries the other member alone',()=>{
  const doc=read('a-block-routes-only-the-refused-member-around-a-body'),net=makeNetwork(doc);
  const {recommended,alternatives}=autoLayout(doc);
  const protection=detectBlocks(net),work=blockWork(),refused:Refusal[]=[];
  // The placement with a clear ash to elm chord is an alternative.
  const base=alternatives.find(c=>c.engine==='general' && c.variant===12 &&
    bentMembers(c.drawing,protection.ids).size===2)!;
  expect(recommended.metrics.cost).toBeLessThan(base.metrics.cost);
  const next=improveBlockChords(net,base,protection,work,refused)!;
  expect(next.revisions).toEqual(['block-chords']);
  expect([...bentMembers(base.drawing,protection.ids)]).toEqual(['ash~elm','pine~birch']);
  expect([...bentMembers(next.drawing,protection.ids)]).toEqual(['pine~birch']);
  expect(work).toMatchObject({changed:1,exhausted:false});
  expect(refused.some(f=>f.revision==='block-chords' && f.errors.includes('Link pine~birch crosses node elm'))).toBe(true);
  expect(evaluate(net,next.drawing).errors).toEqual([]);
  expect(next.drawing.items).toEqual(base.drawing.items);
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

it('straightens the winning placement without changing ordinary ranking or history',()=>{
  const doc=read('a-mesh-across-a-tier-goes-round-the-outside'),net=makeNetwork(doc);
  const {recommended:next,alternatives,work}=autoLayout(doc);
  const base=alternatives[0]!;
  expect(next.revisions).toEqual([...base.revisions!,'block-chords']);
  expect(next.drawing.items).toEqual(base.drawing.items);
  expect(work!.blockChords).toMatchObject({checked:1,changed:3,members:9});
  expect(next.metrics.crossings).toBeGreaterThan(base.metrics.crossings);
  expect(next.metrics.cost).toBeGreaterThan(base.metrics.cost);
  const ranked=[base,next];
  rankCandidates(ranked,base.drawing);
  expect(ranked[0]).toBe(base);
  rankCandidates(ranked);
  expect(ranked[0]).toBe(base);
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

it('respects intentional routing families including a matrix in the revision history',()=>{
  const base={engine:'grid' as const,variant:0};
  expect(orderedRoutes(base)).toBe(false);
  expect(orderedRoutes({...base,paired:true})).toBe(true);
  expect(orderedRoutes({...base,strategy:'shared-hubs'})).toBe(true);
  expect(orderedRoutes({...base,revisions:['matrix','clearance']})).toBe(true);
  const doc=read('a-solid-block-prototype-keeps-terminal-followers-straight');
  const {recommended,work}=autoLayout(doc);
  expect(recommended.fabric).toBeDefined();
  expect(recommended.metrics.crossings).toBe(32);
  expect(work!.blockChords).toMatchObject({ordered:true,attempts:0});
});
