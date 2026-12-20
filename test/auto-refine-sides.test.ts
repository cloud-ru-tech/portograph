import { describe, it, expect } from 'vitest';
import { crossingPrices, listPrice, maskStore, type MaskStore, type Segment } from '../src/auto/refine.js';
import { shallowSine } from '../src/auto/evaluate.js';
import type { Point, Wire } from '../src/auto/types.js';

// The crossing price before the side masks (release 0.7.1), kept here as
// the reference: the list scan with its early return.
const turn=(a:Point,b:Point,c:Point)=>(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
const distance=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
function reference(a:Point,b:Point,others:Segment[]) {
  const x=Math.min(a.x,b.x), y=Math.min(a.y,b.y), r=Math.max(a.x,b.x), t=Math.max(a.y,b.y);
  let cost=0, visited=0;
  for (const s of others) {
    visited++;
    if (s.left>r || s.right<x || s.top>t || s.bottom<y) continue;
    const u=turn(a,b,s.a),v=turn(a,b,s.b);
    if(u*v>0) continue;
    const p=turn(s.a,s.b,a),q=turn(s.a,s.b,b);
    if(p*q>0) continue;
    if(u*v===0 || p*q===0) return {cost:Infinity,visited};
    const sine=Math.abs(u-v)/(distance(a,b)*distance(s.a,s.b));
    cost+=1+Math.max(0,0.4-sine)+(sine<shallowSine ? 2 : 0);
  }
  return {cost,visited};
}

// A small deterministic generator: the test must not depend on the run.
function random(seed:number) {
  return () => {
    seed=(seed*1103515245+12345)%2147483648;
    return seed/2147483648;
  };
}

const wire={id:'w',from:'a',to:'b',points:[]} as unknown as Wire;
const segment=(a:Point,b:Point):Segment=>({a,b,wire,left:Math.min(a.x,b.x),right:Math.max(a.x,b.x),top:Math.min(a.y,b.y),bottom:Math.max(a.y,b.y)});

function check(sites:Point[], others:Segment[], store:MaskStore=maskStore()) {
  const probe={masked:0};
  const price=crossingPrices(sites,others,store,probe);
  let scans=0, compared=0;
  for (let i=0;i<sites.length;i++) for (let j=0;j<sites.length;j++) {
    if (i===j) continue;
    const want=reference(sites[i]!,sites[j]!,others);
    const got=price(i,j,distance(sites[i]!,sites[j]!));
    expect(Object.is(got,want.cost)).toBe(true);
    scans+=want.visited;
    compared++;
  }
  // The masks skip only segments that the list scan visits.
  expect(probe.masked).toBeLessThanOrEqual(scans);
  return {compared,probe};
}

describe('side masks of the refine crossing price',()=>{
  it('agree with the list scan on random sites and segments, also with more than 32 segments',()=>{
    const next=random(11);
    const pick=(scale:number)=>({x:Math.round(next()*scale*4)/4,y:Math.round(next()*scale*4)/4});
    let masked=0;
    for (let round=0;round<40;round++) {
      const others=Array.from({length:1+Math.floor(next()*70)},()=>segment(pick(400),pick(400)));
      // Sites on the segment lines and at their ends: collinear and touching cases.
      const sites=Array.from({length:24},()=>pick(400));
      for (const s of others.slice(0,6)) {
        sites.push({...s.a});
        sites.push({x:(s.a.x+s.b.x)/2,y:(s.a.y+s.b.y)/2});
        sites.push({x:2*s.b.x-s.a.x,y:2*s.b.y-s.a.y});
      }
      masked+=check(sites,others).probe.masked;
    }
    expect(masked).toBeGreaterThan(0);
  });

  it('agree near the smallest doubles, where a product of two sides can round to zero',()=>{
    const next=random(5);
    for (const scale of [1e-160,1e-161,1e-162,1e-170,5e-324]) {
      const pick=()=>({x:Math.round(next()*8)*scale,y:Math.round(next()*8)*scale});
      const others=Array.from({length:20},()=>segment(pick(),pick()));
      const sites=Array.from({length:16},pick);
      check(sites,others);
    }
  });

  it('agree when the detours of one refine call share a store',()=>{
    // The rows of an earlier detour stay in the store: a later detour with
    // other sites and fewer segments must not read them.
    const next=random(23);
    const pick=()=>({x:Math.round(next()*1600)/4,y:Math.round(next()*1600)/4});
    const store=maskStore();
    for (const [count,length] of [[60,40],[20,12],[90,70],[8,3]] as const) {
      const others=Array.from({length},()=>segment(pick(),pick()));
      check(Array.from({length:count},pick),others,store);
    }
  });

  it('price a chord with an unclassified end by the list scan, and mask none',()=>{
    // Each site is the end of one chord only: no site pays its rent, so no
    // row is built and nothing is masked.
    const next=random(31);
    const pick=()=>({x:Math.round(next()*1600)/4,y:Math.round(next()*1600)/4});
    const others=Array.from({length:50},()=>segment(pick(),pick()));
    const sites=Array.from({length:20},pick);
    const probe={masked:0};
    const price=crossingPrices(sites,others,maskStore(),probe);
    for (let i=0;i<sites.length;i+=2) {
      const want=reference(sites[i]!,sites[i+1]!,others);
      expect(Object.is(price(i,i+1,distance(sites[i]!,sites[i+1]!)),want.cost)).toBe(true);
    }
    expect(probe.masked).toBe(0);
  });

  it('agree on axis-parallel wires, shared lengths and repeated sites',()=>{
    const others=[segment({x:0,y:0},{x:100,y:0}),segment({x:50,y:-50},{x:50,y:50}),segment({x:0,y:0},{x:100,y:0}),
      segment({x:100,y:0},{x:100,y:100})];
    const sites=[{x:0,y:0},{x:100,y:0},{x:25,y:0},{x:-10,y:0},{x:50,y:10},{x:50,y:-10},{x:100,y:50},{x:0,y:0},{x:120,y:-5}];
    check(sites,others);
  });

  it('agree with the current scalar price on a same-side near miss',()=>{
    // The chord (10,0)-(90,10) ends 0.86 px beside the first segment: the
    // boxes meet and the segment line runs across the chord line, so the
    // scalar price tests it, but both chord ends lie on one side of the
    // segment line, so the masks skip it. The second segment crosses the
    // chord. The current scalar price (the list scan of refine) must give
    // the same double as the masks, so a later price term for a near miss
    // that the masks skip fails here.
    const others=[segment({x:85,y:20},{x:100,y:-5}),segment({x:50,y:-20},{x:50,y:30})];
    const sites=[{x:10,y:0},{x:90,y:10}];
    const a=sites[0]!, b=sites[1]!, length=distance(a,b);
    const probe={masked:0};
    const price=crossingPrices(sites,others,maskStore(),probe);
    const scalar=listPrice(a,b,length,others);
    expect(scalar).toBeGreaterThan(0);
    // The first call pays the rent of both ends; the second uses the masks.
    expect(Object.is(price(0,1,length),scalar)).toBe(true);
    expect(probe.masked).toBe(0);
    expect(Object.is(price(0,1,length),scalar)).toBe(true);
    expect(probe.masked).toBe(1);
  });
});
