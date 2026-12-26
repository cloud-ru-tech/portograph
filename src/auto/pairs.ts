import { placeGrid } from './grid.js';
import { orientAndScore } from './orient.js';
import { placeScene } from './place.js';
import type { Item, Network, Placement, Rect } from './types.js';

type Pair = [string, string];
interface Tier {
  pair: Pair;
  next: Tier[];
}
interface Pattern {
  frame?: string;
  ids: Set<string>;
  first: Tier;
  backwards: boolean;
}

/** Strip a pair from one end. Every remaining branch must expose exactly
 * two neighbours, with a matching in either order. A full 2x2 connection
 * supplies the evidence for trying this layout in the first place. */
function detect(nodes: Item[], edges: Map<string, Set<string>>, parent: Map<string, string | undefined>,
                frame?: string): Tier | undefined {
  if (nodes.length < 4 || nodes.length % 2) return;
  const all = new Set(nodes.map(n => n.id));
  const adj = new Map(nodes.map(n => [n.id, [...edges.get(n.id)!].filter(v => all.has(v))]));
  const linked = (a: string, b: string) => adj.get(a)!.includes(b);
  let dense: boolean;
  function grow(pair: Pair, rest: Set<string>, group?: string): Tier | undefined {
    const [a,b] = pair;
    if (parent.get(a) !== group || parent.get(b) !== group) return;
    rest.delete(a);
    rest.delete(b);
    const next: Tier[] = [];
    // Two terminal devices need not have a peer cable. A single frontier
    // can therefore span two disconnected components after removing a tier.
    const frontier = new Set([...adj.get(a)!,...adj.get(b)!].filter(v=>rest.has(v)));
    if (frontier.size % 2 || (!frontier.size && rest.size)) return;
    while (rest.size) {
      let branch = rest;
      let front = [...frontier];
      if (frontier.size > 2) {
        branch = new Set<string>([rest.values().next().value!]);
        for (const id of branch) {
          rest.delete(id);
          for (const v of adj.get(id)!) if (rest.has(v)) branch.add(v);
        }
        front = front.filter(v=>branch.has(v));
      }
      if (front.length !== 2) return;
      let [x,y] = front as Pair;
      if (!linked(a,x) || !linked(b,y)) [x,y] = [y,x];
      if (!linked(a,x) || !linked(b,y)) return;
      if (linked(a,y) && linked(b,x)) dense = true;
      const child = parent.get(x);
      if (child !== group && (!child || parent.get(child) !== group)) return;
      const tier = grow([x,y],branch,child);
      if (!tier) return;
      next.push(tier);
    }
    return {pair,next};
  }
  // An end has at most a peer and the next two neighbours. Bound probes
  // on symmetric graphs, and avoid constructing all pairs of a large hub.
  let probes = 0;
  for (const a of all) {
    const near = adj.get(a)!;
    if (parent.get(a) !== frame || near.length > 3) continue;
    const possible = new Set([...near,...near.flatMap(v => adj.get(v)!)]);
    for (const b of possible) {
      if (a === b || parent.get(b) !== frame || adj.get(b)!.length > 3) continue;
      if (++probes > 64) return;
      dense = false;
      const first = grow([a,b],new Set(all),frame);
      if (first && dense && first.next.length === 1) return first;
    }
  }
}

/** Consider whole containers, largest first. External cables, frame pins
 * and logical taps do not change the internal adjacency of a device. */
export function pairedPatterns(net: Network): Pattern[] {
  const children = new Map<string | undefined, Item[]>();
  const parent = new Map(net.items.map(n => [n.id,n.parent]));
  const edges = new Map<string, Set<string>>();
  for (const item of net.items) {
    if (!children.has(item.parent)) children.set(item.parent,[]);
    children.get(item.parent)!.push(item);
    if (item.kind === 'node') edges.set(item.id,new Set());
  }
  const owner = new Map(net.pins.map(p => [p.id,p.owner]));
  for (const cable of net.links) {
    const a=owner.get(cable.from)!, b=owner.get(cable.to)!;
    if (a!==b && edges.has(a) && edges.has(b)) {
      edges.get(a)!.add(b);
      edges.get(b)!.add(a);
    }
  }
  const patterns: Pattern[] = [];
  function visit(frame?: string) {
    const direct = children.get(frame) ?? [];
    const members = [...direct];
    for (const b of members) if (b.kind === 'group') members.push(...children.get(b.id) ?? []);
    const nodes = members.filter(n => n.kind === 'node');
    const first = members.every(n => n.kind === 'node' || (n.kind === 'group' && children.has(n.id)))
      ? detect(nodes,edges,parent,frame) : undefined;
    if (first) {
      // Only a whole, contiguous branch may occupy a nested frame.
      const entered = new Set<string>();
      function unique(t: Tier): boolean {
        const group = parent.get(t.pair[0]);
        return t.next.every(child => {
          const id = parent.get(child.pair[0]);
          if (id && id !== group) {
            if (entered.has(id)) return false;
            entered.add(id);
          }
          return unique(child);
        });
      }
      if (unique(first)) {
        // The traversal can start at either end. Orient the chain by the
        // majority direction of its internal links when flow is requested.
        const depth = new Map<string,number>();
        function visitTier(t: Tier, i: number) {
          for (const id of t.pair) depth.set(id,i);
          for (const child of t.next) visitTier(child,i+1);
        }
        visitTier(first,0);
        let balance = 0;
        if (net.flow) for (const link of net.links) {
          const a=depth.get(owner.get(link.from)!), b=depth.get(owner.get(link.to)!);
          if (a !== undefined && b !== undefined) balance+=b-a;
        }
        const backwards = net.flow==='BT' || net.flow==='RL' ? balance>0 : balance<0;
        patterns.push({frame,ids:new Set(members.map(n=>n.id)),first,backwards});
        return;
      }
    }
    for (const b of direct) if (b.kind === 'group') visit(b.id);
  }
  visit();
  return patterns;
}

/** Pack in the direction of the chain, reserving the measured room for
 * both devices, ports and nested frames before placing the outer graph. */
function pack(pattern: Pattern, items: Map<string,Item>, columns: boolean): Placement {
  const along = columns ? 'x' : 'y', across = columns ? 'y' : 'x';
  const length = columns ? 'w' : 'h', breadth = columns ? 'h' : 'w';
  const boxes: Placement = Object.create(null);
  const device = (id: string) => items.get(id)!;
  const span = (b: Item) => b[breadth]+2*b.margin;
  const lane = Math.max(...[...pattern.ids].map(device).filter(b=>b.kind==='node').map(span)) + 30;
  function layout(t: Tier, group?: string) {
    const [a,b] = t.pair.map(device) as [Item,Item];
    const depth = Math.max(a[length]+2*a.margin,b[length]+2*b.margin);
    const subtree = t.next.map(child => layout(child,a.parent));
    const gap = 30;
    const wrap = a.parent && a.parent !== group ? device(a.parent) : undefined;
    const pad = wrap ? 14 + wrap.margin : 0;
    const title = wrap ? wrap.title.h + 12 : 0;
    const start = pad + (columns ? 0 : title);
    const width = subtree.reduce((n,s)=>n+s.width+gap,-gap);
    const content = Math.max(width,2*lane-30);
    const w = Math.max(wrap?.[breadth] ?? 0,content+2*pad+(columns ? 2*title : 0));
    const h = Math.max(wrap?.[length] ?? 0,start+depth+pad+
      (subtree.length ? Math.max(...subtree.map(s=>s.height))+gap : 0));
    const middle = w/2;
    const ids = [...t.pair];
    for (const item of [a,b]) {
      const r: Rect = {x:0,y:0,w:item.w,h:item.h};
      r[along] = (pattern.backwards ? h-pad-depth : start)+(depth-r[length])/2;
      r[across] = middle+(item===a ? -lane : lane)/2-r[breadth]/2;
      boxes[item.id] = r;
    }
    let offset = middle-width/2;
    for (const s of subtree) {
      for (const id of s.ids) {
        const r = boxes[id]!;
        r[along] += pattern.backwards ? h-pad-depth-gap-s.height : start+depth+gap;
        r[across] += offset;
        ids.push(id);
      }
      offset += s.width+gap;
    }
    if (wrap) {
      const r: Rect = {x:0,y:0,w:0,h:0};
      r[length]=h;
      r[breadth]=w;
      boxes[wrap.id]=r;
      ids.push(wrap.id);
    }
    return {ids,width:w,height:h};
  }
  layout(pattern.first);
  return boxes;
}

function placePaired(net: Network, patterns: Pattern[], columns: boolean, start: number, orient: boolean, grid:typeof placeGrid) {
  const items = new Map(net.items.map(b => [b.id,b]));
  const hidden = new Map<string,string>();
  const boxes: Placement = Object.create(null);
  for (const pattern of patterns) {
    Object.assign(boxes,pack(pattern,items,columns));
    if (!pattern.frame) return {boxes,cost:0};
    for (const id of pattern.ids) hidden.set(id,pattern.frame);
  }
  const outer = grid({...net,
    items:net.items.filter(b=>!hidden.has(b.id)).map(b=>boxes[b.id] ? {...b,...boxes[b.id]} : b),
    pins:net.pins.map(p=>({...p,owner:hidden.get(p.owner) ?? p.owner})),
  },start);
  for (const [id,frame] of hidden) {
    boxes[id]!.x+=outer[frame]!.x;
    boxes[id]!.y+=outer[frame]!.y;
  }
  Object.assign(boxes,outer);
  const cost = orient ? orientAndScore(net,boxes,new Set(hidden.keys())) : 0;
  return {boxes,cost};
}

/** Shortlist outer placements by straight-line congestion before paying for
 * port measurement and routing. Each orientation gets its own shortlist. */
export function pairedTrials(net: Network, probe: boolean, outward = false, grid=placeGrid, maxStarts=16) {
  const patterns = pairedPatterns(net);
  if (!patterns.length) return [];
  const owners = new Map(patterns.flatMap(p=>[...p.ids].map(id=>[id,p] as const)));
  const starts = !patterns[0]!.frame ? 1 : probe && patterns.length > 1 ? maxStarts : 2;
  return [true,false].flatMap(columns => {
    const trials = Array.from({length:starts},(_,start)=>({
      start,...placePaired(net,patterns,columns,start,probe,grid),
    }));
    return trials.sort((a,b)=>a.cost-b.cost).slice(0,4).map(({start,boxes},index)=>({
      paired:true as const,
      variant:20+2*index+(columns ? 0 : 1),
      leading:index===0,
      scene() {
        let first = true;
        return placeScene(net,n=>{
          if (!first) return placePaired(n,patterns,columns,start,probe,grid).boxes;
          first = false;
          return boxes;
        },start%2,outward,{paired:{owners,columns}});
      },
    }));
  });
}
