import { seatLinks, type SeatStrategy } from './block-chords.js';
import { bent } from './blocks.js';
import { severeExcess } from './detour.js';
import { withinSceneLimit } from './detour-scene.js';
import { blocked, companionCrossings, directLines, directLinks, parallels, type DirectWork } from './direct-lines.js';
import { evaluate, sizeUnit, type Metrics } from './evaluate.js';
import { finalLabels } from './final-labels.js';
import { fitHeight, type Candidate, type Refusal } from './ranking.js';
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

/** The seatings of the screen, in this order: every end in place, then
 * the faces toward the other end. The trial itself tries all of them. */
const seatings:readonly SeatStrategy[]=['fixed','near'];

/** Direct-lines trials on other placements, one by default: the copy that
 * the screen ranks first. Each is at most `chordTrials` whole-drawing checks
 * and `linkLimit` bent retries (direct-lines.ts). */
export const challengerLimit=1;

export interface PlacementWork {
  /** The leader's worst severe visible excess on a parallel companion, px; 0: no trial. */
  tour:number;
  /** The leader was beyond the scene limit of direct lines: no trial. */
  sceneTooLarge:boolean;
  /** Other returned placements; each is screened at most once per seating. */
  placements:number;
  /** Placements left out before seating: a larger canvas area or fitted height than the leader. */
  larger:number;
  /** Placements left out before seating: a bent link that direct lines
   * cannot seat (a frame endpoint, a fan wire, a self-link) stays bent. */
  unseatable:number;
  /** Seatings with no free seat for every link. */
  noSlots:number;
  /** Seated copies equal to one screened before. */
  repeated:number;
  /** Seated copies whose chords enter a body, a terminal or a solid label (`blocked`). */
  blocked:number;
  /** Seated copies with a crossing between parallel companions. */
  parallel:number;
  /** Seated copies checked in full (stage 5): at most `seatings` per placement. */
  checked:number;
  /** Checked copies that stage 5 refused (`check`), or a term of `refuses` refused, by name. */
  refusedBy:Partial<Record<TrialVerdict|'check',number>>;
  /** Checked copies that pass stage 5 and every term of `refuses`. */
  eligible:number;
  /** Direct-lines trials on the placements of eligible copies, at most `challengerLimit`. */
  challengers:{trial:DirectWork;verdict:TrialVerdict|'accepted'}[];
}

/**
 * The placement trial. When the final leader keeps a severe tour on a
 * parallel companion, the other returned placements challenge it. The
 * screen seats every link that direct lines may seat as a chord on each
 * other placement, in rank order, and checks each unblocked copy in full;
 * the least-cost copy that passes `refuses` (tie: rank order, the first
 * wins, R3) names a placement. That placement gets one run of direct
 * lines, the same pass that the leader had, on its own copy. Its checked
 * drawing becomes the leader only when `refuses` passes it against the
 * leader; the leader stays first among the alternatives. The screen only
 * chooses which placement gets the trial: the comparison is between two
 * whole checked drawings (ADR-0030). No candidate in `ranked` changes;
 * refusals of the trial go to `refused`.
 *
 * Work: the screen checks at most two copies per returned placement, and
 * the returned placements are bounded by the search budget (`Budget`,
 * search.ts); the trials are at most `challengerLimit` (R4).
 */
export function trialPlacements(net:Network,ranked:Candidate[],refused:Refusal[],previous?:Drawing,align=finalLabels(net),limit=challengerLimit):PlacementWork {
  const work:PlacementWork={tour:0,sceneTooLarge:false,placements:0,larger:0,unseatable:0,noSlots:0,repeated:0,blocked:0,parallel:0,checked:0,refusedBy:{},eligible:0,challengers:[]};
  const base=ranked[0]!;
  if(!withinSceneLimit(base.drawing)) {work.sceneTooLarge=true;return work;}
  work.tour=companionTour(net,base.drawing);
  if(!work.tour) return work;
  const screened:{source:Candidate;cost:number;rank:number}[]=[];
  const seen=new Set<string>();
  for(const [rank,source] of ranked.entries()) {
    if(!rank) continue;
    work.placements++;
    const d=source.drawing,ids=directLinks(net,d),set=new Set(ids);
    // The trial only straightens: a larger canvas stays larger, and a bent
    // link outside direct lines stays bent. The full check comes later.
    if(source.metrics.area>base.metrics.area || fitHeight(d)>fitHeight(base.drawing)) {work.larger++;continue;}
    if(d.links.some(w=>!set.has(w.id) && bent(w))) {work.unseatable++;continue;}
    let best:number|undefined;
    for(const axis of seatings) {
      const seated=seatLinks(d,ids,set,axis,{net,outward:source.portOrientation==='outward'});
      if(!seated) {work.noSlots++;continue;}
      const copy=seated.drawing;
      const key=JSON.stringify([copy.items,copy.pins,copy.links.map(w=>[w.points,w.labelBox])]);
      if(seen.has(key)) {work.repeated++;continue;}
      seen.add(key);
      if(blocked(copy,set)) {work.blocked++;continue;}
      if(companionCrossings(copy)) {work.parallel++;continue;}
      work.checked++;
      const {errors,metrics}=evaluate(net,copy);
      const verdict=errors.length ? 'check' : refuses(base,{drawing:copy,metrics});
      if(verdict) {work.refusedBy[verdict]=(work.refusedBy[verdict]??0)+1;continue;}
      work.eligible++;
      best=Math.min(best??Infinity,metrics.cost);
    }
    if(best!==undefined) screened.push({source,cost:best,rank});
  }
  // Least screened cost first; rank order is the last tie-break (R3).
  screened.sort((a,b)=>a.cost-b.cost || a.rank-b.rank);
  for(const {source} of screened.slice(0,limit)) {
    const trial=[source];
    const direct=directLines(net,trial,refused,align);
    // A placement that is all chords already comes back as it was.
    const next=trial[0]!,verdict=refuses(base,next,previous);
    work.challengers.push({trial:direct,verdict:verdict ?? 'accepted'});
    if(verdict) continue;
    if(next===source) ranked.splice(ranked.indexOf(source),1);
    ranked.unshift(next);
    break;
  }
  return work;
}
