import { frameEnds } from '../attachment.js';
import { encounters, outward } from './crossing.js';
import { compose, finishDrawing, type Metrics } from './evaluate.js';
import { nearestSlot } from './direct.js';
import { center } from './place.js';
import { preservesTracing } from './ranking.js';
import { expand } from './routing/labels.js';
import { hits } from './routing/visibility.js';
import type { Body, Drawing, Network, Point, Rect, Terminal, Wire } from './types.js';

type State = { drawing: Drawing; metrics: Metrics };
// hits() includes the boundary. Allow the contact at the pin centre
// by insetting solid boxes a thousandth of a pixel during the lead search.
const edgeInset=0.001;
const cornerGap=8;
const maxShift=24;

type Slot = { pin: Terminal; wire: Wire };
type Move = { slots: Slot[]; from: number; to: number; crossed: number };
const horizontal = (p: Terminal) => p.side==='N' || p.side==='S';

function movable(d: Drawing) {
  const single=new Map<string,Wire|undefined>();
  for (const w of d.links) for (const id of [w.from,w.to])
    single.set(id,single.has(id)?undefined:w);
  const {onFrame}=frameEnds(d.items);
  const fixed=new Set(d.pins.filter(p=>onFrame(p) || p.fan || !single.get(p.id)).map(p=>p.id));
  for (const w of d.links) {
    if (fixed.has(w.from) || fixed.has(w.to) || w.labelBox || w.points.length>9) {
      single.delete(w.from);
      single.delete(w.to);
    }
  }
  return single;
}

// Rank insertions by the number of crossed neighbours they pass. The
// distant endpoint alone says little when a cable goes around a frame.
function insertions(d: Drawing) {
  const single=movable(d);
  const nodes=new Set(d.items.filter(b=>b.kind==='node').map(b=>b.id));
  const banks=new Map<string,Terminal[]>();
  for (const p of d.pins) if (nodes.has(p.owner)) {
    const key=p.side+p.owner;
    if (!banks.has(key)) banks.set(key,[]);
    banks.get(key)!.push(p);
  }
  const moves: Move[]=[];
  for (const bank of banks.values()) {
    const axis=horizontal(bank[0]!)?'x':'y';
    const runs: Slot[][]=[];
    let slots: Slot[]=[];
    for (const pin of bank.sort((a,b)=>a[axis]-b[axis])) {
      const wire=single.get(pin.id);
      if (!wire) {
        slots=[];
        continue;
      }
      if (!slots.length) runs.push(slots);
      slots.push({pin,wire});
    }
    // Include each contiguous run only once, stopping at every fixed port.
    for (const run of runs) {
      for (let from=0;from<run.length;from++) for (const step of [-1,1]) {
        let crossed=0;
        for (let to=from+step;run[to] && Math.abs(to-from)<=maxShift;to+=step) {
          let crosses=false;
          encounters(run[from]!.wire.points,run[to]!.wire.points,()=>{crosses=true;});
          if (crosses) moves.push({slots:run,from,to,crossed:++crossed});
        }
      }
    }
  }
  return moves.sort((a,b)=>b.crossed-a.crossed || Math.abs(a.to-a.from)-Math.abs(b.to-b.from));
}

// Keep the far route fixed. A displaced lead may lose a redundant bend,
// or need a corner of the obstacle now blocking its approach.
function lead(pin: Terminal, wire: Wire, blocks: Rect[], skip: boolean, approach?: Point) {
  const forward=pin.id===wire.from;
  const path=forward?wire.points:wire.points.slice().reverse();
  const start=center(pin);
  const a=approach??start;
  const rest=path.slice(skip || approach?2:1);
  // When both cables turn before crossing, exchange the approaches with
  // the slots. Continue straight to the next turn, keeping the far end.
  if (approach && rest.length>1) {
    const axis=horizontal(pin)?'x':'y';
    rest[0]={...rest[0]!,[axis]:a[axis]};
  }
  const b=rest[0];
  if (!b || !outward(pin,start,approach??b)) return;
  const points=[a,...rest];
  const obstacle=blocks.find(r=>hits(a,b,r));
  if (obstacle) {
    const r=expand(obstacle,cornerGap);
    const corners=[r.x,r.x+r.w].flatMap(x=>[r.y,r.y+r.h].map(y=>({x,y})));
    const length=(c: Point)=>Math.hypot(a.x-c.x,a.y-c.y)+Math.hypot(b.x-c.x,b.y-c.y);
    const bend=corners.sort((u,v)=>length(u)-length(v)).find(c=>outward(pin,a,c) &&
      !blocks.some(box=>hits(a,c,box) || hits(c,b,box)));
    if (!bend) return;
    points.splice(1,0,bend);
  }
  if (approach) points.unshift(start);
  return forward?points:points.reverse();
}

function insert(net: Network,d: Drawing,move: Move,blocks: Rect[],mode: 'keep'|'skip'|'trade') {
  const {slots,from,to}=move;
  const start=Math.min(from,to);
  const old=slots.slice(start,Math.max(from,to)+1);
  const order=old.slice();
  order.splice(to-start,0,...order.splice(from-start,1));
  const axis=horizontal(old[0]!.pin)?'x':'y', size=axis==='x'?'w':'h';
  const pins=new Map<Terminal,Terminal>(), routes=new Map<Wire,Point[]>();
  // Carry each pill's measured span with it and preserve the original gaps.
  let offset=0;
  for (const [i,{pin,wire}] of order.entries()) {
    if (routes.has(wire)) return;
    const slot=old[i]!.pin;
    const moved={...pin,[axis]:slot[axis]+offset};
    offset+=pin[size]-slot[size];
    const other=old[i]!.wire;
    const approach=mode==='trade'?other.points.at(other.from===slot.id?1:-2):undefined;
    const points=lead(moved,wire,blocks,mode==='skip' && i===to-start,approach);
    if (!points) return;
    pins.set(pin,moved);
    routes.set(wire,points);
  }
  const links=d.links.map(w=>({...w,points:routes.get(w)??w.points}));
  for (const w of links) delete w.trace;
  return compose(net,{items:d.items,pins:d.pins.map(p=>pins.get(p)??p)},links);
}

// A returning wire may already have a clear route on the opposite side
// of its own device. Find room there without moving any other attachment.
function returnSlot(pin: Terminal, body: Body, ports: Terminal[], target: Point) {
  const side=({N:'S',S:'N',W:'E',E:'W'} as const)[pin.side];
  const row=horizontal(pin), axis=row?'x':'y', size=row?'w':'h';
  const normal=row?'y':'x', depth=row?'h':'w';
  const edge=body[normal]+(side==='S' || side==='E'?body[depth]:0);
  const gap=pin.kind==='named'?4:9;
  const blocked: [number,number][]=[];
  for (const other of ports) {
    if (other===pin || other[normal]>edge+pin[depth]/2+gap ||
        other[normal]+other[depth]<edge-pin[depth]/2-gap) continue;
    blocked.push([other[axis]-gap-pin[size],other[axis]+other[size]+gap]);
  }
  const along=nearestSlot(target[axis]-pin[size]/2,body[axis]+gap,
    body[axis]+body[size]-gap-pin[size],blocked);
  if (!Number.isFinite(along)) return;
  return {...pin,side,[axis]:along,[normal]:edge-pin[depth]/2};
}

function returns(d: Drawing) {
  const bodies=new Map(d.items.map(b=>[b.id,b]));
  const ports=new Map<string,Terminal[]>();
  for (const p of d.pins) {
    if (!ports.has(p.owner)) ports.set(p.owner,[]);
    ports.get(p.owner)!.push(p);
  }
  const moves: {pin:Terminal; moved:Terminal; wire:Wire; points:Point[]; saving:number}[]=[];
  const length=(path:Point[])=>path.slice(1).reduce((s,p,i)=>
    s+Math.hypot(p.x-path[i]!.x,p.y-path[i]!.y),0);
  const single=movable(d);
  for (const pin of d.pins) {
    const body=bodies.get(pin.owner)!, wire=single.get(pin.id);
    if (!wire || body.kind!=='node' || wire.points.length<4) continue;
    const forward=wire.from===pin.id;
    const path=forward?wire.points:wire.points.slice().reverse();
    const row=horizontal(pin), axis=row?'x':'y', normal=row?'y':'x';
    for (let i=2;i<path.length;i++) {
      const target=path[i]!;
      const moved=returnSlot(pin,body,ports.get(pin.owner)!,target);
      if (!moved) continue;
      const a=center(moved), delta=target[normal]-a[normal];
      if ((moved.side==='S' || moved.side==='E'?delta:-delta)<=0) continue;
      const points=[a];
      // Steepen a grazing exit with a short diagonal before joining the run.
      if (!outward(moved,a,target)) {
        const run=Math.min(Math.abs(delta)/2,3*(row?pin.h:pin.w));
        if (run<(row?pin.h:pin.w)) continue;
        points.push({...a,[axis]:a[axis]+Math.sign(target[axis]-a[axis])*run,
          [normal]:a[normal]+Math.sign(delta)*run});
      }
      // Joining on the wrong side of a turn replaces a loop with a
      // hairpin. Reject a reversal even when the new path is shorter.
      const next=path[i+1];
      const incoming=points.at(-1)!;
      if (next && (target.x-incoming.x)*(next.x-target.x)+
          (target.y-incoming.y)*(next.y-target.y)<0) continue;
      points.push(...path.slice(i));
      const saving=length(path)-length(points);
      if (saving>0 && points.length<path.length)
        moves.push({pin,moved,wire,points:forward?points:points.reverse(),saving});
    }
  }
  return moves.sort((a,b)=>b.saving-a.saving);
}

/** Move one port through a run of neighbours in one checked revision.
 * Recompute crossings after each win so the same bank can improve again. */
export function improvePortOrder(net: Network,base: State,attempts: number): State|undefined {
  const d=base.drawing;
  if (attempts<1 || d.pins.length+d.items.length>2400 ||
      d.links.reduce((n,w)=>n+w.points.length-1,0)>1800) return;
  const blocks=d.items.map(b=>b.kind==='group'?b.titleBox:expand(b,-edgeInset));
  for (const w of d.links) if (w.labelBox) blocks.push(w.labelBox);
  let best=base, budget=Math.min(24,Math.floor(attempts));
  const reserve=base.metrics.bends>=2?Math.min(4,Math.floor(budget/3)):0;
  while (budget>reserve && best.metrics.crossings) {
    const moves=insertions(best.drawing).slice(0,2*budget);
    const prev=best.metrics;
    probe: for (const move of moves) {
      const {slots,from,to}=move;
      const modes: ('keep'|'skip'|'trade')[]=['keep'];
      if (slots[from]!.wire.points.length>2) {
        modes.unshift('skip');
        if (to===from+1 && slots[to]!.wire.points.length>2) modes.push('trade');
      }
      for (const mode of modes) {
        const drawing=insert(net,best.drawing,move,blocks,mode);
        if (!drawing) continue;
        budget--;
        const {metrics:m,errors}=finishDrawing(net,drawing);
        if (!errors.length && m.crossings<prev.crossings && m.cost<prev.cost &&
            preservesTracing(prev,m) && m.againstFlow<=prev.againstFlow &&
            m.bends<=base.metrics.bends+1 && m.length<=base.metrics.length*1.01) {
          best={drawing,metrics:m};
          break probe;
        }
        if (budget<=reserve) break probe;
      }
    }
    if (best.metrics===prev) break;
  }
  while (budget>0 && best.metrics.bends>=2) {
    const prev=best.metrics;
    for (const {pin,moved,wire,points} of returns(best.drawing).slice(0,budget)) {
      budget--;
      const pins=best.drawing.pins.map(p=>p===pin?moved:p);
      const links=best.drawing.links.map(w=>({...w,points:w===wire?points:w.points}));
      for (const w of links) delete w.trace;
      const drawing=compose(net,{items:d.items,pins},links);
      const {metrics:m,errors}=finishDrawing(net,drawing);
      if (!errors.length && m.bends<prev.bends && m.length<prev.length && m.cost<prev.cost &&
          preservesTracing(prev,m) && m.againstFlow<=prev.againstFlow) {
        best={drawing,metrics:m};
        break;
      }
    }
    if (best.metrics===prev) break;
  }
  return best===base?undefined:best;
}
