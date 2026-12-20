import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parse } from '../src/input.js';
import { autoLayout, evaluate, makeNetwork, restoreAutoLayout, saveAutoLayout, type Candidate, type Refusal } from '../src/auto/index.js';
import { severeExcess } from '../src/auto/detour.js';
import { companionCrossings } from '../src/auto/direct-lines.js';
import { sizeUnit } from '../src/auto/evaluate.js';
import { orderForSearch } from '../src/auto/order.js';
import { companionTour, refuses, trialPlacements, visibleExcess } from '../src/auto/placement-trial.js';
import { fitHeight } from '../src/auto/ranking.js';

const read=(name:string)=>parse(readFileSync('goldens/synthetic/'+name+'.yaml','utf8'));
const family='two-bundles-on-one-face-stand-side-by-side';
const doc=read(family),net=orderForSearch(makeNetwork(doc));
const search=autoLayout(doc);
const {recommended:next,alternatives:[base]}=search;

it('measures the tour on the visible wire against the severe detour scale of a parallel companion',()=>{
  const d=base!.drawing,unit=sizeUnit(net),wires=visibleExcess(d);
  const tour=wires.get('amber.s7~leaf3.p1')!;
  expect(tour.excess).toBeGreaterThanOrEqual(severeExcess(tour.length,unit));
  expect(companionTour(net,d)).toBeCloseTo(788.95,1);
  // A chord has no excess, also where its terminal boxes hide its ends.
  expect(Math.max(...[...visibleExcess(next.drawing).values()].map(w=>w.excess))).toBeLessThan(1e-9);
  expect(companionTour(net,next.drawing)).toBe(0);
});

it('needs a parallel companion: a severe tour on a link of its own starts no trial',()=>{
  const lone=read('a-foreign-turn-cannot-buy-a-crossing'),{recommended,work}=autoLayout(lone);
  const n=orderForSearch(makeNetwork(lone)),unit=sizeUnit(n);
  expect([...visibleExcess(recommended.drawing).values()].some(w=>w.excess>=severeExcess(w.length,unit))).toBe(true);
  expect(work!.placementTrial).toMatchObject({tour:0,placements:0,trials:[],checks:0});
  expect(recommended.metrics.crossings).toBe(0);
});

it('gives every placement that is not larger a direct-lines trial and keeps the incumbent as the first alternative',()=>{
  const work=search.work!.placementTrial!;
  expect(work.tour).toBeCloseTo(788.95,1);
  expect(work.placements).toBe(search.alternatives.length+search.work!.duplicates-1);
  const tried=work.placements-work.larger-work.unseatable-work.repeated;
  expect(work.trials.length).toBe(tried);
  expect(work.checks).toBe(work.trials.reduce((n,t)=>n+t.checks,0));
  expect(work.trials.every(t=>t.checks<=24+6)).toBe(true);
  expect(work.trials.map(t=>t.rank)).toEqual([...work.trials.map(t=>t.rank)].sort((a,b)=>a-b));
  expect(work.trials.some(t=>t.rank===work.picked && t.verdict==='accepted')).toBe(true);
  expect(next.revisions).toEqual(['direct-lines']);
  expect(next.metrics).toMatchObject({bends:0,shallowCrossings:0,crowdedBends:0});
  expect(companionCrossings(next.drawing)).toBe(0);
  // The price: more crossings and a higher peak; the gain: no tour, shorter, smaller.
  expect(next.metrics.crossings).toBeGreaterThan(base!.metrics.crossings);
  expect(next.metrics.length).toBeLessThan(base!.metrics.length);
  expect(next.metrics.area).toBeLessThanOrEqual(base!.metrics.area);
  expect(fitHeight(next.drawing)).toBeLessThanOrEqual(fitHeight(base!.drawing));
  expect(refuses(base!,next)).toBeUndefined();
  expect(evaluate(net,next.drawing).errors).toEqual([]);
});

it('refuses a challenger by the first acceptance term it breaks',()=>{
  const with_=(change:Partial<Candidate['metrics']>)=>({drawing:next.drawing,metrics:{...next.metrics,...change}});
  const m=base!.metrics;
  expect(refuses(base!,with_({bends:1}))).toBe('bends');
  expect(refuses(base!,with_({shallowCrossings:m.shallowCrossings+1}))).toBe('shallow');
  expect(refuses(base!,with_({crowdedBends:m.crowdedBends+1}))).toBe('crowded');
  expect(refuses(base!,with_({againstFlow:m.againstFlow+1}))).toBe('againstFlow');
  expect(refuses(base!,with_({length:m.length+1}))).toBe('length');
  expect(refuses(base!,with_({area:m.area+1}))).toBe('area');
  const tall={...next.drawing,canvas:{...next.drawing.canvas,h:fitHeight(base!.drawing)+1}};
  expect(refuses(base!,{drawing:tall,metrics:next.metrics})).toBe('height');
  // Two companions that cross each other.
  const a=next.drawing.links.find(w=>w.id==='amber.s6~leaf3.p0')!,b=next.drawing.links.find(w=>w.id==='amber.s7~leaf3.p1')!;
  const crossed={...next.drawing,links:next.drawing.links.map(w=>w===a ? {...w,points:[a.points[0]!,b.points[1]!]} : w===b ? {...w,points:[b.points[0]!,a.points[1]!]} : w)};
  expect(companionCrossings(crossed)).toBeGreaterThan(0);
  expect(refuses(base!,{drawing:crossed,metrics:next.metrics})).toBe('parallel');
  // Crossings and the peak per link are free.
  expect(refuses(base!,with_({crossings:m.crossings+100,maxCrossingsPerLink:m.maxCrossingsPerLink+100}))).toBeUndefined();
});

it('keeps the previous drawing when the challenger moves away from it',()=>{
  const old=autoLayout(doc,{previous:saveAutoLayout(doc,base!.drawing)});
  const verdicts=old.work!.placementTrial!.trials.map(t=>t.verdict);
  expect(verdicts).toContain('stability');
  expect(verdicts).not.toContain('accepted');
  expect(old.work!.placementTrial!.picked).toBeUndefined();
  expect(old.recommended.drawing).toEqual(base!.drawing);
  const same=autoLayout(doc,{previous:saveAutoLayout(doc,next.drawing)});
  expect(same.work!.placementTrial!.picked).toBeDefined();
  expect(same.recommended.drawing).toEqual(next.drawing);
});

it('changes no candidate it screens and decides the same with reversed input, in parallel and on replay',async ()=>{
  const ranked=[base!,...search.alternatives.slice(1)],before=JSON.stringify(ranked),refused:Refusal[]=[];
  const work=trialPlacements(net,ranked,refused);
  expect(work.picked).toBe(search.work!.placementTrial!.picked);
  expect(JSON.stringify(ranked.slice(1))).toBe(before);
  const reversed=autoLayout({...doc,links:doc.links.slice().reverse(),nodes:Object.fromEntries(Object.entries(doc.nodes).reverse())});
  expect(reversed.recommended.drawing).toEqual(next.drawing);
  // Workers load the built search (scripts/ensure-build.mjs builds dist/ first).
  const built=await import('../dist/index.js' as string) as typeof import('../src/index.js');
  expect((await built.autoLayoutParallel(doc)).recommended.drawing).toEqual(next.drawing);
  const saved=saveAutoLayout(doc,next.drawing);
  expect(saveAutoLayout(doc,restoreAutoLayout(doc,saved))).toEqual(saved);
  expect(autoLayout(doc,{fast:true}).work!.placementTrial).toBeUndefined();
});

it('screens every placement and tries none when a self-link keeps each one bent',()=>{
  const sheet=read('a-pair-tour-stays-when-no-placement-can-be-all-chords'),{recommended,work}=autoLayout(sheet);
  const trial=work!.placementTrial!;
  expect(trial.tour).toBeGreaterThan(0);
  expect(trial.placements).toBe(trial.larger+trial.unseatable);
  expect(trial.unseatable).toBeGreaterThan(0);
  expect([trial.trials,trial.checks,trial.picked]).toEqual([[],0,undefined]);
  expect(companionTour(orderForSearch(makeNetwork(sheet)),recommended.drawing)).toBe(trial.tour);
});

it('picks the ranking winner among the accepted drawings, not the first one in rank order',()=>{
  const sheet=read('a-wrapped-bundle-clears-the-intervening-bar-name'),{recommended,alternatives,work}=autoLayout(sheet);
  const trial=work!.placementTrial!,accepted=trial.trials.filter(t=>t.verdict==='accepted').map(t=>t.rank);
  expect(accepted.length).toBeGreaterThan(1);
  expect(trial.picked).not.toBe(accepted[0]);
  // Run the trial again on the same returned placements, the leader first.
  const n=orderForSearch(makeNetwork(sheet)),ranked=[...alternatives];
  const again=trialPlacements(n,ranked,[]);
  expect(again.picked).toBe(trial.picked);
  expect(ranked[0]!.drawing).toEqual(recommended.drawing);
  const firsts=again.trials.filter(t=>t.verdict==='accepted');
  expect(firsts.length).toBe(accepted.length);
  expect(recommended.metrics.cost).toBeLessThanOrEqual(Math.min(...alternatives.filter(c=>c.metrics.bends===0).map(c=>c.metrics.cost)));
});
