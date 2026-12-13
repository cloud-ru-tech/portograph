import type { Item, Network, Placement, Rect } from './types.js';

/** A placement candidate for a mesh with a common rail. Pack member subtrees
 * against the rail, then grow successive rows away from it by graph distance.
 * Only containers on paths to the mesh need to share the alignment. */
export function placeMeshRows(net: Network, variant: number): Placement {
  const mesh = net.items.find(b => b.mesh)!;
  const children = new Map<string | undefined, Item[]>();
  for (const b of net.items) {
    if (!children.has(b.parent)) children.set(b.parent, []);
    children.get(b.parent)!.push(b);
  }
  const owner = new Map(net.pins.map(p => [p.id,p.owner]));
  const edges = net.links.map(l => [owner.get(l.from)!,owner.get(l.to)!] as const);
  const taps = new Set(edges.filter(([,b]) => b === mesh.id).map(([a]) => a));
  const result: Placement = Object.create(null);

  interface Block {
    id: string | undefined;
    rect: Rect;
    ids: string[];
    row: number;
    adjacent: Set<Block>;
  }
  function pack(item?: Item): Block {
    const id = item?.id;
    const rect = {x:0,y:0,w:item?.w ?? 0,h:item?.h ?? 0};
    if (id !== undefined) result[id]=rect;
    const ids = item ? [item.id] : [];
    const block: Block = {id,rect,ids,row:Infinity,adjacent:new Set()};
    const members = children.get(id);
    if (!members) return block;
    const blocks = members.map(pack);
    const index = new Map<string,Block>();
    const queue: Block[] = [];
    for (const b of blocks) {
      for (const k of b.ids) { index.set(k,b); ids.push(k); }
      if (b.id === mesh.id) b.row = -1;
      else if (b.ids.some(k => taps.has(k))) { b.row=0; queue.push(b); }
    }
    const rail = blocks.find(b => b.id === mesh.id);
    for (const [u,v] of edges) {
      const a=index.get(u), b=index.get(v);
      if (a && b && a!==b) { a.adjacent.add(b); b.adjacent.add(a); }
    }
    for (const b of queue) for (const next of b.adjacent) {
      if (next.row === Infinity) { next.row=b.row+1; queue.push(next); }
    }
    // A group of leaves next to a participant subtree can face the same
    // opening as the member ports. Stacking them beside it avoids sending
    // every leaf cable through the full depth of that subtree.
    const leaves = blocks.filter(b=>b.row===1 && b.adjacent.size===1 &&
      [...b.adjacent][0]!.ids.length>1);
    const stack = !rail && leaves.length>1 && queue.some(b=>b.row===0 && b.ids.length>1);
    const rows = new Map<number,Block[]>();
    for (const b of blocks) {
      if (stack && leaves.includes(b)) continue;
      if (!rows.has(b.row)) rows.set(b.row,[]);
      rows.get(b.row)!.push(b);
    }
    const pad = 22, dx = 42, dy = variant ? 96 : 60;
    const margin = (b: Block) => b.id ? margins.get(b.id)! : 0;
    const width = (row:Block[]) => row.reduce((sum,b) => sum+b.rect.w+2*margin(b)+dx,-dx);
    if (stack) {
      const col: Block = {id:undefined,ids:[],rect:{x:0,y:0,w:0,h:0},row:0,adjacent:new Set()};
      for (const b of leaves) {
        for (const k of b.ids) {
          result[k]!.x+=margin(b);
          result[k]!.y+=col.rect.h+margin(b);
          col.ids.push(k);
        }
        col.rect.w=Math.max(col.rect.w,b.rect.w+2*margin(b));
        col.rect.h+=b.rect.h+2*margin(b)+dx;
      }
      col.rect.h-=dx;
      rows.get(0)!.push(col);
    }
    const offset = rail ? mesh.title.w + 14 : 0;
    rect.w = Math.max(rect.w,...Array.from(rows.values(),row =>
      width(row) + 2*pad + (row[0]===rail ? 0 : offset)));
    if (rail) rail.rect.w = rect.w - 2*pad - 2*margin(rail);
    let y = pad + (item ? item.title.h + 12 : 0);
    // Put the shared backbone beyond the participant row, opposite the bus.
    // In the second trial align the near edges of nested member subtrees too.
    const bottom = variant === 1;
    if (rail && rows.has(0)) {
      // Keep subtrees with shared neighbours together.
      const first=rows.get(0)!;
      const weights = (b:Block) => [...b.adjacent].filter(k=>k.row===1).length;
      first.sort((a,b)=>weights(a)-weights(b));
    }
    for (const [,row] of [...rows].sort(([a],[b]) => bottom ? b-a : a-b)) {
      let x = (rect.w-width(row)+(row[0]===rail ? 0 : offset))/2;
      const height=Math.max(...row.map(b=>b.rect.h+2*margin(b)));
      for (const b of row) {
        for (const k of b.ids) {
          result[k]!.x+=x+margin(b);
          result[k]!.y+=y+margin(b)+(bottom ? height-b.rect.h-2*margin(b) : 0);
        }
        x+=b.rect.w+2*margin(b)+dx;
      }
      y+=height+dy;
    }
    rect.h=Math.max(rect.h,y-dy+pad);
    return block;
  }
  const margins = new Map(net.items.map(b => [b.id,b.margin]));
  pack();
  return result;
}
