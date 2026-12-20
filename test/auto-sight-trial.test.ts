import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parse } from '../src/input.js';
import { autoLayout, makeNetwork, restoreAutoLayout, saveAutoLayout, type Candidate, type Refusal } from '../src/auto/index.js';
import { severeUnits } from '../src/auto/detour.js';
import { sizeUnit } from '../src/auto/evaluate.js';
import { orderForSearch } from '../src/auto/order.js';
import { drawnPaths } from '../src/auto/render.js';
import { excessOf, excursion, excursionUnits, freeTerms, refuses, refusesSight, sightCases, trialPlacements, visibleExcess } from '../src/auto/placement-trial.js';
import type { Drawing, Point } from '../src/auto/types.js';

const read=(name:string)=>parse(readFileSync('goldens/synthetic/'+name+'.yaml','utf8'));
const screens=()=>({screens:0});

// Three single links whose chords a sibling of one end shadows; the trial
// picks an all-chord placement with more crossings.
const roomDoc=read('a-room-that-crosses-a-routed-link-is-declined');
const roomNet=orderForSearch(makeNetwork(roomDoc));
const room=autoLayout(roomDoc);
const roomBase=room.alternatives[0]!;

// A clear excursion and a shadow on a sheet whose authored 8:1 aspect binds.
const flatDoc=read('a-flat-block-of-named-ports-keeps-the-floor-on-the-drawn-chord');
const flatNet=orderForSearch(makeNetwork(flatDoc));
const flat=autoLayout(flatDoc);

function withPoints(d:Drawing,id:string,points:Point[]):Drawing {
  return {...d,links:d.links.map(w=>w.id===id ? {...w,points} : w)};
}

it('finds a shadow: a sibling of one end on the chord of a feed between different parents',()=>{
  const cases=sightCases(roomNet,roomBase.drawing,screens());
  expect(cases.map(c=>[c.id,c.reason])).toEqual([['rr-b-acc-1','shadow'],['rr-b-edge-1','shadow'],['rr-b-edge-2','shadow']]);
  const wires=visibleExcess(roomBase.drawing);
  for(const c of cases) expect(c.excess).toBe(wires.get(c.id)!.excess);
  // A chord has no case.
  expect(sightCases(roomNet,room.recommended.drawing,screens())).toEqual([]);
});

it('opens at two size units of visible excess, the edge included',()=>{
  const d=roomBase.drawing,least=Math.min(...sightCases(roomNet,d,screens()).map(c=>c.excess));
  const edge=least/severeUnits;
  expect(sightCases(roomNet,d,screens(),edge).length).toBe(3);
  // A larger unit leaves the least excess below the floor.
  expect(sightCases(roomNet,d,screens(),edge*(1+1e-9)).length).toBe(2);
});

it('finds a clear excursion only past one size unit and with a chord that passes the screen and stage 5',()=>{
  const d=flat.recommended.drawing,work=screens();
  const cases=sightCases(flatNet,d,work);
  expect(cases.map(c=>[c.id,c.reason])).toEqual([['core-a.p5~node6a.up','shadow'],['core-b.p9~node3b.up','excursion']]);
  // One stage 5 check: the other long routes have a blocked chord.
  expect(work.screens).toBe(1);
  const id='core-b.p9~node3b.up',out=excursion(drawnPaths(d).get(id)!);
  const unit=sizeUnit(flatNet),wire=visibleExcess(d).get(id)!;
  expect(out).toBeGreaterThan(excursionUnits*unit);
  // At the edge it is no excursion; the floor of the excess still holds there.
  const edge=out/excursionUnits;
  expect(wire.excess).toBeGreaterThanOrEqual(severeUnits*Math.min(unit,edge));
  expect(sightCases(flatNet,d,screens(),edge).some(c=>c.id===id)).toBe(false);
  // A box on its chord (here the sheet title) makes the chord fail the screen: no case.
  const w=d.links.find(l=>l.id===id)!,a=w.points[0]!,b=w.points.at(-1)!;
  const mid={x:(a.x+b.x)/2,y:(a.y+b.y)/2};
  const blocked={...d,titleBox:{x:mid.x-20,y:mid.y-10,w:40,h:20}};
  expect(sightCases(flatNet,blocked,screens()).some(c=>c.id===id)).toBe(false);
});

it('leaves a feed inside one parent and a member of a parallel unit to other triggers',()=>{
  const d=roomBase.drawing;
  // Give each shadowed link a parallel twin: then none is single.
  const ids=['rr-b-acc-1','rr-b-edge-1','rr-b-edge-2'];
  const twins=d.links.filter(w=>ids.includes(w.id)).map(w=>({...w,id:w.id+'-twin'}));
  expect(sightCases(roomNet,{...d,links:[...d.links,...twins]},screens())).toEqual([]);
  // Both ends under one parent: the sibling that shadows it is no case.
  const w=d.links.find(l=>l.id==='rr-b-edge-2')!,pins=new Map(d.pins.map(p=>[p.id,p]));
  const a=pins.get(w.from)!.owner,b=pins.get(w.to)!.owner;
  const parent=d.items.find(i=>i.id===a)!.parent;
  const joined={...d,items:d.items.map(i=>i.id===b ? {...i,parent} : i)};
  expect(sightCases(roomNet,joined,screens()).find(c=>c.id===w.id)?.reason).not.toBe('shadow');
});

it('refuses a challenger for a single link by each term of the acceptance',()=>{
  const base=roomBase,next=room.recommended,work=screens();
  expect(refusesSight(roomNet,base,next,work)).toBeUndefined();
  // No first crossing: a drawing without crossings keeps none.
  expect(refusesSight(roomNet,{...base,metrics:{...base.metrics,crossings:0}},next,work)).toBe('crossings');
  // Equal summed excess buys nothing.
  expect(refusesSight(roomNet,base,base,work)).toBe('excess');
  // Less in sum but a longer worst roundabout.
  const was=excessOf(base.drawing),w=next.drawing.links.find(l=>l.id==='rr-b-edge-2')!;
  const a=w.points[0]!,b=w.points.at(-1)!,len=Math.hypot(b.x-a.x,b.y-a.y);
  const lift=(was.worst+was.sum)/4,nx=-(b.y-a.y)/len,ny=(b.x-a.x)/len;
  const far=withPoints(next.drawing,w.id,[a,{x:a.x+nx*lift,y:a.y+ny*lift},{x:b.x+nx*lift,y:b.y+ny*lift},b]);
  const now=excessOf(far);
  expect(now.sum).toBeLessThan(was.sum);
  expect(now.worst).toBeGreaterThan(was.worst);
  expect(refusesSight(roomNet,base,{drawing:far,metrics:next.metrics},work)).toBe('worstExcess');
  // Less roundabout, but a case stays: the worst one gone, two remain.
  const q=base.drawing.links.find(l=>l.id==='rr-b-edge-2')!;
  const shorter=withPoints(base.drawing,q.id,[q.points[0]!,q.points.at(-1)!]);
  expect(excessOf(shorter).sum).toBeLessThan(was.sum);
  expect(sightCases(roomNet,shorter,screens()).length).toBe(2);
  expect(refusesSight(roomNet,base,{drawing:shorter,metrics:base.metrics},work)).toBe('sight');
});

it('frees the aspect error without an authored aspect only, and asks no all-chord drawing for a single link',()=>{
  expect([...freeTerms({aspect:undefined})].sort()).toEqual(['aspectError','crossings','maxCrossingsPerLink']);
  expect([...freeTerms({aspect:8})].sort()).toEqual(['crossings','maxCrossingsPerLink']);
  const base=roomBase,next=room.recommended;
  const tall={...next.metrics,aspect:next.metrics.aspect*4,bends:1};
  expect(refuses(roomNet,base,{drawing:next.drawing,metrics:tall},undefined,false)).toBeUndefined();
  expect(refuses(roomNet,base,{drawing:next.drawing,metrics:tall})).toBe('bends');
  expect(refuses({aspect:1.5},base,{drawing:next.drawing,metrics:tall},undefined,false)).toBe('aspectError');
  // The authored aim binds on the sheet that authors 8:1: its trial is refused there.
  const verdicts=flat.work!.placementTrial!.trials.map(t=>t.verdict);
  expect(verdicts).toContain('aspectError');
  expect(flat.work!.placementTrial!.picked).toBeUndefined();
});

it('picks the ranking winner among accepted drawings of a single-link trial and keeps the leader as the first alternative',()=>{
  const work=room.work!.placementTrial!;
  expect(work.tour).toBe(0);
  expect(work.sight.map(c=>c.id)).toEqual(['rr-b-acc-1','rr-b-edge-1','rr-b-edge-2']);
  const accepted=work.trials.filter(t=>t.verdict==='accepted').map(t=>t.rank);
  expect(accepted.length).toBeGreaterThan(1);
  expect(work.picked).toBeDefined();
  expect(work.picked).not.toBe(accepted[0]);
  expect(work.trials.map(t=>t.rank)).toEqual([...work.trials.map(t=>t.rank)].sort((a,b)=>a-b));
  // Without a tour on a parallel unit no placement is left out as unseatable.
  expect(work.unseatable).toBe(0);
  expect(room.recommended.metrics.crossings).toBeGreaterThan(roomBase.metrics.crossings);
  expect(room.recommended.metrics.bends).toBeLessThan(roomBase.metrics.bends);
  expect(sightCases(roomNet,room.recommended.drawing,screens())).toEqual([]);
  // Run again on the returned placements: the same pick, no candidate written.
  const ranked=[roomBase,...room.alternatives.slice(1)],before=JSON.stringify(ranked),refused:Refusal[]=[];
  const again=trialPlacements(roomNet,ranked,refused);
  expect(again.picked).toBe(work.picked);
  expect(JSON.stringify(ranked.slice(1))).toBe(before);
});

it('keeps a drawing with no crossing: a shadow there buys no crossing',()=>{
  const lone=read('a-foreign-turn-cannot-buy-a-crossing'),{recommended,work}=autoLayout(lone);
  const trial=work!.placementTrial!;
  expect(trial.sight.map(c=>[c.id,c.reason])).toEqual([['den1~oak','shadow']]);
  expect(trial.trials.length).toBeGreaterThan(0);
  expect(trial.trials.map(t=>t.verdict)).toContain('crossings');
  expect(trial.trials.map(t=>t.verdict)).not.toContain('accepted');
  expect(trial.picked).toBeUndefined();
  expect(recommended.metrics.crossings).toBe(0);
});

it('does no trial work on a sheet with no trigger',()=>{
  const sheet=parse(readFileSync('docs/assets/example.yaml','utf8'));
  expect(autoLayout(sheet).work!.placementTrial).toMatchObject({tour:0,sight:[],placements:0,trials:[],checks:0,cut:0});
});

it('keeps the previous drawing, and decides the same with reversed input, in parallel, fast and on replay',async ()=>{
  const old=autoLayout(roomDoc,{previous:saveAutoLayout(roomDoc,roomBase.drawing)});
  expect(old.work!.placementTrial!.trials.map(t=>t.verdict)).toContain('stability');
  expect(old.work!.placementTrial!.picked).toBeUndefined();
  expect(old.recommended.drawing).toEqual(roomBase.drawing);
  const same=autoLayout(roomDoc,{previous:saveAutoLayout(roomDoc,room.recommended.drawing)});
  expect(same.recommended.drawing).toEqual(room.recommended.drawing);
  const reversed=autoLayout({...roomDoc,links:roomDoc.links.slice().reverse(),nodes:Object.fromEntries(Object.entries(roomDoc.nodes).reverse())});
  expect(reversed.recommended.drawing).toEqual(room.recommended.drawing);
  const built=await import('../dist/index.js' as string) as typeof import('../src/index.js');
  expect((await built.autoLayoutParallel(roomDoc)).recommended.drawing).toEqual(room.recommended.drawing);
  const saved=saveAutoLayout(roomDoc,room.recommended.drawing);
  expect(saveAutoLayout(roomDoc,restoreAutoLayout(roomDoc,saved))).toEqual(saved);
  expect(autoLayout(roomDoc,{fast:true}).work!.placementTrial).toBeUndefined();
  // The alternatives keep the earlier leader first.
  expect(room.alternatives[0]!.drawing).toEqual(roomBase.drawing);
  expect((room.alternatives as Candidate[]).length).toBeGreaterThan(0);
});

it('changes nothing when a shadowed feed has no better placement (golden)',()=>{
  const sheet=read('a-shadowed-feed-with-no-better-placement-keeps-its-drawing'),{recommended,work}=autoLayout(sheet);
  const trial=work!.placementTrial!,n=orderForSearch(makeNetwork(sheet));
  expect(trial.sight.map(c=>[c.id,c.reason])).toEqual([['ch2~ex1','shadow']]);
  expect(trial.trials.length).toBeGreaterThan(0);
  expect(trial.trials.every(t=>t.verdict!=='accepted')).toBe(true);
  expect(trial.picked).toBeUndefined();
  expect(sightCases(n,recommended.drawing,screens()).map(c=>c.id)).toEqual(['ch2~ex1']);
  expect(recommended.metrics.crossings).toBe(0);
});

it('opens no excursion when the open chord fails stage 5',()=>{
  const sheet=read('a-batch-splits-by-the-covers-its-links-cross'),{recommended,work}=autoLayout(sheet);
  const trial=work!.placementTrial!;
  // The chord passed the screen of direct lines, and stage 5 refused it.
  expect(trial.screens).toBe(1);
  expect([trial.sight,trial.trials,trial.checks]).toEqual([[],[],0]);
  expect(sightCases(orderForSearch(makeNetwork(sheet)),recommended.drawing,screens())).toEqual([]);
});
