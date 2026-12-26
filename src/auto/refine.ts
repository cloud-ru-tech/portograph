import { frameEnds } from '../attachment.js';
import { labelSpot } from './angular.js';
import { center } from './place.js';
import { shallowSine } from './evaluate.js';
import { expand, overlaps } from './routing/labels.js';
import { hits } from './routing/visibility.js';
import { Heap } from './routing/search.js';
import type { Body, Drawing, Point, Rect, Terminal, Wire } from './types.js';

export type Segment = { a: Point; b: Point; wire: Wire; left: number; right: number; top: number; bottom: number };
function segments(wire: Wire): Segment[] {
  return wire.points.slice(1).map((b,i) => {
    const a=wire.points[i]!;
    return {a,b,wire,left:Math.min(a.x,b.x),right:Math.max(a.x,b.x),top:Math.min(a.y,b.y),bottom:Math.max(a.y,b.y)};
  });
}
const distance = (a:Point,b:Point) => Math.hypot(a.x-b.x,a.y-b.y);
const turn = (a:Point,b:Point,c:Point) => (b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
const bend = 0.42;
const lengthCost = 1/520;

// Score only the candidate's intersections with the rest of the sheet.
// A touch at a corner or a shared length would look like a connection.
function penalty(a:Point,b:Point,others:Segment[]) {
  return listPrice(a,b,distance(a,b),others);
}

/** The crossing price of the chord a-b against `others` in list order:
 * the scan of release 0.7.1 with its early return at the first touch.
 * `length` is `distance(a,b)`. Exported for the tests: the scalar price
 * that the masked price of `crossingPrices` must equal. */
export function listPrice(a:Point,b:Point,length:number,others:readonly Segment[]) {
  const x=Math.min(a.x,b.x), y=Math.min(a.y,b.y), r=Math.max(a.x,b.x), t=Math.max(a.y,b.y);
  let cost=0;
  for (const s of others) {
    if (s.left>r || s.right<x || s.top>t || s.bottom<y) continue;
    const charge=crossingPrice(a,b,s,length);
    if (charge===Infinity) return Infinity;
    cost+=charge;
  }
  return cost;
}

/** The price of one foreign segment whose box meets the box of the chord
 * a-b: 0 when they do not meet, Infinity on a touch, else the crossing
 * charge. `length` is `distance(a,b)`. Adding a 0 charge leaves a sum
 * unchanged, so a sum of prices equals the sum over the crossings. */
function crossingPrice(a:Point,b:Point,s:Segment,length:number) {
  const u=turn(a,b,s.a),v=turn(a,b,s.b);
  if(u*v>0) return 0;
  const p=turn(s.a,s.b,a),q=turn(s.a,s.b,b);
  if(p*q>0) return 0;
  if(u*v===0 || p*q===0) return Infinity;
  const sine=Math.abs(u-v)/(length*distance(s.a,s.b));
  // A very shallow crossing can hide the separation of two strands.
  // Give the search room to try a short detour around that crossing.
  return 1+Math.max(0,0.4-sine)+(sine<shallowSine ? 2 : 0);
}

/** A side of magnitude above this, in px squared (a side is a cross
 * product of two px vectors), proves that the product of two sides of the
 * same sign is positive in floating point: the exact product exceeds
 * (sqrt(MIN_VALUE) (1 - 2^-53))^2 > MIN_VALUE / 2, so it rounds to at least
 * MIN_VALUE (or to Infinity), never to 0. */
const SIDE_FLOOR=Math.sqrt(Number.MIN_VALUE);

/** The plain scans with a site as an end before its row is built: a
 * measured choice, not a proof of equal cost. A row is one full pass over
 * the foreign segments (a side and four box tests per segment). A plain
 * scan is at most one pass with one box test per segment, but it stops at
 * its first touch, and only a segment that passes the box test costs side
 * tests, so a scan can cost much less than a row. What one paid scan does
 * bound: every row follows a plain scan with that site as an end, and a
 * scan has two ends, so a detour builds at most two rows per plain scan it
 * made, and a detour that prices one chord per site builds no row. Round 6
 * of ticket 10 measured 1 against main on the slow corpus sheet, ntp and
 * two constructed inputs that price few chords per site. */
const RENT=1;
/** A state above RENT: the row of the site is built. */
const CLASSIFIED=RENT+1;

/** Storage of the mask rows that the detours of one `refine` call share,
 * so that a detour does not allocate a row per site. A row is reset when
 * it is built again, so rows of an earlier detour are never read. */
export interface MaskStore { bits:Uint32Array; paid:Uint32Array; segments:Float64Array }
/** Test access to the skips of `crossingPrices`. */
export interface MaskProbe { masked:number }
export const maskStore=():MaskStore=>({bits:new Uint32Array(0),paid:new Uint32Array(0),segments:new Float64Array(0)});

/** The crossing prices of the chords between the sites of one detour.
 * The foreign segments do not change during a detour, so each site gets
 * one row of bits per segment, six bits a segment:
 * - the side of the site to the supporting line of the segment,
 *   `turn(s.a,s.b,site)`, beyond SIDE_FLOOR above or below 0: the same
 *   double that `crossingPrice` computes as p or q for a chord with that
 *   site as an end. When both ends lie strictly on one side, p*q > 0 in
 *   floating point, so `crossingPrice` returns 0, and never Infinity.
 * - the box of the segment strictly beyond the site in x or in y
 *   (`s.left > site.x`, `s.right < site.x`, `s.top > site.y`,
 *   `s.bottom < site.y`). Both ends beyond on one of the four is the box
 *   test of the list scan: `s.left > max(a.x,b.x)` holds exactly when
 *   `s.left > a.x` and `s.left > b.x`, the same comparisons of doubles.
 * A segment with both ends on one side or beyond one box edge adds 0: the
 * mask skips it. Every other segment goes through `crossingPrice`, in list
 * order (lowest bit of the lowest word first), so the sum adds the same
 * nonzero terms in the same order and the first Infinity is the same. A
 * chord with an end that is not yet classified (see RENT) takes the list
 * scan. Bits are 32 a word, the width of JS bitwise operators. `probe`,
 * for tests only, adds the segments that the masks skip without a test. */
export function crossingPrices(sites:readonly Point[], others:readonly Segment[],
  store:MaskStore=maskStore(), probe?:MaskProbe) {
  const words=Math.ceil(others.length/32), width=6*words;
  // Per site a row: for each word, the six masks side +, side -, box
  // right, box left, box below, box above, next to each other.
  if (store.bits.length<sites.length*width) store.bits=new Uint32Array(Math.max(sites.length*width,2*store.bits.length));
  if (store.paid.length<sites.length) store.paid=new Uint32Array(Math.max(sites.length,2*store.paid.length));
  const bits=store.bits, paid=store.paid;
  // paid[i]: the plain scans of site i up to RENT, CLASSIFIED when its row
  // is built.
  paid.fill(0,0,sites.length);
  // The segments as numbers, read on the first classification: per segment
  // a.x, a.y, b.x - a.x, b.y - a.y, left, right, top, bottom.
  let loaded=false;
  const load=() => {
    if (store.segments.length<8*others.length) store.segments=new Float64Array(Math.max(8*others.length,2*store.segments.length));
    const g=store.segments;
    for (let k=0, o=0;k<others.length;k++, o+=8) {
      const s=others[k]!;
      g[o]=s.a.x; g[o+1]=s.a.y; g[o+2]=s.b.x-s.a.x; g[o+3]=s.b.y-s.a.y;
      g[o+4]=s.left; g[o+5]=s.right; g[o+6]=s.top; g[o+7]=s.bottom;
    }
    loaded=true;
  };
  const classify=(i:number) => {
    if (!loaded) load();
    const g=store.segments, x=sites[i]!.x, y=sites[i]!.y, row=i*width;
    bits.fill(0,row,row+width);
    for (let k=0, o=0;k<others.length;k++, o+=8) {
      // turn(s.a,s.b,site), the same operations in the same order.
      const side=g[o+2]!*(y-g[o+1]!)-g[o+3]!*(x-g[o]!), base=row+6*(k>>>5), bit=1<<(k%32);
      if (side>SIDE_FLOOR) bits[base]=bits[base]!|bit;
      else if (side< -SIDE_FLOOR) bits[base+1]=bits[base+1]!|bit;
      if (g[o+4]!>x) bits[base+2]=bits[base+2]!|bit;
      if (g[o+5]!<x) bits[base+3]=bits[base+3]!|bit;
      if (g[o+6]!>y) bits[base+4]=bits[base+4]!|bit;
      if (g[o+7]!<y) bits[base+5]=bits[base+5]!|bit;
    }
    paid[i]=CLASSIFIED;
  };
  return (i:number, j:number, length:number) => {
    const a=sites[i]!, b=sites[j]!;
    // A mask needs both ends: buy only when each end is classified or has
    // paid its rent, else both ends pay one more plain scan.
    if (paid[i]!<RENT || paid[j]!<RENT) {
      if (paid[i]!<RENT) paid[i]=paid[i]!+1;
      if (paid[j]!<RENT) paid[j]=paid[j]!+1;
      return listPrice(a,b,length,others);
    }
    if (paid[i]===RENT) classify(i);
    if (paid[j]===RENT) classify(j);
    let cost=0, tested=0;
    for (let word=0, p=i*width, q=j*width;word<words;word++, p+=6, q+=6) {
      let active=~((bits[p]!&bits[q]!)|(bits[p+1]!&bits[q+1]!)|(bits[p+2]!&bits[q+2]!)|
        (bits[p+3]!&bits[q+3]!)|(bits[p+4]!&bits[q+4]!)|(bits[p+5]!&bits[q+5]!));
      while (active) {
        const k=word*32+31-Math.clz32(active&-active);
        if (k>=others.length) break;
        active&=active-1;
        tested++;
        const charge=crossingPrice(a,b,others[k]!,length);
        if (charge===Infinity) {
          // The list scan would have visited segments 0..k.
          if (probe) probe.masked+=k+1-tested;
          return Infinity;
        }
        cost+=charge;
      }
    }
    if (probe) probe.masked+=others.length-tested;
    return cost;
  };
}

function leave(pin: Terminal, p: Point, q: Point) {
  const dx=q.x-p.x, dy=q.y-p.y;
  const along = pin.side==='N' ? -dy : pin.side==='S' ? dy : pin.side==='W' ? -dx : dx;
  return along >= distance(p,q)*0.22;
}

function corners(r:Rect, gap:number): Point[] {
  const x=r.x-gap,y=r.y-gap,u=r.x+r.w+gap,v=r.y+r.h+gap;
  return [{x,y},{x:u,y},{x,y:v},{x:u,y:v}];
}

/** Sample spare slots on the same device. Keep authored boxes, shared
 * ports and frame anchors fixed. Never move a port onto another route. */
function exits(pin: Terminal, owner: Body, target:Point, solids: Rect[], others: Segment[]) {
  const options=[pin];
  if(pin.kind!=='anonymous') return options;
  for(const side of ['N','S','E','W'] as const) {
    const row=side==='N'||side==='S';
    if(owner.mesh && !row) continue;
    const min=row ? (owner.mesh ? owner.titleBox.x+owner.titleBox.w+12 : owner.x+8) : owner.y+8;
    const max=row ? owner.x+owner.w-8 : owner.y+owner.h-8;
    const slots=Math.min(8,Math.max(1,Math.floor((max-min)/14)));
    const anchors=Array.from({length:slots+1},(_,i)=>min+i*(max-min)/slots);
    anchors.unshift(Math.min(max,Math.max(min,row?target.x:target.y)));
    for(const along of anchors) {
      const x=row ? along : side==='E' ? owner.x+owner.w : owner.x;
      const y=!row ? along : side==='S' ? owner.y+owner.h : owner.y;
      const p={...pin,side,x:x-pin.w/2,y:y-pin.h/2};
      const clear=expand(p,3);
      if(options.some(t=>overlaps(t,p)) || solids.some(r=>overlaps(clear,r)) ||
        others.some(s=>hits(s.a,s.b,clear))) continue;
      options.push(p);
    }
  }
  return options;
}

/** One immutable obstruction set per detour. Bucket both closed bounding
 * boxes inclusively, including touches at cell borders. Only hits decides
 * whether a chord is blocked. Clamping also covers sites outside the sheet. */
function obstructionTest(solids:Rect[]) {
  if(solids.length<32) return (a:Point,b:Point)=>solids.some(r=>hits(a,b,r));
  let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
  for(const r of solids) {
    left=Math.min(left,r.x); top=Math.min(top,r.y);
    right=Math.max(right,r.x+r.w); bottom=Math.max(bottom,r.y+r.h);
  }
  const n=Math.min(32,Math.ceil(Math.sqrt(solids.length)));
  const dx=Math.max(1,(right-left)/n),dy=Math.max(1,(bottom-top)/n);
  const col=(x:number)=>Math.max(0,Math.min(n-1,Math.floor((x-left)/dx)));
  const row=(y:number)=>Math.max(0,Math.min(n-1,Math.floor((y-top)/dy)));
  const cells:Rect[][]=Array.from({length:n*n},()=>[]);
  for(const r of solids) {
    const x=col(r.x),end=col(r.x+r.w),last=row(r.y+r.h);
    for(let j=row(r.y);j<=last;j++) for(let i=x;i<=end;i++) cells[j*n+i]!.push(r);
  }
  return (a:Point,b:Point)=>{
    const x=col(Math.min(a.x,b.x)),end=col(Math.max(a.x,b.x));
    const last=row(Math.max(a.y,b.y));
    for(let j=row(Math.min(a.y,b.y));j<=last;j++) for(let i=x;i<=end;i++) {
      for(const r of cells[j*n+i]!) if(hits(a,b,r)) return true;
    }
    return false;
  };
}

/** Shortest path on a small visibility graph around the current route.
 * Start and goal sets include alternative slots, so a change of side and
 * the resulting change in crossings are evaluated in the same search. */
function detour(w: Wire, starts: Terminal[], ends: Terminal[], solids: Rect[], sites: Point[],
  others: Segment[], budget: {remaining: number}, store: MaskStore) {
  const a=center(starts[0]!),b=center(ends[0]!);
  let best=0;
  for (const s of segments(w)) best+=penalty(s.a,s.b,others)+lengthCost*distance(s.a,s.b);
  best+=(w.points.length-2)*bend;
  if (!Number.isFinite(best)) return;
  const path = [...starts.map(center),...ends.map(center),...w.points.slice(1,-1)];
  const range = distance(a,b)+Math.min(1400,150+best*100);
  const local = sites.filter(p=>distance(p,a)+distance(p,b)<range);
  const limit=best>6 ? 220:64;
  if (local.length>limit) local.sort((p,q)=>distance(p,a)+distance(p,b)-distance(q,a)-distance(q,b));
  path.push(...local.slice(0,limit));
  const dist=new Float64Array(path.length).fill(best);
  const prev=new Int32Array(path.length);
  const closed=new Uint8Array(path.length);
  const heap=new Heap();
  const first=starts.length, last=first+ends.length;
  for(let i=0;i<first;i++) {
    heap.push(0,i);
    dist[i]=0;
  }
  const radius=Math.max(...ends.map(p=>distance(center(p),b)));
  const heuristic=path.map((q,j)=>j<last ? 0 : Math.max(0,distance(q,b)-radius)*lengthCost+bend);
  const blocked=obstructionTest(solids);
  const price=crossingPrices(path,others,store);
  while(heap.size) {
    const i=heap.pop();
    if (closed[i]) continue;
    if (i>=first && i<last) {
      const points=[path[i]!];
      let j=i;
      while(j>=first) { j=prev[j]!; points.push(path[j]!); }
      return {points:points.reverse(),start:starts[j]!,end:ends[i-first]!};
    }
    closed[i]=1;
    const p=path[i]!;
    for(let j=first;j<path.length;j++){
      if(closed[j]) continue;
      const q=path[j]!, length=distance(p,q);
      if(length<1) continue;
      let cost=dist[i]!+length*lengthCost+(i<first?0:bend);
      const h=heuristic[j]!;
      if(cost>=dist[j]! || cost+h>=best-1e-5) continue;
      if((i<first&&!leave(starts[i]!,p,q)) || (j<last&&!leave(ends[j-first]!,q,p))) continue;
      if (--budget.remaining < 0) return;
      if(blocked(p,q)) continue;
      cost+=price(i,j,length);
      if(cost>=dist[j]! || cost+h>=best-1e-5) continue;
      if(j<last) best=cost;
      dist[j]=cost;prev[j]=i;
      heap.push(cost+h,j);
    }
  }
}

/** Refine a copy. The caller rechecks the full drawing before accepting it. */
export function refine(d:Drawing, only?: ReadonlySet<string>): Drawing {
  // Bound work by the number of potential obstruction checks per chord.
  // Exhaustion leaves the remaining cables on their original legal paths.
  const budget={remaining:Math.floor(1_500_000_000/(d.pins.length+d.items.length+3*d.links.length))};
  const store=maskStore();
  const result=structuredClone(d);
  const pins=new Map(result.pins.map(p=>[p.id,p]));
  const bodies=new Map(result.items.map(b=>[b.id,b]));
  const obstacles = result.items.map(b=>({id:b.id,r:b.kind==='group'?b.titleBox:b}));
  const frames=result.items.filter(b=>b.kind==='group');
  const {onFrame}=frameEnds(result.items);
  const lines=new Map(result.links.map(w=>[w,segments(w)]));
  for (let pass=0;pass<3 && budget.remaining>0;pass++) {
    const all=[...lines.values()].flat();
    const priority = result.links.filter(w=>!only || only.has(w.id)).map(w=>{
      const a=pins.get(w.from)!,b=pins.get(w.to)!;
      const others=all.filter(s=>s.wire!==w);
      const load=lines.get(w)!.reduce((sum,s)=>sum+penalty(s.a,s.b,others),0);
      return {w,a,b,load};
    }).filter(({w,a,b,load})=>!a.fan&&!b.fan&&!onFrame(a)&&!onFrame(b)&&
      (load>0 || w.points.length>2)).sort((a,b)=>b.load-a.load);
    for(const {w,a,b} of priority){
      if (budget.remaining<=0) break;
      if(a.owner===b.owner) continue;
      const labels=result.links.flatMap(l=>l!==w&&l.labelBox?[l.labelBox]:[]);
      const solids=[...obstacles.filter(o=>o.id!==a.owner&&o.id!==b.owner).map(o=>expand(o.r,2)),
        ...result.pins.filter(p=>p!==a&&p!==b).map(p=>expand(p,1)),...labels.map(l=>expand(l,2))];
      const gap=pass===2?40:pass?21:10;
      const sites=[...obstacles.flatMap(o=>corners(o.r,gap)),...labels.flatMap(l=>corners(l,gap))];
      const others=[...lines.values()].flat().filter(s=>s.wire!==w);
      const u=bodies.get(a.owner)!,v=bodies.get(b.owner)!;
      const starts=exits(a,u,center(b),solids,others),ends=exits(b,v,center(a),solids,others);
      solids.push(expand(u,-0.001),expand(v,-0.001));
      const next=detour(w,starts,ends,solids,sites,others,budget,store);
      if(next){
        if (w.label) {
          const label=labelSpot(w.label,next.points,r=>{
            const box=expand(r,4);
            return !solids.some(o=>overlaps(o,box))&&!overlaps(next.start,box)&&!overlaps(next.end,box)&&
              !frames.some(f=>overlaps(f,box)&&(f.x>box.x||f.y>box.y||f.x+f.w<box.x+box.w||f.y+f.h<box.y+box.h))&&
              !others.some(s=>hits(s.a,s.b,box));
          });
          if(!label) continue;
          w.labelBox=label;
        }
        Object.assign(a,next.start);
        Object.assign(b,next.end);
        w.points=next.points;
        lines.set(w,segments(w));
      }
    }
  }
  for(const w of result.links) delete w.trace;
  return result;
}
