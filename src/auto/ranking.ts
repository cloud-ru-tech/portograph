import type { Drawing, Engine } from './types.js';
import { OPEN_ASPECT_WEIGHT, REFERENCE_ASPECT, type Metrics } from './evaluate.js';
import type { FabricLayout } from './fabric.js';
import type { LocalMove } from './local.js';
import type { Draft, RefusedRetry } from './route-proposal.js';
import { stabilityCost } from './stability.js';
import { digest } from './digest.js';
import { exhaustedText, type PlacementAttempts, type RefusalStage, type SearchName, type SlotCounts } from '../placement/attempts.js';
import type { CompiledPlacement } from '../placement/compile.js';
import type { PlacementOutcome } from '../placement/report.js';

export type Revision = 'regional' | 'joint' | 'crossing' | 'clearance' | 'matrix' | 'compact' | 'port-order' | 'shortcuts' | 'frame-routes' | 'block-chords' | 'detour' | 'shape' | 'orient' | 'foreign-turn' | 'near-slot' | 'port-lines' | 'direct-lines' | 'free-align' | 'passage-align' | 'end-exit';
export interface Proposal {
  /** Applied in order to the original engine proposal. */
  revisions?: Revision[];
  engine: Engine;
  variant: number;
  portOrientation?: 'outward';
  fabric?: FabricLayout;
  /** A fabric patch has ordered arms but no whole-sheet fabric layout. */
  regionalFabric?: true;
  /** Paired placement, including a wider channel on the same start. */
  paired?: true;
  strategy?: 'boundary' | 'fan' | 'branches' | 'dense' | 'landscape' | 'shared-hubs' | 'surviving-routes' | 'relations' | 'incremental';
  shortened?: boolean;
  localMoves?: LocalMove[];
  router?: Draft['router'];
}

export interface Candidate extends Proposal {
  /** Other searches which returned exactly this drawing, in rank order. */
  alsoFoundBy?: Proposal[];
  /** Final readability cost, before considering stability. */
  selectionCost?: number;
  /** Displacement of unambiguously matched objects, when supplied. */
  stabilityCost?: number;
  drawing: Drawing;
  metrics: Metrics;
}

export interface Refusal {
  revision?: Revision;
  engine: Engine;
  variant: number;
  portOrientation?: 'outward';
  /** The strategy of an ordinary start. Only on a sheet with placement relations. */
  strategy?: Proposal['strategy'];
  /** The changed scene that was refused beside a good draft of the same start. Only on a sheet with placement relations. */
  retry?: RefusedRetry['retry'];
  /** Where the proposal failed. Only on a sheet with placement relations; a revision is its own stage. */
  stage?: RefusalStage;
  errors: string[];
}

export interface LayoutSearch {
  recommended: Candidate;
  alternatives: Candidate[];
  refused: Refusal[];
  /** What the recommended drawing shows of each placement relation. Only on a sheet with relations. */
  placement?: PlacementOutcome[];
  /** What an incremental layout kept and changed. Only with the option `incremental`. */
  incremental?: import('./incremental/report.js').IncrementalReport;
  work?: SearchWork;
}

export class NoValidLayout extends Error {
  /** `PLACEMENT_EXHAUSTED` when the sheet has required placement relations. */
  readonly code?: string;
  constructor(readonly refused: Refusal[], required?: { relations: CompiledPlacement; attempts: PlacementAttempts[]; slots: SlotCounts; searches: SearchName[]; last: Refusal[] }) {
    super(required ? exhaustedText(required.relations,refused,required.attempts,required.searches,required.slots,required.last) : 'No valid local layout. ' + refused.map(r => r.engine + '/' + r.variant + ': ' + r.errors.join('; ')).join('\n'));
    this.name = 'NoValidLayout';
    if (required) this.code = 'PLACEMENT_EXHAUSTED';
  }
}


export interface SearchWork {
  gridSearches: number;
  gridCacheHits: number;
  routes: number;
  /** Orthogonal routes tried on a spread scene with an end on a frame (`routeProposal`). Not in `routes`: they
   * take no proposal. Absent when there was none. */
  frameRetries?: number;
  /** The packs of the scenes that asked for inner room in a frame: at most five a scene (`PackWork`, `place.ts`).
   * Absent on a sheet without such a scene. */
  framePacks?: import('./place.js').PackWork;
  /** The straight lines at the ends on a frame (`port-lines.ts`): the search families and the leader. Absent on a sheet
   * without such an end that bends. */
  portLines?: import('./port-lines.js').PortLineWork;
  refinements: number;
  duplicates: number;
  /** Probe limits allocated after comparing the complete routes. */
  adaptive?: Partial<Record<Revision,number>>;
  nearSlot?: ReturnType<typeof import('./near-slots.js').retryNearSlot>;
  direct?: ReturnType<typeof import('./direct-lines.js').directLines>;
  /** Direct lines on other placements when the leader keeps a severe tour on a parallel companion or a single link with a clear detour. */
  placementTrial?: import('./placement-trial.js').PlacementWork;
  /** Free alignment of the recommended drawing on its final seats (full layouts). */
  freeAlign?: import('./free-align.js').FreeAlignWork;
  /** Checked slides through unshared group ports (fast and full layouts). */
  passageAlign?: import('./passage-align.js').PassageWork;
  /** At most one other search to check a previous straight passage on an unchanged topology. */
  previousPassage?: { work?: Omit<SearchWork, 'previousPassage'>; refused: Refusal[] };
  /** The end correction of the recommended drawing (`end-exit.ts`). */
  endExit?: import('./end-exit.js').EndExitWork;
  foreignTurn?: import('./foreign-turn.js').ForeignWork;
  blockChords?: import('./blocks.js').BlockWork;
  /** Full search only. Graph edge probes and checked drawings are separate. */
  detour?: import('./detour.js').DetourWork;
  shape?: import('./shape.js').ShapeWork;
  /** Slots and ordinary proposals. Only on a sheet with placement relations. */
  placement?: import('./relation-slots.js').PlacementWork;
  budget: 'fast' | 'full' | 'fallback';
  /** Present when only a search with deeper loops for labelled self-links gave a drawing. */
  labelLoops?: true;
}

const selectionOrder = (a: Candidate, b: Candidate) => a.selectionCost! - b.selectionCost!;

/** The first frame that holds an end or a declared port and has its title off the side that the input gives
 * (`titleSide`). `clearExits` moves a title when the exits of the members close every place on its side. */
const movedTitle = (d: Drawing) => d.items.find(b => b.kind === 'group' && !b.mesh && b.titleSide && b.title.text &&
  d.pins.some(p => p.owner === b.id) && (b.titleBox.y + b.titleBox.h / 2 > b.y + b.h / 2) !== (b.titleSide === 'bottom'));

/**
 * A drawing that keeps the authored title side of each frame that holds an end or a declared port wins over a drawing
 * that does not. This is decided for one set of drawings, before they are ranked: when some drawing of `candidates`
 * keeps each side, the candidates that do not keep one leave with a named refusal. When no drawing keeps the sides,
 * all stay: a title on the other side is better than no drawing. So the result is never empty. The ordinary and the
 * landscape drawings of a search are one set (`select`, `index.ts`). A frame with no pin keeps the rule of
 * `clearExits` alone, so a sheet with no unnamed end on a group and no declared group port keeps its drawing (ADR-0033).
 */
export function keepTitleSides(candidates: Candidate[], refused: Refusal[]): Candidate[] {
  const moved = candidates.map(c => movedTitle(c.drawing));
  if (!moved.some(Boolean) || moved.every(Boolean)) return candidates;
  return candidates.filter((c, i) => {
    const frame = moved[i];
    if (!frame) return true;
    refused.push({ engine: c.engine, variant: c.variant, ...(c.portOrientation ? { portOrientation: c.portOrientation } : {}), ...(c.strategy ? { strategy: c.strategy } : {}),
      errors: [`The title of group ${frame.id} is not on its authored side, and another drawing keeps it there`] });
    return false;
  });
}

/** Compare against a fixed reference to keep the sort transitive. Clearing
 * a turn is worth up to a shallow crossing, but never trade more crossings
 * or bends for better clearance. Keep standalone evaluation independent. */
export function rankForRevision(candidates: Candidate[]) {
  candidates.sort((a,b)=>a.metrics.cost-b.metrics.cost);
  const best=candidates[0]?.metrics;
  if (!best) return;
  for (const candidate of candidates) {
    const m=candidate.metrics;
    const clearer=m.crowdedBends<best.crowdedBends && m.bends<=best.bends &&
      m.crossings<=best.crossings && m.shallowCrossings<=best.shallowCrossings &&
      m.maxCrossingsPerLink<=best.maxCrossingsPerLink;
    const saved=clearer?best.crowdedBends-m.crowdedBends:0;
    const count=Math.max(1,candidate.drawing.links.length);
    // A clearance improvement is a tie-breaker. Do not let the bonus grow
    // without bound and reverse a material readability advantage.
    candidate.selectionCost=m.cost-Math.min(0.125,7.5*Math.log1p(saved/(count+best.crossings)));
    delete candidate.stabilityCost;
  }
  candidates.sort(selectionOrder);
}

/** An internal cable that goes outside its frame must come back. Count
 * twice its greatest distance from the frame as a lower bound on that
 * trip. Use only the innermost shared frame, even when it leaves several.
 * Both distances use the same primary path weighting as metrics.length. */
function detours(drawing: Drawing) {
  const items=new Map(drawing.items.map(b=>[b.id,b]));
  const owners=new Map(drawing.pins.map(p=>[p.id,p.owner]));
  function frames(pin:string) {
    const path=new Set<string>();
    let b=items.get(owners.get(pin)!);
    while (b && !path.has(b.id)) {
      if (b.kind==='group') path.add(b.id);
      b=b.parent===undefined ? undefined : items.get(b.parent);
    }
    return path;
  }
  let worst=0, outside=0;
  for (const {points,primary,from,to} of drawing.links) {
    if (points.length<=2) continue;
    const start=points[0]!, end=points.at(-1)!;
    const weight=primary?1.5:1;
    let extra=-Math.hypot(end.x-start.x,end.y-start.y);
    for (let i=1;i<points.length;i++) {
      const a=points[i-1]!, b=points[i]!;
      extra+=Math.hypot(b.x-a.x,b.y-a.y);
    }
    worst=Math.max(worst,extra*weight);
    const source=frames(from);
    if (!source.size) continue;
    for (const id of frames(to)) {
      if (!source.has(id)) continue;
      const b=items.get(id)!;
      let depth=0;
      for (const p of points) {
        const dx=Math.max(0,b.x-p.x,p.x-b.x-b.w);
        const dy=Math.max(0,b.y-p.y,p.y-b.y-b.h);
        depth=Math.max(depth,Math.hypot(dx,dy));
      }
      outside+=2*depth*weight;
      break;
    }
  }
  return {worst,outside};
}

/** Measure the loss of text size at a common overview scale. The topology's
 * own aspect preference is already in the ordinary readability score. */
export function fitHeight(d: Drawing) {
  return Math.max(d.canvas.h, d.canvas.w*9/16);
}

/** Ordinary revisions and landscape trials must preserve these measures.
 * The detour and shape passes check paid crossings separately. */
export function preservesTracing(m: Metrics, n: Metrics) {
  return n.crossings<=m.crossings && n.maxCrossingsPerLink<=m.maxCrossingsPerLink &&
    n.shallowCrossings<=m.shallowCrossings && n.crowdedBends<=m.crowdedBends;
}

/** The incumbent has already had its full search and revisions. Keep the
 * best display fit only among alternatives that preserve traceability.
 * Comparing to one fixed reference keeps the sort transitive. */
export function preferLandscape(candidates: Candidate[], previous?: Drawing) {
  const best=candidates[0];
  if (!best || best.metrics.aspect>=1) return;
  const off=(c:Candidate)=>Math.abs(Math.log(c.metrics.aspect/REFERENCE_ASPECT));
  const m=best.metrics;
  const eligible=[best];
  const height=fitHeight(best.drawing);
  for (const c of candidates.slice(1)) {
    const n=c.metrics;
    if (!preservesTracing(m,n) || n.bends>m.bends) continue;
    // A longer route must buy at least the same proportional gain in
    // readable text size when both drawings are fitted to the display.
    const fit=fitHeight(c.drawing);
    if (fit>height || n.length*fit>m.length*height) continue;
    const gain=(1-OPEN_ASPECT_WEIGHT)*(off(best)-off(c));
    if (gain<=0) continue;
    c.selectionCost=(c.selectionCost??n.cost)-gain;
    eligible.push(c);
  }
  best.selectionCost??=m.cost;
  eligible.sort(selectionOrder);
  if (previous) preferStable(eligible,previous);
  const winner=eligible[0]!;
  if (winner!==best) {
    candidates.splice(candidates.indexOf(winner),1);
    candidates.unshift(winner);
  }
}

/** A crossing is encountered on both cables. Compare the mean number
 * encountered per cable against one fixed finalist. Discount the gain
 * when avoiding a crossing sends a cable around the outside of the map. */
export function rankCandidates(candidates: Candidate[], previous?: Drawing) {
  rankForRevision(candidates);
  const best=candidates[0];
  if (!best) return;
  const count=best.drawing.links.length;
  if (count && best.metrics.crossings) {
    const burden=(c:Candidate)=>Math.log1p(2*c.metrics.crossings/count);
    const reference=burden(best), baseline=detours(best.drawing);
    for (const c of candidates) {
      const removed=best.metrics.crossings-c.metrics.crossings;
      const crowded=c.metrics.crowdedBends-best.metrics.crowdedBends;
      if (removed<=0 || crowded>removed) continue;
      const route=detours(c.drawing);
      const saved=baseline.outside-route.outside;
      // Only trade a crossing for a crowded bend if both the worst
      // detour and the distance outside shared frames improve.
      if (crowded>0 && (saved<=0 || route.worst>=baseline.worst)) continue;
      const extra=Math.max(0,route.worst-baseline.worst);
      const gain=reference-burden(c)+(saved-extra)/best.metrics.length;
      if (gain>0) c.selectionCost=c.selectionCost!-gain;
    }
    candidates.sort(selectionOrder);
  }
  if (previous) preferStable(candidates,previous);
}

function preferStable(candidates: Candidate[], previous: Drawing) {
  // A fixed band around the winner keeps the comparison transitive.
  const limit=candidates[0]!.selectionCost! + 0.10;
  const close=candidates.filter(c=>c.selectionCost!<=limit);
  for (const c of close) c.stabilityCost=stabilityCost(previous,c.drawing);
  if (close.some(c=>c.stabilityCost===undefined)) return;
  close.sort((a,b)=>a.stabilityCost!-b.stabilityCost!);
  close.forEach((c,i)=>{ candidates[i]=c; });
}


/** Merge only after all refinements and tie breaks. Equal geometry implies
 * equal metrics, so avoid hashing most candidates by bucketing on cost. */
export function distinctDrawings(sorted:Candidate[]) {
  const unique:Candidate[]=[];
  const buckets=new Map<number,Map<string,Candidate>>();
  const costs=new Set<number>(), repeated=new Set<number>();
  for (const {metrics:{cost}} of sorted) {
    if (costs.has(cost)) repeated.add(cost);
    costs.add(cost);
  }
  for (const c of sorted) {
    const cost=c.metrics.cost;
    if (!repeated.has(cost)) { unique.push(c); continue; }
    let bucket=buckets.get(cost);
    if (!bucket) buckets.set(cost,bucket=new Map());
    const key=digest(c.drawing);
    const first=bucket.get(key);
    if (first) {
      const {engine,variant,strategy,router,portOrientation,fabric,regionalFabric,paired,shortened,localMoves,revisions}=c;
      (first.alsoFoundBy??=[]).push({engine,variant,strategy,router,portOrientation,fabric,regionalFabric,paired,shortened,localMoves,revisions});
    } else {
      bucket.set(key,c);
      unique.push(c);
    }
  }
  return unique;
}
