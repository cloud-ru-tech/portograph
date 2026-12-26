import { hasFrameEnd } from '../attachment.js';
import { detectBlocks, keepsChords } from './blocks.js';
import { improveShape, shapeLimit, shapeWork } from './shape.js';
import { improvePortOrder } from './port-order.js';
import { improveDetours, linkLimit, detourWork } from './detour.js';
import { improveFrameRoutes } from './frame-routes.js';
import { fitFrames } from './frames.js';
import type { Drawing, Network } from './types.js';
import { improveMatrix, improveCompact } from './compact.js';
import { clearanceDebt, improveClearance } from './clearance.js';
import { improveCrossings, improveShortcuts } from './crossing.js';
import { improveJoint } from './joint.js';
import { improveRegional } from './regional.js';
import { evaluate } from './evaluate.js';
import { keepsPreferences } from './preferences.js';
import { fitHeight, preservesTracing, rankCandidates, type Candidate, type Refusal, type Revision } from './ranking.js';

type State = Pick<Candidate,'drawing'|'metrics'|'regionalFabric'>;
type Improve = (net: Network, base: Candidate, attempts: number, target:number) => State | undefined;
type Improvements = Partial<Record<Revision, Improve>>;
export const borderOnly: Improvements = { 'frame-routes': improveFrameRoutes };
const portfolio: Improvements = {
  ...borderOnly,
  regional: improveRegional, joint: improveJoint, crossing: improveCrossings, clearance: improveClearance,
  matrix: improveMatrix, shortcuts: improveShortcuts, compact: improveCompact, 'port-order': improvePortOrder,
};
type Allocation = Partial<Record<Revision,number>>;

/** Spend extra probes on measured congestion. Each probe checks the whole
 * drawing, so reduce the count as the segment and obstacle sets grow. */
export function allocation({drawing,metrics:m}: State): Allocation {
  const count=drawing.links.length;
  if (count<2) return {};
  const segments=drawing.links.reduce((n,w)=>n+w.points.length-1,0);
  const size=segments*(segments+drawing.pins.length+drawing.items.length);
  const pressure=m.maxCrossingsPerLink + m.crowdedBends + m.shallowCrossings;
  const probes=Math.max(2,Math.min(24,8+2*pressure,Math.floor(600_000/size)));
  const plan: Allocation={};
  if (m.crossings || m.crowdedBends) plan.regional=probes;
  if (pressure || m.bends>=count) plan.joint=probes;
  if (m.crossings) plan.crossing=probes;
  if (m.crossings || m.bends>=2) plan['port-order']=probes;
  // Parallel runs can be too close even on a crossing-free drawing.
  if (m.bends || m.crowdedBends) plan.clearance=probes;
  return plan;
}

export function wins(net: Pick<Network,'relations'>, leader: Candidate, next: Candidate, previous?: Drawing) {
  const m=leader.metrics, n=next.metrics;
  if (!preservesTracing(m,n)) return false;
  // A full lane matrix can clarify a dense cut while adding very long
  // perimeter runs. Offer that trade as a distinct alternative.
  if (next.revisions?.at(-1)==='matrix' && n.length>m.length) return false;
  const shrink=Math.log(fitHeight(next.drawing)/fitHeight(leader.drawing));
  // A clear border is worth a small increase in length or title space.
  // Routes may change here, but the devices and port order stay fixed.
  const clearsFrame=next.revisions?.at(-1)==='frame-routes' && n.cost+Math.max(0,shrink)<=m.cost+0.10;
  if (!clearsFrame && shrink>0 && shrink>m.cost-n.cost) return false;
  // Compare against a copy so a rejected revision cannot change the prior ranking.
  const contest=[{...leader},next];
  rankCandidates(contest,previous);
  if (contest[0]===next) return true;
  // Past the ranking, a preferred relation that holds must stay.
  if (!keepsPreferences(net,leader.drawing,next.drawing)) return false;
  if (clearsFrame) return true;
  // A small increase in length can open a visible gap between parallel runs.
  return next.revisions?.at(-1)==='clearance' && n.cost<=m.cost+0.02 &&
    clearanceDebt(next.drawing)<clearanceDebt(leader.drawing)-1e-8 &&
    (next.stabilityCost??0)<=(contest[0]!.stabilityCost??0);
}

/** Preserve the portfolio's order until a revision actually wins a
 * comparison against its incumbent. Never lose a valid result to a failed
 * optional move. Keep all valid revisions available for inspection. */
export function adapt(net: Network, ranked: Candidate[], previous: Drawing | undefined,
  refused: Refusal[], moves: Improvements=portfolio, work=detourWork(), shape=shapeWork()): Allocation {
  const limits: Allocation={};
  const original=ranked[0]!;
  let leader=original;
  // A later pass on an already revised drawing must preserve its chords.
  // An ordinary search has no block decision at this point.
  const protectedIds=original.revisions?.includes('block-chords')?detectBlocks(net).ids:undefined;
  function keepsDecision(base:Candidate,d:Drawing,revision:Revision) {
    if(!protectedIds || keepsChords(leader.drawing,d,protectedIds)) return true;
    const {engine,variant,portOrientation}=base;
    refused.push({engine,variant,portOrientation,revision,errors:['Revision bends a straight block member']});
    return false;
  }
  const first=allocation(original);
  const choices: Candidate[]=[];
  // A placement that wins early can hide a clearer drawing, which only the crossing revision of the original
  // reaches. The routers hold a link on a frame to one side of it, so more placements win there. On a sheet
  // with such an end, that revision starts from the original too: one more run, with the probes of the original.
  const twice=hasFrameEnd(original.drawing);
  const steps=(['regional','joint','crossing','clearance','matrix','shortcuts','compact','port-order','frame-routes'] as const)
    .flatMap(kind=>kind==='crossing' && twice ? [{kind,again:false},{kind,again:true}] : [{kind,again:false}]);
  let crossed: Candidate|undefined; // the start of the first crossing revision
  for (const {kind,again} of steps) {
    if (again && crossed===original) continue;
    // Let competing placement methods start from the same geometry.
    // Reassess the wiring after the better placement has been chosen.
    const base=kind==='joint' || again ? original : leader;
    if (kind==='crossing') crossed=base;
    const n=base.drawing.links.length;
    let attempts=(base===original ? first : allocation(base))[kind];
    if (kind==='matrix' && base.metrics.crossings>n) {
      if (base.fabric) attempts=1;
      else if (base.strategy==='dense' && base.metrics.shallowCrossings && n<=1100) attempts=2;
    }
    if (kind==='shortcuts' && !base.fabric && base.metrics.crossings>2*n &&
        (base.metrics.crowdedBends || base.metrics.shallowCrossings)) attempts=1;
    if (kind==='compact' && base.metrics.length>original.metrics.length) attempts=n>120?2:8;
    if (kind==='frame-routes' && base.metrics.bends && base.drawing.items.some(b=>b.kind==='group')) attempts=1;
    const improve=moves[kind];
    if (!attempts || !improve) continue;
    limits[kind]=attempts+(again ? limits[kind] ?? 0 : 0);
    const {engine,variant,portOrientation}=base;
    try {
      const result=improve(net,base,attempts,original.metrics.length);
      if (!result) continue;
      const {drawing}=kind==='frame-routes' ? result : fitFrames(net,result.drawing) ?? result;
      // In shared hub layouts a colour identifies a hub across its entire fan.
      if (base.strategy==='shared-hubs' && kind!=='regional' && !base.revisions?.includes('regional')) {
        const traces=new Map(base.drawing.links.map(l=>[l.id,l.trace]));
        for (const link of drawing.links) link.trace=traces.get(link.id);
      }
      const {errors,metrics}=evaluate(net,drawing);
      if (errors.length) {
        refused.push({engine,variant,portOrientation,revision:kind,errors});
        continue;
      }
      if(!keepsDecision(base,drawing,kind)) continue;
      const next: Candidate={...base,drawing,metrics,revisions:[...(base.revisions??[]),kind]};
      if(result.regionalFabric) next.regionalFabric=true;
      delete next.stabilityCost;
      delete next.alsoFoundBy;
      next.selectionCost=metrics.cost;
      choices.push(next);
      if (wins(net,leader,next,previous)) leader=next;
    } catch (e) {
      refused.push({engine,variant,portOrientation,revision:kind,errors:[e instanceof Error ? e.message : String(e)]});
    }
  }
  // Use the settled frames. Each wiring pass prices its own complete
  // moves against its start and has an independent shortlist.
  for(const kind of ['detour','shape'] as const) {
    if(moves!==portfolio || !leader.metrics.bends) break;
    const {engine,variant,portOrientation}=leader;
    limits[kind]=kind==='detour'?linkLimit:shapeLimit;
    const compare=(a:Candidate,b:Candidate)=>wins(net,a,b,previous);
    try {
      const next=kind==='detour'?improveDetours(net,leader,compare,work,refused)
        :improveShape(net,leader,compare,shape,refused);
      if(next && keepsDecision(leader,next.drawing,kind)) {
        choices.push(next);
        leader=next;
      }
    } catch (e) {
      refused.push({engine,variant,portOrientation,revision:kind,errors:[e instanceof Error ? e.message : String(e)]});
    }
  }
  if (choices.length) {
    // Insert additional proposals by score without reordering the stable alternatives.
    if (leader!==original) ranked.unshift(leader);
    for (const c of choices) if (c!==leader) {
      const index=ranked.findIndex((other,i)=>i>0 && other.selectionCost!>c.selectionCost!);
      ranked.splice(index<0 ? ranked.length : index,0,c);
    }
  }
  return limits;
}
