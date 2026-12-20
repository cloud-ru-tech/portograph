import { bent } from './blocks.js';
import { severeExcess } from './detour.js';
import { withinSceneLimit } from './detour-scene.js';
import { digest } from './digest.js';
import { companionCrossings, directLines, directLinks, parallels } from './direct-lines.js';
import { sizeUnit, type Metrics } from './evaluate.js';
import { finalLabels } from './final-labels.js';
import { fitHeight, rankCandidates, type Candidate, type Refusal } from './ranking.js';
import { drawnPaths } from './render.js';
import { stabilityCost } from './stability.js';
import type { Drawing, Network } from './types.js';

/**
 * The visible excess of each wire, by id, in px: the length of the drawn
 * part (`drawnPaths`, the exporters' clip at both terminal boxes) less the
 * distance between its two visible ends. `length` is the drawn length.
 */
export function visibleExcess(d:Drawing) {
  const out=new Map<string,{length:number;excess:number}>();
  for(const [id,points] of drawnPaths(d)) {
    let length=0;
    for(let i=1;i<points.length;i++) length+=Math.hypot(points[i]!.x-points[i-1]!.x,points[i]!.y-points[i-1]!.y);
    const a=points[0]!,b=points.at(-1)!;
    out.set(id,{length,excess:Math.max(0,length-Math.hypot(b.x-a.x,b.y-a.y))});
  }
  return out;
}

/**
 * The worst visible excess (px) among the parallel companions of `d` (links
 * between the same two nodes, the parallel units of direct lines) that is
 * severe by the detour scale (`severeExcess` on the drawn length); 0 when no
 * companion tours. Only such a link triggers the trial: direct lines changes
 * a parallel unit as one, so its bent retry never reroutes one companion
 * alone, and the tour can stay on every seating of the leader's placement.
 */
export function companionTour(net:Network,d:Drawing) {
  const unit=sizeUnit(net),wires=visibleExcess(d);
  let worst=0;
  for(const ids of parallels(d).values()) for(const id of ids) {
    const {length,excess}=wires.get(id)!;
    if(excess>=severeExcess(length,unit)) worst=Math.max(worst,excess);
  }
  return worst;
}

/** The term of the acceptance that refused a drawing. */
export type TrialVerdict='bends'|'parallel'|'shallow'|'crowded'|'againstFlow'|'length'|'area'|'height'|'stability';

/**
 * Why a challenger may not replace the leader `base`, or `undefined` when it
 * may. It must be all chords (no bend on any wire), with no crossing between
 * parallel companions, and keep or improve shallow crossings, crowded bends,
 * links against the flow, length, canvas area and the height fitted to a
 * 16:9 display (`fitHeight`). Total crossings and the peak per link may rise,
 * as in direct lines: they never justify a roundabout. With a previous
 * drawing, the stability cost may not rise where both drawings compare to it
 * (as `orientPipeline`).
 */
export function refuses(base:Candidate,next:{drawing:Drawing;metrics:Metrics},previous?:Drawing):TrialVerdict|undefined {
  const m=base.metrics,n=next.metrics;
  if(n.bends) return 'bends';
  if(companionCrossings(next.drawing)) return 'parallel';
  if(n.shallowCrossings>m.shallowCrossings) return 'shallow';
  if(n.crowdedBends>m.crowdedBends) return 'crowded';
  if(n.againstFlow>m.againstFlow) return 'againstFlow';
  if(n.length>m.length) return 'length';
  if(n.area>m.area) return 'area';
  if(fitHeight(next.drawing)>fitHeight(base.drawing)) return 'height';
  if(previous) {
    const was=stabilityCost(previous,base.drawing),now=stabilityCost(previous,next.drawing);
    if(was!==undefined && now!==undefined && now>was) return 'stability';
  }
  return undefined;
}

/** One direct-lines trial of the placement trial: the rank of its
 * placement among the returned candidates, the verdict of `refuses`, and its
 * whole-drawing checks (chord trials and bent retries). */
export interface PlacementTrialRun {rank:number;verdict:TrialVerdict|'accepted';checks:number}

export interface PlacementWork {
  /** The leader's worst severe visible excess on a parallel companion, px; 0: no trial. */
  tour:number;
  /** The leader was beyond the scene limit of direct lines: no trial. */
  sceneTooLarge:boolean;
  /** Other returned candidates, the leader left out. */
  placements:number;
  /** Left out: a larger canvas area (`area`, px squared) or a larger height
   * fitted to a 16:9 display (`fitHeight`, px) than the leader. */
  larger:number;
  /** Left out: a link that direct lines cannot seat (a frame endpoint, a
   * fan wire, a self-link) is bent, so no copy can be all chords. */
  unseatable:number;
  /** Left out: the same drawing as a placement tried before (`digest`). */
  repeated:number;
  /** One run per tried placement, in rank order. */
  trials:PlacementTrialRun[];
  /** Whole-drawing checks of all trials; at most `placements` times
   * (`chordTrials` + `linkLimit`). */
  checks:number;
  /** The rank of the placement whose drawing won the ranking among the
   * accepted ones; absent when none was accepted. */
  picked?:number;
}

/**
 * The placement trial. When the final leader keeps a severe tour on a
 * parallel companion, the other returned placements challenge it. Each
 * other placement that is not larger (canvas `area` and `fitHeight` at most
 * the leader's) and has no bent link that direct lines cannot seat gets one
 * run of direct lines, the same pass that the leader had, on its own copy.
 * A drawing equal to one tried before is tried once. Every checked drawing
 * that `refuses` passes against the leader is accepted; the accepted
 * drawings are ranked as whole drawings by the ordinary ranking
 * (`rankCandidates`, with the previous drawing), and the first becomes the
 * leader. Its sort is stable and the input is in rank order, so rank order
 * is the last tie-break (R3). The leader stays first among the
 * alternatives. No candidate in `ranked` changes; refusals of the trials go
 * to `refused`.
 *
 * Work (R4): one direct-lines run per returned placement at most, each at
 * most `chordTrials` whole-drawing checks and `linkLimit` bent retries; the
 * search budget (`Budget`, search.ts) bounds the returned placements. With
 * no severe companion tour on the leader the pass does no work.
 */
export function trialPlacements(net:Network,ranked:Candidate[],refused:Refusal[],previous?:Drawing,align=finalLabels(net)):PlacementWork {
  const work:PlacementWork={tour:0,sceneTooLarge:false,placements:0,larger:0,unseatable:0,repeated:0,trials:[],checks:0};
  const base=ranked[0]!;
  if(!withinSceneLimit(base.drawing)) {work.sceneTooLarge=true;return work;}
  work.tour=companionTour(net,base.drawing);
  if(!work.tour) return work;
  const accepted:{next:Candidate;rank:number}[]=[];
  const seen=new Set<string>();
  for(const [rank,source] of ranked.entries()) {
    if(!rank) continue;
    work.placements++;
    const d=source.drawing,set=new Set(directLinks(net,d));
    if(source.metrics.area>base.metrics.area || fitHeight(d)>fitHeight(base.drawing)) {work.larger++;continue;}
    if(d.links.some(w=>!set.has(w.id) && bent(w))) {work.unseatable++;continue;}
    const key=digest(d);
    if(seen.has(key)) {work.repeated++;continue;}
    seen.add(key);
    const trial=[source];
    const direct=directLines(net,trial,refused,align);
    const checks=direct.attempts+direct.bent.checked;
    work.checks+=checks;
    // A placement that is all chords already comes back as it was: rank a
    // copy, so that the ranking never writes on a returned candidate.
    const next=trial[0]!,verdict=refuses(base,next,previous);
    work.trials.push({rank,verdict:verdict ?? 'accepted',checks});
    if(!verdict) accepted.push({next:{...next},rank});
  }
  if(!accepted.length) return work;
  const byRank=new Map(accepted.map(a=>[a.next,a.rank]));
  const order=accepted.map(a=>a.next);
  rankCandidates(order,previous);
  const winner=order[0]!;
  work.picked=byRank.get(winner)!;
  ranked.unshift(winner);
  return work;
}
