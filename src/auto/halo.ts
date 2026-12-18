import type { Body, Drawing, Point, Wire } from './types.js';
import { enters } from './evaluate.js';

// A group title with a halo paints above the chords that pass behind it,
// in every export. SVG and PNG paint such titles last. draw.io paints a
// cell with its parent, in child order, so the title stays a child of its
// group (its last child) and each chord behind it becomes a child of a
// group that ends before that title paints. These two functions are the
// one record of that paint order: `evaluate` refuses a chord that no
// order can show, and the draw.io export reads the same answer.

const segment=(a:Point,b:Point)=>({a,b,minX:Math.min(a.x,b.x),minY:Math.min(a.y,b.y),maxX:Math.max(a.x,b.x),maxY:Math.max(a.y,b.y)});

/** The draw.io body order: groups before nodes, outer before inner, and
 * among siblings a subtree with a haloed title last. Stable on item order. */
export function drawioOrder(d:Pick<Drawing,'items'>):Body[] {
  const items=new Map(d.items.map(b=>[b.id,b]));
  const depth=new Map<string,number>(),halo=new Set<string>();
  for(const b of d.items) {
    let n=0;
    for(let p=b.parent;p!==undefined;p=items.get(p)?.parent) n++;
    depth.set(b.id,n);
    if(b.titleHalo) for(let p:Body|undefined=b;p;p=p.parent===undefined?undefined:items.get(p.parent)) halo.add(p.id);
  }
  return [...d.items].sort((a,b)=>(Number(b.kind==='group')-Number(a.kind==='group')) ||
    depth.get(a.id)!-depth.get(b.id)! || Number(halo.has(a.id))-Number(halo.has(b.id)));
}

/** Preorder start and subtree end of each body in the draw.io model. */
function spans(d:Pick<Drawing,'items'>) {
  const children=new Map<string|undefined,Body[]>();
  for(const b of drawioOrder(d)) {
    if(!children.has(b.parent)) children.set(b.parent,[]);
    children.get(b.parent)!.push(b);
  }
  const span=new Map<string,{start:number;end:number}>();
  let at=0;
  const visit=(b:Body)=>{
    const start=at++;
    for(const c of children.get(b.id)??[]) visit(c);
    span.set(b.id,{start,end:at-1});
  };
  for(const b of children.get(undefined)??[]) visit(b);
  return span;
}

/**
 * The draw.io parent of a wire: `undefined` when it passes behind no haloed
 * title (the diagram layer), the id of a group when it does, and `null`
 * when no parent paints every frame it enters below it and every haloed
 * title it enters above it.
 */
export function haloParent(d:Pick<Drawing,'items'>,w:Pick<Wire,'points'>,order=spans(d)):string|null|undefined {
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
    // Last tie-break: the latest preorder start, then item order.
    if(!best || order.get(p.id)!.start>order.get(best.id)!.start) best=p;
  }
  return best ? best.id : null;
}

export function haloParents(d:Pick<Drawing,'items'|'links'>) {
  const order=spans(d);
  return new Map(d.links.map(w=>[w.id,haloParent(d,w,order)]));
}
