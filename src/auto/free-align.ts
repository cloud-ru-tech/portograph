import { blocked, chordHalos, companionCrossings, level, turnable, turnTitle } from './direct-lines.js';
import { keepsClearance, keepsFanTraces } from './detour.js';
import { detourScene } from './detour-scene.js';
import { haloArea } from './end-exit.js';
import { closeRuns, preservesGaps } from './end-shape.js';
import { compose, evaluate, finishDrawing, rankedTerms, type Evaluation, type Metrics, type RankedTerm } from './evaluate.js';
import { keepsApart, keepsPortExits, visibleBends } from './port-lines.js';
import { keepsPreferences } from './preferences.js';
import { foreignPairs } from './foreign-turn.js';
import { frameRoom, keepsFramePlace, separation } from './frames.js';
import { GAP } from './grid/layout.js';
import { alignLinkLabels, keepsLabelBorders, labelArea, labelHolds, labelScene } from './link-labels.js';
import { rankCandidates, type Candidate } from './ranking.js';
import { smoothCables } from './smooth.js';
import { stabilityCost } from './stability.js';
import { cableWidth } from './strokes.js';
import { visiblePath, visibleTerminal } from './terminal.js';
import { segmentBoxGap } from '../geometry/segment-box.js';
import type { Box } from '../geometry/types.js';
import type { Body, Drawing, Face, Network, Point, Rect, Terminal, Wire } from './types.js';

/** Why a free-alignment copy was not taken, by its first failed guard. */
export type FreeAlignRefusal =
  | 'outerEnds' | 'route' | 'tilt' | 'fewer' | 'canvas' | 'frame' | 'gap' | 'blocked' | 'labels'
  | 'caption' | 'foreign' | 'companion' | 'clearance' | 'turns' | 'closeRun' | 'text' | 'check'
  | 'stability' | 'preference' | RankedTerm;

export interface FreeAlignWork {
  /** The bound on the copies of the round: four rigid slides for each link (its two end nodes
   * and their two frames) and one pitch copy for each group. `tried` never exceeds it. */
  bound: number;
  /** Copies proposed. */
  tried: number;
  /** Copies built again with a group title on its other ledge, at most one for each copy
   * that `tried` counts (`text`). */
  variants: number;
  /** Whole-drawing checks (stage 5, `evaluate` or `finishDrawing`): one of the recommended
   * drawing and one for each copy that passed every geometric guard; at most `1 + tried`. */
  checks: number;
  /** Copies that passed every guard. */
  accepted: number;
  /** Diagonal chords of the recommended drawing before and after the pass. */
  before: number;
  after: number;
  refused: Partial<Record<FreeAlignRefusal,number>>;
}

type Axis='x'|'y';
export interface Proposal { block:Body; members:Body[]; axis:Axis; moves:Map<string,number> }

const opposite={N:'S',S:'N',W:'E',E:'W'} as const;
const axisOf=(side:Face):Axis=>side==='N' || side==='S' ? 'x' : 'y';
export const slid=<T extends Point>(p:T,axis:Axis,delta:number):T=>({...p,[axis]:p[axis]+delta});
// Coordinates that agree up to float noise (as `smooth.ts` reads a turn), px.
const same=1e-5;

/** A chord whose ends differ by `level` (1 px, `direct-lines.ts`) or more on both axes. Below
 * that on one axis it reads as level or vertical, the tolerance of direct lines. */
export function diagonal(w:Wire) {
  if(w.points.length!==2) return false;
  const [a,b]=w.points;
  return Math.min(Math.abs(a!.x-b!.x),Math.abs(a!.y-b!.y))>=level;
}

/** The copies to try, in the order of the bodies and then of the links of the drawing. A
 * block is a node, or a frame whose children are all nodes and that no link ends on. It
 * qualifies when every link between it and the rest of the drawing is a chord that leaves one
 * side of it and arrives at the opposite face of its other end. Each distinct offset of a
 * diagonal chord gives one rigid slide along that side (the whole frame, idle children too).
 * A frame whose linked members each have one offset also gets one copy where each linked
 * member takes its own offset and each idle (unlinked) member keeps its place, when that
 * differs from no move and from every rigid slide (a change of pitch). */
export function* proposals(d:Drawing):Generator<Proposal> {
  const pins=new Map(d.pins.map(p=>[p.id,p]));
  for(const block of d.items) {
    const group=block.kind==='group';
    const members=group ? d.items.filter(b=>b.parent===block.id) : [block];
    // A frame with no children has no link to leave it and gives no copy below.
    if(members.some(b=>b.kind!=='node') || (group && d.pins.some(p=>p.owner===block.id))) continue;
    const ids=new Set(members.map(b=>b.id));
    const offsets=new Map<string,Set<number>>();
    const shifts=new Set<number>();
    let side:Face|undefined,eligible=true;
    for(const w of d.links) {
      const a=pins.get(w.from)!,b=pins.get(w.to)!;
      if(ids.has(a.owner)===ids.has(b.owner)) continue;
      const [own,peer,start,end]=ids.has(a.owner) ? [a,b,w.points[0]!,w.points.at(-1)!] : [b,a,w.points.at(-1)!,w.points[0]!];
      if(w.points.length!==2 || peer.side!==opposite[own.side] || (side && side!==own.side)) { eligible=false; break; }
      side=own.side;
      const axis=axisOf(side),delta=end[axis]-start[axis];
      const set=offsets.get(own.owner)??new Set<number>();
      set.add(delta);
      offsets.set(own.owner,set);
      if(diagonal(w)) shifts.add(delta);
    }
    // No diagonal chord at the boundary: no copy can remove one (and `side` is set).
    if(!eligible || !shifts.size) continue;
    const axis=axisOf(side!);
    for(const delta of shifts) yield {block,members,axis,moves:new Map(members.map(b=>[b.id,delta]))};
    const linked=members.filter(b=>offsets.has(b.id));
    if(group && linked.every(b=>offsets.get(b.id)!.size===1)) {
      const moves=new Map(members.map(b=>[b.id,offsets.has(b.id) ? [...offsets.get(b.id)!][0]! : 0]));
      if(new Set(moves.values()).size>1) yield {block,members,axis,moves};
    }
  }
}

/** The last tie-break between two copies: block geometry and moves, never an id (R3). */
function geometryKey({block,members,axis,moves}:Proposal) {
  const placed=[...members].sort((a,b)=>a.y-b.y || a.x-b.x);
  return [block.x,block.y,block.w,block.h,axis==='x'?0:1,...placed.map(b=>moves.get(b.id)!)];
}
export function compareKeys(a:number[],b:number[]) {
  for(let i=0;i<Math.max(a.length,b.length);i++) if((a[i]??-Infinity)!==(b[i]??-Infinity)) return (a[i]??-Infinity)-(b[i]??-Infinity);
  return 0;
}

/** Whether the padded `extent` of a copy stays inside `canvas` on all four sides. */
export function insideCanvas(extent:Rect,canvas:Rect) {
  return extent.x>=canvas.x && extent.y>=canvas.y && extent.x+extent.w<=canvas.x+canvas.w && extent.y+extent.h<=canvas.y+canvas.h;
}

/** The painted text that a cable stroke may not newly meet, by owner: link captions
 * (`labelArea`), group titles and their painted halos (`haloArea`), the sheet title and the
 * names of named ports. */
function textRegions(d:Drawing) {
  const regions=new Map<string,Box>();
  for(const w of d.links) if(w.labelBox) regions.set('caption:'+w.id,labelArea(w)??w.labelBox);
  for(const b of d.items) if(b.kind==='group' && b.title.text) {
    regions.set('title:'+b.id,b.titleBox);
    const halo=haloArea(b);
    if(halo) regions.set('halo:'+b.id,halo);
  }
  if(d.titleBox) regions.set('sheet',d.titleBox);
  for(const p of d.pins) if(p.kind==='named') regions.set('name:'+p.id,visibleTerminal(p));
  return regions;
}
const sameBox=(a:Box|undefined,b:Box|undefined)=>!!a && !!b && a.x===b.x && a.y===b.y && a.w===b.w && a.h===b.h && a.rotation===b.rotation;
const samePoints=(a:Point[],b:Point[])=>a.length===b.length && a.every((p,i)=>p.x===b[i]!.x && p.y===b[i]!.y);

/** Whether the painted stroke of `w` (half the cable width, px) meets region `r`; its own
 * caption and the names of its own ends do not count. */
function meets(w:Wire,pins:Map<string,Terminal>,key:string,r:Box) {
  if(key==='caption:'+w.id || key==='name:'+w.from || key==='name:'+w.to) return false;
  const reach=cableWidth(!!w.primary)/2;
  const path=visiblePath(w.points,visibleTerminal(pins.get(w.from)!),visibleTerminal(pins.get(w.to)!),w);
  for(let i=1;i<path.length;i++) if(segmentBoxGap(path[i-1]!,path[i]!,r)<reach) return true;
  return false;
}

/** The new contacts of a wire stroke with text in `next`: a wire that was clear of a caption,
 * a title or a name in `d` stays clear. Only a pair with a moved wire or moved text is read. */
function newContacts(d:Drawing,next:Drawing) {
  const before=textRegions(d),after=textRegions(next);
  const was=new Map(d.pins.map(p=>[p.id,p])),now=new Map(next.pins.map(p=>[p.id,p]));
  const found=new Set<string>();
  for(const [i,w] of next.links.entries()) {
    const old=d.links[i]!,moved=!samePoints(old.points,w.points) || old.labelBox!==w.labelBox;
    for(const [key,r] of after) {
      const prior=before.get(key);
      if(!moved && sameBox(prior,r)) continue;
      if(meets(w,now,key,r) && !(prior && meets(old,was,key,prior))) found.add(key);
    }
  }
  return found;
}

/** The rounded turns that the exports draw, by wire id: the vertex of each turn. */
function roundedTurns(d:Drawing,curves=smoothCables(d)) {
  const turns=new Map<string,Point[]>();
  const at=(w:Wire,p:Point)=>w.points.find(q=>Math.abs(q.x-p.x)<same && Math.abs(q.y-p.y)<same);
  for(const [w,path] of curves) turns.set(w.id,path.steps.flatMap((s,k)=>{
    if(s.via) return [s.via];
    if(!s.arc) return [];
    // A square turn stores its arc; its vertex is the corner of the two legs.
    const from=path.steps[k-1]!.to,corner=at(w,{x:from.x,y:s.to.y})??at(w,{x:s.to.x,y:from.y});
    return corner ? [corner] : [];
  }));
  return turns;
}

/** What the guards read from the recommended drawing: derived once for the round. */
function baseScene(net:Network,d:Drawing) {
  const scene=detourScene(d,net);
  const gaps=new Map<string,ReturnType<ReturnType<typeof closeRuns>>>();
  const curves=smoothCables(d),captions=labelScene(d);
  return {
    diagonals:d.links.filter(diagonal).length, foreign:foreignPairs(d), companions:companionCrossings(d), curves,
    turns:roundedTurns(d,curves), held:d.links.map(w=>labelHolds(captions,w)), turnable:turnable(d).map(b=>b.id),
    gaps(w:Wire) {
      let close=gaps.get(w.id);
      if(!close) {
        const a=scene.pins.get(w.from)!,b=scene.pins.get(w.to)!;
        gaps.set(w.id,close=closeRuns(w,a,b,scene)(w,a,b));
      }
      return close;
    },
  };
}
type Base=ReturnType<typeof baseScene>;

/** The moved bodies, terminals and wires of one proposal, before captions and guards; or
 * `route` when it cannot be built: the ends of a routed (bent) link would move apart, and the
 * pass draws no new route. Nodes keep their sizes and ports their seats; a frame follows its
 * members with its old insets, so it grows or shrinks by the change of pitch. A link between
 * two moved owners keeps its shape; a chord between owners that move apart turns. */
function build(d:Drawing,{block,members,axis,moves}:Proposal):Drawing|'route' {
  const size=axis==='x'?'w':'h';
  const low=Math.min(...members.map(b=>b[axis]+moves.get(b.id)!))-Math.min(...members.map(b=>b[axis]));
  const high=Math.max(...members.map(b=>b[axis]+b[size]+moves.get(b.id)!))-Math.max(...members.map(b=>b[axis]+b[size]));
  const items=d.items.map(b=>{
    if(b===block && b.kind==='group') {
      const change=high-low;
      // A top title moves with the top edge, a bottom title with the bottom edge; on a
      // change of width the title keeps its place relative to the middle of the frame.
      const title=axis==='x' ? low+change/2 : b.titleBox.y+b.titleBox.h/2>b.y+b.h/2 ? high : low;
      return {...slid(b,axis,low),[size]:b[size]+change,titleBox:slid(b.titleBox,axis,title)};
    }
    const delta=moves.get(b.id);
    return delta ? {...slid(b,axis,delta),titleBox:slid(b.titleBox,axis,delta)} : b;
  });
  const pins=d.pins.map(p=>{ const delta=moves.get(p.owner); return delta ? slid(p,axis,delta) : p; });
  const owners=new Map(pins.map(p=>[p.id,p.owner]));
  const links:Wire[]=[];
  for(const w of d.links) {
    const a=moves.get(owners.get(w.from)!)??0,b=moves.get(owners.get(w.to)!)??0;
    if(!a && !b) { links.push(w); continue; }
    if(a!==b && w.points.length!==2) return 'route';
    links.push({ ...w, points:w.points.map((p,i)=>slid(p,axis,i===0?a:i===w.points.length-1?b:a)) });
  }
  return {...d,items,pins,links};
}

/** How each wire of `copy` differs from `d`, by geometry: unchanged, carried (all points by
 * one vector) or turned. */
function changes(d:Drawing,copy:Drawing) {
  const changed=new Set<string>(),turned=new Set<string>(),carried=new Map<string,Point>();
  for(const [i,w] of copy.links.entries()) {
    const old=d.links[i]!;
    if(samePoints(old.points,w.points)) continue;
    changed.add(w.id);
    const v={x:w.points[0]!.x-old.points[0]!.x,y:w.points[0]!.y-old.points[0]!.y};
    if(old.points.length===w.points.length && w.points.every((p,j)=>p.x-old.points[j]!.x===v.x && p.y-old.points[j]!.y===v.y)) carried.set(w.id,v);
    else turned.add(w.id);
  }
  return {changed,turned,carried};
}

/** The derived parts of a built copy: the title halos follow the chords (`chordHalos`) and
 * each turned caption is placed again; a carried caption keeps its place. */
function derive(d:Drawing,raw:Drawing) {
  const {turned,carried}=changes(d,raw);
  const links=raw.links.map((w,i)=>{
    const label=d.links[i]!.labelBox;
    if(!label) return w;
    const v=carried.get(w.id);
    if(v) return {...w,labelBox:{...label,x:label.x+v.x,y:label.y+v.y}};
    if(!turned.has(w.id)) return w;
    // A changed run loses its stored segment. The label stage places it again.
    const {labelSegment:_,...copy}=w;
    return copy;
  });
  return alignLinkLabels({...raw,links,items:chordHalos(raw)},turned);
}

/** What one round shares: the recommended drawing, what the guards read from it (derived
 * once, on the first copy) and the whole-drawing check. */
interface Round {
  net:Network; d:Drawing; previous:Drawing|undefined;
  scene():Base;
  judge(drawing:Drawing):Evaluation & {drawing:Drawing};
  /** The ranked terms and the stability cost of `d`, from its own check. */
  leader():{was:ReturnType<typeof rankedTerms>;stable:number|undefined};
}

/** Both alignment passes check copies of a single leader and count inspections here. */
export function alignmentRound(net:Network,base:Candidate,previous:Drawing|undefined,work:{checks:number}):Round {
  const d=base.drawing;
  // Shared hubs keep one trace per fan; other drawings trace the new crossings (as direct lines).
  const keep=keepsFanTraces(base);
  // `finishDrawing` assigns the traces on the copy that it checks; that copy is kept.
  const judge=(drawing:Drawing)=>{
    work.checks++;
    if(keep) return {drawing,...evaluate(net,drawing)};
    const traced={...drawing,links:drawing.links.map(w=>{ const copy={...w}; delete copy.trace; return copy; })};
    return {drawing:traced,...finishDrawing(net,traced)};
  };
  let derived:Base|undefined, leader:ReturnType<Round['leader']>|undefined;
  const round:Round={net,d,previous,judge,
    scene:()=>derived??=baseScene(net,d),
    leader:()=>leader??={was:rankedTerms(net,judge(d).metrics),stable:previous && stabilityCost(previous,d)},
  };
  return round;
}

/** The links of a single passage or chain, and the coordinate they have to share. */
interface Line { links:ReadonlySet<string>; axis:Axis }

/** A lane or the midpoint of a long name can hide a turn inside the box.
 * Only the path between the painted exits needs to be level. */
export function onLine(w:Wire,axis:Axis,pins:ReadonlyMap<string,Terminal>,tolerance=same) {
  const path=visiblePath(w.points,visibleTerminal(pins.get(w.from)!),visibleTerminal(pins.get(w.to)!),w);
  return path.every(p=>Math.abs(p[axis]-path[0]![axis])<tolerance);
}

/** No title turn for a passage. Keep every other guard of free alignment. */
export function checkPassage(round:Round,raw:Drawing,line:Line) {
  const checked=accept(round,derive(round.d,raw),line);
  return typeof checked==='string' ? checked : 'titles' in checked ? 'text' : checked;
}

/**
 * Every acceptance guard of the pass, on the final copy `next` (halos and captions placed,
 * title turns done) against the recommended drawing: the one place that decides whether a
 * copy stands. Each copy, the plain one and its title-turn variant alike, comes here once, as
 * the last step; after it only stage 5 writes the traces of the copy. Returns the checked
 * copy, the first failed guard, or the group titles that it newly meets when every other
 * geometric guard passes and each of them can turn (`text`, see `copy`).
 */
function accept(r:Round,next:Drawing,line?:Line):{drawing:Drawing;metrics:Metrics}|FreeAlignRefusal|{titles:string[]} {
  const {net,d,previous}=r,base=r.scene();
  // A level or vertical chord stays level or vertical.
  if(!line && next.links.some((w,i)=>!diagonal(d.links[i]!) && diagonal(w))) return 'tilt';
  // Not implied by the offsets of the proposals: in floating point a slide by the offset of
  // a chord can miss its peer (far from the origin, the sum rounds), and a title turn moves
  // the chords inside its frame. The pass promises strictly fewer diagonal chords.
  // A passage instead removes a step: its entire chain is now straight, and at least one
  // of its wires was bent or off axis. Other chords can follow without tilting a level link.
  const {changed,turned,carried}=changes(d,next);
  if(line) {
    const was=new Map(d.pins.map(p=>[p.id,p])), pins=new Map(next.pins.map(p=>[p.id,p]));
    if(next.links.some(w=>line.links.has(w.id) && !onLine(w,line.axis,pins)) ||
      !d.links.some(w=>line.links.has(w.id) && !onLine(w,line.axis,was))) return 'fewer';
    for(const [i,w] of next.links.entries()) if(changed.has(w.id)) {
      const old=d.links[i]!;
      if(!keepsPortExits(old,was,w,pins) || visibleBends(pins,w)>visibleBends(was,old)) return 'route';
    }
    if(!keepsApart(d,next,changed)) return 'clearance';
  } else if(next.links.filter(diagonal).length>=base.diagonals) return 'fewer';
  // Keep the padding that stage 4 reserves: the padded extent of the copy, with its captions
  // placed, stays inside the old canvas, which the copy keeps. Containment alone would let a
  // body or a caption touch the edge of the exported drawing.
  if(!insideCanvas(compose(net,next,next.links).canvas,d.canvas)) return 'canvas';
  const bodies=new Map(next.items.map(b=>[b.id,b]));
  for(const [i,b] of next.items.entries()) {
    const old=d.items[i]!;
    if(old.x===b.x && old.y===b.y && old.w===b.w && old.h===b.h) continue;
    if(b.kind==='group' && !keepsFramePlace(frameRoom(net,next,bodies,old),next,b)) return 'frame';
    for(const [j,s] of next.items.entries()) if(j!==i && s.parent===b.parent &&
      separation(b,s)<Math.min(GAP,separation(old,d.items[j]!))) return 'gap';
    if(b.parent) {
      const parent=bodies.get(b.parent)!;
      if(!keepsFramePlace(frameRoom(net,next,bodies,parent),next,parent)) return 'frame';
    }
  }
  if(blocked(next,changed)) return 'blocked';
  if(!keepsLabelBorders(d,next)) return 'labels';
  // Every caption that held the place rule of the label stage holds it on the copy, and a
  // turned caption was placed again (the label stage wrote a new box for it).
  const captions=labelScene(next);
  for(const [i,w] of next.links.entries()) {
    if(!w.labelBox) continue;
    if(turned.has(w.id) && w.labelBox===d.links[i]!.labelBox) return 'caption';
    if((base.held[i] || turned.has(w.id)) && !labelHolds(captions,w)) return 'caption';
  }
  if(foreignPairs(next)>base.foreign) return 'foreign';
  if(companionCrossings(next)>base.companions) return 'companion';
  if(!keepsClearance(d,next,d.links.filter(w=>changed.has(w.id)),base.curves)) return 'clearance';
  // Each rounded turn stays: its vertex, carried with its wire, is still a rounded turn.
  const turns=roundedTurns(next);
  for(const [id,vertices] of base.turns) {
    // The turns of a wire replaced by a straight passage are gone by design.
    if(line?.links.has(id)) continue;
    const v=carried.get(id)??{x:0,y:0},now=turns.get(id)??[];
    if(turned.has(id) || vertices.some(p=>!now.some(q=>Math.abs(q.x-p.x-v.x)<same && Math.abs(q.y-p.y-v.y)<same))) return 'turns';
  }
  const scene=detourScene(next,net);
  for(const [i,w] of next.links.entries()) {
    const a=scene.pins.get(w.from)!,b=scene.pins.get(w.to)!;
    if(!preservesGaps(base.gaps(d.links[i]!),closeRuns(w,a,b,scene)(w,a,b))) return 'closeRun';
  }
  const contacts=newContacts(d,next);
  if(contacts.size) {
    // A title and its halo belong to the one frame.
    const titles=new Set([...contacts].map(k=>/^(title|halo):/.test(k) ? k.slice(k.indexOf(':')+1) : ''));
    return [...titles].every(t=>base.turnable.includes(t)) ? {titles:[...titles]} : 'text';
  }
  const {was,stable}=r.leader();
  const checked=r.judge(next);
  if(checked.errors.length) return 'check';
  const now=rankedTerms(net,checked.metrics);
  const worse=(Object.keys(was) as RankedTerm[]).find(k=>now[k]>was[k]);
  if(worse) return worse;
  if(!keepsPreferences(net,d,checked.drawing)) return 'preference';
  if(previous && (stabilityCost(previous,checked.drawing)??0)>(stable??0)) return 'stability';
  return {drawing:checked.drawing,metrics:checked.metrics};
}

/** One copy of a proposal. A copy that newly meets only group titles is built once more with
 * each of those titles on its other ledge (`turnTitle`, the title turn of direct lines); the
 * owner's rule: move the title away from the links. One turn can change whether the next can
 * turn, so the turns go in the order of `turnable` (depth, then place), never in the order of
 * ids (R3). The variant is a copy of its own and passes every guard (`accept`) again. */
function copy(r:Round,proposal:Proposal,work:FreeAlignWork) {
  const raw=build(r.d,proposal);
  if(typeof raw==='string') return raw;
  const plain=accept(r,derive(r.d,raw));
  if(typeof plain==='string' || !('titles' in plain)) return plain;
  work.variants++;
  let turned:Drawing|undefined=raw;
  for(const id of r.scene().turnable) if(plain.titles.includes(id)) turned=turned && turnTitle(turned,id);
  if(!turned) return 'text';
  const again=accept(r,derive(r.d,turned));
  return typeof again==='string' ? again : 'titles' in again ? 'text' : again;
}

/**
 * Free alignment of the recommended drawing (revision `free-align`): a node, or a frame of
 * nodes, whose outside links are all chords that leave one side may slide along that side,
 * and the linked members of such a frame may change pitch, until diagonal chords become
 * level or vertical. One finite round against the final seats: each copy is built from
 * `base`, no accepted copy feeds another, and the copy is taken only as a whole checked
 * drawing. It passes stage 5, keeps the canvas, every node size, terminal face and terminal
 * offset, every held caption, every rounded turn and every wire clear of text that was clear,
 * no term that the ranking reads is worse, no level or vertical chord tilts, and it has
 * strictly fewer diagonal chords. Among the accepted copies the fewest diagonals win, then the
 * ordinary ranking (`rankCandidates`, with the previous drawing); the sort is stable on the
 * geometry of the blocks (`geometryKey`), the last tie-break key.
 *
 * The pass runs before the end correction, which must judge the final geometry; so `base`
 * carries no outer end, and a drawing with one is refused (`outerEnds`).
 */
export function freeAlign(net:Network,base:Candidate,previous?:Drawing):{candidate?:Candidate;work:FreeAlignWork} {
  const d=base.drawing;
  const count=d.links.filter(diagonal).length;
  const groups=d.items.filter(b=>b.kind==='group').length;
  const work:FreeAlignWork={bound:4*d.links.length+groups,tried:0,variants:0,checks:0,accepted:0,before:count,after:count,refused:{}};
  const refuse=(reason:FreeAlignRefusal)=>{ work.refused[reason]=(work.refused[reason]??0)+1; };
  // Work only: with no diagonal chord no proposal exists.
  if(!count) return {work};
  if(d.links.some(w=>w.outerEnds)) { refuse('outerEnds'); return {work}; }
  const round=alignmentRound(net,base,previous,work);
  const accepted:{candidate:Candidate;count:number;key:number[]}[]=[];
  for(const proposal of proposals(d)) {
    work.tried++;
    const checked=copy(round,proposal,work);
    if(typeof checked==='string') { refuse(checked); continue; }
    const {drawing}=checked;
    work.accepted++;
    const {alsoFoundBy:_,...kept}=base;
    accepted.push({count:drawing.links.filter(diagonal).length,key:geometryKey(proposal),candidate:{
      ...kept,drawing,metrics:checked.metrics,revisions:[...(base.revisions??[]),'free-align'],
    }});
  }
  if(!accepted.length) return {work};
  const fewest=Math.min(...accepted.map(a=>a.count));
  work.after=fewest;
  const ranked=accepted.filter(a=>a.count===fewest).sort((a,b)=>compareKeys(a.key,b.key)).map(a=>a.candidate);
  return {candidate:alignmentWinner(ranked,base,previous),work};
}

/** Rank complete copies while retaining the landscape adjustment of the original leader. */
export function alignmentWinner(ranked:Candidate[],base:Candidate,previous?:Drawing):Candidate {
  rankCandidates(ranked,previous);
  const winner=ranked[0]!;
  // The ranking of disposable copies rewrites their selection cost; the winner keeps the
  // adjustment that its leader carried (selection cost less cost), on its own cost.
  const {selectionCost:_,...rest}=winner;
  return {...rest,...(base.selectionCost===undefined ? {} : {selectionCost:base.selectionCost-base.metrics.cost+winner.metrics.cost})};
}
