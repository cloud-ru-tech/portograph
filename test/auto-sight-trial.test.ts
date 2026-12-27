import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { migrate, parse } from '../src/input.js';
import { autoLayout, makeNetwork, restoreAutoLayout, saveAutoLayout, type Candidate, type Refusal } from '../src/auto/index.js';
import { severeUnits } from '../src/auto/detour.js';
import { crowdedBends, evaluate, finishDrawing, inspectionCount, sizeUnit } from '../src/auto/evaluate.js';
import { correctEndExits } from '../src/auto/end-exit.js';
import { finalLabels } from '../src/auto/final-labels.js';
import { openChord, seatLegality } from '../src/auto/direct-lines.js';
import { alignLinkLabels } from '../src/auto/link-labels.js';
import { orderForSearch } from '../src/auto/order.js';
import { drawnPaths } from '../src/auto/render.js';
import { fitHeight } from '../src/auto/ranking.js';
import { acceptance, keptTours, allChords, companionTour, companionUnits, excessOf, excursion, excursionUnits, freeTerms, refuses, refusesSight, sightCases, trialAttempts, trialBound, trialChecks, trialPlacements, visibleExcess } from '../src/auto/placement-trial.js';
import type { Body, Drawing, Point } from '../src/auto/types.js';
import { beforeFreeAlign } from './free-align-stage.js';

const read=(name:string)=>parse(readFileSync('goldens/synthetic/'+name+'.yaml','utf8'));
const screens=()=>({screens:0});

// Three single links whose chords a sibling of one end shadows; the trial
// picks an all-chord placement with more crossings.
const roomDoc=read('a-room-that-crosses-a-routed-link-is-declined');
const roomNet=orderForSearch(makeNetwork(roomDoc));
// Free alignment then moves a block of the trial winner: the trial reads the search before it.
const roomFull=autoLayout(roomDoc),room=beforeFreeAlign(roomFull);
const roomBase=room.alternatives[0]!;

// A clear excursion and a shadow on a sheet that authors 8:1; the trial leaves that aspect.
const flatDoc=read('a-flat-block-of-named-ports-keeps-the-floor-on-the-drawn-chord');
const flatNet=orderForSearch(makeNetwork(flatDoc));
const flat=beforeFreeAlign(autoLayout(flatDoc));
// The trial picks another placement there; the leader before it stays the first alternative.
const flatLead=flat.alternatives[0]!;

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
  const d=flatLead.drawing,work=screens();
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
  const net={...roomNet,links:[...roomNet.links,...roomNet.links.filter(w=>ids.includes(w.id)).map(w=>({...w,id:w.id+'-twin'}))]};
  expect(sightCases(net,{...d,links:[...d.links,...twins]},screens())).toEqual([]);
  // Both ends under one parent: the sibling that shadows it is no case.
  const w=d.links.find(l=>l.id==='rr-b-edge-2')!,pins=new Map(d.pins.map(p=>[p.id,p]));
  const a=pins.get(w.from)!.owner,b=pins.get(w.to)!.owner;
  const parent=d.items.find(i=>i.id===a)!.parent;
  const joined={...d,items:d.items.map(i=>i.id===b ? {...i,parent} : i)};
  expect(sightCases(roomNet,joined,screens()).find(c=>c.id===w.id)?.reason).not.toBe('shadow');
});

it('refuses a challenger for a single link by each term of the acceptance',()=>{
  const base=roomBase,next=room.recommended;
  const trigger={tour:0,sight:sightCases(roomNet,base.drawing,screens())};
  const accept=(b:Candidate,n:{drawing:Drawing;metrics:Candidate['metrics']})=>acceptance(roomNet,b,n,trigger);
  expect(accept(base,next)).toBeUndefined();
  // No first crossing: a drawing without crossings keeps none.
  expect(accept({...base,metrics:{...base.metrics,crossings:0}},next)).toBe('crossings');
  expect(refuses(roomNet,{...base,metrics:{...base.metrics,crossings:0}},{...next,metrics:{...next.metrics,bends:0}})).toBe('crossings');
  // Equal summed excess buys nothing.
  expect(refusesSight(base,base)).toBe('excess');
  // Less in sum but a longer worst roundabout.
  const was=excessOf(base.drawing),w=next.drawing.links.find(l=>l.id==='rr-b-edge-2')!;
  const a=w.points[0]!,b=w.points.at(-1)!,len=Math.hypot(b.x-a.x,b.y-a.y);
  const lift=(was.worst+was.sum)/4,nx=-(b.y-a.y)/len,ny=(b.x-a.x)/len;
  const far=withPoints(next.drawing,w.id,[a,{x:a.x+nx*lift,y:a.y+ny*lift},{x:b.x+nx*lift,y:b.y+ny*lift},b]);
  const now=excessOf(far);
  expect(now.sum).toBeLessThan(was.sum);
  expect(now.worst).toBeGreaterThan(was.worst);
  expect(accept(base,{drawing:far,metrics:next.metrics})).toBe('worstExcess');
  // Less roundabout, but a case stays: the worst one gone, two remain.
  const q=base.drawing.links.find(l=>l.id==='rr-b-edge-2')!;
  const shorter=withPoints(base.drawing,q.id,[q.points[0]!,q.points.at(-1)!]);
  expect(excessOf(shorter).sum).toBeLessThan(was.sum);
  expect(sightCases(roomNet,shorter,screens()).length).toBe(2);
  expect(refusesSight(base,{drawing:shorter})).toBeUndefined();
  expect(keptTours(roomNet,shorter).length).toBe(2);
  expect(accept(base,{drawing:shorter,metrics:base.metrics})).toBe('tour');
});

it('asks for all chords only when a tour on a parallel unit alone opened the trial',()=>{
  const sight=sightCases(roomNet,roomBase.drawing,screens());
  expect([allChords({tour:1,sight:[]}),allChords({tour:1,sight}),allChords({tour:0,sight})]).toEqual([true,false,false]);
  const bent={...room.recommended,metrics:{...room.recommended.metrics,bends:1}};
  expect(acceptance(roomNet,roomBase,bent,{tour:1,sight:[]})).toBe('bends');
  // Both triggers: the terms of the single link decide; a bend may stay.
  expect(acceptance(roomNet,roomBase,bent,{tour:1,sight})).toBeUndefined();
});

it('frees the aspect error, also from an authored aspect, keeps area and height bound, and asks no all-chord drawing for a single link',()=>{
  expect([...freeTerms].sort()).toEqual(['aspectError','crossings','maxCrossingsPerLink']);
  const base=roomBase,next=room.recommended;
  const wide={...next.metrics,aspect:next.metrics.aspect*4,bends:1};
  for(const aspect of [undefined,1.5,8]) expect(refuses({aspect},base,{drawing:next.drawing,metrics:wide},undefined,false)).toBeUndefined();
  expect(refuses(roomNet,base,{drawing:next.drawing,metrics:wide})).toBe('bends');
  // Area and the height fitted to a 16:9 display stay bound.
  expect(refuses({aspect:8},base,{drawing:next.drawing,metrics:{...wide,area:base.metrics.area+1}},undefined,false)).toBe('area');
  const tall={...next.drawing,canvas:{...next.drawing.canvas,h:fitHeight(base.drawing)+1}};
  expect(refuses({aspect:8},base,{drawing:tall,metrics:wide},undefined,false)).toBe('height');
});

it('refuses a winner that keeps a long link that is no case of a trigger, from the floor of two size units',()=>{
  const base=roomBase,next=room.recommended,unit=sizeUnit(roomNet),trigger={tour:0,sight:sightCases(roomNet,base.drawing,screens())};
  // A link of the all-chord winner goes round its own ends: no sibling on its chord, its chord stays open.
  const id='rr-b-edge-2',w=next.drawing.links.find(l=>l.id===id)!,a=w.points[0]!,b=w.points.at(-1)!,l=Math.hypot(b.x-a.x,b.y-a.y);
  const nx=-(b.y-a.y)/l,ny=(b.x-a.x)/l,lift=(severeUnits*unit)/2+20;
  const kept=withPoints(next.drawing,id,[a,{x:a.x+nx*lift,y:a.y+ny*lift},{x:b.x+nx*lift,y:b.y+ny*lift},b]);
  const excess=visibleExcess(kept).get(id)!.excess;
  expect(excess).toBeGreaterThanOrEqual(severeUnits*unit);
  expect(excess).toBeLessThan(excessOf(base.drawing).worst);
  expect(excessOf(kept).sum).toBeLessThan(excessOf(base.drawing).sum);
  expect(keptTours(roomNet,kept)).toEqual([id]);
  expect(acceptance(roomNet,base,{drawing:kept,metrics:next.metrics},trigger)).toBe('tour');
  // The floor, the edge included: at a unit of half the excess it counts, above it not.
  expect(keptTours(roomNet,kept,excess/severeUnits)).toEqual([id]);
  expect(keptTours(roomNet,kept,excess/severeUnits*(1+1e-9))).toEqual([]);
  // A link that direct lines never seats is not counted (here: its end on a frame).
  const framed={...kept,pins:kept.pins.map(p=>p.id===w.from ? {...p,owner:kept.items.find(i=>i.id===p.owner)!.parent!} : p)};
  expect(keptTours(roomNet,framed)).toEqual([]);
});

it('takes the trial on the two flat sheets that author an aspect (goldens)',()=>{
  const work=flat.work!.placementTrial!;
  expect(work.picked).toBeDefined();
  expect(flatNet.aspect).toBe(8);
  // The leader 2.01 wide for 1, the winner 1.52: further from 8:1, smaller in area and fitted height.
  expect(flatLead.metrics.aspect).toBeCloseTo(1211/601,2);
  expect(flat.recommended.metrics.aspect).toBeCloseTo(890/586,2);
  expect(flat.recommended.metrics.area).toBeLessThan(flatLead.metrics.area);
  expect(fitHeight(flat.recommended.drawing)).toBeLessThan(fitHeight(flatLead.drawing));
  expect(keptTours(flatNet,flat.recommended.drawing)).toEqual([]);
  expect([flatLead.metrics.bends,flat.recommended.metrics.bends]).toEqual([8,1]);
  const gapDoc=read('a-flat-gap-is-chosen-again-after-the-fan-round'),gap=beforeFreeAlign(autoLayout(gapDoc)),gapNet=orderForSearch(makeNetwork(gapDoc));
  expect(gapNet.aspect).toBe(3);
  expect(gap.work!.placementTrial!.picked).toBeDefined();
  expect(keptTours(gapNet,gap.recommended.drawing)).toEqual([]);
  expect([gap.alternatives[0]!.metrics.bends,gap.recommended.metrics.bends]).toEqual([7,4]);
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
  const lone=read('a-foreign-turn-cannot-buy-a-crossing'),{recommended,work}=beforeFreeAlign(autoLayout(lone));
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
  // The end correction runs on the recommended drawing after the trial; the alternative is not corrected.
  // Free alignment may move a block of the kept leader first; then the leader is its first alternative.
  if(old.recommended.revisions?.includes('free-align')) expect(old.alternatives[0]!.drawing).toEqual(roomBase.drawing);
  else expect(old.recommended.drawing).toEqual(correctEndExits(roomNet,roomBase).candidate.drawing);
  const same=autoLayout(roomDoc,{previous:saveAutoLayout(roomDoc,roomFull.recommended.drawing)});
  expect(same.recommended.drawing).toEqual(roomFull.recommended.drawing);
  const reversed=autoLayout({...roomDoc,links:roomDoc.links.slice().reverse(),nodes:Object.fromEntries(Object.entries(roomDoc.nodes).reverse())});
  expect(reversed.recommended.drawing).toEqual(roomFull.recommended.drawing);
  const built=await import('../dist/index.js' as string) as typeof import('../src/index.js');
  expect((await built.autoLayoutParallel(roomDoc)).recommended.drawing).toEqual(roomFull.recommended.drawing);
  const saved=saveAutoLayout(roomDoc,roomFull.recommended.drawing);
  expect(saveAutoLayout(roomDoc,restoreAutoLayout(roomDoc,saved))).toEqual(saved);
  expect(autoLayout(roomDoc,{fast:true}).work!.placementTrial).toBeUndefined();
  // The alternatives keep the earlier leader first.
  expect(room.alternatives[0]!.drawing).toEqual(roomBase.drawing);
  expect((room.alternatives as Candidate[]).length).toBeGreaterThan(0);
});

it('changes nothing when a shadowed feed has no better placement (golden)',()=>{
  const sheet=read('a-shadowed-feed-with-no-better-placement-keeps-its-drawing'),{recommended,work}=beforeFreeAlign(autoLayout(sheet));
  const trial=work!.placementTrial!,n=orderForSearch(makeNetwork(sheet));
  expect(trial.sight.map(c=>[c.id,c.reason])).toEqual([['ch2~ex1','shadow']]);
  expect(trial.trials.length).toBeGreaterThan(0);
  expect(trial.trials.every(t=>t.verdict!=='accepted')).toBe(true);
  expect(trial.picked).toBeUndefined();
  expect(sightCases(n,recommended.drawing,screens()).map(c=>c.id)).toEqual(['ch2~ex1']);
  expect(recommended.metrics.crossings).toBe(0);
});

it('opens no excursion when the open chord fails stage 5',()=>{
  const sheet=read('a-batch-splits-by-the-covers-its-links-cross'),{recommended,work}=beforeFreeAlign(autoLayout(sheet));
  const trial=work!.placementTrial!;
  // The chord passed the screen of direct lines, and stage 5 refused it.
  expect(trial.screens).toBe(1);
  expect([trial.sight,trial.trials,trial.checks]).toEqual([[],[],0]);
  expect(sightCases(orderForSearch(makeNetwork(sheet)),recommended.drawing,screens())).toEqual([]);
});

// Review round 1.

it('judges an excursion chord with a link label as direct lines does: aligned or not, one answer',()=>{
  const d=flatLead.drawing,id='core-b.p9~node3b.up';
  const label={text:'uplink',w:34,h:12,font:9,weight:400 as const,lineHeight:12};
  const net={...flatNet,links:flatNet.links.map(l=>l.id===id ? {...l,label} : l)};
  // A caption beside the bent route, then placed on one of its runs by the label search.
  const unaligned={...d,links:d.links.map(w=>w.id===id ? {...w,label,labelBox:{x:537.5,y:2,w:34,h:12}} : w)};
  expect(evaluate(net,unaligned).errors).toEqual([]);
  const aligned=alignLinkLabels(unaligned);
  expect(aligned.links.find(w=>w.id===id)!.points).toEqual(d.links.find(w=>w.id===id)!.points);
  expect(aligned.links.find(w=>w.id===id)!.labelSegment).toBe(2);
  expect(evaluate(net,aligned).errors).toEqual([]);
  const ids=(x:Drawing)=>sightCases(net,x,screens()).map(c=>c.id);
  expect(ids(aligned)).toContain(id);
  expect(ids(unaligned)).toEqual(ids(aligned));
  // The fixed chord carries the label on its one segment.
  expect(openChord(net,aligned,id,screens())!.links.find(w=>w.id===id)!.labelSegment).toBe(0);
});

it('judges an excursion chord behind a group title as direct lines does, whatever halo the title had',()=>{
  const d=flatLead.drawing,id='core-b.p9~node3b.up';
  const titled=(halo:boolean)=>({...d,items:d.items.map(b=>{
    if(b.id!=='core' || b.kind!=='group') return b;
    const copy={...b,titleBox:{x:540,y:193,w:34,h:15}};
    delete copy.titleHalo;
    return halo ? {...copy,titleHalo:true as const} : copy;
  })});
  const ids=(x:Drawing)=>sightCases(flatNet,x,screens()).map(c=>c.id);
  expect(ids(titled(false))).toContain(id);
  expect(ids(titled(true))).toEqual(ids(titled(false)));
  // The fixed chord passes the fixed-chord legality screen behind a halo.
  expect(openChord(flatNet,titled(false),id,screens())!.items.find(b=>b.id==='core')).toMatchObject({titleHalo:true});
});

/** `roomBase` and its all-chord winner with a parallel twin of the shortest
 * link that is straight in both: straight in the leader, a severe tour in
 * the challenger. */
function twinTour() {
  const base=roomBase.drawing,next=room.recommended.drawing,unit=sizeUnit(roomNet);
  const straight=(d:Drawing,id:string)=>d.links.find(w=>w.id===id)!.points.length===2;
  const len=(d:Drawing,id:string)=>{const w=d.links.find(l=>l.id===id)!,a=w.points[0]!,b=w.points.at(-1)!;return Math.hypot(b.x-a.x,b.y-a.y);};
  const id=roomNet.links.map(w=>w.id).filter(i=>straight(base,i) && straight(next,i)).sort((a,b)=>len(next,a)-len(next,b))[0]!;
  const twin={...roomNet.links.find(w=>w.id===id)!,id:id+'-twin'};
  const net={...roomNet,links:[...roomNet.links,twin]};
  const w=next.links.find(l=>l.id===id)!,a=w.points[0]!,b=w.points.at(-1)!,l=len(next,id);
  const h=Math.max(unit,l/2)+10,nx=-(b.y-a.y)/l,ny=(b.x-a.x)/l;
  const tour=[a,{x:a.x+nx*h,y:a.y+ny*h},{x:b.x+nx*h,y:b.y+ny*h},b];
  const bw=base.links.find(q=>q.id===id)!;
  return {net,base:{...roomBase,drawing:{...base,links:[...base.links,{...bw,id:twin.id,labelBox:undefined}]}},
    next:{...room.recommended,drawing:{...next,links:[...next.links,{...w,id:twin.id,points:tour,labelBox:undefined}]}}};
}

it('accepts no challenger that would open the trial again, by either trigger',()=>{
  const {net,base,next}=twinTour();
  expect(companionTour(net,base.drawing)).toBe(0);
  expect(companionTour(net,next.drawing)).toBeGreaterThan(0);
  const [was,now]=[excessOf(base.drawing),excessOf(next.drawing)];
  expect(now.sum).toBeLessThan(was.sum);
  expect(now.worst).toBeLessThanOrEqual(was.worst);
  expect(sightCases(net,next.drawing,screens())).toEqual([]);
  expect(acceptance(net,base,next,{tour:0,sight:sightCases(net,base.drawing,screens())})).toBe('tour');
});

it('counts a link as single when its only companion is a link that direct lines never seats',()=>{
  const d=roomBase.drawing,w=d.links.find(l=>l.id==='rr-b-edge-2')!,from=d.pins.find(p=>p.id===w.from)!;
  // A second link between the same two nodes from a fan end: no member of a parallel unit.
  const fan={...from,id:from.id+'-fan',fan:from.w};
  const link={...roomNet.links.find(l=>l.id===w.id)!,id:'rr-b-edge-2-fan',from:fan.id};
  const net={...roomNet,links:[...roomNet.links,link]};
  const drawn={...d,pins:[...d.pins,fan],links:[...d.links,{...w,id:link.id,from:fan.id,labelBox:undefined}]};
  expect(companionUnits(net,drawn)).toEqual([]);
  expect(sightCases(net,drawn,screens()).map(c=>c.id)).toContain('rr-b-edge-2');
});

it('screens only the links that direct lines seats, sibling nodes in a parent group, in id order',()=>{
  const d=roomBase.drawing,id='rr-b-edge-2',w=d.links.find(l=>l.id===id)!;
  const ownerOf=(pin:string)=>d.pins.find(p=>p.id===pin)!.owner;
  const [a,b]=[ownerOf(w.from),ownerOf(w.to)].map(o=>d.items.find(i=>i.id===o)!) as [Body,Body];
  expect(sightCases(roomNet,d,screens()).find(c=>c.id===id)?.reason).toBe('shadow');
  // A link with a frame end is not seated by direct lines: no case.
  const framed={...d,pins:d.pins.map(p=>p.id===w.from ? {...p,owner:a.parent!} : p)};
  expect(sightCases(roomNet,framed,screens()).some(c=>c.id===id)).toBe(false);
  // Only a node is a sibling body: a frame of the same parent on the chord is none.
  const seen=drawnPaths(d).get(id)!,p=seen[0]!,q=seen.at(-1)!,mid={x:(p.x+q.x)/2,y:(p.y+q.y)/2};
  const box={x:mid.x-3,y:mid.y-3,w:6,h:6};
  const clear={...d,items:d.items.map(i=>i.kind==='node' && i!==a && i!==b && i.parent!==undefined && (i.parent===a.parent || i.parent===b.parent) ? {...i,parent:'elsewhere'} : i)};
  expect(sightCases(roomNet,clear,screens()).some(c=>c.id===id && c.reason==='shadow')).toBe(false);
  const frame=d.items.find(i=>i.kind==='group')!;
  const asFrame={...clear,items:[...clear.items,{...frame,id:'fake-frame',parent:b.parent,...box}]};
  expect(sightCases(roomNet,asFrame,screens()).some(c=>c.id===id && c.reason==='shadow')).toBe(false);
  // A node at the root is no sibling, also of an end at the root.
  const rootEnd={...clear,items:[...clear.items.map(i=>i===a ? {...i,parent:undefined} : i),{...b,id:'fake-root',parent:undefined,...box}]};
  expect(sightCases(roomNet,rootEnd,screens()).some(c=>c.id===id && c.reason==='shadow')).toBe(false);
  // The cases come in id order, whatever the order of the links.
  expect(sightCases(roomNet,{...d,links:[...d.links].reverse()},screens())).toEqual(sightCases(roomNet,d,screens()));
});

// Review round 4.

it('counts every whole-drawing inspection of the trial at its owner and stays within the derived bound',()=>{
  const sheets=[
    parse(readFileSync('goldens/fabric/s02-l04-h1-ebgp.yaml','utf8')),
    // A captioned link: the final-label checks inspect too.
    (()=>{const d=parse(migrate(readFileSync('goldens/synthetic/a-room-that-crosses-a-routed-link-is-declined.yaml','utf8')));(d.links[0] as {label?:string}).label='Transit';return d;})(),
  ];
  for(const sheet of sheets) {
    const n=orderForSearch(makeNetwork(sheet)),{recommended,alternatives,work}=beforeFreeAlign(autoLayout(sheet));
    const ranked=work!.placementTrial!.picked===undefined ? [recommended,...alternatives] : [...alternatives];
    const before=inspectionCount();
    const trial=trialPlacements(n,ranked,[]);
    const counted=inspectionCount()-before;
    expect(trial.trials.length).toBeGreaterThan(0);
    expect(counted).toBe(trial.screens+trial.checks);
    expect(trial.checks).toBe(trial.trials.reduce((s,t)=>s+t.checks,0));
    for(const t of trial.trials) {
      expect(t.attempts).toBeLessThanOrEqual(trialAttempts);
      expect(t.checks).toBeLessThanOrEqual(trialChecks);
    }
    expect(counted).toBeLessThanOrEqual(trialBound(n,ranked.length));
  }
  expect(trialAttempts).toBe(24+2*6);
  expect(trialChecks).toBe(1+2*24+5*6+1);
});

it('refuses an excursion whose open chord only grazes a body inside the clearance band, which stage 5 alone would pass',()=>{
  const doc=parse('portograph: 3\ngroups: {g: {label: Group}}\nnodes: {a: {}, b: {}, c: {group: g}, f: {}}\nlinks: [[a,b], [g,f]]');
  const net=orderForSearch(makeNetwork(doc)),found=autoLayout(doc);
  // One of the compared drawings: the row b, a, g with f below g. The bodies then go to fixed places.
  const side=(c:Drawing,id:string)=>c.pins.find(p=>p.owner===id)!.side;
  const d=[found.recommended,...found.alternatives].map(c=>c.drawing).find(c=>side(c,'a')==='W' && side(c,'b')==='E' && side(c,'g')==='S')!;
  const place:Record<string,[number,number]>={a:[900,400],b:[3,400],g:[383,372],c:[399,419],f:[399,513]};
  const delta=Object.fromEntries(d.items.map(i=>[i.id,[place[i.id]![0]-i.x,place[i.id]![1]-i.y]]));
  const shift=<T extends {x:number;y:number}>(p:T,id:string)=>({...p,x:p.x+delta[id]![0]!,y:p.y+delta[id]![1]!});
  const owner=(pin:string)=>d.pins.find(q=>q.id===pin)!.owner;
  const drawing:Drawing={...d,canvas:{...d.canvas,x:-100,y:-100,w:1300,h:1200},
    items:d.items.map(i=>({...shift(i,i.id),titleBox:shift(i.titleBox,i.id)})),pins:d.pins.map(p=>shift(p,p.owner)),
    links:d.links.map(w=>{
      const a=shift(w.points[0]!,owner(w.from)),b=shift(w.points.at(-1)!,owner(w.to));
      return {...w,points:w.id==='a~b' ? [a,{x:870,y:a.y},{x:870,y:90},{x:75,y:90},{x:75,y:b.y},b] : [a,b]};
    })};
  expect(evaluate(net,drawing).errors).toEqual([]);
  const w=drawing.links.find(l=>l.id==='a~b')!;
  expect(visibleExcess(drawing).get('a~b')!.excess).toBeGreaterThan(severeUnits*sizeUnit(net));
  // Stage 5 alone passes the open chord; the chord screen refuses it.
  const chord=withPoints(drawing,'a~b',[w.points[0]!,w.points.at(-1)!]);
  expect(evaluate(net,chord).errors).toEqual([]);
  expect(openChord(net,drawing,'a~b',screens())).toBeUndefined();
  expect(sightCases(net,drawing,screens())).toEqual([]);
});

// Review round 5: each caller of the stage 5 inspector counts by itself; the
// expected numbers come from the construction, not from the counter.

const inspected=(run:()=>unknown)=>{const start=inspectionCount();run();return inspectionCount()-start;};

it('counts one inspection for each caller of the stage 5 inspector that a trial run reaches',()=>{
  const d=flatLead.drawing;
  expect(inspected(()=>evaluate(flatNet,d))).toBe(1);
  // The crowded-bend census of a bent retry.
  expect(inspected(()=>crowdedBends(flatNet,d))).toBe(1);
  // The finished drawing of a run that changed, without repair.
  expect(inspected(()=>finishDrawing(flatNet,structuredClone(d)))).toBe(1);
  // The final labels: one check of a fresh aligned caption, none for its cached repeat.
  const id='core-b.p9~node3b.up',label={text:'uplink',w:34,h:12,font:9,weight:400 as const,lineHeight:12};
  const net={...flatNet,links:flatNet.links.map(l=>l.id===id ? {...l,label} : l)};
  const fresh={...d,links:d.links.map(w=>w.id===id ? {...w,label,labelBox:{x:537.5,y:2,w:34,h:12}} : w)};
  const align=finalLabels(net);
  expect(inspected(()=>align(fresh))).toBe(1);
  expect(inspected(()=>align(fresh))).toBe(0);
  // A chord seat: one stage 5 check when admitted, none when the screen or the budget refuses it.
  const w=d.links.find(l=>l.id===id)!,chord=withPoints(d,id,[w.points[0]!,w.points.at(-1)!]),moved=new Set([id]);
  expect(inspected(()=>seatLegality(flatNet,d,chord,moved,moved,new Set(),()=>true))).toBe(1);
  expect(inspected(()=>seatLegality(flatNet,d,chord,moved,moved,new Set(),()=>false))).toBe(0);
  const shut={...chord,titleBox:{x:(w.points[0]!.x+w.points.at(-1)!.x)/2-20,y:(w.points[0]!.y+w.points.at(-1)!.y)/2-10,w:40,h:20}};
  expect(inspected(()=>seatLegality(flatNet,shut,shut,moved,moved,new Set(),()=>true))).toBe(0);
});

it('records the inspections of known runs, fixed by their construction',()=>{
  // Witnesses of the round 4 review, counted by an independent log of every
  // entry to the inspector: final labels, chord attempts, bent retries,
  // crowded-bend census and finalization together.
  const room=parse(migrate(readFileSync('goldens/synthetic/a-room-that-crosses-a-routed-link-is-declined.yaml','utf8')));
  (room.links[0] as {label?:string}).label='Transit';
  const fabric=parse(readFileSync('goldens/fabric/s02-l04-h1-ebgp.yaml','utf8'));
  for(const [sheet,rank,attempts,checks] of [[room,2,25,48],[fabric,19,24,43]] as const) {
    const run=autoLayout(sheet).work!.placementTrial!.trials.find(t=>t.rank===rank)!;
    expect([run.attempts,run.checks],String(rank)).toEqual([attempts,checks]);
  }
});
