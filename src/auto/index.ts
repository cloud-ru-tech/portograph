import { directLines } from './direct-lines.js';
import { portLines, portLineWork, type PortLineWork } from './port-lines.js';
import { trialPlacements } from './placement-trial.js';
import { correctEndExits } from './end-exit.js';
import { freeAlign } from './free-align.js';
import { hasStraightPassageEnd, straightenPassages } from './passage-align.js';
import { retryNearSlot } from './near-slots.js';
import { retryForeignTurn } from './foreign-turn.js';
import { reviseBlockChords } from './block-chords.js';
import { blockWork } from './blocks.js';
import { shapeWork } from './shape.js';
import { finalLabels } from './final-labels.js';
import { orientPipeline } from './orientation.js';
import {centerTitles} from './frames.js';
export type { ExportOptions } from './render.js';
export { autoSvgDiagnostics } from './svg-meta.js';
export type { SvgDiagnostic } from './svg-meta.js';
import {linkContent, orderForSearch} from './order.js';
import { linkIds } from '../link-id.js';
import { parseTopology } from '../parse.js';
import { stringifyInput } from '../serialize.js';
import {bindDrawing} from './bind.js';
import {isReplay, rememberReplay} from './replayed.js';
import { adapt, borderOnly } from './adaptive.js';
import { detourWork } from './detour.js';
import { Worker } from 'node:worker_threads';
import type { InputDocument } from '../schema.js';
import { makeNetwork, snapshotNetwork } from './network.js';
import { evaluate, evaluateReplay, evaluateSnapshot, type DotSides } from './evaluate.js';
import { assertPreviousGeometry } from './stability.js';
import { digest } from './digest.js';
import { shapeFault } from './drawing-structure.js';
import { inputDifference } from './saved-difference.js';
import { omitEmptyGroupPorts, sameTopology, topologyDigest, topologyMismatch } from './topology.js';
import { requirePossible } from '../placement/compile.js';
import { engineAllowed } from '../placement/engine.js';
import { isViolation, VIOLATION } from '../placement/measure.js';
import { PlacementError } from '../placement/error.js';
import { placementOutcomes } from '../placement/report.js';
import { searchFamily, withPull, type SearchJob, type SearchBatch } from './search.js';
import { pullPairs } from './pull.js';
import type { PlacementWork } from './relation-slots.js';
import { fullReport, IncrementalLayoutError, layoutIncrement, unchanged, type Contents, type IncrementalReport } from './incremental/index.js';
import { distinctDrawings, keepTitleSides, preferLandscape, rankCandidates, NoValidLayout, type Candidate, type LayoutSearch } from './ranking.js';
import type { Drawing, Engine, Network } from './types.js';

export { parseTopology } from '../parse.js';
export { makeNetwork, evaluate };
export {autoDrawioDiagnostics} from './bind.js';
export { renderAutoDrawio, renderAutoPng, renderAutoSvg, SVG_BINDING_SCHEMA } from './render.js';
export { viewportWarnings } from './viewport.js';
export type { ViewportWarning } from './viewport.js';
export type { AutoTheme } from './snack.js';
export type { Drawing, Engine, Network, Wire, Terminal } from './types.js';
export type { Metrics } from './evaluate.js';

export { rankCandidates, NoValidLayout } from './ranking.js';
export { IncrementalLayoutError, type IncrementalReport } from './incremental/index.js';
export type { PlacementConflict, PlacementOutcome } from '../placement/report.js';
export type { LayoutSearch, Candidate, Proposal, Revision, Refusal, SearchWork } from './ranking.js';

export interface LayoutOptions {
  engine?:Engine;
  previous?:string;
  /** Use smaller, shared proposal and refinement budgets. Retry full
   * search if none of the short-listed proposals passes validation. */
  fast?:boolean;
  /** Draw the edited topology on `previous`, which it needs: the objects that the edit does not touch keep their
   * places and routes. When no valid drawing keeps them, the layout ends with an `IncrementalLayoutError`. With
   * `allowFull` it then makes an ordinary layout, and the report gives the reasons. */
  incremental?:true|{allowFull?:boolean};
}

function prepare(doc:InputDocument, options:LayoutOptions) {
  const previous=options.previous===undefined ? undefined : previousDrawing(options.previous);
  const net=orderForSearch(makeNetwork(doc));
  const only=options.engine;
  if (net.relations) {
    requirePossible(doc,undefined,net.relations);
    engineAllowed(net.relations,only);
  }
  const jobs:SearchJob[]=[];
  // The neighbours through the ports, once for every job, pass and scene of this network.
  const neighbours=pullPairs(net), pull=neighbours.length ? {pull:neighbours} : {};
  if (only!=='general') jobs.push({net,only,fast:!!options.fast,family:'established',...(net.relations && previous ? {previous} : {}),...pull});
  if (!only || only==='general') jobs.push({net,only,fast:!!options.fast,family:'general',previous,...pull});
  return {jobs,previous,doc};
}

/** Only retry when the entire shortlist failed, using the same execution
 * mode. In particular a parallel request never retries on the main thread. */
function retryJobs(jobs:SearchJob[],batches:SearchBatch[]) {
  return jobs[0]!.fast && batches.every(b=>!b.candidates.length)
    ? jobs.map((job,i)=>({...job,fast:false,...(job.net.relations ? {fallback:{seen:batches[i]!.slots?.seen ?? []}} : {})})) : [];
}

/** The last search: a sheet with a labelled self-link and still no drawing gets one more full search, in which such
 * a link makes a loop as deep as its label needs. A sheet that has a drawing never comes here, so it keeps it.
 * It starts again: it runs all slots of a full search (`relationSlots`) and knows no scene of an earlier search, because the
 * deeper loops can route a scene that failed. Its spread retry has five scales in place of three (`routeProposal`). */
function loopJobs(jobs:SearchJob[],batches:SearchBatch[]):SearchJob[] {
  const {net}=jobs[0]!;
  if (batches.some(b=>b.candidates.length) || !net.links.some(l=>l.label && l.from===l.to)) return [];
  return jobs.map(job=>({...job,fast:false,net:{...job.net,labelLoops:true}}));
}

const slotCounts=(batches:SearchBatch[])=>{
  const slots=batches.flatMap(b=>b.slots ?? []);
  return {attempted:slots.reduce((n,s)=>n+s.outcomes.length,0),attempts:slots.map(s=>s.attempts)};
};

/** The counts behind a drawing of a sheet with placement relations, in job order. */
function placementWork(batches:SearchBatch[]):PlacementWork {
  const {attempted,attempts}=slotCounts(batches);
  return {slots:batches.flatMap(b=>b.slots?.outcomes ?? []),attempted,routed:attempts.reduce((n,a)=>n+a.routed,0),
    ordinary:batches.flatMap(({family,batch,placement:p})=>p && family && batch
      ? [{family,batch,tried:p.tried,refused:p.refused,unplaced:p.tried-p.refused-p.routed,routed:p.routed}] : [])};
}

/** Both runners merge in proposal order. A tie can never depend on which
 * worker returned first. Keep unsuccessful attempts for diagnostics.
 * `retry` is the full search after a fast one, `last` the search of `loops`. Each is empty when it did not run. */
/** The drawing that decides the landscape pass: the leader, or with starts with the pull among the candidates the
 * leader of the others. `found` is every candidate of the searches, before the joint filter of the title sides: a
 * start with the pull that alone keeps an authored side makes every ordinary drawing leave `candidates`, and they
 * still decide. They get the title filter of their own set, as in a search without the pull, and are ranked alone on
 * copies so that the ranks of `candidates` and the refusals stay. */
function tallJudge(candidates:readonly Candidate[],found:readonly Candidate[],previous?:Drawing) {
  if (!candidates.some(withPull)) return candidates[0]!;
  const alone=keepTitleSides(found.filter(c=>!withPull(c)).map(c=>({...c})),[]);
  if (!alone.length) return candidates[0]!;
  rankCandidates(alone,previous);
  return alone[0]!;
}

function select({jobs,previous,doc}:ReturnType<typeof prepare>,first:SearchBatch[],retry:SearchBatch[],loops:SearchJob[],last:SearchBatch[]) {
  const batches=[...first,...retry,...last];
  const fast=jobs[0]!.fast;
  const fallback=retry.length>0;
  const refused=batches.flatMap(b=>b.refused), found=batches.flatMap(b=>b.candidates), candidates=keepTitleSides(found,refused);
  if (!candidates.length) {
    const {relations}=jobs[0]!.net;
    throw new NoValidLayout(refused,relations?.requirements.length
      ? {relations,attempts:batches.flatMap(b=>b.placement??[]),slots:slotCounts(batches),
        searches:[fast?'fast':'full',...(fallback ? ['fallback' as const] : []),...(last.length ? ['loops' as const] : [])],last:last.flatMap(b=>b.refused)} : undefined);
  }
  rankCandidates(candidates,previous);
  const limited=fast && !fallback;
  const detour=limited ? undefined : detourWork();
  const shape=limited ? undefined : shapeWork();
  const limits=adapt(jobs[0]!.net,candidates,previous,refused,limited ? borderOnly : undefined,detour,shape);
  const adaptive=limited ? undefined : limits;
  const {net,only}=jobs[0]!;
  // A second pass is worthwhile only after a tall drawing actually wins.
  // Leave authored intent, the fast budget and an explicit free search alone.
  // A start with the pull never starts the pass, and never stops it: the best drawing without the pull decides, in a
  // ranking of those drawings alone. So a tall copy adds no pass, and the landscape drawings of the search without the
  // pull stay, also when the authored title side made every one of them leave. A sheet with no copy keeps its leader
  // as the judge.
  const tall=tallJudge(candidates,found,previous);
  const compare=!fast && !net.flow && !net.aspect && only!=='free' &&
    net.items.length>1 && tall.metrics.aspect<1;
  const extra=compare?(loops.length?loops:jobs).map(job=>({...job,landscape:true,previous:undefined})):[];
  function finish(trials:SearchBatch[]):LayoutSearch {
    if (trials.length) {
      batches.push(...trials);
      refused.push(...trials.flatMap(t=>t.refused));
      // The ordinary and the landscape drawings are one set for the authored title sides. When no ordinary drawing
      // kept a side and a landscape drawing does, the ordinary drawings leave too, in their rank order. The rank,
      // the landscape preference and the winner then come from the drawings that remain.
      const landscape=trials.flatMap(t=>t.candidates);
      const kept=new Set(keepTitleSides([...candidates,...landscape],refused));
      const ordinary=candidates.filter(c=>kept.has(c)), wide=landscape.filter(c=>kept.has(c));
      if (ordinary.length<candidates.length) candidates.splice(0,candidates.length,...ordinary);
      rankCandidates(wide,previous);
      candidates.push(...wide);
      preferLandscape(candidates,previous);
    }
    for (const candidate of candidates) {
      const centered=centerTitles(jobs[0]!.net,candidate.drawing);
      if(centered) Object.assign(candidate,centered);
    }
    const oriented=orientPipeline(net,candidates[0]!,previous);
    if (oriented) candidates.unshift(oriented);
    // Let every ordinary comparison between placements
    // finish first, including the comparison with the previous drawing.
    const blockChords=limited ? undefined : blockWork();
    const align=finalLabels(net);
    if(blockChords) reviseBlockChords(net,candidates,refused,blockChords,align);
    const foreignTurn=limited ? undefined : retryForeignTurn(net,candidates,refused,previous,align);
    const nearSlot=limited ? undefined : retryNearSlot(net,candidates,refused,previous,align);
    // The leader is known: its links on a frame also try the ways round the bodies. Direct lines then judge the result.
    const lines=portLineWork(), ported=portLines(net,candidates[0]!,lines,'bent');
    if (ported) candidates.unshift(ported);
    const lined=candidates[0]!.drawing;
    const direct=limited ? undefined : directLines(net,candidates,refused,align);
    // The final leader is known only now: a severe tour on a parallel
    // unit or a single link with a clear detour lets the other placements
    // challenge it. `lined` already had direct lines as the leader.
    const placementTrial=limited ? undefined : trialPlacements(net,candidates,refused,previous,align,lined);
    let unique=distinctDrawings(candidates);
    for (const candidate of unique) candidate.drawing=align(candidate.drawing);
    // Free alignment slides blocks of the recommended drawing on its final seats and
    // labels. It follows every placement comparison (the trial included), so it moves the
    // drawing that is finally recommended, and it precedes the end correction, which must
    // judge the final geometry and owns `outerEnds`. Fast layouts keep their budget.
    const freeAlignment=limited ? undefined : freeAlign(net,unique[0]!,previous);
    if(freeAlignment?.candidate) unique=distinctDrawings([freeAlignment.candidate,...unique]);
    const passages=straightenPassages(net,unique[0]!,previous);
    if(passages?.candidate) unique=distinctDrawings([passages.candidate,...unique]);
    // The last change of the recommended drawing, in every mode: a named end
    // whose ink leaves its name through another edge takes the outer midpoint.
    const ends=correctEndExits(net,unique[0]!);
    unique[0]=ends.candidate;
    for (const candidate of unique) bindDrawing(candidate.drawing,doc);
    // No later step changes the recommended drawing, so the report reads it here.
    const placement=net.relations && placementOutcomes(net.relations,unique[0]!.drawing);
    // Each aligned copy is one more input of the final `distinctDrawings`.
    const sum=(key:'gridSearches'|'gridCacheHits'|'routes'|'refinements'|'frameRetries')=>batches.reduce((n,b)=>n+(b[key] ?? 0),0);
    // The packs of the scenes with inner room in a frame (`PackWork`, place.ts). Absent on a sheet without such a scene.
    const packed=batches.flatMap(b=>b.framePacks ?? []);
    const framePacks=packed.length ? {scenes:packed.reduce((n,p)=>n+p.scenes,0),packs:packed.reduce((n,p)=>n+p.packs,0),
      union:packed.reduce((n,p)=>n+p.union,0),most:Math.max(...packed.map(p=>p.most))} : undefined;
    // The straight lines at the ends on a frame, in the searches and on the leader (`portLines`). Absent on a sheet without such an end.
    const straightened=[lines,...batches.flatMap(b=>b.portLines ?? [])];
    const portWork=portLineWork();
    for(const w of straightened) for(const key of Object.keys(portWork) as (keyof PortLineWork)[]) portWork[key]+=w[key];
    return {recommended:unique[0]!,alternatives:unique.slice(1),refused,...(placement ? {placement} : {}),work:{
      adaptive,detour,shape,blockChords,foreignTurn,nearSlot,direct,placementTrial,freeAlign:freeAlignment?.work,endExit:ends.work,
      ...(passages ? {passageAlign:passages.work} : {}),
      ...(net.relations ? {placement:placementWork(batches)} : {}),
      budget:fallback?'fallback':fast?'fast':'full',...(loops.length ? {labelLoops:true} : {}),
      gridSearches:sum('gridSearches'),gridCacheHits:sum('gridCacheHits'),
      routes:sum('routes'),...(sum('frameRetries') ? {frameRetries:sum('frameRetries')} : {}),...(framePacks ? {framePacks} : {}),...(portWork.drawings ? {portLines:portWork} : {}),refinements:sum('refinements'),
      duplicates:candidates.length+(freeAlignment?.candidate?1:0)+(passages?.candidate?1:0)-unique.length,
    }};
  }
  return {extra,finish};
}

/** Stability acts before the slide. It can change even the orientation of its
 * source. Only on the same topology, and only if the guided winner differs,
 * compare one ordinary search. Keep it only for an exact match of the entire
 * checked passage drawing, including end correction. Both searches are counted. */
function previousPassage(request:ReturnType<typeof prepare>,options:LayoutOptions,guided:LayoutSearch) {
  const {previous,doc,jobs}=request;
  if (!previous || !hasStraightPassageEnd(jobs[0]!.net,previous) ||
      !sameTopology(JSON.parse(options.previous!).topology,doc)) return;
  const geometry=digest(previous);
  if (digest(guided.recommended.drawing)===geometry) return;
  return {
    choose(fresh:LayoutSearch) {
      const match=fresh.recommended.revisions?.includes('passage-align') && digest(fresh.recommended.drawing)===geometry;
      const [winner,other]=match ? [fresh,guided] : [guided,fresh];
      winner.work!.previousPassage={work:other.work,refused:other.refused};
      return winner;
    },
    failed(error:unknown) {
      // A reference can make a proposal possible that the ordinary search lacks.
      if (!(error instanceof NoValidLayout)) throw error;
      guided.work!.previousPassage={refused:error.refused};
      return guided;
    },
  };
}

/** The incremental layout of `options`, or for `allowFull` the way to finish the ordinary one: it gets the report with the
 * reasons. Undefined without the option. */
function increment(doc:InputDocument,options:LayoutOptions):LayoutSearch|((full:LayoutSearch)=>LayoutSearch)|undefined {
  const {incremental,previous:source}=options;
  if (!incremental) return;
  if (source===undefined) throw new Error('An incremental layout needs the previous layout');
  const previous=previousDrawing(source), net=orderForSearch(makeNetwork(doc));
  if (net.relations) requirePossible(doc,undefined,net.relations);
  const written=(d:Pick<InputDocument,'links'>)=>{ const ids=linkIds(d as InputDocument); return new Map(d.links.map((l,i)=>[ids[i]!,JSON.stringify(linkContent(l))])); };
  const contents:Contents={now:written(doc),was:written(previousDocument(source))};
  try {
    // Without an edit the answer is the file itself, when it passes the check of a final layout and each link still has
    // its id: the topology of a file does not count the order of parallel links, which gives them their derived ids.
    if (sameTopology(JSON.parse(source).topology,doc) && [...contents.now].every(([id,text])=>contents.was.get(id)===text)) {
      const drawing=restoreAutoLayout(doc,source), replayed=snapshotNetwork(doc,drawing), {errors,metrics}=evaluateReplay(replayed,drawing);
      if (!errors.length) return incrementalSearch(doc,net,{engine:'general',variant:-1,strategy:'incremental',drawing,metrics},unchanged(replayed,drawing,contents));
    }
    const {candidate,report}=layoutIncrement(net,previous,contents);
    return incrementalSearch(doc,net,candidate,report);
  } catch (error) {
    if (!(error instanceof IncrementalLayoutError) || incremental===true || !incremental.allowFull) throw error;
    return full=>({...full,incremental:fullReport(net,previous,full.recommended.drawing,error.reasons,contents)});
  }
}

function incrementalSearch(doc:InputDocument,net:Network,recommended:Candidate,incremental:IncrementalReport):LayoutSearch {
  bindDrawing(recommended.drawing,doc);
  return {recommended,alternatives:[],refused:[],...(net.relations ? {placement:placementOutcomes(net.relations,recommended.drawing)} : {}),incremental};
}

export function autoLayout(doc:InputDocument, options:LayoutOptions={}):LayoutSearch {
  const step=increment(doc,options);
  if (typeof step==='function') return step(autoLayout(doc,{...options,incremental:undefined}));
  if (step) return step;
  const request=prepare(doc,options);
  const batches=request.jobs.map(searchFamily);
  const retry=retryJobs(request.jobs,batches).map(searchFamily);
  const loops=loopJobs(request.jobs,[...batches,...retry]);
  const {extra,finish}=select(request,batches,retry,loops,loops.map(searchFamily));
  const result=finish(extra.map(searchFamily));
  const check=previousPassage(request,options,result);
  if (!check) return result;
  try { return check.choose(autoLayout(doc,{...options,previous:undefined})); }
  catch (error) { return check.failed(error); }
}

/** Run independent families in local Node workers. Avoid nested workers
 * in callers that already parallelize a batch of whole sheets. */
export async function autoLayoutParallel(doc:InputDocument,options:LayoutOptions={}):Promise<LayoutSearch> {
  const step=increment(doc,options);
  if (typeof step==='function') return step(await autoLayoutParallel(doc,{...options,incremental:undefined}));
  if (step) return step;
  const request=prepare(doc,options);
  const batches=await runWorkers(request.jobs);
  const retry=await runWorkers(retryJobs(request.jobs,batches));
  const loops=loopJobs(request.jobs,[...batches,...retry]);
  const {extra,finish}=select(request,batches,retry,loops,await runWorkers(loops));
  const result=finish(extra.length ? await runWorkers(extra) : []);
  const check=previousPassage(request,options,result);
  if (!check) return result;
  try { return check.choose(await autoLayoutParallel(doc,{...options,previous:undefined})); }
  catch (error) { return check.failed(error); }
}

async function runWorkers(jobs:SearchJob[]) {
  const workers:Worker[]=[];
  try {
    return await Promise.all(jobs.map(job=>new Promise<SearchBatch>((resolve,reject)=>{
      // A file worker cannot inherit the caller's eval-only --input-type flag.
      const worker=new Worker(new URL('./search-worker.js',import.meta.url),{workerData:job,execArgv:[]});
      workers.push(worker);
      worker.once('message',resolve);
      worker.once('error',reject);
      worker.once('exit',code=>reject(new Error('Layout worker exited before returning a result ('+code+')')));
    })));
  } finally {
    await Promise.all(workers.map(worker=>worker.terminate()));
  }
}

/** A missed requirement gives the error its code; its text already names the statement and the measure. */
function invalid(prefix:string,errors:string[],advice='') {
  const message=prefix+errors.join('; ');
  return errors.some(isViolation) ? new PlacementError(VIOLATION,message+advice) : new Error(message);
}

/** Why a drawing is no valid snapshot of `doc`. A damaged structure gives one message, else the first difference from the
 * measured input gives one, else the rules of stage 5 list what they find: there one cause can have several messages. */
function snapshotErrors(doc:InputDocument,drawing:Drawing,sides:()=>DotSides):string[] {
  const damaged=shapeFault(drawing);
  if (damaged) return [damaged];
  const net=snapshotNetwork(doc,drawing), other=inputDifference(net,drawing);
  return other ? [other] : evaluateSnapshot(net,drawing,sides()).errors;
}

/** Write a drawing with its topology and digests. The side of each end on a frame is checked, except for an
 * unnamed end of a drawing that `restoreAutoLayout` returned and nothing changed (`isReplay`). */
export function saveAutoLayout(doc: InputDocument, drawing: Drawing): string {
  const errors = snapshotErrors(doc, drawing, () => isReplay(doc,drawing) ? 'replayed' : 'checked');
  if (errors.length) throw invalid('Cannot save invalid drawing: ',errors);
  // An empty relation list means none: the saved document omits it, as the readers do.
  const { placement, ...plain } = doc;
  const document = { ...(placement && !placement.length ? plain : doc), groups: omitEmptyGroupPorts(doc.groups) };
  return JSON.stringify({ portografLayout: 1, document, topology: topologyDigest(doc), geometry: digest(drawing), drawing }, null, 2) + '\n';
}

/** A reference is never restored or drawn. Its topology may differ from
 * the input, but its own geometry must still be intact and well formed. */
function previousDrawing(source: string): Drawing {
  const saved=JSON.parse(source);
  if(saved?.portografLayout!==1 || typeof saved.topology!=='string' ||
      !/^[0-9a-f]{64}$/.test(saved.topology) || !saved.drawing)
    throw new Error('Expected a previous Portograf layout snapshot, version 1');
  if(saved.geometry!==digest(saved.drawing))
    throw new Error('Previous geometry is damaged or modified');
  assertPreviousGeometry(saved.drawing);
  return saved.drawing;
}

/** The topology of a previous layout, read again from its text form: the topology digest says that it is the one that
 * the drawing shows. */
function previousDocument(source: string): InputDocument {
  const saved=JSON.parse(source), doc=saved.document && parseTopology(stringifyInput(saved.document));
  if(!doc || !sameTopology(saved.topology,doc)) throw new Error('The topology of the previous layout is damaged or modified');
  return doc;
}

/** Reuse the exact scene, never route or search while restoring. */
export function restoreAutoLayout(doc: InputDocument, source: string): Drawing {
  const saved = JSON.parse(source);
  if (saved?.portografLayout !== 1 || !saved.drawing) throw new Error('Incompatible saved layout. Regenerate from the original YAML with portograph layout map.yaml --output map.layout.json.');
  if (!sameTopology(saved.topology, doc)) throw topologyMismatch(saved.document,doc);
  if (saved.geometry !== digest(saved.drawing)) throw new Error('Saved geometry is damaged or modified');
  const errors = snapshotErrors(doc, saved.drawing, () => 'replayed');
  if (errors.length) throw invalid('Invalid saved geometry: ',errors,' Run portograph layout again.');
  rememberReplay(saved.drawing,saved.topology,saved.geometry);
  return bindDrawing(saved.drawing,doc);
}
