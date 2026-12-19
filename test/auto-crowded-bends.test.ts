import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parse } from '../src/input.js';
import { autoLayout, evaluate, makeNetwork } from '../src/auto/index.js';
import type { Drawing, Point, Wire } from '../src/auto/types.js';

const sheet=(name:string)=>parse(readFileSync('goldens/synthetic/'+name+'.yaml','utf8'));
// A point on segment a-b at `t`, moved `off` px square to it.
const along=(a:Point,b:Point,t:number,off:number)=>{
  const dx=b.x-a.x,dy=b.y-a.y,l=Math.hypot(dx,dy);
  return {x:a.x+dx*t-dy/l*off,y:a.y+dy*t+dx/l*off};
};

// Links of one node converge where they leave it (crowded bends, evaluate).
it('does not count the first bend of a link beside its node as crowded by another link leaving the same node',()=>{
  const doc=sheet('two-links-of-one-node-do-not-cross-at-its-face'),net=makeNetwork(doc);
  const d:Drawing=autoLayout(doc).recommended.drawing;
  const crowded=(x:Drawing)=>evaluate(net,x).metrics.crowdedBends;
  expect(crowded(d)).toBe(0);
  const pins=new Map(d.pins.map(p=>[p.id,p]));
  const owner=(id:string)=>pins.get(id)!.owner;
  // Two chords that share a node: `chord` stays, `bent` gets one bend 1 px from `chord`.
  const chords=d.links.filter(w=>w.points.length===2);
  let pair:[Wire,Wire,string]|undefined;
  for(const a of chords) for(const b of chords) {
    if(pair || a===b) continue;
    const node=[owner(a.from),owner(a.to)].find(n=>n===owner(b.from) || n===owner(b.to));
    if(node) pair=[a,b,node];
  }
  expect(pair).toBeDefined();
  const [chord,bent,node]=pair!;
  const start=owner(chord.from)===node ? chord.points[0]! : chord.points[1]!;
  const end=owner(chord.from)===node ? chord.points[1]! : chord.points[0]!;
  const route=(p:Point)=>[bent.points[0]!,p,bent.points[1]!];
  const changed=(p:Point)=>({...d,links:d.links.map(w=>w===bent ? {...w,points:route(p)} : w)});
  // Beside the node: 2 px out along the chord from its end, 1 px off it.
  const l=Math.hypot(end.x-start.x,end.y-start.y);
  expect(crowded(changed(along(start,end,2/l,1)))).toBe(0);
  // The same nearness half way along the chord counts.
  expect(crowded(changed(along(start,end,0.5,1)))).toBe(1);
  // The same bend 1 px from a link of two other nodes counts.
  const foreign=d.links.find(w=>w!==chord && w!==bent && ![owner(w.from),owner(w.to)].includes(owner(bent.from)) &&
    ![owner(w.from),owner(w.to)].includes(owner(bent.to)))!;
  expect(foreign).toBeDefined();
  const f=foreign.points;
  expect(crowded(changed(along(f[0]!,f[1]!,0.5,1)))).toBe(1);
});
