import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { parse } from '../src/input.js';
import { autoLayout, evaluate, makeNetwork, rankCandidates, type Refusal } from '../src/auto/index.js';
import { adapt } from '../src/auto/adaptive.js';
import { bent, bentMembers, blockWork, detectBlocks, keepsChords } from '../src/auto/blocks.js';
import { chordTrials, improveBlockChords, orderedRoutes } from '../src/auto/block-chords.js';
import { compose } from '../src/auto/evaluate.js';
import { keepsClearance } from '../src/auto/detour.js';
import { preferLandscape } from '../src/auto/ranking.js';
import { frameTransitions } from '../src/auto/frame-routes.js';
import { smoothCables } from '../src/auto/smooth.js';

// These tests read the drawings of the passes before free alignment, which moves blocks of
// some of their sheets (its own tests: auto-free-align.test.ts). Free alignment returns no copy here.
vi.mock('../src/auto/free-align.js', async load => ({
  ...await load<typeof import('../src/auto/free-align.js')>(),
  freeAlign: () => ({ work: { bound: 0, tried: 0, accepted: 0, before: 0, after: 0, refused: {} } }),
}));

const read=(name:string)=>parse(readFileSync('goldens/synthetic/'+name+'.yaml','utf8'));

it('leaves a refused chord and its terminals in place and tries the other member alone',()=>{
  const doc=read('a-block-routes-only-the-refused-member-around-a-body'),net=makeNetwork(doc);
  const {recommended:final,alternatives}=autoLayout(doc);
  expect(final.revisions?.at(-1)).toBe('direct-lines');
  expect(final.metrics.bends).toBe(0);
  const recommended=alternatives[0]!;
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
  const {recommended,alternatives,work}=autoLayout(doc);
  expect(recommended.revisions?.at(-1)).toBe('direct-lines');
  const next=alternatives[0]!,base=alternatives[1]!;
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
  const refused:Refusal[]=[];
  const limits=adapt(net,keep,undefined,refused,{crossing:()=>base,clearance:()=>base});
  expect(limits.crossing).toBeGreaterThan(0);
  expect(limits.clearance).toBeGreaterThan(0);
  expect(keep).toEqual([next]);
  expect(refused.map(r=>r.revision)).toEqual(['crossing','clearance']);
  expect(refused.every(r=>r.errors[0]?.includes('straight block member'))).toBe(true);
  const reversed=autoLayout({...doc,links:doc.links.slice().reverse()});
  expect(reversed.recommended.drawing).toEqual(recommended.drawing);
  expect(reversed.alternatives[0]!.drawing).toEqual(d);
  expect(reversed.work!.blockChords).toEqual(work!.blockChords);
});

it('respects intentional routing families including a matrix in the revision history',()=>{
  const base={engine:'grid' as const,variant:0};
  expect(orderedRoutes(base)).toBe(false);
  expect(orderedRoutes({...base,paired:true})).toBe(true);
  expect(orderedRoutes({...base,strategy:'shared-hubs'})).toBe(true);
  expect(orderedRoutes({...base,revisions:['matrix','clearance']})).toBe(true);
  const doc=read('a-solid-block-prototype-keeps-terminal-followers-straight');
  const {recommended,alternatives,work}=autoLayout(doc);
  // The placement trial for single links takes another placement; the
  // leader of the block chords stays the first alternative.
  expect(work!.placementTrial!.picked).toBeDefined();
  const leader=alternatives[0]!;
  expect(leader.fabric).toBeDefined();
  expect(leader.metrics.crossings).toBe(32);
  // The recommendation keeps the family and every straight link of the leader.
  expect(recommended.fabric).toBeDefined();
  const after=new Map(recommended.drawing.links.map(w=>[w.id,w]));
  for(const w of leader.drawing.links) if(w.points.length===2) expect(after.get(w.id)!.points,w.id).toHaveLength(2);
  expect(work!.blockChords).toMatchObject({ordered:true,attempts:0});
});

it('does not promote a losing crossing revision or swap a chord for a wider placement',()=>{
  const doc=read('a-mesh-across-a-tier-goes-round-the-outside'),net=makeNetwork(doc);
  const {alternatives}=autoLayout(doc),recommended=alternatives[0]!,base=alternatives[1]!;
  expect(recommended.revisions?.at(-1)).toBe('block-chords');
  // Reconstruct the all-east/west trial. It fits in a landscape canvas
  // but takes away the last smooth turn of the unrelated Core wire.
  const scene=structuredClone(recommended.drawing);
  for(const [id,y1,y2] of [['n2~s3',194.5,278],['n3~s1',76.5,169],['n3~s3',91.5,266.5]] as const) {
    const w=scene.links.find(l=>l.id===id)!;
    const a=scene.pins.find(p=>p.id===w.from)!,b=scene.pins.find(p=>p.id===w.to)!;
    Object.assign(a,{side:'E',x:189-a.w/2,y:y1-a.h/2});
    Object.assign(b,{side:'W',x:263-b.w/2,y:y2-b.h/2});
    w.points=[{x:189,y:y1},{x:263,y:y2}];
  }
  function candidate() {
    const drawing=compose(net,scene,structuredClone(scene.links));
    const {metrics,errors}=evaluate(net,drawing);
    expect(errors).toEqual([]);
    return {...base,drawing,metrics};
  }
  const crossing=candidate(),contest=[base];
  expect(keepsClearance(base.drawing,crossing.drawing,[])).toBe(false);
  adapt(net,contest,undefined,[],{crossing:()=>crossing});
  expect(contest).toHaveLength(2);
  expect(contest[0]).toBe(base);
  scene.links.find(l=>l.id==='n1~s1')!.points.splice(1,0,{x:234,y:243.75});
  const wide=candidate(),{ids}=detectBlocks(net);
  expect(wide.metrics.aspect).toBeGreaterThan(1);
  expect(bentMembers(base.drawing,ids).size).toBe(3);
  expect([...bentMembers(wide.drawing,ids)]).toEqual(['n1~s1']);
  expect(keepsChords(base.drawing,wide.drawing,ids)).toBe(false);
  const merged=[base,wide];
  rankCandidates(merged);
  preferLandscape(merged);
  expect(merged[0]).toBe(base);
});
