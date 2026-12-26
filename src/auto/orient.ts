import { center } from './place.js';
import { roomOfFrame } from './rooms.js';
import { hits } from './routing/visibility.js';
import type { Network, Placement, Point } from './types.js';

function turn(a: Point, b: Point, c: Point) {
  return (b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
}

/** Trial orientations within existing frame bounds. Aim the connected end
 * of a subtree at its neighbours. Only the final routed drawing can win. */
export function orientGroups(net: Network, boxes: Placement): Placement {
  orientAndScore(net,boxes);
  return boxes;
}

export function orientAndScore(net: Network, boxes: Placement, fixed?: ReadonlySet<string>): number {
  const members = new Map(net.items.map(b => [b.id,b]));
  const owner = new Map(net.pins.map(p => [p.id,p.owner]));
  const groups = net.items.filter(b => b.kind === 'group' && !fixed?.has(b.id));
  const links = net.links.map(w => [owner.get(w.from)!,owner.get(w.to)!] as const);
  const nodes = net.items.filter(b => b.kind === 'node');

  function score() {
    const pos = new Map(net.items.map(b => [b.id,center(boxes[b.id]!) ]));
    let cost = 0;
    const runs: [Point,Point][] = [];
    for (const [a,b] of links) {
      const p=pos.get(a)!, t=pos.get(b)!;
      const item=members.get(b)!, r=boxes[b]!;
      // A bus accepts a tap anywhere along the bar beyond the caption.
      const q = item.mesh
        ? {x:Math.min(r.x+r.w, Math.max(r.x+item.title.w,p.x)), y:t.y} : t;
      for (const node of nodes) {
        if (node.id!==a && node.id!==b && hits(p,q,boxes[node.id]!)) cost+=1.3;
      }
      for (const [u,v] of runs) {
        if (turn(p,q,u)*turn(p,q,v)<0 && turn(u,v,p)*turn(u,v,q)<0) cost++;
      }
      runs.push([p,q]);
      cost += Math.hypot(p.x-q.x,p.y-q.y)/400;
    }
    return cost;
  }

  let best=score();
  for (const group of groups) {
    const inside=net.items.filter(b => b.parent===group.id);
    for (const b of inside) {
      if (b.kind==='group') inside.push(...net.items.filter(n=>n.parent===b.id));
    }
    if (inside.length<2) continue;
    const rects=inside.map(b=>boxes[b.id]!);
    for (const [axis,size] of [['x','w'],['y','h']] as const) {
      // A reflection mirrors each descendant in the extent of the members. The inner room of a frame inside
      // (`Network.room`) would change sides with them and leave its ports, so that axis is not tried.
      if (inside.some(b=>{ const room=roomOfFrame(net.room,b.id); return room && (axis==='x' ? room.W!==room.E : room.N!==room.S); })) continue;
      const sum=Math.min(...rects.map(r=>r[axis])) + Math.max(...rects.map(r=>r[axis]+r[size]));
      const before=rects.map(r=>r[axis]);
      for (const r of rects) r[axis]=sum-r[axis]-r[size];
      const trial=score();
      if (trial<best) best=trial;
      else rects.forEach((r,i)=>{r[axis]=before[i]!});
    }
  }
  return best;
}
