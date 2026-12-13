import type { Item, Network, Placement } from './types.js';

/** A hub with single leaves or two-device branches. Use actual adjacency
 * to keep linked neighbours together even when no peers are declared. */
export function fanPlacement(net:Network) {
  const devices=net.items.filter(b=>b.kind==='node');
  const parent=devices[0]?.parent;
  if (devices.length<5 || devices.some(b=>b.parent!==parent) ||
      net.items.length!==devices.length+(parent?1:0)) return;
  const owner=new Map(net.pins.map(p=>[p.id,p.owner]));
  const adjacent=new Map(devices.map(n=>[n.id,new Set<string>()]));
  for (const l of net.links) {
    const a=owner.get(l.from)!,b=owner.get(l.to)!;
    if (a===b || !adjacent.has(a) || !adjacent.has(b)) return;
    adjacent.get(a)!.add(b);adjacent.get(b)!.add(a);
  }
  const hub=devices.find(n=>adjacent.get(n.id)!.size===devices.length-1);
  if (!hub || devices.some(b=>b!==hub && adjacent.get(b.id)!.size>2)) return;
  const seen=new Set([hub.id]), branches:string[][]=[];
  for(const item of devices) if(!seen.has(item.id)){
    const ids=[item.id,...[...adjacent.get(item.id)!].filter(id=>id!==hub.id)];
    branches.push(ids);
    for(const id of ids) seen.add(id);
  }
  return (measured:Network,variant:number):Placement=>{
    const nodes=new Map(measured.items.map(b=>[b.id,b]));
    const out:Placement=Object.create(null);
    const across=variant===0, axis=across?'x':'y',size=across?'w':'h';
    const side=across?'y':'x',depth=across?'h':'w';
    const span=(b:Item)=>b[size]+2*b.margin+20;
    // Keep contiguous runs in input order, cutting only between branches.
    const units=branches.map(ids=>ids.map(id=>nodes.get(id)!));
    const lengths=units.map(row=>row.reduce((s,b)=>s+span(b),0));
    const total=lengths.reduce((a,b)=>a+b,0);
    let split=1,used=0,imbalance=Infinity;
    for (let i=1;i<units.length;i++) {
      used+=lengths[i-1]!;
      const diff=Math.abs(2*used-total);
      if (diff<imbalance) { imbalance=diff;split=i; }
    }
    const rows=[units.slice(0,split).flat(),units.slice(split).flat()];
    const core=nodes.get(hub.id)!;
    const rect=(b:Item)=>({x:-b.w/2,y:-b.h/2,w:b.w,h:b.h});
    out[hub.id]=rect(core);
    for(const [i,row] of rows.entries()){
      let start=-row.reduce((s,b)=>s+span(b),0)/2;
      for(const b of row){
        const r=rect(b);
        r[axis]+=start+span(b)/2;
        r[side]+=(i?1:-1)*((core[depth]+b[depth])/2+core.margin+b.margin+38);
        start+=span(b);out[b.id]=r;
      }
    }
    if(parent){
      const group=nodes.get(parent)!;
      const extent=(a:'x'|'y',s:'w'|'h')=>Math.max(...devices.map(({id})=>
        Math.max(-out[id]![a],out[id]![a]+out[id]![s])+nodes.get(id)!.margin+16));
      const w=Math.max(group.w,extent('x','w')*2),h=Math.max(group.h,extent('y','h')*2+group.title.h+16);
      out[parent]={x:-w/2,y:-(h+group.title.h+16)/2,w,h};
    }
    return out;
  };
}
