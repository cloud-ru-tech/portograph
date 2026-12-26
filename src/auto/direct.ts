import { frameEnds } from '../attachment.js';
import { center, innerRoom, meetsTitle, titleBeside } from './place.js';
import type { Body, Drawing, Face, Network, Rect, Scene, Terminal, Wire } from './types.js';

/** Only before routing, swap the unused upper and lower insets to make
 * space for a bottom title. Preserve the relative geometry of the subtree. */
function bottomRoom(frame: Body, scene: Scene, items: Map<string,Body>) {
  const members=new Set<string>();
  for (const b of scene.items) {
    for(let id=b.parent;id;id=items.get(id)?.parent) {
      if(id===frame.id) { members.add(b.id); break; }
    }
  }
  const boxes=[...scene.items.filter(b=>members.has(b.id)),...scene.pins.filter(p=>members.has(p.owner))];
  if (!boxes.length) return;
  const above=Math.min(...boxes.map(b=>b.y))-frame.y;
  const below=frame.y+frame.h-Math.max(...boxes.map(b=>b.y+b.h));
  // The boxes of the frame itself on its top side keep their inner room, as in the packers (`innerRoom`).
  const room=scene.pins.reduce((n,p)=>p.owner===frame.id && p.side==='N' ? Math.max(n,innerRoom(p.h)) : n,0);
  const move=Math.min(above-8-room,frame.title.h+14-below);
  if (move<=0) return;
  for (const b of boxes) {
    b.y-=move;
    if ('titleBox' in b) b.titleBox={...b.titleBox,y:b.titleBox.y-move};
  }
}

/** Measure both title ledges. Count only feeds that actually leave a group
 * when choosing an edge, but keep the projected exit of every pin clear. */
export function clearExits(scene: Scene, net?:Network) {
  const items = new Map(scene.items.map(b => [b.id, b]));
  const contents = new Map<string, Rect[]>(), exits = new Map<string, Terminal[]>();
  for (const owner of items.values()) if (owner.kind === 'group') {
    contents.set(owner.id, []);
    exits.set(owner.id, []);
  }
  for (const item of items.values()) {
    if (item.parent) contents.get(item.parent)!.push(item);
  }
  for (const pin of scene.pins) {
    const owner = items.get(pin.owner)!;
    if (owner.parent) contents.get(owner.parent)!.push(pin);
    if (owner.kind === 'group') contents.get(owner.id)!.push(pin);
    if (pin.active) for (let b: Body | undefined = owner; b; b=b.parent?items.get(b.parent):undefined)
      exits.get(b.id)?.push(pin);
  }
  const feeds=new Map<string,number>();
  if (net && contents.size) {
    const {within}=frameEnds(scene.items);
    const pinById=new Map(scene.pins.map(p=>[p.id,p]));
    for(const link of net.links) {
      for (const [a,b] of [[link.from,link.to],[link.to,link.from]] as const) {
        const from=pinById.get(a), to=pinById.get(b), side=from?.side;
        if(!from || !to || (side!=='N' && side!=='S')) continue;
        // The link leaves each group round this end that does not hold the other end too.
        for(let g=items.get(from.owner);g;g=g.parent?items.get(g.parent):undefined)
          if(g.kind==='group' && !within(to.owner,g.id)) feeds.set(g.id,(feeds.get(g.id)??0)+(side==='N'?1:-1));
      }
    }
  }
  for (const [id, boxes] of contents) {
    const body=items.get(id)!, {w,h}=body.titleBox;
    if(!body.title.text) continue;
    if (net && body.titleSide==='bottom') bottomRoom(body,scene,items);
    const x=body.x+(body.w-w)/2;
    // A side with a box of the frame itself that meets the title holds it as an authored side does: `assemble` kept its room there.
    const held=titleBeside(body,side=>scene.pins.some(p=>p.owner===id && p.side===side && meetsTitle(p)));
    const preferBottom=held ? held==='S' : body.titleSide ? body.titleSide==='bottom' : (feeds.get(id)??0)>0;
    const edges=['N','S'] as const;
    let score=Infinity;
    for (const side of edges) {
      const top=side==='N'?body.y+6:body.y+body.h-h-6;
      // Excluded intervals for the left edge of the caption.
      const blocked = boxes.filter(b => b.y < top+h+2 && b.y+b.h > top-2)
        .map(b => [b.x-w-3, b.x+b.w+3] as const);
      for (const p of exits.get(id)!) if (p.side === side) {
        const at = center(p).x;
        blocked.push([at-w-4,at+4]);
      }
      // On the held side the title starts from the place that `assemble` gave it beside the boxes, not from the middle.
      const place=side===held ? body.titleBox.x : x;
      const best=nearestSlot(place,body.x+6,body.x+body.w-w-6,blocked);
      const penalty=(side==='S')===preferBottom ? 0 : body.titleSide || held ? body.w+1 : 6;
      const cost=Math.abs(best-place)+penalty;
      if (Number.isFinite(best) && cost<score) {
        body.titleBox={x:best,y:top,w,h};
        score=cost;
      }
    }
  }
}

/** Find the closest legal left edge between excluded caption intervals. */
export function nearestSlot(x:number,first:number,last:number,blocked:(readonly [number,number])[]) {
  blocked.sort((a,b)=>a[0]-b[0]);
  let left=first, best=NaN;
  for (const [a,b] of [...blocked,[last,Infinity] as const]) {
    if (left<=a && left<=last) {
      const candidate=Math.max(left,Math.min(x,a,last));
      if (!Number.isFinite(best) || Math.abs(candidate-x)<Math.abs(best-x)) best=candidate;
    }
    left=Math.max(left,b);
  }
  return best;
}

/** A clear channel between facing sides also admits straight chords with
 * perpendicular leads. Each chord still goes through the full scene check. */
export function directCables(net: Network, scene: Scene, flush = false): Wire[] | undefined {
  if (!net.links.length || net.links.some(l=>l.label)) return;
  const items = new Map(scene.items.map(b => [b.id, b]));
  const pins = new Map(scene.pins.map(p => [p.id, p]));
  const result: Wire[]=[], ends=frameEnds(scene.items);
  const opposite={N:'S',S:'N',W:'E',E:'W'} as const;
  for (const link of net.links) {
    const a=pins.get(link.from)!, b=pins.get(link.to)!;
    // A single centre chord cannot reserve separate exits on a shared face.
    if (a.fan || b.fan) return;
    const u=center(a), v=center(b);
    // An inward end leaves its face toward the inside of its frame (attachment.ts).
    const way=(p:Terminal,other:Terminal):Face=>ends.inward(p,other)?opposite[p.side]:p.side;
    const heading=way(a,b);
    const vertical=heading==='N'||heading==='S';
    const sign=heading==='N'||heading==='W'?-1:1;
    if (way(b,a)!==opposite[heading]) return;
    const gap=sign*(vertical?v.y-u.y:v.x-u.x);
    if (gap<=0) return;
    const points=[u];
    if (vertical?u.x!==v.x:u.y!==v.y) {
      const lead=(p: Terminal,other: Terminal,dir: number)=>{
        const c=center(p),owner=items.get(p.owner)!;
        const edge=(vertical?p.h:p.w)/2;
        if (flush) return {x:c.x+(vertical?0:edge*dir),y:c.y+(vertical?edge*dir:0)};
        let length=edge+6;
        // An inward end goes away from the frames round its own frame.
        if (owner.parent && !ends.inward(p,other)) {
          const frame=items.get(owner.parent)!;
          const extent=vertical?(dir>0?frame.y+frame.h-c.y:c.y-frame.y)
            :(dir>0?frame.x+frame.w-c.x:c.x-frame.x);
          length=Math.max(length,extent+4);
        }
        const offset=dir*Math.min(length,gap*0.35);
        return {x:c.x+(vertical?0:offset),y:c.y+(vertical?offset:0)};
      };
      points.push(lead(a,b,sign),lead(b,a,-sign));
    }
    points.push(v);
    result.push({...link,points});
  }
  return result;
}

/** On a shallow bundle, try opening the busiest clear gap between whole
 * subtrees. Use the Portograph flat-block angle range and final sheet aspect.
 * The original placement remains available if opening the gap does not help. */
export function openChannel(net: Network, d: Drawing): Scene | undefined {
  const horizontal = d.canvas.w / d.canvas.h > (net.aspect ?? 1);
  const axis = horizontal ? 'y' : 'x', size = horizontal ? 'h' : 'w';
  const along = horizontal ? 'x' : 'y';
  const roots=d.items.filter(b=>!b.parent).sort((a,b)=>a[axis]-b[axis]);
  const pins=new Map(d.pins.map(p=>[p.id,p]));
  const pairs=d.links.map(l=>[pins.get(l.from)!,pins.get(l.to)!] as const);
  let edge=-Infinity, cut=0, count=0, floor=0, limit=0;
  for (const root of roots) {
    if (edge < root[axis] && Number.isFinite(edge)) {
      const mid=(edge+root[axis])/2;
      let n=0, lo=0, hi=0;
      for (const [a,b] of pairs) {
        const u=center(a),v=center(b);
        if ((u[axis]<mid)===(v[axis]<mid)) continue;
        const span=Math.abs(u[along]-v[along]);
        const room=Math.abs(u[axis]-v[axis])-(a[size]+b[size])/2;
        lo=Math.max(lo,span*Math.tan(15*Math.PI/180)-room);
        hi=Math.max(hi,span*Math.tan(34*Math.PI/180)-room);
        n++;
      }
      if (n>count) { cut=mid; count=n; floor=lo; limit=hi; }
    }
    edge=Math.max(edge,root[axis]+root[size]);
  }
  if (!limit) return;
  const target=horizontal ? d.canvas.w/(net.aspect ?? 16/9) : d.canvas.h*(net.aspect ?? 9/16);
  const extra=Math.max(floor,Math.min(limit,target-d.canvas[size]));
  if (extra<=0) return;
  const scene=structuredClone({items:d.items,pins:d.pins});
  const moved=new Set<string>();
  for (const item of scene.items) if (item[axis]>=cut) {
    moved.add(item.id);
    item[axis]+=extra;
    item.titleBox[axis]+=extra;
  }
  for (const pin of scene.pins) if (moved.has(pin.owner)) pin[axis]+=extra;
  return scene;
}
