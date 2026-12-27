import { frameEnds } from '../attachment.js';
import { center } from './place.js';
import type { Body, Drawing, Face, Terminal } from './types.js';

const opposite = {N:'S', S:'N', W:'E', E:'W'} as const;
const epsilon=1e-5;

/** Slide an entire run of facing ports together. Both ends can contribute
 * travel, including unused space between a device and its neighbours.
 * Other ports and the opposite ends of their cables stay where they are. */
export function* bankMoves(d: Drawing) {
  const bodies=new Map(d.items.map(b=>[b.id,b]));
  const pins=new Map(d.pins.map(p=>[p.id,p]));
  const ports=new Map(d.items.map(b=>[b.id,[] as Terminal[]]));
  for(const p of d.pins) ports.get(p.owner)!.push(p);
  const {onFrame}=frameEnds(d.items);
  const runs=new Map<string,[Terminal,Terminal][]>();
  for(const w of d.links) {
    let a=pins.get(w.from)!, b=pins.get(w.to)!;
    if(a.side==='N'||a.side==='W') [a,b]=[b,a];
    if(a.fan || b.fan || onFrame(a) || onFrame(b) || a.kind!=='named' || b.kind!=='named' ||
       a.owner===b.owner || opposite[a.side]!==b.side) continue;
    const key=JSON.stringify([a.owner,b.owner,a.side]);
    if(!runs.has(key)) runs.set(key,[]);
    runs.get(key)!.push([a,b]);
  }

  for(const run of runs.values()) {
    if(run.length<2) continue;
    const vertical=run[0]![0].side==='E';
    const axis=vertical?'y':'x', size=vertical?'h':'w';
    const cross=vertical?'x':'y', span=vertical?'w':'h';
    const delta=center(run[0]![1])[axis]-center(run[0]![0])[axis];
    // Require a common pitch and matching order. Never exchange cable identities.
    if(Math.abs(delta)<epsilon || run.some(([a,b])=>
        Math.abs(center(b)[axis]-center(a)[axis]-delta)>epsilon)) continue;

    function bounds(body:Body) {
      let lo=d.canvas[axis]+16, hi=lo+d.canvas[size]-32;
      for(const o of d.items) {
        if(o===body || o.parent!==body.parent || o[cross]>=body[cross]+body[span]+16 ||
            o[cross]+o[span]+16<=body[cross]) continue;
        if(o[axis]<body[axis]) lo=Math.max(lo,o[axis]+o[size]+16);
        else hi=Math.min(hi,o[axis]-16);
      }
      return {lo,hi};
    }

    function travel(bank:Terminal[]) {
      const first=bank[0]!, b=bodies.get(first.owner)!;
      const all=ports.get(b.id)!;
      const frame=b.parent?bodies.get(b.parent):undefined;
      const limits=bounds(b);
      // A frame with a single child and no boundary taps can extend
      // into a free gutter. Its title and its leading edge remain fixed.
      const extend=frame && !frame.parent && !ports.get(frame.id)!.length &&
        !d.items.some(o=>o!==b && o.parent===frame.id);
      if(frame) {
        const lowTitle=vertical && frame.titleBox.y>frame.y+frame.h/2;
        limits.lo=Math.max(limits.lo,frame[axis]+12,vertical && !lowTitle?frame.titleBox.y+frame.titleBox.h+8:-Infinity);
        if(lowTitle) limits.hi=Math.min(limits.hi,frame.titleBox.y-8);
        limits.hi=Math.min(limits.hi,(extend?bounds(frame).hi:frame[axis]+frame[size])-12);
      }
      // Never pull an edge out from under pins on an adjacent face.
      const fixed=(side:Face)=>all.some(p=>p.side===side);
      const start=b[axis], end=start+b[size];
      const min=fixed(vertical?'N':'W')?start:Math.min(start,limits.lo);
      const max=fixed(vertical?'S':'E')?end:Math.max(end,limits.hi);
      const head=Math.min(...bank.map(p=>p[axis])), tail=Math.max(...bank.map(p=>p[axis]+p[size]));
      // Avoid stretching a small device across an entire sparse sheet.
      // Spend at most one body span on extra space.
      let lo=Math.max(min,start-b[size])+4-head, hi=Math.min(max,end+b[size])-4-tail;
      for(const p of all) if(p.side===first.side && !bank.includes(p)) {
        if(p[axis]<head) lo=Math.max(lo,p[axis]+p[size]+4-head);
        else if(p[axis]>=tail) hi=Math.min(hi,p[axis]-4-tail);
        else return; // A different cable or idle port splits the run.
      }
      function slide(offset:number) {
        const items:Body[]=[];
        const a=Math.min(start,head+offset-4), z=Math.max(end,tail+offset+4);
        if(a<start || z>end) {
          const titleBox={...b.titleBox,[axis]:b.titleBox[axis]+(a+z-start-end)/2};
          items.push({...b,[axis]:a,[size]:z-a,titleBox});
          if(extend && z+12>frame[axis]+frame[size])
            items.push({...frame,[size]:z+12-frame[axis]});
        }
        return {items,pins:bank.map(p=>({...p,[axis]:p[axis]+offset}))};
      }
      return {lo,hi,slide,faces:new Set(all.map(p=>p.side)).size};
    }
    const a=travel(run.map(pair=>pair[0])), b=travel(run.map(pair=>pair[1]));
    if(!a || !b) continue;
    const low=Math.max(a.lo,b.lo+delta), high=Math.min(a.hi,b.hi+delta);
    if(low>high+epsilon) continue;
    // Prefer keeping a multi-sided junction on its established rows.
    const target=a.faces===b.faces?delta/2:a.faces>b.faces?0:delta;
    const offset=Math.max(low,Math.min(high,target));
    const u=a.slide(offset), v=b.slide(offset-delta);
    yield {action:'bank' as const,items:[...u.items,...v.items],pins:[...u.pins,...v.pins]};
  }
}
