import type { Face, Item, Network, Placement, Rect } from './types.js';
import { placeScene } from './place.js';

interface Pair {
  a:string;
  b:string;
  near:Map<string,Set<string>>;
  count:number;
}

/** Find a dense cut between two sibling frames, using distinct neighbours
 * for density. Repeated links still contribute to the routing workload. */
function denseCut(net:Network) {
  const items=new Map(net.items.map(b=>[b.id,b]));
  const pins=new Map(net.pins.map(p=>[p.id,p]));
  const pairs=new Map<string,Pair>();
  const path=(id:string)=>{
    const groups:string[]=[];
    for(let b=items.get(id);b?.parent;b=items.get(b.parent)) groups.unshift(b.parent);
    return groups;
  };
  const nodes=net.items.filter(b=>b.kind==='node');
  const paths=new Map(nodes.map(b=>[b.id,path(b.id)]));
  const links=net.links.map(l=>({from:pins.get(l.from)!,to:pins.get(l.to)!}));
  for(const {from,to} of links){
    const u=from.owner,v=to.owner;
    const left=paths.get(u),right=paths.get(v);
    if(!left||!right)continue;
    const i=left.findIndex((g,k)=>g!==right[k]);
    if(i<0||!right[i])continue;
    const a=left[i]!,b=right[i]!;
    const key=JSON.stringify([a,b].sort());
    let pair=pairs.get(key);
    if(!pair)pairs.set(key,pair={a,b,near:new Map(),count:0});
    pair.count++;
    for(const [x,y] of [[u,v],[v,u]] as const){
      if(!pair.near.has(x))pair.near.set(x,new Set());
      pair.near.get(x)!.add(y);
    }
  }
  for(const pair of [...pairs.values()].sort((a,b)=>b.count-a.count)){
    if(pair.count<net.links.length*0.4)break;
    const side=(frame:string)=>nodes.filter(b=>paths.get(b.id)!.includes(frame) &&
      (pair.near.get(b.id)?.size??0)>=3).map(b=>b.id);
    let hubs=side(pair.a),leaves=side(pair.b);
    if(hubs.length>leaves.length)[hubs,leaves]=[leaves,hubs];
    if(hubs.length<3||leaves.length<6)continue;
    const endpoints=new Set(leaves);
    let size=0;
    for(const h of hubs)for(const l of pair.near.get(h)!)if(endpoints.has(l))size++;
    if(size>=0.55*hubs.length*leaves.length)return {hubs,leaves,links,paths};
  }
}

interface Block extends Rect { ids:string[]; layer:number; position:number; margin:number }
const average=(xs:number[])=>xs.reduce((a,b)=>a+b,0)/xs.length;

/** A vertical bank faces two horizontal half-rows. Each half sees only
 * its own face of the hubs. Keep additional devices and mesh rails in
 * their original frames, ahead of the hubs or behind the leaves. */
export function densePlacement(net:Network) {
  if(net.links.length<18)return;
  const cut=denseCut(net);
  if(!cut)return;
  const {hubs,leaves,links,paths}=cut;
  const children=new Map<string|undefined,string[]>();
  const adjacency=new Map(net.items.map(b=>[b.id,new Set<string>()]));
  for(const b of net.items){
    if(!children.has(b.parent))children.set(b.parent,[]);
    children.get(b.parent)!.push(b.id);
  }
  for(const {from,to} of links){
    adjacency.get(from.owner)!.add(to.owner);
    adjacency.get(to.owner)!.add(from.owner);
  }
  // Keep nested racks contiguous, including when input order is interleaved.
  const order=new Map(net.items.map((b,i)=>[b.id,i]));
  const hierarchy=(a:string,b:string)=>{
    const left=paths.get(a)!,right=paths.get(b)!;
    for(let i=0;i<Math.max(left.length,right.length);i++){
      const u=left[i]??a,v=right[i]??b;
      if(u!==v)return order.get(u)!-order.get(v)!;
    }
    return 0;
  };
  leaves.sort(hierarchy);
  const mid=Math.floor(leaves.length/2);
  const positions=new Map(leaves.map((id,i)=>[id,i-mid+0.5]));
  const levels=new Map(hubs.map((id,i)=>[id,i]));
  const plan=new Map<string,{side:Face;order:number}>();
  for(const {from,to} of links){
    const [hub,leaf]=levels.has(from.owner)?[from,to]:[to,from];
    const y=levels.get(hub.owner),x=positions.get(leaf.owner);
    if(x===undefined||y===undefined)continue;
    if(!hub.fan)plan.set(hub.id,{side:x<0?'W':'E',order:-Math.abs(x)});
    if(!leaf.fan)plan.set(leaf.id,{side:'N',order:x<0?y:-y});
  }

  return (variant:number,outward:boolean)=>placeScene(net,measured=>{
    const out:Placement=Object.create(null);
    const items=new Map(measured.items.map(b=>[b.id,b]));
    const move=(block:Block,x:number,y:number)=>{
      for(const id of block.ids){out[id]!.x+=x;out[id]!.y+=y;}
    };
    function pack(item?:Item):Block {
      const id=item?.id;
      const rect={x:0,y:0,w:item?.w??0,h:item?.h??0};
      if(id!==undefined)out[id]=rect;
      const parts=(children.get(id)??[]).map(k=>pack(items.get(k)!));
      const ids=parts.flatMap(p=>p.ids);
      if(id!==undefined)ids.push(id);
      const core=ids.filter(k=>levels.has(k)), bank=ids.filter(k=>positions.has(k));
      const near=ids.flatMap(k=>[...adjacency.get(k)!]);
      const contacts=near.filter(k=>positions.has(k));
      const layer=core.length?1:bank.length?2:contacts.length?3:0;
      const position=bank.length?average(bank.map(k=>positions.get(k)!)):
        core.length?average(core.map(k=>levels.get(k)!)):
        contacts.length?average(contacts.map(k=>positions.get(k)!)):0;
      const block={...rect,ids,layer,position,margin:item?.margin??0};
      if(!parts.length)return block;
      const rows:Block[][]=[];
      for(let j=0;j<=3;j++){
        const members=parts.filter(b=>b.layer===j).sort((a,b)=>a.position-b.position);
        if(!members.length)continue;
        const wrap=j===1?1:j===2?members.length:
          j===3?leaves.length:Math.ceil(Math.sqrt(members.length*4));
        for(let i=0;i<members.length;i+=wrap)rows.push(members.slice(i,i+wrap));
      }
      const head=item?item.title.h+16:0;
      const gap=variant?90:40;
      const width=(b:Block)=>b.w+2*b.margin+gap;
      // Leave the projection of the vertical stack clear. A leaf under
      // the stack forces every one of its cables around the last hub.
      const channel=Math.max(...hubs.map(k=>items.get(k)!.w+2*items.get(k)!.margin))+gap;
      const seam=(row:Block[])=>row[0]!.layer===2 && row[0]!.position<0
        ? row.findIndex(b=>b.position>=0) : -1;
      const rowWidth=(row:Block[])=>row.reduce((s,b)=>s+width(b),0)+(seam(row)>0?channel:0);
      const w=Math.max(rect.w,...rows.map(rowWidth));
      let y=head;
      for(const row of rows){
        const h=Math.max(...row.map(b=>b.h+2*b.margin))+gap;
        let x=(w-rowWidth(row))/2;
        const split=seam(row);
        for(const [i,b] of row.entries()){
          if(i===split)x+=channel;
          move(b,x+(width(b)-b.w)/2,y+(h-b.h)/2);
          x+=width(b);
        }
        y+=h;
      }
      rect.w=block.w=w;
      rect.h=block.h=Math.max(rect.h,y);
      return block;
    }
    pack();
    return out;
  },0,outward,undefined,plan);
}
