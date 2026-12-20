import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { migrate, parse } from '../src/input.js';
import { autoLayout, evaluate, makeNetwork, restoreAutoLayout, saveAutoLayout, type Candidate, type Refusal } from '../src/auto/index.js';
import { severeExcess } from '../src/auto/detour.js';
import { companionCrossings, directLines } from '../src/auto/direct-lines.js';
import { REFERENCE_ASPECT, rankedTerms, sizeUnit, type RankedTerm } from '../src/auto/evaluate.js';
import { orderForSearch } from '../src/auto/order.js';
import { companionTour, companionUnits, freeTerms, larger, refuses, trialChecks, trialPlacements, visibleExcess, worstTour } from '../src/auto/placement-trial.js';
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

it('needs a parallel companion for this trigger: a severe tour on a link of its own opens only the single-link trigger',()=>{
  const lone=read('a-foreign-turn-cannot-buy-a-crossing'),{recommended,work}=autoLayout(lone);
  const n=orderForSearch(makeNetwork(lone)),unit=sizeUnit(n);
  expect([...visibleExcess(recommended.drawing).values()].some(w=>w.excess>=severeExcess(w.length,unit))).toBe(true);
  expect(work!.placementTrial).toMatchObject({tour:0,unseatable:0});
  expect(work!.placementTrial!.sight.length).toBeGreaterThan(0);
  expect(work!.placementTrial!.picked).toBeUndefined();
  expect(recommended.metrics.crossings).toBe(0);
});

it('gives every placement that is not larger a direct-lines trial and keeps the incumbent as the first alternative',()=>{
  const work=search.work!.placementTrial!;
  expect(work.tour).toBeCloseTo(788.95,1);
  expect(work.placements).toBe(search.alternatives.length+search.work!.duplicates-1);
  const tried=work.placements-work.larger-work.unseatable-work.repeated;
  expect(work.trials.length).toBe(tried);
  expect(work.checks).toBe(work.trials.reduce((n,t)=>n+t.checks,0));
  expect(trialChecks).toBe(24+2*6);
  expect(work.trials.every(t=>t.checks<=trialChecks)).toBe(true);
  expect(work.cut).toBe(work.trials.filter(t=>t.cut.length).length);
  expect(work.trials.map(t=>t.rank)).toEqual([...work.trials.map(t=>t.rank)].sort((a,b)=>a-b));
  expect(work.trials.some(t=>t.rank===work.picked && t.verdict==='accepted')).toBe(true);
  expect(next.revisions).toEqual(['direct-lines','end-exit']);
  expect(next.metrics).toMatchObject({bends:0,shallowCrossings:0,crowdedBends:0});
  expect(companionCrossings(next.drawing)).toBe(0);
  // The price: more crossings and a higher peak; the gain: no tour, shorter, smaller.
  expect(next.metrics.crossings).toBeGreaterThan(base!.metrics.crossings);
  expect(next.metrics.length).toBeLessThan(base!.metrics.length);
  expect(next.metrics.area).toBeLessThanOrEqual(base!.metrics.area);
  expect(fitHeight(next.drawing)).toBeLessThanOrEqual(fitHeight(base!.drawing));
  expect(refuses(net,base!,next)).toBeUndefined();
  expect(evaluate(net,next.drawing).errors).toEqual([]);
});

it('refuses a challenger by the first acceptance term it breaks, and equal is not worse',()=>{
  const with_=(change:Partial<Candidate['metrics']>)=>({drawing:next.drawing,metrics:{...next.metrics,...change}});
  const m=base!.metrics;
  expect(refuses(net,base!,with_({bends:1}))).toBe('bends');
  expect(refuses(net,base!,with_({shallowCrossings:m.shallowCrossings+1}))).toBe('shallowCrossings');
  expect(refuses(net,base!,with_({crowdedBends:m.crowdedBends+1}))).toBe('crowdedBends');
  expect(refuses(net,base!,with_({againstFlow:m.againstFlow+1}))).toBe('againstFlow');
  expect(refuses(net,base!,with_({length:m.length+1}))).toBe('length');
  expect(refuses(net,base!,with_({area:m.area+1}))).toBe('area');
  expect(refuses(net,base!,with_({peerDistance:m.peerDistance+1}))).toBe('peerDistance');
  expect(refuses(net,base!,with_({traceTurns:m.traceTurns+1}))).toBe('traceTurns');
  // The aspect error is the distance from the authored aspect; it binds
  // only where authored, the default 3:2 is free.
  const far=REFERENCE_ASPECT*Math.exp(rankedTerms(net,m).aspectError+0.1);
  expect(refuses({aspect:REFERENCE_ASPECT},base!,with_({aspect:far}))).toBe('aspectError');
  expect(refuses(net,base!,with_({aspect:far}))).toBeUndefined();
  expect(refuses({aspect:far},base!,with_({aspect:far}))).toBeUndefined();
  const tall={...next.drawing,canvas:{...next.drawing.canvas,h:fitHeight(base!.drawing)+1}};
  expect(refuses(net,base!,{drawing:tall,metrics:next.metrics})).toBe('height');
  // Equal is not worse: every term of the leader, no bend, the same canvas.
  const same={drawing:{...next.drawing,canvas:base!.drawing.canvas},metrics:{...m,bends:0}};
  expect(fitHeight(same.drawing)).toBe(fitHeight(base!.drawing));
  expect(refuses(net,base!,same)).toBeUndefined();
  // Two companions that cross each other.
  const a=next.drawing.links.find(w=>w.id==='amber.s6~leaf3.p0')!,b=next.drawing.links.find(w=>w.id==='amber.s7~leaf3.p1')!;
  const crossed={...next.drawing,links:next.drawing.links.map(w=>w===a ? {...w,points:[a.points[0]!,b.points[1]!]} : w===b ? {...w,points:[b.points[0]!,a.points[1]!]} : w)};
  expect(companionCrossings(crossed)).toBeGreaterThan(0);
  expect(refuses(net,base!,{drawing:crossed,metrics:next.metrics})).toBe('parallel');
  // Crossings and the peak per link are free.
  expect(refuses(net,base!,with_({crossings:m.crossings+100,maxCrossingsPerLink:m.maxCrossingsPerLink+100}))).toBeUndefined();
  // Not larger: equal area and fitted height are not larger.
  expect(larger(base!,base!)).toBe(false);
  expect(larger(base!,{drawing:base!.drawing,metrics:{...m,area:m.area+1}})).toBe(true);
  expect(larger(base!,{drawing:tall,metrics:m})).toBe(true);
});

it('refuses every accepted trial by the one ranked term on which the leader is better',()=>{
  const ranked=[base!,...search.alternatives.slice(1)];
  expect([...freeTerms(net)].sort()).toEqual(['aspectError','crossings','maxCrossingsPerLink']);
  // Without an authored aspect, and with an authored 3:2 (the reference):
  // there the aspect error binds and is a term of its own.
  for(const n of [net,{...net,aspect:REFERENCE_ASPECT}]) {
    const plain=trialPlacements(n,[...ranked],[]);
    const accepted=new Set(plain.trials.filter(t=>t.verdict==='accepted').map(t=>t.rank));
    expect(accepted.size).toBeGreaterThan(0);
    const free=freeTerms(n),terms=(Object.keys(rankedTerms(n,base!.metrics)) as RankedTerm[]).filter(t=>!free.has(t));
    expect(terms.includes('aspectError')).toBe(n.aspect!==undefined);
    for(const term of terms) {
      // A leader that is better than any drawing on this term alone.
      const metrics=term==='aspectError' ? {...base!.metrics,aspect:REFERENCE_ASPECT} : {...base!.metrics,[term]:-1};
      const work=trialPlacements(n,[{...base!,metrics},...ranked.slice(1)],[]);
      expect(work.picked,term).toBeUndefined();
      // A leader with a smaller canvas leaves every placement out as larger.
      if(term==='area') expect(work.larger).toBe(work.placements);
      else expect(new Set(work.trials.filter(t=>accepted.has(t.rank)).map(t=>t.verdict)),term).toEqual(new Set([term]));
    }
  }
});

it('keeps authored peers and the authored aspect: a trial may not worsen them',()=>{
  const v3=parse(migrate(readFileSync('goldens/synthetic/'+family+'.yaml','utf8')));
  for(const extra of [{peers:[['leaf0','leaf3']]},{sheet:{...v3.sheet,aspect:'4:3'}}]) {
    const sheet={...v3,...extra,links:v3.links.slice(0,-1)} as typeof v3,{recommended,alternatives,work}=autoLayout(sheet);
    const n=orderForSearch(makeNetwork(sheet)),trial=work!.placementTrial!;
    expect(trial.tour).toBeGreaterThan(0);
    const old=trial.picked===undefined ? recommended : alternatives[0]!;
    const [was,now]=[rankedTerms(n,old.metrics),rankedTerms(n,recommended.metrics)];
    expect(now.peerDistance).toBeLessThanOrEqual(was.peerDistance);
    expect(now.aspectError).toBeLessThanOrEqual(was.aspectError);
    expect(trial.trials.map(t=>t.verdict)).toEqual(expect.arrayContaining([n.peers.length ? 'peerDistance' : 'aspectError']));
  }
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
  const sheet=parse(readFileSync('goldens/fabric/s02-l04-h1-ebgp.yaml','utf8')),{recommended,alternatives,work}=autoLayout(sheet);
  const trial=work!.placementTrial!,accepted=trial.trials.filter(t=>t.verdict==='accepted').map(t=>t.rank);
  expect(accepted.length).toBeGreaterThan(1);
  expect(trial.picked).not.toBe(accepted[0]);
  // A run that its chord-trial bound cut says so (R4).
  expect(trial.cut).toBe(trial.trials.filter(t=>t.cut.length).length);
  expect(trial.trials.some(t=>t.cut.includes('trials') && t.checks>=24)).toBe(true);
  // The drawing on which the leader had direct lines is not tried again.
  expect(trial.repeated).toBeGreaterThan(0);
  // Run the trial again on the same returned placements, the leader first.
  const n=orderForSearch(makeNetwork(sheet)),ranked=[...alternatives];
  const again=trialPlacements(n,ranked,[]);
  // The final labels move only label boxes.
  expect(ranked[0]!.drawing.links.map(w=>w.points)).toEqual(recommended.drawing.links.map(w=>w.points));
  expect(again.trials.filter(t=>t.verdict==='accepted').length).toBe(accepted.length);
  expect(recommended.metrics.cost).toBeLessThan(alternatives[0]!.metrics.cost);
});

it('ranks the accepted drawings with the previous drawing',()=>{
  const ranked=[base!,...search.alternatives.slice(1)];
  const plain=trialPlacements(net,[...ranked],[]),accepted=plain.trials.filter(t=>t.verdict==='accepted').map(t=>t.rank);
  // The accepted drawing next to the winner by cost: within the stability band.
  const lined=accepted.filter(r=>r!==plain.picked).map(r=>{const trial=[ranked[r]!];directLines(net,trial,[]);return {r,next:trial[0]!};});
  expect(lined.length).toBeGreaterThan(0);
  const {r:other,next:near}=lined.reduce((a,b)=>b.next.metrics.cost<a.next.metrics.cost ? b : a);
  const previous=near.drawing;
  const work=trialPlacements(net,[...ranked],[],previous);
  expect(work.trials.filter(t=>t.verdict==='accepted').map(t=>t.rank)).toEqual(expect.arrayContaining([plain.picked,other]));
  expect(work.picked).toBe(other);
});

it('moves an unchanged all-chord winner to the front instead of standing twice, and writes on no candidate',()=>{
  const clean={...next,selectionCost:123,revisions:[]} as Candidate;
  delete clean.alsoFoundBy;
  const ranked=[base!,clean],refused:Refusal[]=[];
  const work=trialPlacements(net,ranked,refused);
  expect(work.trials).toEqual([{rank:1,verdict:'accepted',checks:0,probes:0,cut:[]}]);
  expect(ranked.length).toBe(2);
  expect(ranked.map(c=>c.drawing)).toEqual([clean.drawing,base!.drawing]);
  expect(clean.selectionCost).toBe(123);
  // The same drawing twice is tried once.
  const twice=trialPlacements(net,[base!,clean,{...clean}],[]);
  expect([twice.trials.length,twice.repeated]).toEqual([1,1]);
});

it('does no work beyond the scene limit, and none without a severe tour on a parallel unit',()=>{
  const far=base!.drawing.links[0]!,a=far.points[0]!,b=far.points.at(-1)!;
  const points=Array.from({length:3400},(_,i)=>({x:a.x+(b.x-a.x)*i/3399,y:a.y+(b.y-a.y)*i/3399}));
  const huge={...base!,drawing:{...base!.drawing,links:base!.drawing.links.map(w=>w===far ? {...w,points} : w)}};
  expect(trialPlacements(net,[huge,...search.alternatives.slice(1)],[])).toMatchObject({sceneTooLarge:true,tour:0,trials:[]});
  // A jog that is not severe on a companion starts no trial.
  const unit=sizeUnit(net),w=next.drawing.links.find(l=>l.id==='amber.s6~leaf3.p0')!,[p,q]=w.points as [typeof a,typeof a];
  const mid={x:(p.x+q.x)/2+4,y:(p.y+q.y)/2};
  const jog={...next.drawing,links:next.drawing.links.map(l=>l===w ? {...l,points:[p,mid,q]} : l)};
  const excess=visibleExcess(jog).get(w.id)!;
  expect(excess.excess).toBeGreaterThan(0);
  expect(excess.excess).toBeLessThan(severeExcess(excess.length,unit));
  expect(companionTour(net,jog)).toBe(0);
  // The edge of the scale is severe.
  expect(worstTour([{length:1000,excess:severeExcess(1000,unit)}],unit)).toBe(severeExcess(1000,unit));
  expect(worstTour([{length:1000,excess:severeExcess(1000,unit)-1e-9}],unit)).toBe(0);
});

it('counts only links that direct lines seats in a parallel unit: no frame link, no fan wire',()=>{
  const frames=parse(`portograph: 3
groups:
  alpha_zone: {label: Alpha Zone}
  beta_zone: {label: Beta Zone}
nodes:
  a1: {group: alpha_zone, ports: [p0, p1]}
  b1: {group: beta_zone, ports: [p0, p1]}
  hub: {ports: [shared]}
  peer: {ports: [q0, q1]}
links:
  - [alpha_zone, beta_zone]
  - [alpha_zone, beta_zone]
  - [a1.p0, b1.p0]
  - [a1.p1, b1.p1]
  - [hub.shared, peer.q0]
  - [hub.shared, peer.q1]
`);
  const n=orderForSearch(makeNetwork(frames)),d=autoLayout(frames).recommended.drawing;
  expect(companionUnits(n,d)).toEqual([['a1.p0~b1.p0','a1.p1~b1.p1']]);
});
