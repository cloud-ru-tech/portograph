import { angularCables } from './angular.js';
import { branchPlacement } from './branches.js';
import { clearExits } from './direct.js';
import type { Candidate } from './ranking.js';
import { compose, finishDrawing } from './evaluate.js';
import { fabricTrials, frameScene } from './fabric.js';
import { fanPlacement } from './fan.js';
import { center, placeScene } from './place.js';
import { refine } from './refine.js';
import type { Drawing, Face, Network, Point } from './types.js';

type Result = Pick<Candidate,'drawing'|'metrics'|'regionalFabric'>;

// Lift a bank or fan to entire root frames. A partial frame would leave
// its siblings behind and invalidate the saved outside routes.
function regions(net: Network) {
  const items = new Map(net.items.map(b => [b.id,b]));
  const root = new Map(net.items.map(b => {
    let r = b;
    while (r.parent) r = items.get(r.parent)!;
    return [b.id,r.id];
  }));
  const near = new Map(net.items.filter(b => b.kind==='node').map(b => [b.id,new Set<string>()]));
  const owner = new Map(net.pins.map(p => [p.id,p.owner]));
  for (const l of net.links) {
    const a=owner.get(l.from)!, b=owner.get(l.to)!;
    if (a!==b && near.has(a) && near.has(b)) {
      near.get(a)!.add(b);
      near.get(b)!.add(a);
    }
  }
  const sets = new Map<string,{ids:Set<string>, hubs:string[]}>();
  function add(ids: string[], hubs:string[]=[]) {
    const roots = new Set(ids.map(id=>root.get(id)!));
    const members = new Set(net.items.filter(b=>roots.has(root.get(b.id)!)).map(b=>b.id));
    if (members.size<items.size) {
      const key=JSON.stringify([...roots].sort());
      const prior=sets.get(key);
      if (!prior || (hubs.length && (!prior.hubs.length || hubs.length<prior.hubs.length))) {
        sets.set(key,{ids:members,hubs});
      }
    }
  }
  for (const [id,neighbors] of near) {
    if (neighbors.size<3) continue;
    const peers = [...near].filter(([,other])=>{
      const shared=[...neighbors].filter(n=>other.has(n)).length;
      return shared>=3 && shared>=0.75*Math.max(neighbors.size,other.size);
    }).map(([k])=>k);
    if (peers.length>=3) add([...peers,...[...neighbors].filter(n=>peers.every(p=>near.get(p)!.has(n)))],peers);
    const leaves = [...neighbors].filter(n=>near.get(n)!.size<=2 &&
      [...near.get(n)!].every(k=>k===id || neighbors.has(k)));
    if (leaves.length>=4) add([id,...leaves]);
  }
  for (const b of net.items) if (!b.parent && b.kind==='group' &&
    [...near.keys()].filter(k=>root.get(k)===b.id).length>=4) add([b.id]);
  return [...sets.values()].map(({ids,hubs})=>{
    const inside=(pin:string)=>ids.has(owner.get(pin)!);
    const links=net.links.filter(l=>inside(l.from)&&inside(l.to));
    const cut=net.links.filter(l=>inside(l.from)!==inside(l.to));
    const active=new Set(links.flatMap(l=>[l.from,l.to]));
    const local:Network={items:net.items.filter(b=>ids.has(b.id)), links, peers:[], flow:net.flow,
      pins:net.pins.filter(p=>ids.has(p.owner)).map(p=>({...p,active:active.has(p.id)}))};
    // An incomplete bank can still reserve a rectangular set of slots
    // using idle terminals. These extra pairs are for measurement only.
    const idle=net.pins.filter(p=>ids.has(p.owner) && !p.active);
    const reserved=new Set<string>();
    const pairs=[];
    for (const hub of hubs) for (const b of local.items) {
      if (b.kind!=='node' || hubs.includes(b.id) || near.get(hub)!.has(b.id)) continue;
      const from=idle.find(p=>p.owner===hub && !reserved.has(p.id));
      const to=idle.find(p=>p.owner===b.id && !reserved.has(p.id));
      if (from && to) {
        reserved.add(from.id);
        reserved.add(to.id);
        pairs.push({from:from.id,to:to.id,id:'',primary:false});
      }
    }
    return {ids,local,cut,pairs,reserved};
  }).filter(r=>r.cut.length && r.cut.length<=Math.min(8,r.local.links.length))
    .sort((a,b)=>b.local.links.length-a.local.links.length);
}

type Region = ReturnType<typeof regions>[number];

// The four-arm specialist centres its cross at the origin. Pull the
// vertical arms inward with their leads, reserving room for frame titles
// at each change of parent. The rebuilt frames still face full validation.
function trimArms(local:Network, patch:Drawing) {
  const nodes=patch.items.filter(b=>b.kind==='node');
  const heights=new Map(local.items.map(b=>[b.id,b.title.h]));
  const delta=new Map(nodes.map(b=>[b.id,0]));
  for (const sign of [-1,1]) {
    const arm=nodes.filter(b=>Math.sign(center(b).y)===sign)
      .sort((a,b)=>sign*(center(a).y-center(b).y));
    let edge=0, parent:string|undefined;
    for (const b of arm) {
      const y=center(b).y;
      const frame=b.parent!==parent ? 28+(heights.get(b.parent??parent!)??0) : 0;
      const pos=Math.max(Math.abs(y)*0.68,edge+18+frame+b.h/2);
      delta.set(b.id,sign*pos-y);
      edge=pos+b.h/2;
      parent=b.parent;
    }
  }
  for(const b of nodes) {
    b.y+=delta.get(b.id)!;
    b.titleBox.y+=delta.get(b.id)!;
  }
  const shift=new Map(patch.pins.map(p=>[p.id,delta.get(p.owner)!]));
  for(const p of patch.pins) p.y+=shift.get(p.id)!;
  for(const l of patch.links) for(const [i,p] of l.points.entries()) {
    p.y+=shift.get(i<l.points.length/2?l.from:l.to)!;
  }
  return compose(local,frameScene(local,nodes,patch.pins),patch.links);
}

function* placements({local,pairs,reserved,cut}:Region):Generator<{patch:Drawing;regionalFabric?:true}> {
  // The fabric specialist rebuilds frames from their contents.
  const parents=new Set(local.items.map(b=>b.parent));
  if (local.items.some(b=>b.kind==='group' && !parents.has(b.id))) return;
  const pins=local.pins.map(p=>reserved.has(p.id)?{...p,active:true}:p);
  // Put the cut contacts on the right arm, toward the outside graph.
  const ends=new Set(cut.flatMap(l=>[l.from,l.to]));
  const contacts=new Set(pins.filter(p=>ends.has(p.id)).map(p=>p.owner));
  const items=local.items.slice().sort((a,b)=>Number(contacts.has(a.id))-Number(contacts.has(b.id)));
  const trials=fabricTrials({...local,aspect:0.77,items,pins,links:[...local.links,...pairs]},true)
    .filter(t=>t.bands===1).reverse();
  if (trials.length) {
    // Reservation cables exist only while measuring the local fabric.
    const real=new Set(local.links.map(l=>l.id));
    for (const t of trials) {
      const patch=t.draw();
      patch.links=patch.links.filter(l=>real.has(l.id));
      yield {patch:t.horizontal?patch:trimArms(local,patch),regionalFabric:true};
    }
    return;
  }
  const place=fanPlacement(local)??branchPlacement(local);
  if (!place) return;
  for (const variant of [0,1]) {
    const scene=placeScene(local,place,variant);
    clearExits(scene);
    try {
      yield {patch:compose(local,scene,angularCables(local,scene))};
    } catch { /* No route for this orientation. */ }
  }
}

function join(net:Network, base:Drawing, region:Region, patch:Drawing, side:Face,align:number) {
  const {ids,cut}=region;
  const outer=structuredClone(base);
  outer.items=outer.items.filter(b=>!ids.has(b.id));
  outer.pins=outer.pins.filter(p=>!ids.has(p.owner));
  const ports=new Set(outer.pins.map(p=>p.id));
  outer.links=outer.links.filter(l=>ports.has(l.from)&&ports.has(l.to));
  const box=compose({...net,title:undefined},outer,outer.links).canvas;
  const inner=structuredClone(patch);
  const a=center(box), b=center(inner.canvas);
  const dx=a.x-b.x+(side==='W'?-1:side==='E'?1:0)*((box.w+inner.canvas.w)/2+16);
  const dy=a.y-b.y+align*Math.abs(box.h-inner.canvas.h)/2+(side==='N'?-1:side==='S'?1:0)*((box.h+inner.canvas.h)/2+16);
  const shift=(p:Point)=>{p.x+=dx;p.y+=dy;};
  for (const item of inner.items) { shift(item); shift(item.titleBox); }
  const active=new Set(net.pins.filter(p=>p.active).map(p=>p.id));
  for (const pin of inner.pins) { shift(pin); pin.active=active.has(pin.id); }
  for (const l of inner.links) {
    l.points.forEach(shift);
    if (l.labelBox) shift(l.labelBox);
  }
  clearExits(inner);
  const scene={items:[...outer.items,...inner.items],pins:[...outer.pins,...inner.pins]};
  const owners=new Map(scene.pins.map(p=>[p.id,p.owner]));
  const parents=new Map(scene.items.map(b=>[b.id,b.parent]));
  // For a boundary wire the entire unrelated frame is a routing obstacle.
  // Route bundles together so shared pins keep their distinct exit lanes.
  const bundles=new Map<string,{related:Set<string>;links:typeof cut}>();
  for (const link of cut) {
    const related=new Set<string>();
    for (const pin of [link.from,link.to]) {
      for(let id=owners.get(pin);id;id=parents.get(id)) related.add(id);
    }
    const key=JSON.stringify([...related].sort());
    if (!bundles.has(key)) bundles.set(key,{related,links:[]});
    bundles.get(key)!.links.push(link);
  }
  const bridges=[...bundles.values()].flatMap(({related,links})=>{
    const items=scene.items.map(b=>b.kind==='group' && !related.has(b.id)?{...b,titleBox:b}:b);
    return angularCables({...net,links},{items,pins:scene.pins});
  });
  const links=[...outer.links,...inner.links,...bridges];
  for (const l of links) delete l.trace;
  return compose(net,scene,links);
}

export function improveRegional(net:Network, base:Result, attempts:number): Result|undefined {
  if (!(attempts>=1) || net.links.length>120 || net.items.length+net.pins.length>450) return;
  attempts=Math.min(Math.floor(attempts),net.links.length>50?2:12);
  const sides:Face[]=(net.aspect??1.5)>=1?['W','E','N','S']:['N','S','W','E'];
  let best:Result|undefined;
  for (const region of regions(net)) {
    const changed=new Set(region.local.links.map(l=>l.id));
    for (const {patch,regionalFabric} of placements(region)) {
      for (const side of sides) for (const align of side==='W'?[0,0.5]:[0]) {
        attempts--;
        let drawing:Drawing;
        try { drawing=join(net,base.drawing,region,patch,side,align); }
        catch { if (!attempts) return best; continue; }
        drawing=refine(drawing,changed);
        drawing=compose(net,drawing,drawing.links);
        const {errors,metrics}=finishDrawing(net,drawing,true);
        if (!errors.length && metrics.cost<(best??base).metrics.cost) best={drawing,metrics,regionalFabric};
        if (!attempts) return best;
      }
    }
  }
  return best;
}
