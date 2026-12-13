import type { Item, Network, Placement, Rect } from './types.js';
import type { Placer } from './place.js';

// A branch is a measured rectangle, including its port margins. Keep
// descendants in local coordinates until the parent has arranged its peers.
interface Block {
  w: number;
  h: number;
  put(out: Placement, x: number, y: number): void;
}
interface Slot { block: Block; x: number; y: number }
function pack(slots: Slot[]): Block {
  const w=Math.max(0,...slots.map(s=>s.x+s.block.w));
  const h=Math.max(0,...slots.map(s=>s.y+s.block.h));
  return {w,h,put(out,x,y){ for(const s of slots)s.block.put(out,x+s.x,y+s.y); }};
}
function row(blocks: Block[], horizontal: boolean, gap: number): Block {
  const span=horizontal?'w':'h', depth=horizontal?'h':'w';
  const cross=Math.max(...blocks.map(b=>b[depth]));
  let cursor=0;
  return pack(blocks.map(block=>{
    const a=cursor,b=(cross-block[depth])/2;
    cursor+=block[span]+gap;
    return {block,x:horizontal?a:b,y:horizontal?b:a};
  }));
}

interface Vertex {
  id:string;
  adjacent:Set<Vertex>;
  outside:number[];
  labelGap:number;
}
interface Frame {
  children:Vertex[];
  components:Vertex[][];
}

/** Project links to siblings separately at every level. Count distinct
 * neighbours for topology, keeping parallel cables for routing. External
 * contacts determine the order and entry side of repeated branches. */
function frames(net:Network) {
  const byId=new Map(net.items.map(b=>[b.id,b]));
  const owner=new Map(net.pins.map(p=>[p.id,p.owner]));
  const children=new Map<string|undefined,Item[]>();
  const order=new Map(net.items.map((b,i)=>[b.id,i]));
  for (const b of net.items) {
    if (!children.has(b.parent)) children.set(b.parent,[]);
    children.get(b.parent)!.push(b);
  }
  const result=new Map<string|undefined,Frame>();
  for (const [parent,members] of children) {
    const children:Vertex[]=members.map(({id})=>({id,adjacent:new Set(),outside:[],labelGap:0}));
    const immediate=new Map(children.map(v=>[v.id,v]));
    const child=(id:string)=>{
      let cur=byId.get(id);
      while(cur && cur.parent!==parent) cur=cur.parent===undefined?undefined:byId.get(cur.parent);
      return cur && immediate.get(cur.id);
    };
    for(const l of net.links) {
      const u=owner.get(l.from)!, v=owner.get(l.to)!;
      const a=child(u),b=child(v);
      if(a===b)continue;
      if(a && b) {
        a.adjacent.add(b);b.adjacent.add(a);
        if(l.label) a.labelGap=b.labelGap=Math.max(a.labelGap,b.labelGap,l.label.w);
      } else if(a) a.outside.push(order.get(v)!);
      else if(b) b.outside.push(order.get(u)!);
    }
    const seen=new Set<Vertex>();
    const components:Vertex[][]=[];
    for(const v of children) {
      if(seen.has(v))continue;
      const group=[v];
      seen.add(v);
      for(const root of group)for(const peer of root.adjacent)if(!seen.has(peer)){
        seen.add(peer);group.push(peer);
      }
      components.push(group);
    }
    result.set(parent,{children,components});
  }
  return result;
}

const ring=(group:Vertex[])=>group.length>=4 && group.every(v=>v.adjacent.size===2);
const contact=(v:Vertex)=>v.outside.length?v.outside.reduce((a,b)=>a+b,0)/v.outside.length:Infinity;

/** Two banks in cycle order with the return path reversed. Both closing
 * links run along the outside, without a long diagonal across the ring. */
function cycle(group:Vertex[], blocks:Map<Vertex,Block>, across:boolean, gap:number) {
  const path=[group[0]!];
  for(let i=1;i<group.length;i++){
    const next=[...path[i-1]!.adjacent].find(v=>v!==path[i-2])!;
    path.push(next);
  }
  const parts=path.map(v=>blocks.get(v)!);
  const second=parts.splice(Math.ceil(parts.length/2)).reverse();
  return row([row(parts,across,gap),row(second,across,gap)],!across,gap);
}

/** A second placement family for sparse sheets. Grow disjoint subtrees
 * away from the contact with the parent. Inside a compound block the
 * same operation works on child groups and individual devices. */
export function branchPlacement(net:Network): Placer | undefined {
  if(net.items.some(b=>b.mesh) || net.items.length*net.links.length>12000)return;
  const graph=frames(net);
  const eligible=[...graph.values()].some(f=>f.components.some(g=>ring(g) ||
    (g.length>=3 && g.reduce((n,v)=>n+v.adjacent.size,0)===2*(g.length-1))));
  if(!eligible)return;
  return (measured,variant)=>{
    const byId=new Map(measured.items.map(i=>[i.id,i]));
    const across=variant===1;
    const backwards=measured.flow===(across?'RL':'BT');
    function frame(parent:string|undefined, reverse:boolean):Block {
      const info=graph.get(parent);
      if(!info)return pack([]);
      const {children,components}=info;
      const gap=32+Math.max(0,...children.map(v=>v.labelGap));
      const blocks=new Map<Vertex,Block>();
      function item(v:Vertex, flipped:boolean):Block {
        const b=byId.get(v.id)!;
        const inner=b.kind==='group'?frame(v.id,flipped):undefined;
        const head=inner?b.title.h+16:0;
        const w=inner?Math.max(b.w,inner.w+32):b.w;
        const h=inner?Math.max(b.h,inner.h+head+32):b.h;
        const m=b.margin;
        const block={w:w+2*m,h:h+2*m,put(out:Placement,x:number,y:number){
          const rect:Rect={x:x+m,y:y+m,w,h};
          out[v.id]=rect;
          inner?.put(out,rect.x+(w-inner.w)/2,rect.y+head+(h-head-inner.h)/2);
        }};
        return block;
      }
      const parts=components.map(g=>{
        if(ring(g)){
          for(const v of g)blocks.set(v,item(v,reverse));
          return cycle(g,blocks,across,gap);
        }
        const root=g.slice().sort((a,b)=>b.outside.length-a.outside.length ||
          b.adjacent.size-a.adjacent.size)[0]!;
        const seen=new Set([root]);
        const queue=[root],branches=new Map<Vertex,Vertex[]>();
        for(const v of queue) {
          const kids=[...v.adjacent].filter(b=>!seen.has(b)).sort((a,b)=>contact(a)-contact(b));
          branches.set(v,kids);
          for(const next of kids){seen.add(next);queue.push(next);}
        }
        for(const v of queue.reverse()){
          const kids=branches.get(v)!;
          const body=item(v,v===root && !v.outside.length && kids.length>0 ? !reverse:reverse);
          if(!kids.length){blocks.set(v,body);continue;}
          const bank=row(kids.map(k=>blocks.get(k)!),!across,26);
          blocks.set(v,row(reverse?[bank,body]:[body,bank],across,gap));
        }
        return blocks.get(root)!;
      });
      // Keep isolated children in the order of the links leaving this
      // frame. Wrap only when the component row would be too elongated.
      const ordered=parts.map((b,i)=>({b,pos:Math.min(...components[i]!.map(contact))}))
        .sort((a,b)=>a.pos-b.pos).map(t=>t.b);
      const span=ordered.reduce((n,b)=>n+(across?b.h:b.w)+26,0);
      const cross=Math.max(...ordered.map(b=>across?b.w:b.h));
      const target=measured.aspect??1.5;
      const lines=Math.max(1,Math.round(Math.sqrt(span/cross*(across?target:1/target))));
      const count=Math.ceil(ordered.length/lines);
      const rows:Block[]=[];
      for(let j=0;j<ordered.length;j+=count)rows.push(row(ordered.slice(j,j+count),!across,26));
      return row(rows,across,32);
    }
    const out:Placement=Object.create(null);
    frame(undefined,backwards).put(out,0,0);
    return out;
  };
}
