import { hasFrameEnd } from '../attachment.js';
import { portLineWork, straightenPorts } from './port-lines.js';
import { fitFrames } from './frames.js';
import { needsRoom, placeScene, policyMatters, seatedOutward, type PackWork } from './place.js';
import type { Pull } from './pull.js';
import { finishDrawing, compose, evaluate, scoreRoutes } from './evaluate.js';
import { placeMeshRows } from './mesh-rows.js';
import { pairedTrials } from './pairs.js';
import { fabricTrials, type FabricTrial, type FabricMove } from './fabric.js';
import { orderBoundaries } from './boundary.js';
import { fanPlacement } from './fan.js';
import { branchPlacement } from './branches.js';
import { densePlacement } from './dense.js';
import { sharedHubTrials } from './shared-hubs.js';
import { orientGroups } from './orient.js';
import { refine } from './refine.js';
import { improvePlacement } from './local.js';
import { gridCache } from './grid.js';
import { placeFree } from './free.js';
import { clearExits } from './direct.js';
import { frameRetryCount, routeProposal, type RefusedRetry } from './route-proposal.js';
import { generalPlacements, TOTAL_WORK } from './general.js';
import { rankForRevision, type Candidate, type Refusal } from './ranking.js';
import { digest } from './digest.js';
import { survivingRoutes } from './surviving.js';
import { PlacementTally, type RefusalStage } from '../placement/attempts.js';
import { placementErrors } from '../placement/measure.js';
import { relationSlots, runRelationSlots, type SearchMode, type SlotBatch } from './relation-slots.js';
import type { Scene, Drawing, Engine, Network } from './types.js';

type Family='established'|'general';
export interface SearchJob {
  family:Family;
  landscape?:boolean;
  net:Network;
  only?:Engine;
  fast:boolean;
  previous?:Drawing;
  /** A full search after a fast one without a candidate, with the scenes of its relation slots.
   * Only on a sheet with placement relations. */
  fallback?:{seen:SlotBatch['seen']};
  /** The neighbours through the ports of the sheet (`pullPairs`), computed once for all the jobs of one network.
   * With them the search has starts with the pull. Absent or empty: no such start. */
  pull?:readonly Pull[];
}

const refineOrder = (a: Candidate, b: Candidate) => a.metrics.refinementCost - b.metrics.refinementCost;

/**
 * The twin of an ordinary start: the same packer and variant without the aim rule of `orderPorts`, at variant + `TWIN`.
 * Only a sheet with a link end on a frame has twins (ADR-0033): the rule moves nothing on another sheet. A twin takes
 * a proposal of the same budget as every start and comes after the ordinary starts, so a small budget keeps both
 * engines. The ranking compares the drawings; neither seat is preferred.
 */
const TWIN = 300;

/**
 * The copy of an ordinary start with the pull through a port, at variant + `PULL`: the packer gets the neighbours through
 * the ports of the sheet (`pullPairs`), so a member stands at the side of its port and the item outside near it. The
 * search compares the pull and does not prefer it (ADR-0033): the ordinary starts stay, and the ranking of the whole
 * drawings selects. Only a sheet with a pin on a frame that has links on both sides has these copies.
 *
 * Not every start has one. Measured on the seven sheets and the 60 random sheets of the ticket, this is the smallest
 * set that keeps three quarters of the cost gain of a full search, for about a quarter more routes
 * (`docs/design/pipeline.md`):
 * - `free` and `grid`, variants 0 and 1 (600 and 601, and 610 and 611 with a wider channel);
 * - `general`, full search only: one more slot search, of the network with the neighbours, within `PULL_WORK`, and
 *   each of its starts with both port policies (600 to 619).
 * Each copy has the aim rule and upright names. The pass with outward names, the twins and the landscape pass have no
 * copy with the pull.
 *
 * The copies take nothing from the ordinary starts: they have an allowance of their own (`Budget.copies`), their own
 * refinement, their own set of seen scenes and their own list for the straight lines at the ports. So each candidate
 * and each refusal of a search without the pull is in the search with it, the same.
 */
const PULL = 600;
/** Whether a candidate or a refusal is of a start with the pull: the variants `PULL` to `PULL` + 19. */
export const withPull = (c: { variant: number }) => c.variant >= PULL && c.variant < PULL + 20;
/** The work bound of the slot search of `general` with the pull, in the work units of `generalPlacements`. A quarter
 * of the bound of a fast search (`LANDSCAPE_WORK`): the search of a small sheet ends before it, and a dense sheet
 * gets its best drawing with the pull from `grid`. The slots of this search are the same share of the ordinary slots
 * that this bound is of the whole bound (`TOTAL_WORK`), and one at least. The bound is a stop, not a ceiling
 * (`generalPlacements`). */
const PULL_WORK = 5_000_000;

/** Partition the sheet budget before starting either family. Both get a
 * chance to place, route and refine, independent of completion order.
 * Limits count complete proposals, never wall time. Full search retains
 * the individual strategies' normal shortlists. */
class Budget {
  routes=0;
  /** Placements refused before routing. Each one uses a proposal of the limit, and no route. */
  private refused=0;
  refinements=0;
  readonly tally:PlacementTally;
  readonly limit:number;
  readonly passes:number;
  /** The allowance of the starts with the pull (`PULL`), apart from the ordinary one: no copy takes a proposal or a
   * refinement pass from an ordinary start. A fast search gives the copies of `free` and `grid` a quarter of the
   * ordinary proposals and one refinement pass, and the copies of `general` nothing: its slot search with the pull
   * belongs to the full search. A full search bounds the copies by their count: four of `free` and `grid`, and two
   * for each slot of the slot search with the pull. Both allowances count on one tally. */
  readonly copies:Budget;
  constructor(readonly fast:boolean, family:Family, net:Network, ordinary?:Budget) {
    const work=net.links.length*(net.items.length+net.pins.length);
    const perFamily=Math.max(2,Math.min(8,Math.floor(60000/Math.max(1,work))));
    const limit=fast ? perFamily*(family==='general'?1:2) : Infinity;
    this.limit=!ordinary ? limit : !fast ? Infinity : family==='general' ? 0 : Math.ceil(limit/4);
    this.passes=!fast ? Infinity : ordinary ? 1 : Math.ceil(perFamily/4);
    this.tally=ordinary?.tally ?? new PlacementTally(net.relations);
    this.copies=ordinary ? this : new Budget(fast,family,net,this);
  }
  get exhausted() { return this.routes+this.refused>=this.limit; }
  /** Take one proposal for a new ordinary placement. The errors of a missed requirement keep it from the router. */
  admit(net:Network, scene:Scene): string[] {
    const errors=net.relations ? placementErrors(net.relations,scene) : [];
    if (errors.length) {
      this.refused++;
      this.tally.refuse(scene);
    } else {
      this.routes++;
      this.tally.route(scene);
    }
    return errors;
  }
  refine() {
    if (this.refinements>=this.passes) return false;
    this.refinements++;
    return true;
  }
}

/** The stage of a refusal and the strategy of its start, on a sheet with placement relations only. */
const at=(net:Network,stage:RefusalStage,strategy?:Refusal['strategy'])=>
  net.relations ? {stage,...(strategy ? {strategy} : {})} : {};

export function searchFamily({net,family,only,fast,previous,landscape,fallback,pull=[]}:SearchJob) {
  const budget=new Budget(fast,family,net), retriesBefore=frameRetryCount();
  const packs:PackWork={scenes:0,packs:0,union:0,most:0};
  const grid=gridCache(fast?5_000_000:undefined);
  // The candidates of the starts with the pull are a list of their own until the ordinary ones have their revision.
  const candidates:Candidate[]=[], refused:Refusal[]=[], copies:Candidate[]=[];
  const mode:SearchMode=fast?'fast':fallback?'fallback':'full';
  let slots:SlotBatch|undefined, unrouted=0;
  if (landscape) {
    // Give the optional pass its own refinement budget. Never displace an
    // ordinary proposal before it has finished routing and local revision.
    const engine=family==='general'?'general':'grid';
    candidates.push(...searchGeneral(net,refused,budget,packs,true,engine==='grid'?grid.place:undefined));
    revise(net,candidates);
  } else if (family==='general') {
    const general=searchGeneral(net,refused,budget,packs,false,undefined,pull,copies);
    if (!fast) revise(net,general);
    candidates.push(...general);
    if (previous) {
      const retained=survivingRoutes(net,previous);
      // It came with its routes, like a specialist drawing, and uses no proposal of the limit.
      if (retained) budget.tally.route(retained.drawing);
      if (retained?.errors.length) refused.push({engine:'general',variant:-1,...at(net,'check','surviving-routes'),errors:['Surviving routes: '+retained.errors[0],...retained.errors.slice(1)]});
      else if (retained) {
        const {drawing,metrics}=retained;
        const portOrientation=seatedOutward(drawing.pins)?'outward':undefined;
        const proposals:Candidate[]=[{drawing,metrics,engine:'general',variant:-1,strategy:'surviving-routes',portOrientation}];
        if (!fast) revise(net,proposals);
        candidates.push(...proposals);
      }
    }
  } else {
    const planned=relationSlots(net.relations,only,mode);
    if (planned.length) {
      // These starts solve the relations first. They have their own count and leave the ordinary budget alone.
      const solved=runRelationSlots(net,net.relations!,planned,mode,fallback?.seen ?? [],refused,
        list=>finishCandidates(net,list,refused),previous);
      candidates.push(...solved.candidates);
      slots=solved.slots;
    }
    const seen=new Set<string>();
    for (const outward of [false,true]) {
      if (outward && (budget.exhausted || !policyMatters(net.pins))) break;
      const batch=search(net,only,outward,seen,grid.place,budget,packs);
      candidates.push(...batch.candidates);
      refused.push(...batch.refused);
    }
    // The starts with the pull come after every ordinary pass. They read the seen scenes and add none to them.
    if (pull.length) {
      const batch=search(net,only,false,seen,grid.place,budget.copies,packs,pull);
      copies.push(...batch.candidates);
      refused.push(...batch.refused);
    }
    // These trials assign complete paths and hub colours together. Keep the
    // ordinary searches and their refinement budgets independent.
    // A trial uses a route of the limit also when it gives no drawing.
    if(!budget.exhausted && (!only || only==='grid')) for(const [i,trial] of sharedHubTrials(net).entries()) {
      if (budget.exhausted) break;
      budget.routes++;
      // Variants 60–107 belong to the fabric search.
      const variant=i<2?58+i:110+i-2;
      let stage:RefusalStage='place';
      try {
        const drawing=trial();
        if(!drawing) { budget.tally.unplaced(); unrouted++; continue; }
        budget.tally.route(drawing);
        stage='route';
        const {errors,metrics}=evaluate(net,drawing);
        if(errors.length) refused.push({engine:'grid',variant,...at(net,stage),errors});
        else candidates.push({engine:'grid',variant,strategy:'shared-hubs',drawing,metrics});
      } catch(e) {
        if(stage==='place') { budget.tally.unplaced(); unrouted++; }
        refused.push({engine:'grid',variant,...at(net,stage),errors:[e instanceof Error?e.message:String(e)]});
      }
    }
    if (!fast) revise(net,candidates);
  }
  if (copies.length && !fast) reviseCopies(net,candidates,copies);
  const lines=portLineWork();
  // The copies get their frames and their straight lines as a list of their own, with a shortlist of the same size:
  // no copy takes a place in the shortlist of the ordinary candidates.
  for (const list of [candidates,copies]) {
    for (const c of list) {
      const fitted=fitFrames(net,c.drawing);
      if (fitted) Object.assign(c,fitted);
    }
    straightenPorts(net,list,lines);
  }
  candidates.push(...copies);
  const frameRetries=frameRetryCount()-retriesBefore;
  return {...(frameRetries ? {frameRetries} : {}),...(packs.scenes ? {framePacks:packs} : {}),...(lines.drawings ? {portLines:lines} : {}),candidates,refused,gridSearches:grid.stats.searches,gridCacheHits:grid.stats.hits,
    // The placement counts of a sheet with relations tell routed proposals from the others, so its routes do too.
    routes:budget.routes+budget.copies.routes-(net.relations ? unrouted : 0)+(slots?.attempts.routed ?? 0),
    refinements:budget.refinements+budget.copies.refinements,...budget.tally.result(),
    ...(net.relations ? {family,batch:landscape ? 'landscape' as const : mode} : {}),...(slots ? {slots} : {})};
}
export type SearchBatch=ReturnType<typeof searchFamily>;

function revise(net:Network,candidates:Candidate[]) {
  if (!candidates.length) return;
  rankForRevision(candidates);
  const recommended=candidates[0]!;
  const local=improvePlacement(net,recommended);
  if (!local) return;
  const {drawing,metrics,actions}=local;
  if(recommended.strategy==='shared-hubs') {
    const traces=new Map(recommended.drawing.links.map(l=>[l.id,l.trace]));
    for(const wire of drawing.links) wire.trace=traces.get(wire.id);
  }
  // Favor the improved alignment on an exact tie. Retain the original.
  candidates.unshift({...recommended,drawing,metrics,localMoves:actions});
}

/** The revision of the starts with the pull, after the revision of the ordinary candidates, which stays as it is.
 * Only the leader of a family has a revision. So the copies have one when their leader comes before the leader of
 * the ordinary candidates in the order of the revision, or when no ordinary candidate is there. */
function reviseCopies(net:Network,ordinary:readonly Candidate[],copies:Candidate[]) {
  rankForRevision(copies);
  const leaders=[copies[0]!,...ordinary].map(c=>({...c}));
  rankForRevision(leaders);
  if (leaders[0]!.drawing===copies[0]!.drawing) revise(net,copies);
}

/** The starts whose packers make their own frames, with no inner room (`Network.room`). On a sheet whose frames need
 * room they stay out: a box of a group port would stand on a member. Each one leaves a refusal with this reason. */
const noRoom=(start:string)=>'The '+start+' start has no inner room for the ports of a group';

/** One pass of `free` and `grid`. With `neighbours` the pass has only the starts with the pull (`PULL`): `budget` is
 * then the allowance of the copies, and the pass reads the seen scenes and adds none to them. */
function search(net: Network, only: Engine | undefined, outward: boolean, seen: ReadonlySet<string>, placeGrid:ReturnType<typeof gridCache>['place'], budget:Budget, work:PackWork, neighbours?:readonly Pull[]) {
  const candidates: Candidate[] = [], refused: Refusal[] = [];
  const own = neighbours ? new Set<string>() : seen as Set<string>;
  const roomy = needsRoom(net);
  // A start that stays out is no proposal: it uses nothing of the budget and gives no placement to count.
  const out = (variant:number, start:string, strategy?:Candidate['strategy']) => {
    refused.push({engine:'grid',variant,...(strategy ? {strategy} : {}),errors:[noRoom(start)]});
  };
  const channels = new Set<Drawing>();
  const groups = net.items.filter(b => b.kind === 'group').length;
  // Bound the extra placement probes by the work for the group reflections.
  const orientWork = groups * net.links.length * (net.links.length + net.items.length);
  const probe = groups > 0 && orientWork <= 5_000_000;
  // The ordinary starts, then their twins without the aim rule. Or the starts with the pull alone.
  const twins = hasFrameEnd(net) ? [['free', true, false], ['grid', true, false]] as const : [];
  const stages: readonly (readonly ['free' | 'grid', boolean, boolean])[] = neighbours
    ? [['free', false, true], ['grid', false, true]] : [['free', false, false], ['grid', false, false], ...twins];
  for (const [engine, twin, pull] of stages) {
    if (budget.exhausted || (only && only !== engine)) continue;
    // Fabric trials assign every port and route as one operation. Keep
    // the common exit lines intact just as for openChannel candidates.
    function tryFabric(trial:FabricTrial, variant:number, crossBands?:number, move?:FabricMove) {
      if (budget.exhausted) return;
      budget.routes++;
      let stage:RefusalStage='place';
      try {
        const drawing=trial.draw(crossBands,move);
        if (outward && !seatedOutward(drawing.pins)) return;
        budget.tally.route(drawing);
        stage='route';
        const {errors,metrics}=scoreRoutes(net,drawing);
        if (errors.length) {
          refused.push({engine,variant,...at(net,stage),errors});
          return;
        }
        channels.add(drawing);
        candidates.push({engine,variant,drawing,metrics,fabric:trial.layout(crossBands,move)});
        return metrics.refinementCost;
      } catch (e) {
        if (stage==='place') budget.tally.unplaced();
        refused.push({engine,variant,...at(net,stage),errors:[e instanceof Error ? e.message : String(e)]});
      }
    }
    const plain = !twin && !pull, offset = (twin ? TWIN : 0) + (pull ? PULL : 0);
    if (engine==='grid' && plain) {
      // Try a packed stack for every primary arrangement. Explore sideways
      // shifts from the strongest stack on each axis to bound route checks.
      const best=new Map<boolean,{trial:FabricTrial;cost:number}>();
      const trials=fabricTrials(net,outward);
      for (const [i,trial] of trials.entries()) {
        const original=tryFabric(trial,40+i);
        const cost=tryFabric(trial,60+i,1)??original;
        if (cost!==undefined && cost<(best.get(trial.horizontal)?.cost??Infinity))
          best.set(trial.horizontal,{trial,cost});
      }
      if (!best.size && groups) {
        for (const [i,trial] of trials.entries()) tryFabric(trial,100+i,1,'fork');
      }
      for (const {trial} of best.values()) {
        for (let count=2;count<=trial.maxCrossBands;count++)
          tryFabric(trial,(trial.horizontal?70:74)+count,count);
        for (const [i,move] of trial.moves.entries())
          tryFabric(trial,(trial.horizontal?80:90)+i,1,move);
      }
    }
    if (budget.exhausted) break;
    const meshRows = plain && engine === 'grid' && net.items.some(b => b.mesh);
    const variants = !plain ? [offset,offset+1] : meshRows && !roomy ? [0,1,2,3] : [0,1];
    if (meshRows && roomy) for (const i of [2,3]) out(i,'mesh rows');
    if (plain && !budget.fast && engine === 'grid' && probe) variants.push(4,5,6,7,8,9);
    const paired = engine === 'grid' && plain ? pairedTrials(net,probe,outward,placeGrid,budget.fast?2:16) : [];
    const extra: {variant:number; scene:()=>Scene; leading:boolean; paired?:true; strategy?:Candidate['strategy']}[] = roomy ? [] : paired;
    if (roomy) for (const t of paired) out(t.variant,'paired');
    if (engine==='grid' && plain) {
      const fan=fanPlacement(net);
      const branches=branchPlacement(net);
      for (const i of [0,1]) {
        if (fan && roomy) out(52+i,'fan','fan');
        else if (fan) extra.push({variant:52+i,scene:()=>placeScene(net,fan,i,outward),leading:true,strategy:'fan'});
        // The boundary order moves whole children of a frame that the grid packed, so the room of the frame stays.
        if (probe && groups>=2 && !candidates.some(c=>c.fabric)) {
          extra.push({variant:50+i,leading:false,strategy:'boundary',
            scene:()=>placeScene(net,n=>orderBoundaries(n,placeGrid(n,i)),i,outward,{work})});
        }
      }
      if (branches) for (const i of [0,1]) {
        if (roomy) out(54+i,'branches','branches');
        else extra.push({variant:54+i,scene:()=>placeScene(net,branches,i,outward),leading:false,strategy:'branches'});
      }
      const dense=groups>=2 && !candidates.some(c=>c.fabric) && densePlacement(net);
      if (dense) for (const i of [0,1]) {
        if (roomy) out(56+i,'dense','dense');
        else extra.push({variant:56+i,scene:()=>dense(i,outward),leading:false,strategy:'dense'});
      }
    }
    variants.push(...extra.map(t=>t.variant));
    let skipReflections = false;
    for (const variant of variants) {
      if (budget.exhausted) break;
      // Additional starts are useful when the first placements are crowded.
      // Keep the unreflected placements in the comparison.
      if (variant === 4 && (candidates.some(c=>!c.fabric && channels.has(c.drawing)) || !candidates.length ||
        candidates.some(c => !c.fabric && c.metrics.crossings < Math.max(1,net.links.length/2)))) skipReflections = true;
      const trial = extra.find(t=>t.variant===variant);
      if (skipReflections && !trial) continue;
      let stage:RefusalStage='place';
      const refuse=(failed:RefusalStage,errors:string[],retry?:RefusedRetry['retry'])=>
        refused.push({engine,variant:retry==='channel'?variant+10:variant,...at(net,failed,trial?.strategy),...(retry ? {retry} : {}),errors});
      try {
        const scene = trial ? trial.scene()
          : !plain ? placeScene(net, engine === 'grid' ? placeGrid : placeFree, variant-offset, outward, {aim:!twin,pull:pull ? neighbours : undefined,work})
          // A reflection mirrors the members of a frame inside their own extent, so the room of each side stays.
          : variant >= 4 ? placeScene(net, n => orientGroups(n,placeGrid(n,variant-4)), variant % 2, outward, {work})
          : variant >= 2 ? placeScene(net, placeMeshRows, variant-2, outward)
          : placeScene(net, engine === 'grid' ? placeGrid : placeFree, variant, outward, {work});
        clearExits(scene,net);
        const key = digest(scene);
        if (seen.has(key) || own.has(key)) continue;
        own.add(key);
        const errors=budget.admit(net,scene);
        if (errors.length) {
          refuse('place',errors);
          continue;
        }
        stage='route';
        const {drafts,refused:retries}=routeProposal(net,scene,{fan:trial?.strategy==='fan',
          retry:!trial?'full':trial.leading?'spread':'none'});
        for (const draft of drafts) {
          const wider=draft.router==='channel';
          if (wider) channels.add(draft.drawing);
          candidates.push({...draft,engine,variant:wider?variant+10:variant,paired:trial?.paired,strategy:trial?.strategy});
        }
        for (const {retry,errors} of retries) refuse('place',errors,retry);
      } catch (error) {
        if (stage==='place') budget.tally.unplaced();
        refuse(stage,[error instanceof Error ? error.message : String(error)]);
      }
    }
  }
  // Give additional layouts independent budgets so a new start cannot
  // displace a promising route before it has been refined.
  const starts = candidates.filter(c => c.strategy !== 'branches' && c.strategy !== 'dense');
  const branches = candidates.filter(c => c.strategy === 'branches');
  const dense = candidates.filter(c => c.strategy === 'dense');
  refineCandidates(net,starts,channels,budget);
  refineCandidates(net,branches,channels,budget);
  refineCandidates(net,dense,channels,budget);
  // Keep the crossing search independent of small lane adjustments. Require
  // actual stroke clearance on every final route, including alternatives.
  const results = finishCandidates(net,starts.concat(branches,dense),refused);
  if (outward) {
    for (const result of [...results,...refused]) result.portOrientation='outward';
  }
  return { candidates: results, refused };
}

function finishCandidates(net:Network, candidates:Candidate[], refused:Refusal[]) {
  return candidates.filter(c=>{
    const {errors,metrics}=finishDrawing(net,c.drawing,true);
    if(errors.length) {
      refused.push({engine:c.engine,variant:c.variant,portOrientation:c.portOrientation,...at(net,'check',c.strategy),errors});
      return false;
    }
    c.metrics=metrics;
    return true;
  });
}

/** The landscape pass: a 16:9 target, and the work bound of a fast general search. */
const LANDSCAPE=16/9;
const LANDSCAPE_WORK=20_000_000;

/** Explore both port policies on the strongest diverse starts, then spend
 * the rotated-label budget on placements with good actual routes.
 * With `neighbours` the starts with the pull (`PULL`) come after every ordinary start, on the allowance of the copies
 * (`Budget.copies`), and their candidates go to `copies`: the list that the function returns is the list of the
 * search without the pull. */
function searchGeneral(net:Network, refused:Refusal[],budget:Budget,packs:PackWork,landscape=false,
  grid?:ReturnType<typeof gridCache>['place'],neighbours:readonly Pull[]=[],copies:Candidate[]=[]):Candidate[] {
  const engine=grid?'grid':'general';
  const seen=new Set<string>(), seenCopies=new Set<string>(), channels=new Set<Drawing>();
  const upright:Candidate[]=[], turned:Candidate[]=[], pulledUpright:Candidate[]=[];
  const named=policyMatters(net.pins);
  const work=net.links.length*(net.items.length+net.pins.length);
  // The slots of a slot search that has `share` of the whole work bound: one at least.
  const slots=(share:number)=>Math.min(named?8:10,Math.max(1,Math.floor(120000*share/Math.max(1,work))));
  const limit=slots(1), pullLimit=slots(PULL_WORK/TOTAL_WORK);
  let starts:ReturnType<typeof generalPlacements>;
  try {
    // The target guides slot generation only. Route and score on the original network.
    starts=grid ? [0,1].map(i=>sized=>grid({...sized,aspect:LANDSCAPE},i))
      : generalPlacements(landscape?{...net,aspect:LANDSCAPE}:net,
        budget.fast||landscape?LANDSCAPE_WORK:undefined).slice(0,limit);
  } catch (e) {
    budget.tally.unplaced();
    refused.push({engine,variant:0,...at(net,'place'),errors:[e instanceof Error?e.message:String(e)]});
    return [];
  }
  // The starts of the network with the neighbours through its ports: one more slot search, made when the allowance
  // of the copies reaches the first of them. The landscape pass gets no neighbours and has none.
  let pulled:ReturnType<typeof generalPlacements>|undefined;
  const pulledStarts=()=>{
    if (pulled) return pulled;
    try {
      pulled=generalPlacements({...net,pull:neighbours},PULL_WORK).slice(0,pullLimit);
    } catch (e) {
      pulled=[];
      budget.tally.unplaced();
      refused.push({engine,variant:PULL,...at(net,'place'),errors:[e instanceof Error?e.message:String(e)]});
    }
    return pulled;
  };
  const probe=(index:number,outward:boolean,aim=true,pull=false)=>{
    const target=pull?pulledUpright:outward?turned:upright;
    const portOrientation=outward?'outward' as const:undefined;
    const allowance=pull?budget.copies:budget, own=pull?seenCopies:seen;
    for(const policy of [0,1]) {
      if (allowance.exhausted) break;
      const start=(pull?pulledStarts():starts)[index];
      if (!start) break;
      const variant=(landscape?160:0)+index*2+policy+(aim?0:TWIN)+(pull?PULL:0);
      let stage:RefusalStage='place';
      const refuse=(failed:RefusalStage,errors:string[],retry?:RefusedRetry['retry'])=>
        refused.push({engine,variant,portOrientation,...at(net,failed,landscape?'landscape':undefined),...(retry ? {retry} : {}),errors});
      try {
        const scene=placeScene(net,start,policy,outward,{aim,pull:pull ? neighbours : undefined,work:packs});
        clearExits(scene,net);
        const key=digest(scene);
        if (seen.has(key) || own.has(key)) continue;
        own.add(key);
        const errors=allowance.admit(net,scene);
        if (errors.length) {
          refuse('place',errors);
          continue;
        }
        stage='route';
        const {drafts,refused:retries}=routeProposal(net,scene,{compare:!grid && !budget.fast && work<=40000,
          retry:!landscape && index===0 && policy===0?'full':'none'});
        for (const draft of drafts) {
          if (draft.router==='channel') channels.add(draft.drawing);
          target.push({...draft,engine,variant,portOrientation,...(landscape?{strategy:'landscape' as const}:{})});
        }
        for (const {retry,errors} of retries) refuse('place',errors,retry);
      } catch(e) {
        if (stage==='place') budget.tally.unplaced();
        refuse(stage,[e instanceof Error?e.message:String(e)]);
      }
    }
  };
  const indices=starts.map((_,i)=>i), twins=hasFrameEnd(net);
  for (const i of indices) probe(i,false);
  if (twins) for (const i of indices) probe(i,false,false);
  if (named) {
    const best=indices.map(()=>Infinity);
    for(const c of upright) {
      const i=Math.floor((c.variant%TWIN-(landscape?160:0))/2);
      best[i]=Math.min(best[i]!,c.metrics.refinementCost);
    }
    indices.sort((a,b)=>best[a]!-best[b]! || a-b);
    for (const i of indices.slice(0,4)) probe(i,true);
    if (twins) for (const i of indices.slice(0,4)) probe(i,true,false);
  }
  // The starts with the pull are another list: they give no rank to an ordinary start and take none of its work.
  if (neighbours.length) for (let i=0;i<pullLimit;i++) probe(i,false,true,true);
  for(const list of [upright,turned]) refineCandidates(net,list,channels,budget);
  refineCandidates(net,pulledUpright,channels,budget.copies);
  const ordinary=finishCandidates(net,upright.concat(turned),refused);
  copies.push(...finishCandidates(net,pulledUpright,refused));
  return ordinary;
}

function refineCandidates(net: Network, candidates: Candidate[], channels: Set<Drawing>, budget:Budget) {
  // Optimise the most promising complete routes. Keep the original when
  // a local improvement costs more globally or fails the independent check.
  candidates.sort(refineOrder);
  if (candidates[0]?.metrics.crossings && !channels.has(candidates[0].drawing)) {
    const improve = (c: Candidate, requireFewer = false) => {
      if (!c.metrics.crossings || channels.has(c.drawing)) return false;
      if (!budget.refine()) return false;
      const improved = refine(c.drawing);
      const drawing = compose(net,improved,improved.links);
      const {errors,metrics} = scoreRoutes(net,drawing);
      if (requireFewer && (metrics.crossings>=c.metrics.crossings ||
          metrics.shallowCrossings>c.metrics.shallowCrossings)) return false;
      if (!errors.length && metrics.crossings<=c.metrics.crossings && metrics.refinementCost<c.metrics.refinementCost) {
        c.drawing=drawing;
        c.metrics=metrics;
        return true;
      }
      return false;
    };
    // Alternate port orders can occupy several neighbouring ranks before
    // routing is refined. Preserve a full shortlist of independent starts.
    const shortlist=new Set<Candidate>();
    if(candidates[0].engine==='general') {
      const variants=new Set<number>();
      for(const c of candidates) {
        if(channels.has(c.drawing) || variants.has(c.variant)) continue;
        variants.add(c.variant);
        shortlist.add(c);
        if(shortlist.size===6) break;
      }
    } else {
      for (const c of candidates.slice(0,3)) shortlist.add(c);
      for (const c of candidates.filter(c=>!c.strategy).slice(0,3)) shortlist.add(c);
    }
    for (const c of shortlist) improve(c);
    candidates.sort(refineOrder);
    // Rerouting a crowded connection can free a shorter path for another.
    // Only the winner gets extra passes, and only while crossings decrease.
    for (let pass=0; pass<3; pass++) if (!improve(candidates[0]!,true)) break;
  }
  // An uncrossed wire can still take a long detour around a frame title.
  // Keep the original in the comparison. A shortcut must be clear of all
  // other cables and labels, and must actually save turns.
  if (candidates[0]?.metrics.crossings===0) {
    for (const candidate of candidates.slice(0,3)) {
      const m=candidate.metrics;
      if (m.crossings || !m.bends || channels.has(candidate.drawing)) continue;
      if (!budget.refine()) break;
      const improved=refine(candidate.drawing);
      const drawing=compose(net,improved,improved.links);
      const {errors,metrics}=scoreRoutes(net,drawing);
      if (!errors.length && !metrics.crossings && metrics.bends<m.bends &&
          metrics.length<=m.length && metrics.cost<m.cost)
        candidates.push({...candidate,drawing,metrics,shortened:true});
    }
  }
}
