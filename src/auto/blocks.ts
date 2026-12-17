import { isBend } from './evaluate.js';
import { bankedFabric } from './fabric.js';
import type { Drawing, Network, Point, Wire } from './types.js';

export interface Block { rows:[string[],string[]]; members:string[] }
export interface Protection { blocks:Block[]; ids:Set<string> }
export const blockWork=()=>({
  scans:0,scanExhausted:false,sceneTooLarge:false,banked:false,blocks:0,members:0,
  attempts:0,noSlots:0,checked:0,exhausted:false,changed:0,guarded:0,
});
export type BlockWork=ReturnType<typeof blockWork>;

// Common-neighbour intersections can grow exponentially. Use the same
// order of search work as the detour shortlist. On a cutoff discard the
// incomplete catalogue so that its early subsets never acquire priority.
const scanLimit=1_000_000; // heuristic bound on comparison work per network
const setLimit=4096; // heuristic memory cap for intersected rows in one direction
const setupLimit=3000; // same item and pin bound as the wiring passes
const cableLimit=1100; // dense matrix limit in adaptive
// The nonempty rows are disjoint and sorted, so their first nodes differ.
const key=(a:string[],b:string[])=>JSON.stringify(a[0]! < b[0]! ? [a,b] : [b,a]);
type Rows=Block['rows'];
const subset=(a:string[],b:string[])=>a.length<=b.length && a.every(x=>b.includes(x));
const contains=([a,b]:Rows,[c,d]:Rows)=>subset(c,a)&&subset(d,b)||subset(c,b)&&subset(d,a);

/** Find complete cuts before looking at a placement. Direction separates
 * successive tiers sharing the middle row. A whole pair of groups or an
 * otherwise independent pair of rows may also have mixed directions. */
export function detectBlocks(net:Network,work=blockWork()):Protection {
  const empty={blocks:[],ids:new Set<string>()};
  if(net.links.length<4) return empty;
  if(net.items.length+net.pins.length>setupLimit || net.links.length>cableLimit) {
    work.sceneTooLarge=true;
    return empty;
  }
  if(bankedFabric(net)) {work.banked=true;return empty;}
  const nodes=net.items.filter(b=>b.kind==='node').map(b=>b.id).sort();
  const directed=new Map(nodes.map(id=>[id,new Set<string>()]));
  const near=new Map(nodes.map(id=>[id,new Set<string>()]));
  const pins=new Map(net.pins.map(p=>[p.id,p]));
  const cells=new Map<string,string|null>();
  for(const l of net.links) {
    const a=pins.get(l.from)!,b=pins.get(l.to)!,u=a.owner,v=b.owner;
    if(u===v || !near.has(u) || !near.has(v)) continue;
    directed.get(u)!.add(v);
    near.get(u)!.add(v);
    near.get(v)!.add(u);
    const pair=key([u],[v]);
    const overlay=l.class?.split(/\s+/).some(t=>['signal','flow','sync','dashed','dotted'].includes(t));
    const excluded=overlay || l.label || a.fan || b.fan || l.dash && l.dash!=='none' || cells.has(pair);
    cells.set(pair,excluded?null:l.id);
  }
  const groups=new Map<string,string[]>();
  for(const n of net.items) if(n.kind==='node' && n.parent) {
    if(!groups.has(n.parent)) groups.set(n.parent,[]);
    groups.get(n.parent)!.push(n.id);
  }
  const sides=[...groups.values()].filter(a=>a.length>=2).map(a=>a.sort());
  function scan(count=1) {
    if(work.scans+count>scanLimit) {work.scanExhausted=true;return false;}
    work.scans+=count;
    return true;
  }
  const cuts=new Map<string,Rows>();
  for(const [i,a] of sides.entries()) for(const b of sides.slice(i+1)) {
    if(!scan(a.length*b.length)) return empty;
    if(a.every(u=>b.every(v=>near.get(u)!.has(v)))) cuts.set(key(a,b),[a,b]);
  }
  const independent=(row:string[])=>row.every(u=>row.every(v=>!near.get(u)!.has(v)));
  for(const graph of [directed,near]) {
    const sets=new Map<string,string[]>();
    for(const adj of graph.values()) if(adj.size>=2) {
      // Intersect with a snapshot. All previous intersections are already closed.
      for(const row of [...sets.values(),[...adj].sort()]) {
        if(!scan(row.length)) return empty;
        const common=row.filter(id=>adj.has(id));
        if(common.length>=2) sets.set(JSON.stringify(common),common);
        if(sets.size>setLimit) {work.scanExhausted=true;return empty;}
      }
    }
    for(const b of sets.values()) {
      const a:string[]=[];
      for(const u of nodes) {
        if(!scan(b.length)) return empty;
        if(b.every(v=>graph.get(u)!.has(v))) a.push(u);
      }
      if(a.length<2) continue;
      if(graph===near) {
        if(!scan(a.length*a.length+b.length*b.length)) return empty;
        if(!independent(a) || !independent(b)) continue;
        let found=false;
        for(const cut of cuts.values()) {
          if(!scan((a.length+b.length)*(cut[0].length+cut[1].length))) return empty;
          if(contains([a,b],cut)) {found=true;break;}
        }
        if(found) continue;
      }
      cuts.set(key(a,b),[a,b]);
    }
  }
  const blocks:Block[]=[];
  outer: for(const rows of cuts.values()) {
    for(const other of cuts.values()) {
      if(!scan((rows[0].length+rows[1].length)*(other[0].length+other[1].length))) return empty;
      if(other!==rows && contains(other,rows)) continue outer;
    }
    const [a,b]=rows,union=new Set([...a,...b]);
    const closed=rows.some(row=>row.every(u=>[...near.get(u)!].every(v=>union.has(v))));
    const whole=rows.every(row=>sides.some(s=>s.length===row.length && subset(row,s)));
    if(!closed && !whole) continue;
    const members:string[]=[];
    for(const u of a) for(const v of b) {
      if(!scan()) return empty;
      const id=cells.get(key([u],[v]));
      if(!id) continue outer;
      members.push(id);
    }
    blocks.push({rows,members});
  }
  // Prefer larger blocks. Ties use solver content rank, never public IDs.
  const rank=new Map(net.links.map((w,i)=>[w.id,i]));
  for(const block of blocks) block.members.sort((a,b)=>rank.get(a)!-rank.get(b)!);
  blocks.sort((a,b)=>{
    if(a.members.length!==b.members.length) return b.members.length-a.members.length;
    const i=a.members.findIndex((id,j)=>id!==b.members[j]);
    return i<0?0:rank.get(a.members[i]!)!-rank.get(b.members[i]!)!;
  });
  const ids=new Set(blocks.flatMap(b=>b.members));
  work.blocks=blocks.length;
  work.members=ids.size;
  return {blocks,ids};
}

// Maximum excess in px (inclusive) in the block census. Match the
// resolution of sheet-check, but measure total path length here.
const chordTolerance=1e-5;
// A collinear reversal has no measured turn but is not a chord.
export function bent(w:Wire) {
  const z=w.points;
  if(z.length<=2) return false;
  const length=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
  const chord=length(z[0]!,z.at(-1)!);
  let run=0;
  for(let i=1;i<z.length;i++) {
    if(i>1 && isBend(z[i-2]!,z[i-1]!,z[i]!)) return true;
    run+=length(z[i-1]!,z[i]!);
  }
  return run>chord+chordTolerance;
}
export function bentMembers(d:Drawing,ids:Set<string>) {
  return new Set(d.links.filter(w=>ids.has(w.id) && bent(w)).map(w=>w.id));
}
export function keepsChords(before:Drawing,after:Drawing,ids:Set<string>) {
  if(!ids.size) return true;
  const old=bentMembers(before,ids);
  return after.links.every(w=>!ids.has(w.id) || !bent(w) || old.has(w.id));
}
