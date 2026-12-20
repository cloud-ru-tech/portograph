import { bent } from './blocks.js';
import { linkLimit, severeExcess } from './detour.js';
import { withinSceneLimit } from './detour-scene.js';
import { digest } from './digest.js';
import { chordTrials } from './block-chords.js';
import { blockCatalogue, companionCrossings, directLines, directLinks, parallels } from './direct-lines.js';
import { rankedTerms, sizeUnit, type Metrics, type RankedTerm } from './evaluate.js';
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
 * The worst severe visible excess (px) in `wires`, or 0 when none is severe:
 * an excess counts when it is at least `severeExcess` of its drawn length,
 * the edge included (the detour scale, with `unit` the size unit).
 */
export function worstTour(wires:Iterable<{length:number;excess:number}>,unit:number) {
  let worst=0;
  for(const {length,excess} of wires) if(excess>=severeExcess(length,unit)) worst=Math.max(worst,excess);
  return worst;
}

/**
 * The parallel units of direct lines in `d`: two or more links between the
 * same two nodes that direct lines seats (`directLinks`: no frame end, no
 * fan end). Direct lines changes such a unit as one, and its bent retry
 * never reroutes one member alone. A frame link or a fan wire is no member:
 * direct lines never seats it, so no other placement can straighten it in
 * a trial either.
 */
export function companionUnits(net:Network,d:Drawing) {
  const seated=new Set(directLinks(net,d));
  return [...parallels(d).values()].map(ids=>ids.filter(id=>seated.has(id))).filter(ids=>ids.length>1);
}

/**
 * The worst severe visible excess (px) on a member of a parallel unit of
 * `d` (`companionUnits`), or 0. Only such a link triggers the trial: the
 * tour can stay on every seating of the leader's placement.
 */
export function companionTour(net:Network,d:Drawing) {
  const units=companionUnits(net,d);
  if(!units.length) return 0;
  const wires=visibleExcess(d);
  return worstTour(units.flat().map(id=>wires.get(id)!),sizeUnit(net));
}

/** `c` is larger than `base`: a larger canvas area (`metrics.area`, px
 * squared) or a larger height fitted to a 16:9 display (`fitHeight`, px).
 * Equal is not larger. */
export function larger(base:Candidate,c:{drawing:Drawing;metrics:Metrics}) {
  return c.metrics.area>base.metrics.area || fitHeight(c.drawing)>fitHeight(base.drawing);
}

/** The ranked terms that may rise: direct lines never pays a roundabout
 * to avoid a crossing, so total crossings and the peak per link are free. */
const freeTerms:ReadonlySet<RankedTerm>=new Set(['crossings','maxCrossingsPerLink']);

/** The term of the acceptance that refused a drawing. */
export type TrialVerdict='bends'|'parallel'|RankedTerm|'height'|'stability';

/**
 * Why a challenger may not replace the leader `base`, or `undefined` when it
 * may. It must be all chords (no bend on any wire) with no crossing between
 * parallel companions. Every term the ranking reads (`rankedTerms`:
 * shallow crossings, crowded bends, bends, trace turns, length, canvas area,
 * aspect error, links against the flow, peer distance) may not rise, except
 * total crossings and the peak per link (`freeTerms`); nor may the height
 * fitted to a 16:9 display (`fitHeight`). With a previous drawing, the
 * stability cost may not rise where both drawings compare to it (as
 * `orientPipeline`). Equal is not worse.
 */
export function refuses(net:Pick<Network,'aspect'>,base:Candidate,next:{drawing:Drawing;metrics:Metrics},previous?:Drawing):TrialVerdict|undefined {
  if(next.metrics.bends) return 'bends';
  if(companionCrossings(next.drawing)) return 'parallel';
  const was=rankedTerms(net,base.metrics),now=rankedTerms(net,next.metrics);
  for(const term of Object.keys(now) as RankedTerm[]) if(!freeTerms.has(term) && now[term]>was[term]) return term;
  if(fitHeight(next.drawing)>fitHeight(base.drawing)) return 'height';
  if(previous) {
    const before=stabilityCost(previous,base.drawing),after=stabilityCost(previous,next.drawing);
    if(before!==undefined && after!==undefined && after>before) return 'stability';
  }
  return undefined;
}

/** The whole-drawing checks of one direct-lines run at most: `chordTrials`
 * chord trials, and two for each of `linkLimit` bent retries (a route that
 * the crowded-bend guard refused is searched once more, direct-lines.ts). */
export const trialChecks=chordTrials+2*linkLimit;

/** A bound of direct lines that cut a run (R4): `trials` its chord trials
 * (`exhausted`), `blocks` the block census, `scene` the scene limit,
 * `bentWires` the bent-retry wire limit, `bentProbes` its graph probes. */
export type TrialCut='trials'|'blocks'|'scene'|'bentWires'|'bentProbes';

/** One direct-lines trial of the placement trial: the rank of its
 * placement among the returned candidates, the verdict of `refuses`, its
 * whole-drawing checks (at most `trialChecks`), its bent-retry graph probes
 * and the bounds that cut it. */
export interface PlacementTrialRun {rank:number;verdict:TrialVerdict|'accepted';checks:number;probes:number;cut:TrialCut[]}

export interface PlacementWork {
  /** The leader's worst severe visible excess on a parallel unit, px; 0: no trial. */
  tour:number;
  /** The leader was beyond the scene limit of direct lines: no trial. */
  sceneTooLarge:boolean;
  /** Other returned candidates, the leader left out. */
  placements:number;
  /** Left out: `larger` than the leader. */
  larger:number;
  /** Left out: a link that direct lines cannot seat (a frame endpoint, a
   * fan wire, a self-link) is bent, so no copy can be all chords. */
  unseatable:number;
  /** Left out: the same drawing (`digest`) as one tried before, also the
   * drawing on which the leader had its own direct lines. */
  repeated:number;
  /** One run per tried placement, in rank order. */
  trials:PlacementTrialRun[];
  /** Whole-drawing checks of all trials; at most `placements` × `trialChecks`. */
  checks:number;
  /** Runs that a bound of direct lines cut (`PlacementTrialRun.cut`). */
  cut:number;
  /** The rank of the placement whose drawing won the ranking among the
   * accepted ones; absent when none was accepted. */
  picked?:number;
}

/**
 * The placement trial. When the final leader keeps a severe tour on a
 * parallel unit (`companionTour`), the other returned placements challenge
 * it. Each other placement that is not `larger` and has no bent link that
 * direct lines cannot seat gets one run of direct lines, the same pass that
 * the leader had, on its own copy. A drawing equal to one tried before, or
 * to `tried` (the drawing on which the leader had direct lines), is not
 * tried again. Every checked drawing that `refuses` passes against the
 * leader is accepted; the accepted drawings are ranked as whole drawings by
 * the ordinary ranking (`rankCandidates`, with the previous drawing), and
 * the first becomes the leader. Its sort is stable and the input is in rank
 * order, so rank order is the last tie-break (R3). The leader stays first
 * among the alternatives. No candidate in `ranked` changes: the ranking
 * writes on copies, and a winner that direct lines returned unchanged moves
 * to the front instead of standing twice. Refusals of the trials go to
 * `refused`.
 *
 * Work (R4): one direct-lines run per returned candidate at most (a finite
 * list), each at most `trialChecks` whole-drawing checks; the complete solid
 * blocks are catalogued once. Each run records its checks, probes and the
 * bounds that cut it. With no severe tour on a parallel unit of the leader
 * the pass does no work.
 */
export function trialPlacements(net:Network,ranked:Candidate[],refused:Refusal[],previous?:Drawing,align=finalLabels(net),tried?:Drawing):PlacementWork {
  const work:PlacementWork={tour:0,sceneTooLarge:false,placements:0,larger:0,unseatable:0,repeated:0,trials:[],checks:0,cut:0};
  const base=ranked[0]!;
  if(!withinSceneLimit(base.drawing)) {work.sceneTooLarge=true;return work;}
  work.tour=companionTour(net,base.drawing);
  if(!work.tour) return work;
  const accepted:{next:Candidate;source:Candidate;rank:number}[]=[];
  const seen=new Set<string>(tried ? [digest(tried)] : []);
  const catalogue=blockCatalogue(net);
  for(const [rank,source] of ranked.entries()) {
    if(!rank) continue;
    work.placements++;
    const d=source.drawing,set=new Set(directLinks(net,d));
    if(larger(base,source)) {work.larger++;continue;}
    if(d.links.some(w=>!set.has(w.id) && bent(w))) {work.unseatable++;continue;}
    const key=digest(d);
    if(seen.has(key)) {work.repeated++;continue;}
    seen.add(key);
    const trial=[source];
    const direct=directLines(net,trial,refused,align,chordTrials,catalogue);
    const checks=direct.attempts+direct.bent.checked;
    const cut:TrialCut[]=[];
    if(direct.exhausted) cut.push('trials');
    if(direct.blockLimit) cut.push('blocks');
    if(direct.sceneTooLarge) cut.push('scene');
    if(direct.bent.truncated) cut.push('bentWires');
    if(direct.bent.exhausted) cut.push('bentProbes');
    work.checks+=checks;
    if(cut.length) work.cut++;
    const next=trial[0]!,verdict=refuses(net,base,next,previous);
    work.trials.push({rank,verdict:verdict ?? 'accepted',checks,probes:direct.bent.probes,cut});
    // Rank a copy: the ranking writes its costs on what it sorts.
    if(!verdict) accepted.push({next:{...next},source,rank});
  }
  if(!accepted.length) return work;
  const order=accepted.map(a=>a.next);
  rankCandidates(order,previous);
  const win=accepted.find(a=>a.next===order[0])!;
  work.picked=win.rank;
  // A placement that was all chords already comes back as it was: it moves
  // to the front, so that no drawing stands twice.
  if(win.next.drawing===win.source.drawing) ranked.splice(ranked.indexOf(win.source),1);
  ranked.unshift(win.next);
  return work;
}
