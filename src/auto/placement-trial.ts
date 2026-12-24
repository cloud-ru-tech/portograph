import { bent } from './blocks.js';
import { linkLimit, severeExcess, severeUnits } from './detour.js';
import { withinSceneLimit } from './detour-scene.js';
import { digest } from './digest.js';
import { chordTrials } from './block-chords.js';
import { blockCatalogue, companionCrossings, directLines, directLinks, openChord, parallels } from './direct-lines.js';
import { enters, inspectionCount, rankedTerms, sizeUnit, type Metrics, type RankedTerm } from './evaluate.js';
import { keepsPreferences } from './preferences.js';
import { finalLabels } from './final-labels.js';
import { fitHeight, rankCandidates, type Candidate, type Refusal } from './ranking.js';
import { drawnPaths } from './render.js';
import { stabilityCost } from './stability.js';
import type { Drawing, Network, Point } from './types.js';

/**
 * The visible excess of each wire, by id, in px: the length of the drawn
 * part (`drawnPaths`, the exporters' clip at both terminal boxes) less the
 * distance between its two visible ends. `length` is the drawn length.
 */
export function visibleExcess(d:Drawing,paths=drawnPaths(d)) {
  const out=new Map<string,{length:number;excess:number}>();
  for(const [id,points] of paths) {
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
 * direct lines excludes it from seating, in the trial too; a different
 * placement can still supply a different route for it.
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

/**
 * How far a route may leave the rectangle of its two visible ends before it
 * is a clear excursion, in size units (`sizeUnit`, px): one node. A lead out
 * of a face that turns round one node, the jog that `severeExcess` never
 * calls severe, stays inside it; a route farther out passes round more than
 * its ends.
 */
export const excursionUnits=1;

/** Why a single link opens the placement trial: `shadow`, the body of a
 * sibling of one of its ends lies on its chord; `excursion`, its route
 * leaves the rectangle of its ends although its own chord is clear. */
export type SightReason='shadow'|'excursion';
/** A single link that opens the trial: its id, the reason and its visible
 * excess, px. */
export interface SightCase {id:string;reason:SightReason;excess:number}

function segment(a:Point,b:Point) {
  return {a,b,minX:Math.min(a.x,b.x),minY:Math.min(a.y,b.y),maxX:Math.max(a.x,b.x),maxY:Math.max(a.y,b.y)};
}

/** How far the drawn path `points` leaves the rectangle of its two ends, px. */
export function excursion(points:Point[]) {
  const a=points[0]!,b=points.at(-1)!;
  const x0=Math.min(a.x,b.x),x1=Math.max(a.x,b.x),y0=Math.min(a.y,b.y),y1=Math.max(a.y,b.y);
  return Math.max(0,...points.map(p=>Math.max(x0-p.x,p.x-x1,y0-p.y,p.y-y1)));
}

/**
 * The single links of `d` with a clear visible detour, sorted by id (R3).
 * A link counts when direct lines seats it (`directLinks`), it is no member
 * of a parallel unit (`companionUnits`: those trigger by `companionTour`; a
 * link whose only companion direct lines never seats, a fan or frame link,
 * is single here), and its visible excess (`visibleExcess`, the drawn
 * part that the exporters draw) is at least `severeUnits` size units, the
 * floor of the severe scale without its half-length part: a long link can
 * hide a roundabout of several nodes below half its length. Then either
 *
 * - `shadow`: its two ends have different parents, and the straight line
 *   between its visible ends enters the body (`enters`, the open box) of a
 *   node that has the same parent group as one of its ends. The members of
 *   a group are placed together, so the member in the way says that the
 *   arrangement faces the wrong way. A node at the root, a frame outline or
 *   a terminal is no sibling body; or
 * - `excursion`: its drawn path leaves the rectangle of its visible ends by
 *   more than `excursionUnits` size units, and its own chord between the
 *   terminal centres passes the fixed-chord legality screen (`openChord`:
 *   the chord screen, the text guard with title halos and the label placed
 *   again, and stage 5; the guards of `keeps` are not asked): the route
 *   goes round although the straight line is open.
 *
 * `work.screens` counts the inspections of `openChord` (at most one a link). `unit` is
 * the size unit of `net` (px); a test may give another one.
 */
export function sightCases(net:Network,d:Drawing,work:{screens:number},unit=sizeUnit(net)):SightCase[] {
  const paths=drawnPaths(d),wires=visibleExcess(d,paths);
  const single=new Set(directLinks(net,d));
  for(const ids of companionUnits(net,d)) for(const id of ids) single.delete(id);
  const pins=new Map(d.pins.map(p=>[p.id,p])),bodies=new Map(d.items.map(b=>[b.id,b]));
  const out:SightCase[]=[];
  for(const w of d.links) {
    const excess=wires.get(w.id)!.excess;
    if(!single.has(w.id) || excess<severeUnits*unit) continue;
    const path=paths.get(w.id)!,a=bodies.get(pins.get(w.from)!.owner)!,b=bodies.get(pins.get(w.to)!.owner)!;
    if(a.parent!==b.parent) {
      const chord=segment(path[0]!,path.at(-1)!);
      if(d.items.some(s=>s.kind==='node' && s!==a && s!==b && s.parent!==undefined &&
        (s.parent===a.parent || s.parent===b.parent) && enters(chord,s))) {
        out.push({id:w.id,reason:'shadow',excess});
        continue;
      }
    }
    if(excursion(path)<=excursionUnits*unit) continue;
    if(openChord(net,d,w.id,work)) out.push({id:w.id,reason:'excursion',excess});
  }
  return out.sort((x,y)=>x.id<y.id ? -1 : x.id>y.id ? 1 : 0);
}

/** The summed and the worst visible excess of `d`, px. */
export function excessOf(d:Drawing) {
  let sum=0,worst=0;
  for(const {excess} of visibleExcess(d).values()) {sum+=excess;worst=Math.max(worst,excess);}
  return {sum,worst};
}

/** `c` is larger than `base`: a larger canvas area (`metrics.area`, px
 * squared) or a larger height fitted to a 16:9 display (`fitHeight`, px).
 * Equal is not larger. */
export function larger(base:Candidate,c:{drawing:Drawing;metrics:Metrics}) {
  return c.metrics.area>base.metrics.area || fitHeight(c.drawing)>fitHeight(base.drawing);
}

/**
 * The ranked terms that may rise in the placement trial. Direct lines never
 * pays a roundabout to avoid a crossing, so total crossings and the peak per
 * link are free. The aspect error is free too, also from an authored
 * `sheet.aspect` (owner decision): the trial may leave an authored aspect
 * when that removes a long detour, also where the leader meets the aim.
 * The canvas area and the height fitted to a 16:9 display stay bound
 * (`larger`, `refuses`); within them, width and height may move without a
 * further bound. On the flat block of named ports (authored 8:1) the leader
 * is 1211x601 (2.01) and the winner 890x586 (1.52).
 */
export const freeTerms:ReadonlySet<RankedTerm>=new Set(['crossings','maxCrossingsPerLink','aspectError']);

/** The term of the acceptance that refused a drawing. */
export type TrialVerdict='bends'|'parallel'|RankedTerm|'preference'|'height'|'stability'|'tour'|'excess'|'worstExcess';

/**
 * Why a challenger may not replace the leader `base`, or `undefined` when it
 * may. With `chords` (`allChords`: a tour on a parallel unit alone opened the trial) it must be
 * all chords: no bend on any wire. It may have no crossing between
 * parallel companions. Every term the ranking reads (`rankedTerms`:
 * shallow crossings, crowded bends, bends, trace turns, length, canvas area,
 * aspect error, links against the flow, peer distance, missed preferred relations) may not rise, except
 * the free terms (`freeTerms`: total crossings, the peak per link and the
 * aspect error); nor may the height
 * fitted to a 16:9 display (`fitHeight`). With a previous drawing, the
 * stability cost may not rise where both drawings compare to it (as
 * `orientPipeline`). Equal is not worse. A leader with no crossing keeps
 * none (`crossings`): crossings are free otherwise, but the first one
 * changes what a reader follows on the whole sheet, more than any
 * roundabout does.
 */
export function refuses(net:Pick<Network,'aspect'|'relations'>,base:Candidate,next:{drawing:Drawing;metrics:Metrics},previous?:Drawing,chords=true):TrialVerdict|undefined {
  if(chords && next.metrics.bends) return 'bends';
  if(!base.metrics.crossings && next.metrics.crossings) return 'crossings';
  if(companionCrossings(next.drawing)) return 'parallel';
  const was=rankedTerms(net,base.metrics),now=rankedTerms(net,next.metrics);
  for(const term of Object.keys(now) as RankedTerm[]) if(!freeTerms.has(term) && now[term]>was[term]) return term;
  // As many misses can still be another miss.
  if(!keepsPreferences(net,base.drawing,next.drawing)) return 'preference';
  if(fitHeight(next.drawing)>fitHeight(base.drawing)) return 'height';
  if(previous) {
    const before=stabilityCost(previous,base.drawing),after=stabilityCost(previous,next.drawing);
    if(before!==undefined && after!==undefined && after>before) return 'stability';
  }
  return undefined;
}

/**
 * Why a challenger may not replace the leader `base` for a single link with
 * a clear detour (`sightCases`), after `refuses` without `chords`, or
 * `undefined` when it may:
 *
 * - `excess`: its summed visible excess is not smaller. Crossings and the
 *   peak per link may rise, so the trial must buy less roundabout in
 *   total; equal buys nothing.
 * - `worstExcess`: its longest visible roundabout is longer. The eye finds
 *   the worst tour first; equal is not worse.
 *
 * Bends and length are ranked terms: `refuses` keeps them from rising, and
 * a drawing with fewer bends and less length but more roundabout is no
 * gain here.
 */
export function refusesSight(base:{drawing:Drawing},next:{drawing:Drawing}):TrialVerdict|undefined {
  const was=excessOf(base.drawing),now=excessOf(next.drawing);
  if(now.sum>=was.sum) return 'excess';
  if(now.worst>was.worst) return 'worstExcess';
  return undefined;
}

/**
 * The links of `d` that keep a tour, by id in link order: a link that direct
 * lines seats (`directLinks`) with a visible excess of at least
 * `severeUnits` size units, the floor of the single-link trigger, whether
 * or not it is a case of a trigger. A winner of the placement trial keeps
 * none. This holds every case that would open the trial again: a single
 * link of `sightCases` has this excess, and a severe tour on a parallel
 * unit (`companionTour`) has at least as much. So the trial ends at a
 * drawing that would not open it, and no long route stays where its chord
 * is merely no case any more. A link that direct lines excludes from
 * seating (a self-link, a frame or fan link) is not counted: a different
 * placement can supply a different route for it, and within a placement a
 * title turn can move one of its ends. `unit` is the size unit of `net` (px); a test may give
 * another one.
 */
export function keptTours(net:Network,d:Drawing,unit=sizeUnit(net)) {
  const wires=visibleExcess(d);
  return directLinks(net,d).filter(id=>wires.get(id)!.excess>=severeUnits*unit);
}

/** What opened the trial on the leader: the worst severe tour on a
 * parallel unit (px; 0: none) and the single-link cases. */
export interface TrialTrigger {tour:number;sight:SightCase[]}

/** The trial asks for all chords only when a tour on a parallel unit alone
 * opened it: direct lines changes such a unit as one, so the trial is for a
 * placement where every link is straight. When a single link opened it too,
 * the terms of the single link decide, and a bent link may stay. */
export const allChords=(t:TrialTrigger)=>t.tour>0 && !t.sight.length;

/**
 * The one acceptance of the trial, for both triggers: why the challenger
 * `next` may not replace the leader `base`, or `undefined`. `refuses` (all
 * chords by `allChords`), for a single link `refusesSight`, and at last no
 * link that keeps a tour (`keptTours`, verdict `tour`).
 */
export function acceptance(net:Network,base:Candidate,next:{drawing:Drawing;metrics:Metrics},trigger:TrialTrigger,previous?:Drawing):TrialVerdict|undefined {
  return refuses(net,base,next,previous,allChords(trigger)) ??
    (trigger.sight.length ? refusesSight(base,next) : undefined) ?? (keptTours(net,next.drawing).length ? 'tour' : undefined);
}

/** The seat attempts of one direct-lines run at most: `chordTrials` chord
 * attempts, and two for each of `linkLimit` bent retries (a route that the
 * crowded-bend guard refused is searched once more, direct-lines.ts). An
 * attempt is admitted after the chord screen; the text guard may refuse it
 * before stage 5, so an attempt is not always an inspection. */
export const trialAttempts=chordTrials+2*linkLimit;

/**
 * The whole-drawing inspections (`inspectionCount`, the owner of the stage
 * 5 check) of one direct-lines run at most, with its acceptance:
 *
 * - 1: the final labels of the run's first incumbent (`finalLabels`, one
 *   check of the aligned copy; cached per drawing);
 * - 2 for each of `chordTrials` chord attempts: stage 5 of the seat, and
 *   the final labels of the copy (`keeps` reads them twice, cached once);
 * - 5 for each of `linkLimit` bent retries: two attempts of 2 each, and one
 *   `crowdedBends` between them;
 * - 1: the finished drawing of a run that changed (`finishDrawing`, no
 *   repair).
 *
 * The acceptance (`acceptance`) inspects nothing.
 */
export const trialChecks=1+2*chordTrials+5*linkLimit+1;

/** The whole-drawing inspections of one placement trial at most, from the
 * sheet: one fixed-chord screen for each link of the leader (`sightCases`)
 * and `trialChecks` for each of the other `candidates` - 1 returned
 * candidates (R4). */
export function trialBound(net:Pick<Network,'links'>,candidates:number) {
  return net.links.length+Math.max(0,candidates-1)*trialChecks;
}

/** A bound of direct lines that cut a run (R4): `trials` its chord trials
 * (`exhausted`), `blocks` the block census, `scene` the scene limit,
 * `bentWires` the bent-retry wire limit, `bentProbes` its graph probes. */
export type TrialCut='trials'|'blocks'|'scene'|'bentWires'|'bentProbes';

/** One direct-lines trial of the placement trial: the rank of its
 * placement among the returned candidates, the verdict of `acceptance`, its
 * seat attempts (at most `trialAttempts`), its whole-drawing inspections
 * counted at their owner (at most `trialChecks`), its bent-retry graph
 * probes and the bounds that cut it. */
export interface PlacementTrialRun {rank:number;verdict:TrialVerdict|'accepted';attempts:number;checks:number;probes:number;cut:TrialCut[]}

export interface PlacementWork {
  /** The leader's worst severe visible excess on a parallel unit, px; 0:
   * this trigger did not open the trial. */
  tour:number;
  /** The leader's single links with a clear detour (`sightCases`); empty:
   * this trigger did not open the trial. */
  sight:SightCase[];
  /** Stage 5 checks of a fixed chord that `sightCases` ran on the leader,
   * at most one a link. */
  screens:number;
  /** The leader was beyond the scene limit of direct lines: no trial. */
  sceneTooLarge:boolean;
  /** Other returned candidates, the leader left out. */
  placements:number;
  /** Left out: `larger` than the leader. */
  larger:number;
  /** Left out when the trial asks for all chords (`allChords`): a link that
   * direct lines cannot seat (a frame endpoint, a fan wire, a self-link) is
   * bent, so no copy can be all chords. */
  unseatable:number;
  /** Left out: the same drawing (`digest`) as one tried before, also the
   * drawing on which the leader had its own direct lines. */
  repeated:number;
  /** One run per tried placement, in rank order. */
  trials:PlacementTrialRun[];
  /** Whole-drawing inspections of all trials, counted at their owner
   * (`inspectionCount`); at most `placements` × `trialChecks`. With
   * `screens`, at most `trialBound`. */
  checks:number;
  /** Runs that a bound of direct lines cut (`PlacementTrialRun.cut`). */
  cut:number;
  /** The rank of the placement whose drawing won the ranking among the
   * accepted ones; absent when none was accepted. */
  picked?:number;
}

/**
 * The placement trial. When the final leader keeps a severe tour on a
 * parallel unit (`companionTour`) or a single link with a clear detour
 * (`sightCases`), the other returned placements challenge it. Each other
 * placement that is not `larger` gets one run of direct lines, the same
 * pass that the leader had, on its own copy; when the trial asks for all
 * chords (`allChords`) a placement with a bent link that direct lines
 * cannot seat is left out too. A drawing equal to one tried before, or to `tried` (the drawing on
 * which the leader had direct lines), is not tried again. A checked drawing
 * is accepted when it passes `acceptance` against the leader.
 * The accepted drawings are ranked as whole drawings by the ordinary
 * ranking (`rankCandidates`, with the previous drawing), and the first
 * becomes the leader. Its sort is stable and the input is in rank order, so
 * rank order is the last tie-break (R3). The leader stays first among the
 * alternatives. No candidate in `ranked` changes: the ranking writes on
 * copies, and a winner that direct lines returned unchanged moves to the
 * front instead of standing twice. Refusals of the trials go to `refused`.
 *
 * Work (R4): one direct-lines run per returned candidate at most (a finite
 * list), each at most `trialAttempts` seat attempts and `trialChecks`
 * whole-drawing inspections, counted at their owner (`inspectionCount`); the
 * complete solid blocks are catalogued once. With the leader's screens a
 * trial inspects at most `trialBound`. Each run records its attempts,
 * inspections, probes and the
 * bounds that cut it. `sightCases` adds at most one stage 5 check a link
 * on the leader (`screens`). Without either trigger on the
 * leader the pass runs no trial.
 */
export function trialPlacements(net:Network,ranked:Candidate[],refused:Refusal[],previous?:Drawing,align=finalLabels(net),tried?:Drawing):PlacementWork {
  const work:PlacementWork={tour:0,sight:[],screens:0,sceneTooLarge:false,placements:0,larger:0,unseatable:0,repeated:0,trials:[],checks:0,cut:0};
  const base=ranked[0]!;
  if(!withinSceneLimit(base.drawing)) {work.sceneTooLarge=true;return work;}
  work.tour=companionTour(net,base.drawing);
  work.sight=sightCases(net,base.drawing,work);
  if(!work.tour && !work.sight.length) return work;
  const chords=allChords(work);
  const accepted:{next:Candidate;source:Candidate;rank:number}[]=[];
  const seen=new Set<string>(tried ? [digest(tried)] : []);
  const catalogue=blockCatalogue(net);
  for(const [rank,source] of ranked.entries()) {
    if(!rank) continue;
    work.placements++;
    const d=source.drawing,set=new Set(directLinks(net,d));
    if(larger(base,source)) {work.larger++;continue;}
    if(chords && d.links.some(w=>!set.has(w.id) && bent(w))) {work.unseatable++;continue;}
    const key=digest(d);
    if(seen.has(key)) {work.repeated++;continue;}
    seen.add(key);
    const trial=[source],start=inspectionCount();
    const direct=directLines(net,trial,refused,align,chordTrials,catalogue);
    const attempts=direct.attempts+direct.bent.checked;
    const cut:TrialCut[]=[];
    if(direct.exhausted) cut.push('trials');
    if(direct.blockLimit) cut.push('blocks');
    if(direct.sceneTooLarge) cut.push('scene');
    if(direct.bent.truncated) cut.push('bentWires');
    if(direct.bent.exhausted) cut.push('bentProbes');
    if(cut.length) work.cut++;
    const next=trial[0]!;
    const verdict=acceptance(net,base,next,work,previous);
    const checks=inspectionCount()-start;
    work.checks+=checks;
    work.trials.push({rank,verdict:verdict ?? 'accepted',attempts,checks,probes:direct.bent.probes,cut});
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
