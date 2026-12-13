import { center } from './place.js';
import type { Item, Network, Placement } from './types.js';

/** Reorder the immediate children of a frame by the positions of their
 * external neighbours. Descendants move with their parent. The second sweep
 * sees the first sweep's decisions on the other side of a boundary. */
export function orderBoundaries(net: Network, boxes: Placement): Placement {
  const members=new Map<string,Item[]>();
  for (const b of net.items) if (b.parent) {
    if (!members.has(b.parent)) members.set(b.parent,[]);
    members.get(b.parent)!.push(b);
  }
  const owner=new Map(net.pins.map(p=>[p.id,p.owner]));
  const links=net.links.map(l=>[owner.get(l.from)!,owner.get(l.to)!] as const);
  const frames=[...members].filter(([,children])=>children.length>1);
  for (const [frame,children] of [...frames,...frames.reverse()]) {
    const branch=new Map<string,Item>();
    for (const child of children) {
      const subtree=[child];
      for (const b of subtree) {
        branch.set(b.id,child);
        subtree.push(...members.get(b.id)??[]);
      }
    }
    const contacts=new Map<Item,string[]>();
    const mid=center(boxes[frame]!);
    let horizontal=0,vertical=0;
    for (const [a,b] of links) {
      if (a===frame || b===frame || branch.has(a)===branch.has(b)) continue;
      const child=branch.get(a)??branch.get(b)!;
      const other=branch.has(a)?b:a;
      if (!contacts.has(child)) contacts.set(child,[]);
      contacts.get(child)!.push(other);
      const c=center(boxes[other]!);
      horizontal+=Math.abs(c.x-mid.x);
      vertical+=Math.abs(c.y-mid.y);
    }
    if (contacts.size<2) continue;
    const axis=horizontal>=vertical?'y':'x', size=axis==='x'?'w':'h';
    const side=axis==='x'?'y':'x', depth=side==='x'?'w':'h';
    const targets=new Map<Item,number>();
    for (const [child,ends] of contacts) {
      const positions=ends.map(id=>center(boxes[id]!)[axis]).sort((a,b)=>a-b);
      const i=Math.floor(positions.length/2);
      targets.set(child,(positions[i]!+positions[positions.length-1-i]!)/2);
    }
    const ordered=children.slice().sort((a,b)=>boxes[a.id]![axis]-boxes[b.id]![axis]);
    // Only exchange slots in one track. Keep the outside extent, gaps and
    // margins even when the two blocks differ in width or height.
    const move=(b:Item,delta:number)=>{
      for (const [id,root] of branch) if (root===b) boxes[id]![axis]+=delta;
    };
    for(let i=1;i<ordered.length;i++) for(let j=i;j>0;j--){
      const a=ordered[j-1]!,b=ordered[j]!;
      if (!targets.has(a)||!targets.has(b)||targets.get(a)!<=targets.get(b)!) break;
      const p=boxes[a.id]!,q=boxes[b.id]!;
      if (p[axis]+p[size]+a.margin+b.margin>q[axis] ||
          p[side]+p[depth]<=q[side] || q[side]+q[depth]<=p[side]) break;
      const left=p[axis]-a.margin,right=q[axis]+q[size]+b.margin;
      // Preserve neighbouring tracks as well as siblings on this track.
      if (children.some(c=>{
        if(c===a||c===b)return false;
        const r=boxes[c.id]!;
        return r[axis]-c.margin<right && r[axis]+r[size]+c.margin>left &&
          [a,b].some(t=>{
            const s=boxes[t.id]!,gap=t.margin+c.margin;
            return s[side]<r[side]+r[depth]+gap && r[side]<s[side]+s[depth]+gap;
          });
      })) break;
      move(a,right-p[size]-a.margin-p[axis]);
      move(b,left+b.margin-q[axis]);
      ordered[j-1]=b;ordered[j]=a;
    }
  }
  return boxes;
}
