import type { Body, Drawing, Point, TreeBody, Wire } from './types.js';
import { enters } from './evaluate.js';

// A group title with a halo paints above the chords that pass behind it in
// SVG and PNG, which paint such titles last. draw.io has no halo: there the
// title is the label of its frame, and a chord crosses the text.
// `haloParent` is a rule of the layout: `evaluate` accepts a chord behind a
// title only where one paint order of nested frames can show every frame it
// enters below it and every title above it. The rule decides which drawings
// are valid, so it stays as it is, also without a halo in draw.io.
// `haloOrder` is that paint order, and `bodySpans` says what paints after
// what in an order. The draw.io export starts from the same order and moves
// a sibling only for the links it would hide (`link-parents.ts`).

const segment=(a:Point,b:Point)=>({a,b,minX:Math.min(a.x,b.x),minY:Math.min(a.y,b.y),maxX:Math.max(a.x,b.x),maxY:Math.max(a.y,b.y)});

/**
 * The paint order that `haloParent` reads, a preorder of the group tree: each parent before
 * its children. Among siblings, groups without a haloed title first, then
 * nodes, then the subtrees that hold a haloed title, so a chord held by
 * such a subtree (`haloParent`) paints over the root nodes it ends on. A chord
 * behind a haloed title is held at the end of that title's subtree, so
 * every other frame it enters must start before: such a frame's sibling
 * subtree comes first. Last tie-break: the id (R3). The order depends on
 * the drawing, never on the order of `items` or `links`.
 */
export function haloOrder<B extends TreeBody=Body>(d:{ items: readonly B[]; links: readonly Pick<Wire,'points'>[] }):B[] {
  const items=new Map(d.items.map(b=>[b.id,b]));
  const halo=new Set<string>();
  const path=(b:B)=>{
    const up:string[]=[];
    for(let p:B|undefined=b;p;p=p.parent===undefined?undefined:items.get(p.parent)) up.unshift(p.id);
    return up;
  };
  for(const b of d.items) if(b.titleHalo) for(const id of path(b)) halo.add(id);
  // Sibling precedence: subtree `a` before subtree `b`, on a shared parent.
  const before=new Map<string,Set<string>>();
  for(const w of d.links) {
    if(w.points.length!==2) continue;
    const s=segment(w.points[0]!,w.points[1]!);
    const titles=d.items.filter(b=>b.kind==='group' && b.titleHalo && enters(s,b.titleBox));
    if(!titles.length) continue;
    // Haloed titles on one chord must nest; the innermost holds the chord.
    const inner=titles.reduce((x,y)=>path(y).length>path(x).length || (path(y).length===path(x).length && y.id<x.id)?y:x);
    const ip=path(inner);
    for(const f of d.items) {
      if(f.kind!=='group' || !enters(s,f)) continue;
      const fp=path(f);
      let k=0;
      while(k<fp.length && k<ip.length && fp[k]===ip[k]) k++;
      if(k===fp.length || k===ip.length) continue;
      if(!before.has(fp[k]!)) before.set(fp[k]!,new Set());
      before.get(fp[k]!)!.add(ip[k]!);
    }
  }
  const rank=(b:B)=>b.kind!=='group' ? 1 : halo.has(b.id) ? 2 : 0;
  const key=(a:B,b:B)=>rank(a)-rank(b) || (a.id<b.id?-1:a.id>b.id?1:0);
  const children=new Map<string|undefined,B[]>();
  for(const b of d.items) {
    const parent=b.parent!==undefined && items.has(b.parent) ? b.parent : undefined;
    if(!children.has(parent)) children.set(parent,[]);
    children.get(parent)!.push(b);
  }
  const out:B[]=[];
  const visit=(b:B)=>{
    out.push(b);
    for(const c of siblings(children.get(b.id)??[])) visit(c);
  };
  // Kahn's order on the precedence edges, smallest key first. An edge
  // inside a cycle is dropped; `evaluate` refuses the chord no order can paint.
  function siblings(list:B[]) {
    const left=[...list].sort(key),done:B[]=[];
    while(left.length) {
      const ready=left.find(b=>!left.some(a=>a!==b && before.get(a.id)?.has(b.id))) ?? left[0]!;
      done.push(ready);
      left.splice(left.indexOf(ready),1);
    }
    return done;
  }
  for(const b of siblings(children.get(undefined)??[])) visit(b);
  return out;
}

/** Preorder start and subtree end of each body in the preorder `bodies`. */
export function bodySpans(d:{ items: readonly TreeBody[]; links: readonly Pick<Wire,'points'>[] },bodies:readonly TreeBody[]=haloOrder(d)) {
  const children=new Map<string|undefined,TreeBody[]>();
  for(const b of bodies) {
    if(!children.has(b.parent)) children.set(b.parent,[]);
    children.get(b.parent)!.push(b);
  }
  const span=new Map<string,{start:number;end:number}>();
  let at=0;
  const visit=(b:TreeBody)=>{
    const start=at++;
    for(const c of children.get(b.id)??[]) visit(c);
    span.set(b.id,{start,end:at-1});
  };
  for(const b of children.get(undefined)??[]) visit(b);
  return span;
}

/**
 * The frame that can hold a wire in a nested paint order: `undefined` when it
 * passes behind no haloed title, the id of a group when it does, and `null`
 * when no frame paints every frame it enters below it and every haloed
 * title it enters above it.
 */
export function haloParent(d:Pick<Drawing,'items'|'links'>,w:Pick<Wire,'points'>,order=bodySpans(d)):string|null|undefined {
  if(w.points.length!==2) return;
  const s=segment(w.points[0]!,w.points[1]!);
  const frames=d.items.filter(b=>b.kind==='group' && enters(s,b));
  const titles=d.items.filter(b=>b.kind==='group' && b.titleHalo && enters(s,b.titleBox));
  if(!titles.length) return;
  // The edge paints after the subtree of its parent and before the parent's title.
  const inside=(b:Body,p:Body)=>{
    const x=order.get(b.id)!,y=order.get(p.id)!;
    return x.start>=y.start && x.end<=y.end;
  };
  let best:Body|undefined;
  for(const p of titles) {
    const end=order.get(p.id)!.end;
    if(!frames.every(f=>order.get(f.id)!.start<=end)) continue;
    if(!titles.every(h=>inside(p,h) || order.get(h.id)!.start>end)) continue;
    // The latest preorder start wins; starts are unique, so it never ties.
    if(!best || order.get(p.id)!.start>order.get(best.id)!.start) best=p;
  }
  return best ? best.id : null;
}

export function haloParents(d:Pick<Drawing,'items'|'links'>) {
  const order=bodySpans(d);
  return new Map(d.links.map(w=>[w.id,haloParent(d,w,order)]));
}
