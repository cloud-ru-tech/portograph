import { frameEnds } from '../attachment.js';
import { labelSpot } from './angular.js';
import { compose } from './evaluate.js';
import { frameScene } from './fabric.js';
import { center, sizeOnFace } from './place.js';
import { expand, overlaps } from './routing/labels.js';
import { hits } from './routing/visibility.js';
import type { Body, Drawing, Face, Item, Network, Pin, Point, Terminal, Wire } from './types.js';

type Ports = Map<string,Map<string,Pin>>;
interface Pattern {
  tree: ReturnType<typeof hierarchy>;
  ports: Ports;
  leaves: Item[];
  top: Item;
  bottom: Item;
  outside?: Item;
  bridge?: Item;
}

/** Split the graph by connectivity. Counting links alone misclassifies a
 * hub when a few leaves have no connection to it. */
function detect(net:Network): Pattern | undefined {
  // A port on a frame belongs to no node: neither pattern has a place for it.
  const {onFrame}=frameEnds(net.items);
  if(net.items.some(b=>b.mesh) || net.pins.some(p=>p.fan || onFrame(p))) return;
  const nodes=net.items.filter(b=>b.kind==='node');
  const ports:Ports=new Map(nodes.map(b=>[b.id,new Map()]));
  const pins=new Map(net.pins.map(p=>[p.id,p]));
  for(const link of net.links) {
    const a=pins.get(link.from)!, b=pins.get(link.to)!;
    if(a.owner===b.owner || ports.get(a.owner)!.has(b.owner)) return;
    ports.get(a.owner)!.set(b.owner,a);
    ports.get(b.owner)!.set(a.owner,b);
  }
  if(nodes.length<6) return;
  const queue=[nodes[0]!.id], side=new Map([[queue[0]!,true]]);
  for(const id of queue) for(const other of ports.get(id)!.keys()) {
    if(side.get(id)===side.get(other)) return;
    if(!side.has(other)) {
      side.set(other,!side.get(id));
      queue.push(other);
    }
  }
  if(side.size!==nodes.length) return;
  const left=nodes.filter(n=>side.get(n.id)), right=nodes.filter(n=>!side.get(n.id));
  const [hubs,devices]=left.length<right.length?[left,right]:[right,left];
  if(hubs.length!==2 && hubs.length!==3) return;
  if(devices.length<4 || devices.some(n=>ports.get(n.id)!.size<hubs.length-1)) return;
  // Only an isolated two-link attachment can occupy the middle. Count
  // whole pod subtrees, including leaves in different nested subgroups.
  const {members,roots,enclosing}=hierarchy(net);
  const candidates:Item[]=[];
  if(hubs.length===3 && devices.length>4) {
    const peers=new Set(devices);
    for(const root of roots) {
      const block=[root], leaves:Item[]=[];
      for(const n of block) {
        if(peers.has(n)) leaves.push(n);
        if(n.kind==='group') block.push(...members.get(n.id)??[]);
      }
      if(leaves.length===1 && ports.get(leaves[0]!.id)!.size===2) candidates.push(leaves[0]!);
    }
  }
  const bridge=candidates.length===1?candidates[0]:undefined;
  const leaves=devices.filter(n=>n!==bridge);
  const pair=bridge?hubs.filter(h=>ports.get(bridge.id)!.has(h.id)):hubs;
  const [top,bottom]=pair;
  return {ports,leaves,bridge,top:top!,bottom:bottom!,outside:hubs.find(h=>h!==top && h!==bottom),
    tree:{members,roots,enclosing}};
}

interface Row { node:Item; y:number; }
interface Stack { rows:Row[]; height:number; width:number; }
const gap=16;

/** Pack subtrees as units. An enclosing frame common to the whole map can
 * wrap both banks. A frame below it must stay on a single bank. */
function hierarchy(net:Network) {
  const members=new Map<string|undefined,Item[]>();
  for(const n of net.items){
    if(!members.has(n.parent)) members.set(n.parent,[]);
    members.get(n.parent)!.push(n);
  }
  let roots=members.get(undefined)!;
  const enclosing:string[]=[];
  while(roots.length===1 && roots[0]!.kind==='group') {
    enclosing.push(roots[0]!.id);
    roots=members.get(roots[0]!.id)??[];
  }
  return {members,roots,enclosing};
}

function banks(pattern:Pattern,width:number,height:number) {
  const {leaves,tree:{members,roots,enclosing},top,bottom,ports}=pattern;
  const leafSet=new Set(leaves);
  // Put the subtrees with more links to the upper hub first. Two blocks
  // A above B contribute bottom(A) * top(B) crossings. Sorting by the
  // fraction of bottom links picks the cheaper order for each pair.
  function fraction(block:Stack) {
    let up=0, down=0;
    for(const {node} of block.rows) {
      const links=ports.get(node.id)!;
      if(links.has(top.id)) up++;
      if(links.has(bottom.id)) down++;
    }
    return down/(up+down||1);
  }
  function stack(n:Item):Stack {
    if(n.kind==='node') return {rows:[{node:n,y:height/2}],width,height};
    const children=(members.get(n.id)??[]).map(stack);
    const block=join(children,n.title.h+22);
    return {...block,width:Math.max(n.w,block.width+24),height:block.height+12};
  }
  function join(blocks:Stack[],start=0):Stack {
    const rows:Row[]=[];
    let y=start, w=0;
    const ordered=blocks.map(block=>({block,key:fraction(block)})).sort((a,b)=>a.key-b.key);
    for(const {block} of ordered){
      for(const row of block.rows) rows.push({node:row.node,y:y+row.y});
      y+=block.height+gap;
      w=Math.max(w,block.width);
    }
    return {rows,height:y-gap,width:w};
  }
  const blocks=roots.map(stack).filter(b=>b.rows.some(r=>leafSet.has(r.node)));
  if(!blocks.length || blocks.some(b=>b.rows.some(r=>!leafSet.has(r.node)))) return;
  if(blocks.length===1) return {sides:blocks,enclosing};
  // Preserve the supplied sequence when splitting equally sized groups.
  const left:Stack[]=[],right:Stack[]=[];
  let count=0;
  for(const block of blocks) {
    if(left.length && (right.length || 2*count+block.rows.length>leaves.length)) right.push(block);
    else { left.push(block); count+=block.rows.length; }
  }
  return {sides:[join(left),join(right)],enclosing};
}

function draw(net:Network,pattern:Pattern,wide:boolean):Drawing | undefined {
  const {ports,leaves,top,bottom,bridge,outside}=pattern;
  const hubs=outside?[top,bottom,outside]:[top,bottom];
  const middle=bridge?[...hubs,bridge]:hubs;
  const spare=new Map(net.items.map(n=>[n.id,[] as Pin[]]));
  for(const p of net.pins) if(!p.active) spare.get(p.owner)!.push(p);
  const max=(nodes:Item[],f:(n:Item)=>number)=>nodes.reduce((m,n)=>Math.max(m,f(n)),0);
  const pitch=net.pins.reduce((m,p)=>Math.max(m,p.h+5),14);
  const depth=net.pins.reduce((m,p)=>Math.max(m,p.w),0);
  const offset=Math.max(13,pitch/2);
  const leafW=max(leaves,n=>Math.max(n.w,n.title.w+depth+14));
  const leafH=max(leaves,n=>Math.max(n.h,2*offset+pitch+6,(spare.get(n.id)!.length+1)*pitch+6));
  const layout=banks(pattern,leafW+depth,leafH);
  if(!layout) return;
  const {sides,enclosing}=layout;
  const connected=(hub:Item,leaf:Item)=>ports.get(hub.id)!.has(leaf.id);
  const slots=(hub:Item)=>Math.max(...sides.map(s=>s.rows.filter(r=>connected(hub,r.node)).length));
  const bankHeight=Math.max(...sides.map(s=>s.height));
  const bankWidth=Math.max(...sides.map(s=>s.width));
  const byId=new Map(net.items.map(n=>[n.id,n]));
  // Reserve the vertical bridge track beside the headings it passes.
  const heading=max(middle,n=>n.parent?byId.get(n.parent)!.title.w:0);
  // The bridge track has the only ports on a top or bottom face. A class can turn
  // them (`Pin.turn`): then their depth sets the height of the bodies and the room
  // between them, where the two halves of facing ports stand.
  const taps=bridge?([[top,'S'],[bottom,'N']] as const).map(([hub,side])=>
    [sizeOnFace(ports.get(hub.id)!.get(bridge.id)!,side),sizeOnFace(ports.get(bridge.id)!.get(hub.id)!,side)] as const):[];
  const turned=taps.flat().some(s=>s.textRotation);
  const across=taps.flat().reduce((m,s)=>Math.max(m,s.w),depth);
  const rise=taps.flat().reduce((m,s)=>Math.max(m,s.h+5),pitch);
  const facing=turned?Math.max(...taps.map(([a,b])=>Math.ceil((a.h+b.h)/2))):0;
  const track=heading/2+across/2+8;
  const coreW=Math.max(max(middle,n=>Math.max(n.w,n.title.w+depth+14)),
    bridge?2*track+Math.max(across+32,2*across+10):heading+16);
  const idleHeight=(n:Item)=>spare.get(n.id)!.length*pitch;
  const coreH=max([top,bottom],n=>Math.max(n.h,slots(n)*pitch+leafH+idleHeight(n),turned?n.title.h+rise+12:0));
  const bridgeH=bridge?Math.max(42,bridge.h+rise,bridge.title.h+rise+12,idleHeight(bridge)+rise):0;
  const pad=max(middle,n=>n.parent?byId.get(n.parent)!.title.h+34:0);
  const spacing=pad+gap+(bridge?Math.max(Math.ceil(pitch/2),facing):0);
  const distance=Math.max((coreH+(bridge?bridgeH+2*spacing:spacing))/2,bankHeight/2-coreH/2-24);
  const halfSpan=coreW/2+bankWidth/2+Math.max(145,bankHeight*0.39)*(wide?1.35:1);
  const nodes:Body[]=[], pins:Terminal[]=[];
  function body(n:Item,x:number,y:number,w:number,h:number) {
    const t=n.title;
    const b={...n,x:x-w/2,y:y-h/2,w,h,titleBox:{x:x-t.w/2,y:y-t.h/2,w:t.w,h:t.h}};
    nodes.push(b);
    return b;
  }
  function terminal(b:Body,p:Pin,side:Face,delta:number) {
    const c=center(b);
    const x=side==='W'?b.x:side==='E'?b.x+b.w:c.x+delta;
    const y=side==='N'?b.y:side==='S'?b.y+b.h:c.y+delta;
    const size=sizeOnFace(p,side);
    pins.push({...p,...size,side,x:x-size.w/2,y:y-size.h/2});
    return {x,y};
  }
  const pin=(b:Body,to:Body,side:Face,delta:number)=>terminal(b,ports.get(b.id)!.get(to.id)!,side,delta);
  function core(n:Item,y:number,h:number) {
    const b=body(n,0,y,coreW,h);
    spare.get(n.id)!.forEach((p,i)=>terminal(b,p,'E',h/2-(i+0.5)*pitch));
    return b;
  }
  const a=core(top,-distance,coreH), b=core(bottom,distance,coreH);
  const outerH=outside?Math.max(outside.h,slots(outside)*pitch+10+idleHeight(outside)):0;
  const c=outside && core(outside,Math.max(distance+coreH/2,bankHeight/2-gap)+pad+gap+outerH/2,outerH);
  const routes=new Map<string,Point[]>(), colors=new Map<string,number>();
  function connect(hub:Body,other:Body,points:Point[]) {
    const color=hub===a?0:hub===b?2:1;
    const u=ports.get(hub.id)!.get(other.id)!, v=ports.get(other.id)!.get(hub.id)!;
    routes.set(u.id,points); routes.set(v.id,[...points].reverse());
    colors.set(u.id,color); colors.set(v.id,color);
  }
  if(bridge) {
    const f=core(bridge,0,bridgeH);
    connect(a,f,[pin(a,f,'S',-track),pin(f,a,'N',-track)]);
    connect(b,f,[pin(b,f,'N',-track),pin(f,b,'S',-track)]);
  }
  for(const [side,bank] of sides.entries()) {
    const sign=side?1:-1, face=side?'E':'W', opposite=side?'W':'E';
    // Centre the devices themselves. The heading above the first device
    // would otherwise offset the two facing fans by half a title strip.
    const mid=(bank.rows[0]!.y+bank.rows.at(-1)!.y)/2;
    const placed=bank.rows.map(({node,y})=>body(node,sign*halfSpan,y-mid,leafW,leafH));
    for(const hub of [a,b]) {
      // Work from the outside in. Align a facing pair whenever the remaining
      // slots can still fit in destination order on this face.
      const dir=hub===a?1:-1;
      const start=-coreH/2+pitch/2+(dir<0?idleHeight(hub):0);
      const end=coreH/2-pitch/2-(dir>0?idleHeight(hub):0);
      let cursor=start;
      const active=placed.filter(n=>connected(hub,n));
      if(dir<0) active.reverse();
      for(const [i,n] of active.entries()) {
        const v=pin(n,hub,opposite,-dir*offset);
        const delta=Math.max(cursor,Math.min(end-(active.length-i-1)*pitch,dir*(v.y-center(hub).y)));
        cursor=delta+pitch;
        const u=pin(hub,n,face,dir*delta);
        const lead=depth/2+6;
        // A steep chord must clear the full bank of named port boxes.
        const leads=depth>6 && u.y!==v.y?[{x:u.x+sign*lead,y:u.y},{x:v.x-sign*lead,y:v.y}]:[];
        connect(hub,n,[u,...leads,v]);
      }
    }
    for(const n of placed)
      spare.get(n.id)!.forEach((p,j)=>terminal(n,p,face,leafH/2-(j+0.5)*pitch));
    if(!c) continue;
    const outer=placed.filter(n=>connected(c,n));
    for(const [i,n] of outer.entries()) {
      const u=pin(c,n,face,((outer.length-1)/2-i)*pitch-idleHeight(c)/2);
      const v=pin(n,c,face,-idleHeight(n)/2);
      // The topmost leaf takes the outermost lane on the way down.
      const x=sign*(halfSpan+bankWidth/2+18+(outer.length-i-1)*pitch);
      connect(c,n,[u,{x,y:u.y},{x,y:v.y},v]);
    }
  }
  const scene=frameScene(net,nodes,pins);
  const links:Wire[]=net.links.map(l=>({...l,points:routes.get(l.from)!,trace:colors.get(l.from)}));
  // The frame builder measures devices and terminals. Also keep the two
  // outer channels inside every common ancestor, including nested wrappers.
  if(c && enclosing.length) {
    let left=Infinity, right=-Infinity;
    for(const l of links) for(const p of l.points) {
      left=Math.min(left,p.x); right=Math.max(right,p.x);
    }
    for(const id of [...enclosing].reverse()) {
      const frame=scene.items.find(b=>b.id===id)!;
      left=Math.min(frame.x,left-12);
      right=Math.max(frame.x+frame.w,right+12);
      frame.x=left;
      frame.w=right-left;
    }
  }
  for(const wire of links) if(wire.label) {
    wire.labelBox=labelSpot(wire.label,wire.points,r=>{
      const box=expand(r,3);
      return !scene.items.some(b=>{
        if(b.kind!=='group') return overlaps(b,box);
        const inside=box.x>=b.x && box.y>=b.y && box.x+box.w<=b.x+b.w && box.y+box.h<=b.y+b.h;
        return overlaps(b.titleBox,box) || (!inside && overlaps(b,box));
      }) && !pins.some(p=>overlaps(p,box)) &&
        !links.some(l=>(l.labelBox && overlaps(l.labelBox,box)) ||
          l.points.some((v,i)=>i>0 && hits(l.points[i-1]!,v,box)));
    });
    if(!wire.labelBox) return;
  }
  return compose(net,scene,links);
}

export function sharedHubTrials(net:Network) {
  const pattern=detect(net);
  if(!pattern) return [];
  const {top,bottom,outside,bridge,leaves,ports}=pattern;
  const options=[pattern];
  // With missing links, the three choices of outer hub are no longer
  // equivalent. The attachment, when present, fixes the inner pair.
  if(outside && !bridge && leaves.some(n=>ports.get(n.id)!.size<3)) {
    options.push({...pattern,top:outside,outside:top},{...pattern,bottom:outside,outside:bottom});
  }
  return options.flatMap(p=>[false,true].map(wide=>()=>draw(net,p,wide)));
}
