import { frameEnds } from '../attachment.js';
import { clearanceDebt, improveClearance } from './clearance.js';
import { labelSpot } from './angular.js';
import { expand, overlaps } from './routing/labels.js';
import { hits } from './routing/visibility.js';
import { compose, finishDrawing, type Metrics } from './evaluate.js';
import { matrixFabric, type FabricLayout } from './fabric.js';
import { seatedOutward } from './place.js';
import type { Drawing, Network, Rect, Terminal } from './types.js';

type Result = {drawing: Drawing; metrics: Metrics};

// On an incomplete bank, only replace leads with a clear perpendicular
// intersection. Border devices, shared exits and blocked runs stay put.
function bankMatrix(d:Drawing) {
  const pins=new Map(d.pins.map(p=>[p.id,p]));
  const obstacles=[...d.items.map(b=>b.kind==='group'?b.titleBox:b),...d.pins];
  const blocks=obstacles.map(b=>({box:expand(b,-0.001),owner:b}));
  const vertical=(p:Terminal)=>p.side==='N' || p.side==='S';
  const {onFrame}=frameEnds(d.items);
  let changed=0;
  for (const w of d.links) {
    const a=pins.get(w.from)!, b=pins.get(w.to)!;
    if (vertical(a)===vertical(b) || a.fan || b.fan || onFrame(a) || onFrame(b)) continue;
    const u=w.points[0]!,v=w.points.at(-1)!;
    const turn=vertical(a)?{x:u.x,y:v.y}:{x:v.x,y:u.y};
    if (![a,b].every(t=>({N:turn.y<t.y,S:turn.y>t.y+t.h,E:turn.x>t.x+t.w,W:turn.x<t.x})[t.side])) continue;
    if (blocks.some(({owner,box})=>owner!==a && owner!==b && (hits(u,turn,box)||hits(v,turn,box)))) continue;
    w.points=[u,turn,v];
    changed++;
  }
  if (changed<d.links.length/2) return;
  const frames=d.items.filter(b=>b.kind==='group');
  const runs=d.links.flatMap(w=>w.points.slice(1).map((b,j)=>({a:w.points[j]!,b,w})));
  // Look up obstructions by horizontal strip. Long banks can need
  // thousands of label probes before finding an empty slot.
  const height=Math.max(32,d.canvas.h/64);
  const row=(y:number)=>Math.floor((y-d.canvas.y)/height);
  const strips=Array.from({length:65},()=>({boxes:[] as Rect[],lines:[] as typeof runs}));
  function add(box:Rect) {
    for (let i=row(box.y);i<=row(box.y+box.h);i++) strips[i]?.boxes.push(box);
  }
  for (const box of obstacles) add(box);
  for (const line of runs) {
    const low=row(Math.min(line.a.y,line.b.y)), high=row(Math.max(line.a.y,line.b.y));
    for (let i=low;i<=high;i++) strips[i]?.lines.push(line);
  }
  let budget=60_000;
  for (const w of d.links) {
    delete w.trace;
    if (!w.label) continue;
    const box=labelSpot(w.label,w.points,r=>{
      if (--budget<0) return false;
      const pad=expand(r,2);
      if (w.points.some(p=>hits(p,p,pad)) ||
          frames.some(f=>overlaps(pad,f) && (f.x>pad.x || f.y>pad.y ||
            f.x+f.w<pad.x+pad.w || f.y+f.h<pad.y+pad.h))) return false;
      for (let i=row(pad.y);i<=row(pad.y+pad.h);i++) {
        const strip=strips[i];
        if (!strip || strip.boxes.some(o=>overlaps(pad,o)) ||
            strip.lines.some(s=>s.w!==w && hits(s.a,s.b,pad))) return false;
      }
      return true;
    });
    if (!box) return;
    w.labelBox=box;
    add(box);
  }
  return d;
}

export function improveMatrix(net: Network, base: Result & {fabric?: FabricLayout}) {
  if (!base.fabric) {
    for (const scene of [pack(net,base.drawing,.95,.8),structuredClone(base.drawing)]) {
      if (!scene || !bankMatrix(scene)) continue;
      const drawing=compose(net,scene,scene.links);
      const {metrics,errors}=finishDrawing(net,drawing);
      if (!errors.length && metrics.shallowCrossings<base.metrics.shallowCrossings &&
          metrics.crowdedBends<=base.metrics.crowdedBends && metrics.cost<base.metrics.cost)
        return {drawing,metrics};
    }
    return;
  }
  const drawing=matrixFabric(net,base.fabric,seatedOutward(base.drawing.pins));
  if (!drawing) return;
  const {metrics,errors}=finishDrawing(net,drawing);
  if (!errors.length && metrics.length<=base.metrics.length && metrics.bends<base.metrics.bends)
    return {drawing,metrics};
}

// A strip is free only when its projection misses every measured object.
// The same monotone map moves both endpoints, all bends and the frame edges.
// Unlike scaling the canvas, this preserves font sizes and port boxes.
function projection(fixed: Rect[], frames: Rect[], axis: 'x'|'y', fraction: number, padding:number) {
  const size=axis==='x'?'w':'h';
  const ranges=fixed.map(b=>({lo:b[axis]-padding,hi:b[axis]+b[size]+padding}));
  // Adjacent containers need visible separation even if the space
  // between them has no title, device or terminal in projection.
  for (const b of frames) for (const edge of [b[axis],b[axis]+b[size]])
    ranges.push({lo:edge-padding/2,hi:edge+padding/2});
  ranges.sort((a,b)=>a.lo-b.lo);
  const gaps: {lo:number; hi:number; prior:number}[]=[];
  let end=-Infinity, prior=0;
  for (const [i,r] of ranges.entries()) {
    if (i && r.lo>end) {
      gaps.push({lo:end,hi:r.lo,prior});
      prior+=r.lo-end;
    }
    end=Math.max(end,r.hi);
  }
  if (!gaps.length) return;
  return (v:number)=>{
    let lo=0, hi=gaps.length;
    while (lo<hi) {
      const mid=(lo+hi)>>>1;
      if (gaps[mid]!.lo<v) lo=mid+1; else hi=mid;
    }
    if (!lo) return v;
    const g=gaps[lo-1]!;
    return v-fraction*(g.prior+Math.min(v,g.hi)-g.lo);
  };
}

function pack(net:Network, base:Drawing, x:number, y:number,padding=16) {
  const fixed:Rect[]=[...base.items.map(b=>b.kind==='group'?b.titleBox:b),...base.pins];
  for (const l of base.links) if (l.labelBox) fixed.push(l.labelBox);
  const frames=base.items.filter(b=>b.kind==='group');
  const fx=x && projection(fixed,frames,'x',x,padding), fy=y && projection(fixed,frames,'y',y,padding);
  if (!fx && !fy) return;
  const items=structuredClone(base.items),pins=structuredClone(base.pins);
  for (const [axis,size,f] of [['x','w',fx],['y','h',fy]] as const) {
    if (!f) continue;
    for (const b of items) {
      if (b.kind==='group') b[size]=f(b[axis]+b[size])-f(b[axis]);
      b[axis]=f(b[axis]);
      b.titleBox[axis]=f(b.titleBox[axis]);
    }
    for (const p of pins) p[axis]=f(p[axis]);
  }
  const links=base.links.map(l=>{
    const points=l.points.map(p=>({x:fx?fx(p.x):p.x,y:fy?fy(p.y):p.y}));
    const w={...l,points};
    if (l.labelBox) {
      const r=l.labelBox;
      w.labelBox={...r,x:fx?fx(r.x):r.x,y:fy?fy(r.y):r.y};
    }
    delete w.trace;
    return w;
  });
  return compose(net,{items,pins},links);
}

/** Recover cable length spent on earlier revisions. A compressed diagonal
 * can meet a different wire, so check the entire result after each move. */
export function improveCompact(net:Network, base:Result & {revisions?:string[]}, attempts:number, target=0) {
  const m=base.metrics;
  let best=base;
  const regional=base.revisions?.includes('regional');
  // Start with a light touch. Stop as soon as the earlier increase is
  // recovered. Keep wider corridors where separate regions were joined.
  const steps=regional ? [[.35,.35,32],[.55,.55,32]] as const : [
    [.05,.05],[.15,.15,32],[.15,0],[0,.15],[.35,.35],[.65,0],[0,.65],[.75,.75],
  ] as const;
  const debt=clearanceDebt(base.drawing);
  for (const [x,y,padding] of steps.slice(0,attempts)) {
    const drawing=pack(net,base.drawing,x,y,padding);
    if (!drawing) continue;
    const {errors,metrics}=finishDrawing(net,drawing);
    if (errors.length || metrics.length>=best.metrics.length || metrics.bends>m.bends ||
        metrics.crossings>m.crossings || metrics.maxCrossingsPerLink>m.maxCrossingsPerLink ||
        metrics.shallowCrossings>m.shallowCrossings) continue;
    const result={drawing,metrics};
    const clean=(regional || metrics.crowdedBends>m.crowdedBends) && net.links.length<=120
      ? improveClearance(net,result,Math.min(12,attempts*2))??result : result;
    const n=clean.metrics;
    if (n.crowdedBends>m.crowdedBends || n.cost>=best.metrics.cost || n.length>=best.metrics.length ||
        n.traceTurns>m.traceTurns || clearanceDebt(clean.drawing)>debt+1e-8) continue;
    best=clean;
    if (n.length<=target) break;
  }
  return best===base?undefined:best;
}
