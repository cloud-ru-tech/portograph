import { frameEnds } from '../attachment.js';
import { haloParents } from './halo.js';
import { checkPlacement } from '../placement/measure.js';
import { eps, validBox as valid } from './box.js';
import { awayFromFace, centredPoints, endPoint, isOuterEnd, knownOuterEnds, leadTurn, leavesFace, reverses, takesOuterEnd, visiblePath, visibleTerminal, withoutMidpoints } from './terminal.js';
import { labelArea, validLabelRun } from './link-labels.js';
import { boxesOverlap } from '../geometry/rotated-box.js';
import { segmentHitsBox } from '../geometry/label-check.js';
import type { Box } from '../geometry/types.js';
import { center, onFace } from './place.js';
import { coversBend, expand } from './routing/labels.js';
import { cableWidth, clearance, mergedRun, sharePin, nearSegment, openBends, separateRuns, shallowSine, type Conflict } from './strokes.js';
import { bodyField, cableField, captionField, pinField } from './network-match.js';
import { nodeNameFits, portLinesFit, portNameFits } from './name-box.js';
import type { Body, Caption, Drawing, Network, Pin, Point, Rect, Scene, Terminal, Wire } from './types.js';

export { eps, shallowSine };
export const REFERENCE_ASPECT = 1.5;
export const OPEN_ASPECT_WEIGHT = 0.35;
const right = (a: Rect) => a.x + a.w;
const bottom = (a: Rect) => a.y + a.h;
const contains = (a: Rect, b: Rect) => b.x >= a.x - eps && b.y >= a.y - eps &&
  right(b) <= right(a) + eps && bottom(b) <= bottom(a) + eps;
const overlaps = (a: Rect, b: Rect) => right(a) > b.x + eps && right(b) > a.x + eps &&
  bottom(a) > b.y + eps && bottom(b) > a.y + eps;
const finite = (p: Point) => Number.isFinite(p.x) && Number.isFinite(p.y);
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const same = (a: Point, b: Point) => distance(a, b) < eps;
const equalLabel = (a?: Caption, b?: Caption) => captionField(a, b, 'caption') === undefined;

export function compose(net: Network, scene: Scene, links: Wire[]): Drawing {
  let x = Infinity, y = Infinity, maxX = -Infinity, maxY = -Infinity;
  function include(p: Point) {
    x = Math.min(x, p.x); y = Math.min(y, p.y);
    maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
  }
  function includeBox(r: Rect) { include(r); include({ x: right(r), y: bottom(r) }); }
  scene.items.forEach(includeBox);
  scene.pins.forEach(includeBox);
  for (const link of links) {
    link.points.forEach(include);
    if (link.labelBox) includeBox(link.labelBox);
  }
  const title = net.title;
  const w = Math.max(title?.w ?? 0, maxX - x) + 32;
  const top = y - (title ? title.h + 18 : 0);
  const titleBox = title && { x, y: top, w: title.w, h: title.h };
  return { ...scene, links, title, titleBox, canvas: { x: x - 16, y: top - 16, w, h: maxY - top + 32 } };
}

interface Segment { a: Point; b: Point; bend: boolean; id: string; index: number; width:number; minX: number; maxX: number; minY: number; maxY: number }

// A near miss at a turn can look like a junction. Measure the closest
// approach once per bend, including just beyond the end of another run.
function nearBend(s:Segment,t:Segment) {
  const p=s.a;
  if(p.x<t.minX-clearance || p.x>t.maxX+clearance ||
     p.y<t.minY-clearance || p.y>t.maxY+clearance)return false;
  return nearSegment(p,t.a,t.b);
}

// Clip against the open interior. Touching a corner is different from entering a body.
export function enters(s: Pick<Segment,'a'|'b'|'minX'|'maxX'|'minY'|'maxY'>, r: Rect): boolean {
  if (s.maxX <= r.x + eps || s.minX >= right(r) - eps || s.maxY <= r.y + eps || s.minY >= bottom(r) - eps) return false;
  const dx = s.b.x - s.a.x, dy = s.b.y - s.a.y;
  if (!dx || !dy) return true;
  const l = (r.x - s.a.x) / dx, h = (right(r) - s.a.x) / dx;
  const t = (r.y - s.a.y) / dy, b = (bottom(r) - s.a.y) / dy;
  return Math.max(0, Math.min(l,h), Math.min(t,b)) < Math.min(1, Math.max(l,h), Math.max(t,b)) - 1e-10;
}

function turn(a: Point, b: Point, c: Point) {
  return (b.x-a.x)*(c.y-a.y) - (b.y-a.y)*(c.x-a.x);
}

export function isBend(a:Point,b:Point,c:Point) {
  return !same(b,c) && Math.abs(turn(a,b,c))>eps;
}

/** A proper crossing returns its sine. Zero marks contact at a bend or a
 * shared run. Disjoint segments return undefined. */
export function crossingSine(a:Point,b:Point,c:Point,d:Point,add?:(shallow:boolean,sine:number)=>void,
  u=turn(a,b,c),v=turn(a,b,d)):number|undefined {
  // Match the stage 5 sweep when callers visit a pair in reverse.
  // For equal minima callers supply the segments in drawing order.
  if (Math.min(c.x,d.x)<Math.min(a.x,b.x)) return crossingSine(c,d,a,b,add);
  if (u*v>0) return;
  const p=turn(c,d,a), q=turn(c,d,b);
  if (p*q>0 || same(a,b) || same(c,d)) return;
  if (u*v<0 && p*q<0 && !(Math.abs(u)<eps && Math.abs(v)<eps)) {
    const x=distance(a,b), y=distance(c,d);
    const sine=Math.abs(u-v)/(x*y);
    add?.(sine<shallowSine,sine);
    return sine;
  }
  if (Math.max(a.x,b.x)>=Math.min(c.x,d.x) && Math.max(c.x,d.x)>=Math.min(a.x,b.x) &&
      Math.max(a.y,b.y)>=Math.min(c.y,d.y) && Math.max(c.y,d.y)>=Math.min(a.y,b.y)) return 0;
}

export interface Metrics {
  crossings: number;
  maxCrossingsPerLink: number;
  shallowCrossings: number;
  crowdedBends: number;
  traceTurns: number;
  bends: number;
  length: number;
  area: number;
  aspect: number;
  againstFlow: number;
  peerDistance: number;
  /** The cost of the missed preferred placement relations. Only on a sheet with a preference that its requirements permit. */
  placementCost?: number;
  refinementCost: number;
  cost: number;
}

export interface Evaluation { errors: string[]; metrics: Metrics }

/**
 * The measures of a drawing that the ranking reads, each a count or a size
 * where lower is better: every input of `cost` (stage 5), and the crowded
 * bends that `rankForRevision` and `rankCandidates` (ranking.ts) compare.
 * `aspectError` is the distance of the aspect from the authored
 * `sheet.aspect`, else from the reference 3:2 (a log ratio). `cost` reads
 * its inputs from here, so a guard that asks whether a drawing is "not
 * worse" compares these and no hand list (R1).
 */
export function rankedTerms(net: Pick<Network,'aspect'>, m: Omit<Metrics,'refinementCost'|'cost'>) {
  return {
    crossings:m.crossings, maxCrossingsPerLink:m.maxCrossingsPerLink, shallowCrossings:m.shallowCrossings,
    crowdedBends:m.crowdedBends, bends:m.bends, traceTurns:m.traceTurns, length:m.length, area:m.area,
    aspectError:Math.abs(Math.log(m.aspect/(net.aspect??REFERENCE_ASPECT))), againstFlow:m.againstFlow,
    peerDistance:m.peerDistance, placementCost:m.placementCost??0,
  };
}
export type RankedTerm = keyof ReturnType<typeof rankedTerms>;

// Keep the length scale and crossing weight common to scoring and revisions.
export const crossingWeight = 5;
/** The cost of one missed preferred placement relation. The owner chose it from pairs of drawings (ADR-0031). */
export const missWeight = 2;
export function sizeUnit(net: Network) {
  const nodes=net.items.filter(b=>b.kind!=='group');
  const ink=nodes.reduce((n,b)=>n+b.w*b.h,0) + net.pins.reduce((n,p)=>n+p.w*p.h,0);
  return Math.max(1,Math.sqrt(ink/Math.max(1,nodes.length)));
}

/** Separate hard-to-follow crossings first. The same cable retains its
 * colour throughout, including in an editable export and in saved layouts. */
type Neighbors = Map<string, Map<string, number>>;
function assignTraces(drawing: Drawing, adjacency: Neighbors) {
  const byId=new Map(drawing.links.map(l=>[l.id,l]));
  for(const [id,neighbors] of [...adjacency].sort((a,b)=>b[1].size-a[1].size)){
    const penalty=[0,0,0,0,0,0];
    for(const [other,weight] of neighbors){
      const i=byId.get(other)!.trace;
      if(i!==undefined) penalty[i]=penalty[i]!+weight;
    }
    byId.get(id)!.trace=penalty.indexOf(Math.min(...penalty));
  }
}

/** The trace colours that `assignTraces` gives the links of `drawing` from no colours, in
 * link order (undefined for a drawing that fails a check). The end correction compares
 * them before and after a move: a move that would change a colour is refused (R1). */
export function traceColours(net: Network, drawing: Drawing): (number|undefined)[] {
  const links=drawing.links.map(l=>{ const copy={...l}; delete copy.trace; return copy; });
  const copy={...drawing,links}, adjacency: Neighbors=new Map();
  if (!inspect(net,copy,adjacency).errors.length) assignTraces(copy,adjacency);
  return links.map(l=>l.trace);
}

/** Compare the final geometry with the independent topology, including extra or
 * missing records. */
export function evaluate(net: Network, drawing: Drawing): Evaluation {
  return inspect(net,drawing);
}

/** The crowded bends of a drawing (`Metrics.crowdedBends`): the link and
 * the point of each. The one definition of a crowded bend (`checkBend`). */
export function crowdedBends(net: Network, drawing: Drawing): {id:string; at:Point}[] {
  const found: {id:string; at:Point}[] = [];
  inspect(net, drawing, undefined, undefined, undefined, 'strict', found);
  return found;
}

/** Earlier snapshots allowed labels over their own turns. Keep their geometry
 * intact on replay and re-save without relaxing checks for new candidates. */
export function evaluateSnapshot(net: Network, drawing: Drawing, sides: DotSides = 'checked'): Evaluation {
  return inspect(net, drawing, undefined, undefined, undefined, 'snapshot', undefined, sides);
}

/** Each rule of a new drawing, except the side of an unnamed group end. Only for a drawing that a
 * restore returned unchanged (`isReplay`, replayed.ts). */
export function evaluateReplay(net: Network, drawing: Drawing): Evaluation {
  return inspect(net, drawing, undefined, undefined, undefined, 'strict', undefined, 'replayed');
}

/** Whether the side of an unnamed group end is checked. `replayed`: the drawing is the content of a saved
 * file, and the versions before this check drew such an end on either side of its frame. */
export type DotSides = 'checked' | 'replayed';

/** Whether a run of a polyline has a point in the open box `r`. Exact: the caller applies its tolerance
 * to `r`, one time. */
export function polylineMeets(points: readonly Point[], r: Rect) {
  return points.some((v,i)=>{
    const u=points[i-1];
    if (!u) return false;
    let from=0, to=1;
    for (const [a,b,lo,hi] of [[u.x,v.x,r.x,right(r)],[u.y,v.y,r.y,bottom(r)]] as const) {
      if (a===b) { if (a<=lo || a>=hi) return false; continue; }
      const s=(lo-a)/(b-a), t=(hi-a)/(b-a);
      from=Math.max(from,Math.min(s,t)); to=Math.min(to,Math.max(s,t));
    }
    return from<to;
  });
}

/** An end on the frame of G leaves to its side (`attachment.ts`), and its link stays on that side of
 * G along the whole route: an inward link never leaves G, and an outward link never enters it. The
 * frame of an end is the only frame that this reads; a link may cross each other frame. So a link
 * between two ends on one frame stays inside, and a link from a nested frame to its parent runs
 * between the two frames.
 *
 * Departure. Take the visible path of the link, as the exports draw it (`visiblePath`), and walk it from
 * the end. Points in the middle of a straight run do not count; they go before the name box clips the path
 * (`withoutMidpoints`). Points within `eps` of the start of the path repeat it and do not count. The end
 * point of the first straight run must lie on the side of the end, more than `eps` from the frame line,
 * which is the side of the body that holds the port. The stored start point is not read: it can stand up
 * to `eps` off the line. A run that ends within `eps` of the line, or on the other side, is a wrong
 * departure. What the name box hides does not count, in either direction. A dot has no box, so its visible
 * path is the stored path.
 *
 * Crossing. The whole stored route, hidden parts too: at most `eps` over the line is a touch, and more is a
 * crossing.
 *
 * `replayed` excuses an unnamed end alone. A named group port is checked always: no version before this
 * check has one. */
function checkFrameSides(wire: Wire, ends: readonly [Pin, Pin], sides: ReturnType<typeof frameEnds>,
  terminals: Map<string,Terminal>, bodies: Map<string,Body>, dots: DotSides, fail: (message: string) => void) {
  for (const end of [0,1] as const) {
    const pin=ends[end], other=ends[1-end]!;
    if (!sides.onFrame(pin) || (dots==='replayed' && pin.kind==='frame')) continue;
    const t=terminals.get(pin.id), frame=bodies.get(pin.owner);
    if (!t || !frame) continue; // Already refused by name as a missing port or body.
    const inward=sides.inward(pin,other), points=wire.points;
    const seen=visiblePath(withoutMidpoints(points),visibleTerminal(terminals.get(wire.from)!),visibleTerminal(terminals.get(wire.to)!),wire);
    if (end) seen.reverse();
    // Drop repeats of the start alone, so the end of the first run always stays.
    const start=seen[0]!, next=seen.findIndex(p=>!same(p,start));
    const reached=next<0 ? start : leadTurn([start,...seen.slice(next)])?.[1] ?? seen.at(-1)!;
    // The far edge of the frame line. Compare places: the difference of two places near `eps` rounds.
    const shift=inward ? -eps : eps;
    const limit={x:t.side==='E' ? right(frame)+shift : frame.x-shift,y:t.side==='S' ? bottom(frame)+shift : frame.y-shift};
    const away=awayFromFace(t,limit,reached);
    if (!(inward ? away<0 : away>0)) {
      fail('Link '+wire.id+' leaves '+pin.id+' to the wrong side of the frame of '+pin.owner);
    } else if (inward ? !points.every(p=>contains(frame,{...p,w:0,h:0})) : polylineMeets(points,expand(frame,-eps))) {
      fail('Link '+wire.id+' crosses the frame of its own end on '+pin.owner);
    }
  }
}

/** Intermediate routing score only. Refinement can replace entire runs.
 * Every candidate still goes through finishDrawing before it can rank. */
export function scoreRoutes(net:Network,drawing:Drawing):Evaluation {
  return inspect(net,drawing,undefined,'draft');
}

/** For new drawings only. Restoring a saved drawing keeps its exact inks. */
export function finishDrawing(net: Network, drawing: Drawing, repair=false): Evaluation {
  const adjacency: Neighbors = new Map();
  const conflicts: Conflict[] | undefined=repair ? [] : undefined;
  const close: Conflict[] | undefined=repair ? [] : undefined;
  let result = inspect(net, drawing, adjacency, conflicts, close);
  if(conflicts?.length && !result.errors.length) {
    separateRuns(drawing,conflicts);
    adjacency.clear();
    close!.length=0;
    result=inspect(net,drawing,adjacency,undefined,close);
  }
  if(close?.length && !result.errors.length) {
    const moved=openBends(drawing,close);
    if(moved.size) {
      const neighbors:Neighbors=new Map();
      const next=inspect(net,drawing,neighbors);
      const a=result.metrics, b=next.metrics;
      if(!next.errors.length && b.crowdedBends<a.crowdedBends && b.crossings<=a.crossings &&
         b.shallowCrossings<=a.shallowCrossings && b.maxCrossingsPerLink<=a.maxCrossingsPerLink &&
         b.bends<=a.bends && b.length<=a.length) {
        assignTraces(drawing,neighbors);
        return next;
      }
      for(const [wire,points] of moved) wire.points=points;
    }
  }
  if (!result.errors.length) assignTraces(drawing, adjacency);
  return result;
}

/** Whole-drawing inspections so far in this process (R4): every stage 5
 * check (`evaluate`, `finishDrawing`, `crowdedBends`, snapshots and route
 * scores) counts once here, at the one owner of the check. A pass reads the
 * difference before and after its work; the count never changes a drawing. */
let inspections=0;
export function inspectionCount() {
  return inspections;
}

function inspect(net: Network, drawing: Drawing, adjacency?: Neighbors, conflicts?: Conflict[]|'draft', close?: Conflict[], mode: 'strict'|'snapshot' = 'strict', crowdedAt?: {id:string; at:Point}[], dots: DotSides = 'checked'): Evaluation {
  inspections++;
  const { items, links, pins, canvas } = drawing;
  const errors = new Set<string>();
  function fail(message: string) { if (errors.size < 20) errors.add(message); }
  const bodies = new Map(items.map(b => [b.id,b])), terminals = new Map(pins.map(p => [p.id,p]));
  const cables = new Map(links.map(l => [l.id,l]));
  if (items.length !== net.items.length || bodies.size !== items.length) fail('Wrong number of distinct nodes or groups');
  if (links.length !== net.links.length || cables.size !== links.length) fail('Wrong number of distinct links');
  if (pins.length !== net.pins.length || terminals.size !== pins.length) fail('Wrong number of distinct ports');
  if (!valid(canvas)) fail('Invalid canvas');
  const blocks: { r: Rect; area?: Box; id: string; halo?: true; kind: 'port'|'node'|'text'|'link' }[] = [];
  function caption(c: Caption | undefined, r: Rect | undefined, id: string, parent: Rect = canvas) {
    if (!c && !r) return;
    if (!c || !r || !valid(r) || !contains(parent,r) || r.w + eps < c.w || r.h + eps < c.h) fail('Invalid label box for ' + id);
  }
  if (!equalLabel(net.title, drawing.title)) fail('Changed sheet title');
  caption(net.title,drawing.titleBox,'sheet');
  if (drawing.titleBox) blocks.push({r:drawing.titleBox,id:'sheet',kind:'text'});
  for (const item of net.items) {
    const b = bodies.get(item.id);
    if (!b || !valid(b) || !contains(canvas,b) || bodyField(item,b) ||
        (b.titleHalo!==undefined && (item.kind!=='group' || b.titleHalo!==true))) { fail('Missing or invalid body ' + item.id); continue; }
    caption(item.title,b.titleBox,item.id,b);
    if (item.kind === 'node' && !nodeNameFits(b,eps)) fail('Name of node ' + item.id + ' does not fit its box');
    if (item.parent && (!bodies.has(item.parent) || !contains(bodies.get(item.parent)!,b))) fail('Broken nesting for ' + item.id);
    if (item.kind !== 'group') blocks.push({r:b,id:b.id,kind:'node'});
    else blocks.push({r:b.titleBox,id:b.id,kind:'text',halo:b.titleHalo});
  }
  // Sibling separation and containment imply separation of entire subtrees.
  for (let i=0; i<items.length; i++) for (let j=0; j<i; j++) {
    const a=items[i]!, b=items[j]!;
    if (a.parent === b.parent && overlaps(a,b)) fail('Overlapping bodies ' + a.id + ' and ' + b.id);
  }
  const frames=items.filter(b=>b.kind==='group');
  const sides=frameEnds(net.items);
  const expectedPins=new Map(net.pins.map(p=>[p.id,p])), expectedItems=new Map(net.items.map(b=>[b.id,b]));
  const expectedOwner=(t:Terminal)=>expectedItems.get(expectedPins.get(t.id)?.owner ?? '');
  for (const expected of net.pins) {
    const p = terminals.get(expected.id), b = bodies.get(expected.owner);
    if (!p || !b || !valid(p) || pinField(expected,p) || !contains(canvas,p)) {
      fail('Missing or invalid port ' + expected.id); continue;
    }
    // The boxes agree with the network. Measure the text too: a network can hold a size that is too small (R5).
    if (!portNameFits(p,eps)) fail('Name of port ' + p.id + ' does not fit its box');
    if (!portLinesFit(p,eps)) fail('Lines of port ' + p.id + ' leave its box');
    const {x} = center(p);
    if (!onFace(p,b,eps)) fail('Detached port ' + p.id);
    if (b.mesh && (x < b.titleBox.x + b.titleBox.w + 6 || (p.side !== 'N' && p.side !== 'S')))
      fail('Invalid bus joint ' + p.id);
    if (overlaps(p,b.titleBox)) fail('Port obscures name ' + p.id);
    if (b.parent && (!bodies.has(b.parent) || !contains(bodies.get(b.parent)!,p))) fail('Port outside frame ' + p.id);
    // A pin contained by its parent can still protrude into a sibling frame.
    // Ancestors contain the parent and disjoint subtrees cannot reach it.
    for (const f of frames) if (f!==b && f.parent===b.parent && overlaps(p,f))
      fail('Port ' + p.id + ' overlaps unrelated frame ' + f.id);
    // The inner half of a box on a frame stands inside its group, where a child frame can be (ADR-0033). An old
    // drawing with a dot replays as it is, like its direction.
    if (b.kind==='group' && !(dots==='replayed' && expected.kind==='frame')) for (const f of frames) if (f.parent===b.id && overlaps(p,f))
      fail('Port ' + p.id + ' overlaps the frame of ' + f.id + ' in its own group');
    blocks.push({r:p,id:p.id,kind:'port'});
  }
  // Bodies and terminals are known here. Each preference that the requirements permit and the drawing misses costs the same,
  // however far it misses.
  let placementCost: number | undefined;
  if (net.relations) {
    const {preferences}=net.relations, {errors:wrong,held}=checkPlacement(net.relations,drawing);
    // Add every missed requirement, also past the limit above: the search counts each statement from these errors.
    for (const error of wrong) errors.add(error);
    if (preferences.length) placementCost=missWeight*(preferences.length-held.length);
  }
  let length=0, bends=0, crossings=0, shallowCrossings=0, againstFlow=0;
  const load=new Map<string,number>(), turns=new Map<string,number>();
  const segments: Segment[]=[];
  const crowded=new Set<Segment>();
  // The nodes where a segment of a link starts or ends. For a bend (`bent`)
  // only a node that the bend stands beside counts: its first bend off a
  // node, within `clearance` of the node box on both axes (where the detour
  // graph turns round a node corner). For a plain segment, the node at its
  // first or last point.
  const ends=(g:Segment,bent:boolean)=>{
    const w=cables.get(g.id), n=w?.points.length ?? 0, at:string[]=[];
    // A bend stands at g.a: the first bend off the start node when g.index
    // is 2, the last bend before the end node when g.index is n-1. A plain
    // segment touches the start node at index 1 and the end node at n-1.
    const start=bent ? g.index===2 : g.index===1, end=g.index===n-1;
    for (const [hit,id] of [[start,w?.from],[end,w?.to]] as const) {
      const body=hit && id!==undefined ? bodies.get(terminals.get(id)?.owner ?? '') : undefined;
      if (body?.kind!=='node') continue;
      if (bent && !contains(expand(body,clearance),{...g.a,w:0,h:0})) continue;
      at.push(body.id);
    }
    return at;
  };
  // Links of one node converge where they leave it: the first bend of a link
  // beside its node is not crowded by the segment of another link that
  // leaves the same node there (its end segment at that node). Every other
  // nearness of a bend to a link counts.
  const leaving=(s:Segment,t:Segment)=>{
    const near=ends(t,false);
    return near.length>0 && ends(s,true).some(id=>near.includes(id));
  };
  const checkBend=(s:Segment,t:Segment)=>{
    if(!s.bend || !nearBend(s,t) || leaving(s,t)) return;
    if(crowdedAt && !crowded.has(s)) crowdedAt.push({id:s.id,at:s.a});
    crowded.add(s);
    if(close && close.length<64 && s.width && t.width) close.push([s,t]);
  };
  for (const l of net.links) {
    const wire = cables.get(l.id), a = terminals.get(l.from), b = terminals.get(l.to);
    if (!a || !b || !wire || wire.from !== l.from || wire.to !== l.to ||
        cableField(l, wire, mode === 'snapshot') || wire.points.length<2 ||
        !wire.points.every(p=>finite(p)&&contains(canvas,{...p,w:0,h:0})) || !knownOuterEnds(wire.outerEnds) ||
        // An outer end needs a named port of a node with one link in the topology itself (R5): a
        // drawing that drops the fan of a shared port does not make it single.
        (isOuterEnd(wire,0) && !(takesOuterEnd(a,expectedOwner(a)) && takesOuterEnd(expectedPins.get(a.id),expectedOwner(a)))) ||
        (isOuterEnd(wire,1) && !(takesOuterEnd(b,expectedOwner(b)) && takesOuterEnd(expectedPins.get(b.id),expectedOwner(b)))) ||
        !same(wire.points[0]!,endPoint(a,wire,0)) || !same(wire.points.at(-1)!,endPoint(b,wire,1))) {
      fail('Missing or misattached link ' + l.id); continue;
    }
    // An outer end (terminal.ts) is ink from the edge of the name: its first run
    // leaves the face outward and does not turn back within a short lead.
    if (wire.outerEnds) for (const [end,t,z] of [[0,a,wire.points],[1,b,[...wire.points].reverse()]] as const) {
      if (!isOuterEnd(wire,end)) continue;
      if (!leavesFace(t,z[0]!,z[1]!)) fail('Link '+l.id+' must leave the outer edge of port '+t.id);
      // The lead runs to the first turn that the ink shows: a point in the middle of a
      // straight run does not shorten it.
      const lead=leadTurn(z);
      if (lead && reverses(...lead)) fail('Link '+l.id+' reverses within its lead from port '+t.id);
      // The ink starts on the edge of the name and never runs inside it.
      const box=visibleTerminal(t);
      for (let i=1;i<z.length;i++) {
        const u=z[i-1]!, v=z[i]!;
        if (enters({a:u,b:v,minX:Math.min(u.x,v.x),maxX:Math.max(u.x,v.x),minY:Math.min(u.y,v.y),maxY:Math.max(u.y,v.y)},box)) {
          fail('Link '+l.id+' enters the name of port '+t.id); break;
        }
      }
    }
    checkFrameSides(wire,[expectedPins.get(l.from)!,expectedPins.get(l.to)!],sides,terminals,bodies,dots,fail);
    if (wire.labelSegment!==undefined) {
      const area=labelArea(wire);
      if (!area || !wire.labelBox || !valid(wire.labelBox) || !contains(canvas,wire.labelBox) || !validLabelRun(wire,area))
        fail('Invalid label segment for ' + l.id);
      else blocks.push({r:wire.labelBox,area,id:l.id,kind:'link'});
    } else {
      caption(l.label,wire.labelBox,l.id);
    }
    if (wire.labelBox && wire.labelSegment===undefined) {
      if (mode !== 'snapshot' && coversBend(wire.labelBox, wire.points)) fail('Label covers a bend of link ' + l.id);
      blocks.push({r:wire.labelBox,id:l.id,kind:'link'});
    }
    if (net.flow) {
      const from=center(a), to=center(b);
      const delta = { TB:to.y-from.y, BT:from.y-to.y, LR:to.x-from.x, RL:from.x-to.x };
      if (delta[net.flow] <= eps) againstFlow++;
    }
    const points=wire.points;
    // Length runs between terminal centres: an outer end counts from its
    // terminal centre, so the end correction does not change the length.
    const centred=centredPoints(wire,a,b);
    for (let i=1;i<centred.length;i++) length+=distance(centred[i-1]!,centred[i]!)*(l.primary ? 1.5 : 1);
    // The last point before `u` that differs from it. With `points[i-2]`, a turn at a repeated point would be no bend.
    let prior: Point|undefined;
    for (let i=1;i<points.length;i++){
      const u=points[i-1]!, v=points[i]!;
      if (same(u,v)) continue;
      const bend=prior!==undefined && isBend(prior,u,v);
      prior=u;
      if (bend) {
        bends++;
        if (i>2 && i<points.length-1) turns.set(l.id,(turns.get(l.id)??0)+1);
      }
      // The centre-to-lane fan inside a shared port is covered by its
      // box in SVG and clipped away in draw.io. Keep checking its geometry.
      // An outer end starts its ink on the edge of the name: nothing is hidden.
      const hidden=(i===1 && !isOuterEnd(wire,0) && contains(a,{...v,w:0,h:0})) ||
        (i===points.length-1 && !isOuterEnd(wire,1) && contains(b,{...u,w:0,h:0}));
      segments.push({a:u,b:v,bend,id:l.id,index:i,width:hidden?0:cableWidth(l.primary),
        minX:Math.min(u.x,v.x),maxX:Math.max(u.x,v.x),minY:Math.min(u.y,v.y),maxY:Math.max(u.y,v.y)});
    }
    if (points.every(p=>same(p,points[0]!))) fail('Zero-length link ' + l.id);
  }
  for (let i=0;i<blocks.length;i++) {
    const a=blocks[i]!;
    for (let j=0;j<i;j++){
      const b=blocks[j]!;
      if (!overlaps(a.r,b.r)) continue;
      if ((a.area || b.area) && !boxesOverlap(a.area??a.r,b.area??b.r)) continue;
      if (a.kind==='port' && b.kind==='node' && terminals.get(a.id)?.owner===b.id) continue;
      fail('Collision between ' + a.id + ' and ' + b.id);
    }
  }
  segments.sort((a,b)=>a.minX-b.minX);
  let parents: ReturnType<typeof haloParents> | undefined;
  for (let i=0;i<segments.length;i++){
    const s=segments[i]!, link=cables.get(s.id)!;
    for (const block of blocks) {
      if (!enters(s,block.r)) continue;
      if (block.kind==='port' && (block.id===link.from||block.id===link.to)) continue;
      if (block.kind==='link' && block.id===link.id &&
          (!block.area || s.index===link.labelSegment!+1)) continue;
      // Only a single straight segment can pass behind a haloed group title,
      // and only where every export can paint the title above it (halo.ts).
      // Sheet titles, link labels, terminals, nodes and box collisions stay solid.
      if (link.points.length===2 && block.halo===true && (parents??=haloParents(drawing)).get(link.id)) continue;
      if (block.area && !segmentHitsBox([s.a.x,s.a.y],[s.b.x,s.b.y],block.area)) continue;
      fail('Link ' + s.id + ' crosses ' + block.kind + ' ' + block.id);
    }
    for (let j=i+1;j<segments.length;j++){
      const t=segments[j]!;
      if (t.minX>s.maxX+clearance) break;
      const ink=(s.width+t.width)/2;
      if (conflicts!=='draft' && s.width && t.width && s.id!==t.id &&
          t.minX<=s.maxX+ink && t.maxY>=s.minY-ink && t.minY<=s.maxY+ink &&
          mergedRun(s.a,s.b,t.a,t.b,ink, mode!=='snapshot' && sharePin(link,cables.get(t.id)!))) {
        // Only a new candidate gets one bounded repair pass. Saved
        // drawings and the recheck always report the actual conflict.
        if (conflicts && conflicts.length<64) conflicts.push([s,t]);
        else fail('Overlapping cable strokes ' + s.id + ' and ' + t.id);
        continue;
      }
      if (s.id!==t.id && (s.bend || t.bend) && t.maxY>=s.minY-clearance && t.minY<=s.maxY+clearance) {
        checkBend(s,t);
        checkBend(t,s);
      }
      if (t.minX>s.maxX+eps) continue;
      if (t.maxY<s.minY-eps||t.minY>s.maxY+eps) continue;
      const p=turn(s.a,s.b,t.a), q=turn(s.a,s.b,t.b);
      const sine=crossingSine(s.a,s.b,t.a,t.b,undefined,p,q);
      if (Math.abs(p)<eps && Math.abs(q)<eps) {
        const overlap=Math.max(Math.min(s.maxX,t.maxX)-t.minX,Math.min(s.maxY,t.maxY)-Math.max(s.minY,t.minY));
        if (overlap>eps) fail('Overlapping cable segments ' + s.id + ' and ' + t.id);
      } else if (sine) {
        if (s.id===t.id) fail('Self-crossing cable ' + s.id);
        else {
          crossings++;
          if (sine<shallowSine) shallowCrossings++;
          // Primary and ordinary cables have disjoint palettes.
          if (adjacency && link.primary === cables.get(t.id)!.primary) {
            // Inverse sine of crossing angle, capped near parallel.
            const weight=Math.min(100,1/sine);
            for(const [a,b] of [[s,t],[t,s]] as const) {
              let neighbors=adjacency.get(a.id);
              if(!neighbors) adjacency.set(a.id,neighbors=new Map());
              neighbors.set(b.id,(neighbors.get(b.id)??0)+weight);
            }
          }
          load.set(s.id,(load.get(s.id)??0)+1);
          load.set(t.id,(load.get(t.id)??0)+1);
        }
      } else if (s.id!==t.id && p*q<=0 && turn(t.a,t.b,s.a)*turn(t.a,t.b,s.b)<=0) {
        // A T or L junction at a bend can make two cables look connected.
        // Only a common port may join them.
        const other=cables.get(t.id)!;
        const shared=[link.from,link.to].some(id=>(other.from===id||other.to===id) &&
          [s.a,s.b].some(a=>same(a,center(terminals.get(id)!)) && (same(a,t.a)||same(a,t.b))));
        if(!shared) fail('Ambiguous cable junction ' + s.id + ' and ' + t.id);
      }
    }
  }
  const area=canvas.w*canvas.h, aspect=canvas.w/canvas.h;
  const count=Math.max(1,links.length);
  // Use one size reference for every candidate. A bloated node should
  // not make the surrounding routes and white space appear shorter.
  const unit=sizeUnit(net);
  let peerDistance=0;
  for (const set of net.peers) {
    const points=set.flatMap(id=>bodies.has(id)?[center(bodies.get(id)!)]:[]);
    for (let i=1;i<points.length;i++) peerDistance+=distance(points[i-1]!,points[i]!)/unit;
  }
  // Continuous, dimensionless preferences. Reduce the influence of inevitable
  // crossings in dense graphs, keep compactness and readable routes competitive.
  // Following a straight run across many wires is easier than reacquiring
  // the strand after each turn. Ignore the two turns at the port leads.
  let traceTurns=0;
  for (const [id,n] of turns) traceTurns+=n*Math.log1p(load.get(id)??0);
  let maxCrossingsPerLink=0;
  for (const n of load.values()) maxCrossingsPerLink=Math.max(maxCrossingsPerLink,n);
  const crowdedBends=crowded.size;
  const t=rankedTerms(net,{crossings,maxCrossingsPerLink,shallowCrossings,crowdedBends,traceTurns,bends,length,area,aspect,againstFlow,peerDistance,placementCost});
  const refinementCost = Math.log1p(t.crossings/count)*crossingWeight + Math.log1p(t.shallowCrossings/count)*2.5
    + (t.bends*0.28+t.traceTurns*0.45)/count + Math.log1p(t.length/(count*unit))
    + Math.log1p(t.area/(items.length*unit*unit)) + t.aspectError*(net.aspect?1:OPEN_ASPECT_WEIGHT)
    + t.againstFlow/count + t.peerDistance/Math.max(1,items.length) + t.placementCost;
  // The peak load can move to another cable during refinement. Apply it
  // to the final comparison after crowded routes have been reconsidered.
  const cost=refinementCost+Math.log1p(t.maxCrossingsPerLink/8);
  if (!Number.isFinite(cost)) fail('Invalid layout metrics');
  return {errors:[...errors],metrics:{crossings,maxCrossingsPerLink,shallowCrossings,crowdedBends,traceTurns,bends,length,area,aspect,againstFlow,peerDistance,...(placementCost===undefined ? {} : {placementCost}),refinementCost,cost}};
}
