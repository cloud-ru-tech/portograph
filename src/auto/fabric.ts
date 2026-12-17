import { clearExits } from './direct.js';
import { compose } from './evaluate.js';
import { center, sizeOnFace } from './place.js';
import type { Body, Drawing, Face, Item, Network, Pin, Point, Terminal } from './types.js';

interface Fabric {
  sides: [Item[], Item[]];
  hosts: Map<string,Item>;
  ports: Map<string,Map<string,Pin>>;
  spare: Map<string,Pin[]>;
}

/** Remove one layer of pendant devices and verify the entire remaining
 * bipartition. Each cable needs its own slot at both ends. Leave other
 * topologies, labels and shared terminals to the general routing search. */
function detect(net: Network): Fabric | undefined {
  if (net.items.some(b=>b.mesh) || net.pins.some(p=>p.fan || p.kind==='frame')) return;
  const nodes=net.items.filter(b=>b.kind==='node');
  const ports=new Map(nodes.map(b=>[b.id,new Map<string,Pin>()]));
  const pins=new Map(net.pins.map(p=>[p.id,p]));
  for (const link of net.links) {
    const a=pins.get(link.from)!, b=pins.get(link.to)!;
    if (link.label || a.owner===b.owner || ports.get(a.owner)!.has(b.owner)) return;
    ports.get(a.owner)!.set(b.owner,a);
    ports.get(b.owner)!.set(a.owner,b);
  }
  const hosts=new Map<string,Item>();
  const core=nodes.filter(b=>ports.get(b.id)!.size!==1);
  if (core.length<6) return;
  const first=ports.get(core[0]!.id)!;
  const sides: Fabric['sides']=[core.filter(b=>!first.has(b.id)),core.filter(b=>first.has(b.id))];
  for (const n of nodes) {
    const near=ports.get(n.id)!;
    if (near.size!==1) continue;
    const owner=near.keys().next().value!;
    if (hosts.has(owner) || ports.get(owner)!.size===1) return;
    hosts.set(owner,n);
  }
  for (const side of sides) {
    const other=side===sides[0]?sides[1]:sides[0];
    if (side.length<3 || side.some(b=>{
      const near=ports.get(b.id)!;
      return near.size!==other.length+Number(hosts.has(b.id)) || other.some(t=>!near.has(t.id));
    })) return;
  }
  const spare=new Map(nodes.map(b=>[b.id,[] as Pin[]]));
  for (const p of net.pins) if (!p.active) spare.get(p.owner)!.push(p);
  return {sides,hosts,ports,spare};
}

interface Seat {
  item: Item;
  horizontal: boolean;
  sign: number;
  rank: number;
  body: Body;
  pins: Terminal[];
  host?: Item;
}

function body(item:Item, w:number, h:number): Body {
  const title=item.title;
  return {...item,x:-w/2,y:-h/2,w,h,titleBox:{x:-title.w/2,y:-title.h/2,w:title.w,h:title.h}};
}

function move(b: Body, pins: Terminal[], x:number, y:number) {
  for (const r of [b,b.titleBox,...pins]) { r.x+=x; r.y+=y; }
}

function terminal(pin:Pin, side:Face, x:number, y:number): Terminal {
  return {...pin,side,x:x-pin.w/2,y:y-pin.h/2};
}

// On each of the four arms the innermost terminal faces the nearest
// device on the other arm. Reserve a gap for single-device frame titles.
function measure(fabric: Fabric, horizontal: boolean, devices:Item[], other:Item[], titles:Map<string,number>,
  split:number,half:number,matrix:boolean): Seat[] {
  return devices.map((item,i)=>{
    const sign=i<split?-1:1, rank=i<split?split-1-i:i-split;
    const host=fabric.hosts.get(item.id);
    const at=(b:Item)=>fabric.ports.get(item.id)!.get(b.id)!;
    const faces=[other.slice(0,half).reverse().map(at),other.slice(half).map(at)];
    if (host) faces[1]!.push(at(host));
    // Keep an idle bank together, after the active spokes on this face.
    const spare=fabric.spare.get(item.id)!;
    faces[0]!.push(...(sign<0?spare.slice().reverse():spare));
    const pitch=(p:Pin)=>(horizontal?p.w:p.h)+(p.kind==='named'?5:matrix?4:9);
    const gap=horizontal ? titles.get(item.id)??0 : 0;
    const lengths=faces.map((row,j)=>row.reduce((n,p)=>n+pitch(p),0)+(j===0?gap:0));
    const span=Math.max(...lengths)+10;
    const depth=Math.max(...faces.flat().map(p=>horizontal?p.h:p.w));
    const b=body(item, Math.max(item.w,horizontal?span:item.title.w+depth+16),
      Math.max(item.h,horizontal?item.title.h+depth+16:span));
    const pins: Terminal[]=[];
    faces.forEach((row,j)=>{
      const side=horizontal?(j?'S':'N'):(j?'E':'W');
      let cursor=-lengths[j]!/2;
      for (const [k,p] of row.entries()) {
        if (!j && k===Math.floor(row.length/2)) cursor+=gap;
        const along=sign*(cursor+pitch(p)/2);
        pins.push(terminal(p,side,horizontal?along:(j?1:-1)*b.w/2,horizontal?(j?1:-1)*b.h/2:along));
        cursor+=pitch(p);
      }
    });
    return {item,body:b,horizontal,sign,rank,pins,host};
  });
}

/** Rebuild the supplied hierarchy tightly from the placed bodies and pins.
 * A frame spanning an unrelated device will fail sibling separation. */
export function frameScene(net:Network, nodes: Body[], pins: Terminal[]) {
  const bodies=new Map(nodes.map(b=>[b.id,b]));
  const inside=new Map<string, (Body|Terminal)[]>();
  for (const item of net.items) if (item.kind==='group') inside.set(item.id,[]);
  for (const p of pins) {
    const parent=bodies.get(p.owner)!.parent;
    if (parent) inside.get(parent)!.push(p);
  }
  function frame(item:Item):Body {
    if (bodies.has(item.id)) return bodies.get(item.id)!;
    const members=inside.get(item.id)!;
    for (const child of net.items) if (child.parent===item.id) members.push(frame(child));
    if (!members.length) throw new Error('Empty frame in fabric');
    const left=Math.min(...members.map(b=>b.x)),right=Math.max(...members.map(b=>b.x+b.w));
    const top=Math.min(...members.map(b=>b.y)),bottom=Math.max(...members.map(b=>b.y+b.h));
    const title=item.title.h+10;
    const b=body(item,Math.max(item.w,right-left+24),Math.max(item.h,bottom-top+24+title));
    move(b,[],(left+right)/2,(top+bottom-title)/2);
    b.titleBox.y=b.y+5;
    bodies.set(item.id,b);
    return b;
  }
  const scene={items:net.items.map(frame),pins};
  clearExits(scene);
  return scene;
}

export type FabricMove = 'split' | 'arc' | 'spacing' | 'banks' | 'hosts' | 'fork';

// Wrap the ends of the two side banks around the corners. The short
// perpendicular leads need their own clearance between adjacent bodies.
function endBanks(cols:Seat[],net:Network) {
  const exits=new Map<string,number>();
  const raw=new Map(net.pins.map(p=>[p.id,p]));
  for (const s of cols) {
    const b=s.body;
    for (const side of ['W','E'] as const) {
      const bank=s.pins.filter(p=>p.side===side).sort((a,b)=>a.y-b.y);
      for (const sign of [-1,1]) {
        const p=bank[sign<0?0:bank.length-1]!;
        const face=sign<0?'N':'S';
        const pin=raw.get(p.id)!;
        const turn={...pin,...sizeOnFace(pin,face,true)};
        const x=(side==='W'?-1:1)*(turn.w/2+3);
        if (Math.abs(x)+turn.w/2>b.w/2 || turn.h+b.title.h+8>b.h)
          throw new Error('Insufficient end bank clearance');
        Object.assign(p,terminal(turn,face,x,sign*b.h/2));
        exits.set(p.id,sign*(turn.h/2+6));
      }
    }
  }
  return exits;
}

// The inner hosts and the outer leaves have the busiest wires. Let some
// spokes from both ends of the lower stack run below the host row. Each
// track has its own x and y, with the longer runs wrapping the shorter ones.
function hostLanes(rows:Seat[],cols:Seat[],items:Body[]) {
  const lower=cols.filter(s=>s.sign>0);
  const half=Math.floor(rows.length/2);
  const outer=Math.ceil(half/2), inner=Math.ceil(half/6);
  const bottom=Math.max(...items.map(b=>b.y+b.h))+20;
  const start=Math.max(...lower.map(s=>Math.abs(center(s.body).x)+s.body.w/2+s.item.margin))+28;
  return (leaf:Seat,spine:Seat,v:Point,u:Point):Point[]|undefined=>{
    if (spine.sign<0 || (spine.rank!==0 && spine.rank!==lower.length-1)) return;
    const index=rows.indexOf(leaf);
    const rank=Math.min(index,rows.length-1-index);
    const near=spine.rank===0;
    if (rank>=(near?inner:outer)) return;
    const lane=(near?outer:0)+rank;
    const x=leaf.sign*(start+lane*8),y=bottom+(inner+outer-1-lane)*8;
    if (Math.abs(x)>=Math.abs(v.x)-8) throw new Error('Insufficient host channel width');
    return [v,{x:v.x,y},{x,y},{x,y:u.y},u];
  };
}

export interface FabricLayout {
  axis: 'horizontal' | 'vertical';
  bands: number;
  rows: number;
  columns: number;
  compact: boolean;
  move?: FabricMove;
}

function arrange(net: Network, fabric: Fabric, x:Item[], y:Item[], layout:FabricLayout, extra:Point, matrix=false): Drawing {
  const titles=new Map<string,number>();
  for (const group of net.items) if (group.kind==='group') {
    const members=net.items.filter(b=>b.parent===group.id);
    if (members.length===1) titles.set(members[0]!.id,group.title.w+8);
  }
  const primaryX=layout.axis==='horizontal';
  const split=(count:number,primary:boolean)=>Math.floor(count/2)+
    (layout.move==='split' && !primary ? 1 : 0);
  // When both partitions have their own enclosing rectangle a four-arm
  // cross would overlap the frames. Keep one stack on the far side of the
  // other partition, with the two leaf banks still facing opposite ports.
  const fork=layout.move==='fork';
  const nx=fork && !primaryX?x.length:split(x.length,primaryX);
  const ny=fork && primaryX?y.length:split(y.length,!primaryX);
  const rows=measure(fabric,true,x,y,titles,nx,ny,matrix), cols=measure(fabric,false,y,x,titles,ny,nx,matrix);
  const elbows=layout.move==='banks'?endBanks(cols,net):new Map<string,number>();
  const bankGap=Math.max(0,...elbows.values());
  const nodes:Body[]=[], pins:Terminal[]=[];
  const max=(seats:Seat[],fn:(s:Seat)=>number)=>Math.max(...seats.map(fn));
  const thickness=(seats:Seat[])=>max(seats,s=>(s.horizontal?s.body.h:s.body.w)+2*s.item.margin)+52;
  const border={x:thickness(cols)*layout.columns/2+36,y:thickness(rows)*layout.rows/2+36};
  const arc=layout.move==='arc'?thickness(primaryX?rows:cols):0;
  if (primaryX) border.y+=arc; else border.x+=arc;
  // All leads reach a common clear line before turning. Staggered frames
  // may overlap in projection but a lead must still pass beside the body.
  function place(seats:Seat[],across:boolean) {
    const count=across?layout.rows:layout.columns;
    const compact=layout.compact && across!==primaryX;
    const size=max(seats,s=>across?s.body.w:s.body.h);
    const gap=(count===1?(across?42:66):(across?14:32))+(!across?bankGap*2:0);
    const start=(across?border.x:border.y)+size/2+Math.max(80,size*0.36);
    const stretch=(across?extra.x:extra.y)/seats.length;
    const stride=thickness(seats);
    // Work outwards from the intersection on both arms. Every spine
    // needs an unobstructed strip for its leads on both sides, even if its
    // neighbours occupy different columns. Pack against the actual boxes
    // rather than charging the tallest device's height for every slot.
    const inner=(across?border.x:border.y)+36;
    const cursor=new Map([[-1,inner],[1,inner]]);
    for (const s of compact?[...seats].sort((a,b)=>a.rank-b.rank):seats) {
      let along=s.sign*(start+s.rank*(size+gap)+(s.rank+1)*stretch);
      if (compact) {
        const span=across?s.body.w:s.body.h;
        const edge=cursor.get(s.sign)!+stretch;
        along=s.sign*(edge+span/2);
        cursor.set(s.sign,edge+span+16+(across?0:bankGap*2));
      }
      const progress=s.rank/Math.max(1,Math.ceil(seats.length/2)-1);
      if (layout.move==='spacing' && across===primaryX) {
        // Most wires converge on the first few devices near the centre.
        along+=s.sign*stride*Math.sqrt(progress);
      }
      const bend=across===primaryX ? arc*(2*progress*progress-1) : 0;
      const shift=((s.rank%count)-(count-1)/2)*stride+bend;
      move(s.body,s.pins,across?along:shift,across?shift:along);
    }
    for (const s of seats) {
      pins.push(...s.pins);
      nodes.push(s.body);
    }
  }
  place(rows,true);
  place(cols,false);
  const ends=new Map(pins.map(p=>[p.id,p]));
  const outerX=Math.max(...nodes.map(b=>b.x+b.w)),outerY=Math.max(...nodes.map(b=>b.y+b.h));
  for (const s of [...rows,...cols]) if (s.host) {
    const id=s.host.id, p=fabric.ports.get(id)!.get(s.item.id)!;
    const from=center(ends.get(fabric.ports.get(s.item.id)!.get(id)!.id)!);
    const spare=fabric.spare.get(id)!;
    const pitch=(q:Pin)=>(s.horizontal?q.w:q.h)+5;
    const span=spare.reduce((n,q)=>n+pitch(q),0);
    const w=Math.max(p.w,...spare.map(q=>q.w)),h=Math.max(p.h,...spare.map(q=>q.h));
    const b=body(s.host,Math.max(s.host.w,s.host.title.w+w+16,s.horizontal?span+8:0),
      Math.max(s.host.h,s.host.title.h+h+14,s.horizontal?0:span+8));
    const t=terminal(p,s.horizontal?'N':'W',s.horizontal?0:-b.w/2,s.horizontal?-b.h/2:0);
    let cursor=-span/2;
    const idle=spare.map(q=>{
      const pos=cursor+pitch(q)/2;
      cursor+=pitch(q);
      return terminal(q,s.horizontal?'S':'E',s.horizontal?pos:b.w/2,s.horizontal?b.h/2:pos);
    });
    move(b,[t,...idle],s.horizontal?from.x:outerX+100+b.w/2,s.horizontal?outerY+100+b.h/2:from.y);
    if (layout.move==='hosts' && s.horizontal) {
      // Move the host outboard of the connection. Keep its top port
      // aligned with the leaf while freeing a through lane on the inside.
      move(b,idle,s.sign*Math.max(0,(b.w-t.w)/2-4),0);
    }
    nodes.push(b); pins.push(t,...idle); ends.set(t.id,t);
  }
  const scene=frameScene(net,nodes,pins);
  const seats=new Map([...rows,...cols].map(s=>[s.item.id,s]));
  const lead=(p:Terminal,to:Point):Point[]=>{
    const c=center(p);
    const s=seats.get(p.owner)!;
    if (s.horizontal) return [{x:c.x,y:p.side==='N'?-border.y:border.y}];
    // Let outer devices travel farther before turning. This separates
    // the slopes of neighbouring fans, especially on the longest chords.
    const spread=0.4*Math.sqrt(s.rank/Math.max(1,Math.max(ny,cols.length-ny)-1));
    const elbow=elbows.get(p.id);
    const y=c.y+(elbow??0);
    const turn={x:Math.sign(to.x)*(border.x+spread*(Math.abs(to.x)-border.x)),y};
    return elbow ? [{x:c.x,y},turn] : [turn];
  };
  const detour=layout.move==='hosts'?hostLanes(rows,cols,scene.items):undefined;
  const links=net.links.map(l=>{
    const a=ends.get(l.from)!, b=ends.get(l.to)!;
    const u=center(a),v=center(b);
    const sa=seats.get(a.owner),sb=seats.get(b.owner);
    const outside=sa && sb && detour && (sa.horizontal?detour(sa,sb,u,v):detour(sb,sa,v,u)?.reverse());
    // A dedicated row and column meet at exactly one elbow. Keep host
    // drops and peripheral detours intact, including reversed cables.
    if (matrix && sa && sb && !outside) {
      const turn=sa.horizontal ? {x:u.x,y:v.y} : {x:v.x,y:u.y};
      return {...l,points:[u,turn,v]};
    }
    const points=outside || (sa && sb ? [u,...lead(a,v),...lead(b,u).reverse(),v] : [u,v]);
    return {...l,points};
  });
  return compose(net,scene,links);
}

export interface FabricTrial {
  bands: number;
  horizontal: boolean;
  maxCrossBands: number;
  moves: FabricMove[];
  layout: (crossBands?: number, move?: FabricMove) => FabricLayout;
  /** Omit for the original spacing. Otherwise pack the second axis into
   * this many columns (horizontal primary axis) or rows (vertical). */
  draw: (crossBands?: number, move?: FabricMove) => Drawing;
}

// Horizontal arms use the north and south edges, including the host
// opposite each downlink. Measure once before computing strides and leads.
function outwardFabric(fabric:Fabric, rows:Item[]):Fabric {
  const ports=new Map(fabric.ports), spare=new Map(fabric.spare);
  const turn=(p:Pin)=>({...p,...sizeOnFace(p,'N',true)});
  for (const row of rows) for (const item of [row,fabric.hosts.get(row.id)]) {
    if (!item) continue;
    ports.set(item.id,new Map([...ports.get(item.id)!].map(([id,p])=>[id,turn(p)])));
    spare.set(item.id,spare.get(item.id)!.map(turn));
  }
  return {...fabric,ports,spare};
}

// The hosts arrangement needs six devices on one axis and four hubs on
// the other. The provisional exception below uses the same thresholds.
const bankSize=6,hubCount=4;
function canBank(fabric:Fabric,x:Item[],y:Item[]) {
  return x.length>=bankSize && y.every(b=>!fabric.hosts.has(b.id) && !fabric.spare.get(b.id)!.length);
}
function canUseHosts(fabric:Fabric,x:Item[],y:Item[]) {
  return canBank(fabric,x,y) && x.every(b=>fabric.hosts.has(b.id)) && y.length>=hubCount;
}

// Provisional pending owner review. Keep the existing outer lanes when
// the host-bearing row can form two banks of the minimum size.
export function bankedFabric(net:Network) {
  const fabric=detect(net);
  return !!fabric && fabric.sides.some((x,i)=>x.length>=2*bankSize && canUseHosts(fabric,x,fabric.sides[1-i]!));
}

export function fabricTrials(net:Network, outward = false): FabricTrial[] {
  const fabric=detect(net);
  if (!fabric) return [];
  const [a,b]=fabric.sides;
  const long=a.length>=b.length?a:b,short=long===a?b:a;
  const trials:FabricTrial[]=[];
  for (const horizontal of [true,false]) {
    const x=horizontal?long:short,y=horizontal?short:long;
    const measured=outward?outwardFabric(fabric,x):fabric;
    const aspect=net.aspect??16/9;
    for(let bands=1;bands<=Math.min(4,Math.floor(long.length/2));bands++){
      const maxCrossBands=Math.min(4,Math.floor(short.length/2));
      const moves:FabricMove[]=['split','arc','spacing'];
      if (canBank(fabric,x,y)) {
        moves.push('banks');
        if (canUseHosts(fabric,x,y)) moves.push('hosts');
      }
      const layout=(crossBands?:number,move?:FabricMove):FabricLayout=>{
        const depth=move==='arc'?1:bands;
        return {axis:horizontal?'horizontal':'vertical', bands:depth, compact:crossBands!==undefined,move,
          rows:horizontal?depth:(crossBands??1), columns:horizontal?(crossBands??1):depth};
      };
      trials.push({bands,horizontal,maxCrossBands,moves,layout,draw(crossBands,move){
        const config=layout(crossBands,move);
        const draw=(extra:Point)=>arrange(net,measured,x,y,config,extra);
        const first=draw({x:0,y:0});
        const {w,h}=first.canvas;
        // Move nodes instead of adding empty margins. Only stretch an axis
        // when doing so can approach the preferred shape without doubling it.
        const dx=h*aspect-w,dy=w/aspect-h;
        return draw({x:Math.min(w,Math.max(0,dx)),y:Math.min(h,Math.max(0,dy))});
      }});
    }
  }
  return trials;
}

/** Reuse the winning bank arrangement without stretching it to fill the
 * page. Straight lanes need less pitch than converging diagonals. */
export function matrixFabric(net:Network, layout:FabricLayout, outward:boolean) {
  const fabric=detect(net);
  if (!fabric || layout.move==='banks') return;
  const [a,b]=fabric.sides;
  const long=a.length>=b.length?a:b,short=long===a?b:a;
  const horizontal=layout.axis==='horizontal';
  const x=horizontal?long:short,y=horizontal?short:long;
  return arrange(net,outward?outwardFabric(fabric,x):fabric,x,y,layout,{x:0,y:0},true);
}
