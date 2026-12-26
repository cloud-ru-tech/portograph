import { Heap } from './search.js';
import { expand } from './labels.js';
import type { Point, Rect } from '../types.js';

export function hits(a: Point, b: Point, r: Rect): boolean {
  const x = r.x + r.w, y = r.y + r.h;
  if ((a.x < r.x && b.x < r.x) || (a.y < r.y && b.y < r.y) ||
      (a.x > x && b.x > x) || (a.y > y && b.y > y)) return false;
  if (a.x === b.x || a.y === b.y) return true;
  const u = (r.x - a.x) / (b.x - a.x), v = (x - a.x) / (b.x - a.x);
  const s = (r.y - a.y) / (b.y - a.y), t = (y - a.y) / (b.y - a.y);
  return Math.max(Math.min(u,v), Math.min(s,t)) <= Math.min(Math.max(u,v), Math.max(s,t));
}

/** A sparse drawing can have thousands of distinct port coordinates on each
 * axis. Use a uniform mesh independent of those coordinates for navigation
 * only. Recover exact leads and unobstructed straight segments afterwards. */
export function navigator(bounds: Rect, blocks: Rect[]) {
  const size = Math.max(8, Math.sqrt(bounds.w * bounds.h / 750000), bounds.w/20000, bounds.h/20000);
  const w = Math.ceil(bounds.w/size)+1, h = Math.ceil(bounds.h/size)+1;
  const blocked = new Uint8Array(w*h), load = new Uint32Array(w*h);
  const parent = new Int32Array(w*h), seen = new Int32Array(w*h);
  const costs = new Float64Array(w*h), heap = new Heap();
  let stamp = 0;
  function cells(rect: Rect) {
    // Each navigable cell has room for a different bend on each use.
    const r = expand(rect, size*0.52);
    return { x: Math.max(0, Math.ceil((r.x-bounds.x)/size)), end: Math.min(w, Math.floor((r.x+r.w-bounds.x)/size)+1),
      top: Math.max(0, Math.ceil((r.y-bounds.y)/size)), bottom: Math.min(h, Math.floor((r.y+r.h-bounds.y)/size)+1) };
  }
  function avoid(rect: Rect) {
    const {x,end,top,bottom} = cells(rect);
    for(let i=top;i<bottom;i++) blocked.fill(1,i*w+x,i*w+end);
  }
  /** The boxes that only the present route avoids (`route`). */
  let own: Rect[] = [], closed: Uint8Array | undefined;
  blocks.forEach(avoid);
  function visible(a: Point,b: Point) {
    for(const block of blocks) if(hits(a,b,block)) return false;
    for(const block of own) if(hits(a,b,block)) return false;
    return true;
  }
  function point(index:number):Point {
    const n=load[index]! + index * 0.0731;
    // Two low-discrepancy sequences spread bends across an occupied cell.
    return { x:bounds.x+size*(index%w+((n*0.618034+0.5)%1-0.5)*0.82),
      y:bounds.y+size*(Math.floor(index/w)+((n*0.414214+0.5)%1-0.5)*0.82) };
  }
  function nearest(p:Point) {
    const x=Math.round((p.x-bounds.x)/size), y=Math.round((p.y-bounds.y)/size);
    let best=-1, distance=Infinity;
    for(let r=0;r<=6;r++){
      for(let j=y-r;j<=y+r;j++) for(let i=x-r;i<=x+r;i++) {
        const k=j*w+i;
        if(i<0||j<0||i>=w||j>=h||blocked[k]||closed?.[k]||(r && Math.abs(i-x)!==r && Math.abs(j-y)!==r)) continue;
        const q=point(k), d=Math.hypot(p.x-q.x,p.y-q.y);
        if(d<distance && visible(p,q)){best=k;distance=d}
      }
      if(best>=0) return best;
    }
    throw Error('No clear exit to the routing mesh');
  }
  /** `keep` are boxes that this route alone avoids: the other side of the frame of its own ends. */
  function route(a:Point,b:Point,keep:Rect[]=[]) {
    own=keep;
    closed=undefined;
    if(visible(a,b)) return [a,b];
    if(keep.length) {
      closed=new Uint8Array(w*h);
      for(const r of keep) {
        const {x,end,top,bottom}=cells(r);
        for(let i=top;i<bottom;i++) closed.fill(1,i*w+x,i*w+end);
      }
    }
    const start=nearest(a), goal=nearest(b);
    stamp++;
    heap.clear(); heap.push(0,start);
    seen[start]=stamp; costs[start]=0;
    const gx=goal%w, gy=Math.floor(goal/w);
    while(heap.size){
      const k=heap.pop();
      if(k===goal) break;
      if(seen[k]===-stamp) continue;
      seen[k]=-stamp;
      const x=k%w;
      for(const to of [x?k-1:-1,x<w-1?k+1:-1,k-w,k+w]){
        if(to<0||to>=w*h||blocked[to]||closed?.[to]||seen[to]===-stamp) continue;
        const cost=costs[k]!+1+Math.min(3,load[to]!*0.45);
        if(seen[to]===stamp && costs[to]!<=cost) continue;
        costs[to]=cost;parent[to]=k;seen[to]=stamp;
        heap.push(cost+1.35*(Math.abs(to%w-gx)+Math.abs(Math.floor(to/w)-gy)),to);
      }
    }
    if(seen[goal]!==stamp) throw Error('No open channel between terminals');
    const trace=[goal];
    while(trace.at(-1)!==start) trace.push(parent[trace.at(-1)!]!);
    const path=[a,...trace.reverse().map(point),b];
    // Pull a string through the corridor, keeping only necessary corners.
    const result=[a];
    for(let i=0;i<path.length-1;) {
      let j=path.length-1;
      while(j>i && !visible(path[i]!,path[j]!)) j--;
      if(i===j) throw Error('Blocked path through a narrow channel');
      result.push(path[j]!);
      i=j;
    }
    for(const k of trace) load[k]=load[k]!+1;
    return result;
  }
  /** Whether the straight run from `a` to `b` is clear of every box and of `keep`. */
  function clear(a:Point,b:Point,keep:Rect[]=[]) {
    own=keep;
    return visible(a,b);
  }
  return {route, avoid, clear};
}
