import type { Drawing, Point, Wire } from './types.js';
import { hits } from './routing/visibility.js';

/** Shared by the renderer and the independent clearance check. */
export const cableWidth = (primary:boolean) => primary ? 2.5 : 1.25;
export const shallowSine = Math.sin(Math.PI/18); // acute crossing angle below 10 degrees
export const clearance=3;

export function nearSegment(p:Point,a:Point,b:Point) {
  const dx=b.x-a.x, dy=b.y-a.y, x=p.x-a.x, y=p.y-a.y;
  const u=Math.min(1,Math.max(0,(x*dx+y*dy)/(dx*dx+dy*dy || 1)));
  return (x-u*dx)**2+(y-u*dy)**2 < clearance**2;
}

/** Project the common run onto the longer segment. A crossing or a
 * fan-out normally separates at the ends. If neither end separates,
 * even zooming cannot reveal a gap between the strokes. Ignore short
 * contacts around turns, already measured by the crowded bend check. */
export function mergedRun(a:Point,b:Point,c:Point,d:Point,width:number,partial=false) {
  const x=b.x-a.x, y=b.y-a.y, u=d.x-c.x, v=d.y-c.y;
  const length2=x*x+y*y, other2=u*u+v*v;
  const minimum=8*width;
  if(length2<minimum*minimum || other2<minimum*minimum) return false;
  if(length2<other2) return mergedRun(c,d,a,b,width,partial);
  const from=(c.x-a.x)*x+(c.y-a.y)*y, to=(d.x-a.x)*x+(d.y-a.y)*y;
  const start=Math.max(0,Math.min(from,to)), end=Math.min(length2,Math.max(from,to));
  if(end<=start || (end-start)**2<minimum*minimum*length2) return false;
  const h=(c.y-a.y)*x-(c.x-a.x)*y;
  const slope=(v*x-u*y)/(to-from);
  const limit=width*width*length2;
  const first=h+(start-from)*slope, last=h+(end-from)*slope;
  if(first**2<=limit && last**2<=limit) return true;
  // Legacy snapshots include unsplit leads inside terminals. Only enable
  // partial contact checks on exposed runs after clipping the hidden fan.
  if(!partial || !slope || first*last<0) return false; // proper crossings have their own score
  const radius=Math.sqrt(limit);
  const lo=Math.min(first,last), hi=Math.max(first,last);
  const contact=Math.min(hi,radius)-Math.max(lo,-radius);
  return contact>=minimum*Math.sqrt(length2)*Math.abs(slope);
}

type Run = {id:string; index:number};
export type Conflict = [Run,Run];

export const sharePin = (a:Wire,b:Wire) =>
  a.from===b.from || a.from===b.to || a.to===b.from || a.to===b.to;
/** The distance in px between the centre lines of two cables whose strokes touch: the sum of the two half widths. */
export const combinedRadius = (a:Pick<Wire,'primary'>,b:Pick<Wire,'primary'>) => (cableWidth(a.primary)+cableWidth(b.primary))/2;
const side=(a:Point,b:Point,q:Point)=>(b.x-a.x)*(q.y-a.y)-(b.y-a.y)*(q.x-a.x);

/** When a diagonal approaches another cable at a shallow angle, slide
 * the elbow back along its other leg until the diagonals are parallel.
 * Only shorten the leg, never extend it through the next corner. */
export function openBends(d:Drawing, close:Conflict[]) {
  const wires=new Map(d.links.map(w=>[w.id,w]));
  const pins=new Map(d.pins.map(p=>[p.id,p]));
  const moved=new Map<Wire,Point[]>();
  for(const [bend,run] of close) {
    const wire=wires.get(bend.id)!, p=wire.points, i=bend.index-1;
    if(wire.labelBox || moved.has(wire) || (i===1 && pins.get(wire.from)!.fan) ||
       (i===p.length-2 && pins.get(wire.to)!.fan)) continue;
    const other=wires.get(run.id)!, q=other.points;
    const a=q[run.index-1]!, b=q[run.index]!, corner=p[i]!;
    if(!nearSegment(corner,a,b)) continue;
    const length=Math.hypot(b.x-a.x,b.y-a.y);
    const height=side(a,b,corner);
    for(const dir of [-1,1]) {
      const end=p[i+dir]!, along=p[i-dir]!;
      const dx=end.x-corner.x, dy=end.y-corner.y;
      if(Math.abs(dx)<1e-5 || Math.abs(dy)<1e-5) continue;
      const target=side(a,b,end), limit=side(a,b,along);
      // Stay on the same side of the passing wire. Leave space for
      // both strokes and a visible gap even after smoothing.
      if(height*target<=0 || Math.abs(target)<length*(clearance+combinedRadius(wire,other)) ||
         Math.abs(target-height)>shallowSine*length*Math.hypot(dx,dy)) continue;
      const t=(target-height)/(limit-height);
      if(!(t>0 && t<=0.5)) continue;
      const at={x:corner.x+t*(along.x-corner.x),y:corner.y+t*(along.y-corner.y)};
      if(crossingCost(at,end,wire,d.links)>crossingCost(corner,end,wire,d.links,true)) continue;
      moved.set(wire,p);
      wire.points=p.slice();
      wire.points[i]=at;
      break;
    }
  }
  return moved;
}

/** Score a replacement leg against all other routes. The final drawing
 * check still owns exact intersections, self-crossings and attachments. */
function crossingCost(x:Point,y:Point,wire:Wire,links:Wire[],original=false) {
  const left=Math.min(x.x,y.x), right=Math.max(x.x,y.x);
  const top=Math.min(x.y,y.y), bottom=Math.max(x.y,y.y);
  let crossings=0;
  for(const other of links) {
    if(other===wire) continue;
    const ink=combinedRadius(wire,other);
    for(let k=1;k<other.points.length;k++) {
      const c=other.points[k-1]!, e=other.points[k]!;
      if(Math.max(c.x,e.x)<left-clearance || Math.min(c.x,e.x)>right+clearance ||
         Math.max(c.y,e.y)<top-clearance || Math.min(c.y,e.y)>bottom+clearance) continue;
      if(!original && mergedRun(x,y,c,e,ink,sharePin(wire,other))) return Infinity;
      const start=side(x,y,c),end=side(x,y,e);
      if(start*end<0 && side(c,e,x)*side(c,e,y)<0) {
        crossings++;
        if(Math.abs(start-end)<shallowSine*Math.hypot(y.x-x.x,y.y-x.y)*Math.hypot(c.x-e.x,c.y-e.y))
          crossings++;
      }
      if(nearSegment(x,c,e)||nearSegment(y,c,e)||nearSegment(c,x,y)||nearSegment(e,x,y)) crossings+=0.05;
    }
  }
  return crossings;
}

/** Separate prolonged contacts before ranking a newly routed candidate.
 * The two ends of an interior segment move together. Moving in either
 * direction is legal only if the adjoining leads still clear the scene.
 * Keep the original route when no local change works. */
export function separateRuns(d:Drawing, conflicts:Conflict[]) {
  const wires=new Map(d.links.map(w=>[w.id,w]));
  const pins=new Map(d.pins.map(p=>[p.id,p]));
  const solids=[...d.items.map(b=>b.kind==='group'?b.titleBox:b),
    ...d.links.flatMap(w=>w.labelBox?[w.labelBox]:[])];
  for (const pair of conflicts) {
    const [s,t]=pair;
    const a=wires.get(s.id)!, b=wires.get(t.id)!;
    if(!mergedRun(a.points[s.index-1]!,a.points[s.index]!,b.points[t.index-1]!,b.points[t.index]!,combinedRadius(a,b),sharePin(a,b))) continue;
    let best:{wire:Wire; points:Point[]; score:number}|undefined;
    for (const {id,index:i} of pair) {
      const wire=wires.get(id)!, p=wire.points;
      if(i<2 || i>=p.length-1) continue;
      if((i===2 && pins.get(wire.from)!.fan) || (i===p.length-2 && pins.get(wire.to)!.fan)) continue;
      const u=p[i-1]!, v=p[i]!, dx=v.x-u.x, dy=v.y-u.y, len=Math.hypot(dx,dy);
      // Compare changes in crossings, since one of the two runs may
      // already pass through a much busier region than the other.
      let baseline=0;
      for(let j=i-1;j<=i+1;j++) baseline+=crossingCost(p[j-1]!,p[j]!,wire,d.links,true);
      offsets: for(const shift of [4,-4,7,-7,2,-2]) {
        const move=(q:Point)=>({x:q.x-shift*dy/len,y:q.y+shift*dx/len});
        const points=p.slice();
        points[i-1]=move(u);
        points[i]=move(v);
        // Prefer a clear gap. Use a smaller shift only in tight quarters.
        let score=Math.abs(Math.abs(shift)-4)/10-baseline;
        for(let j=i-1;j<=i+1;j++) {
          const x=points[j-1]!, y=points[j]!;
          if(solids.some(r=>hits(x,y,r) && !hits(p[j-1]!,p[j]!,r)) ||
             d.pins.some(r=>r.id!==wire.from && r.id!==wire.to && hits(x,y,r))) continue offsets;
          score+=crossingCost(x,y,wire,d.links);
          if(!Number.isFinite(score)) continue offsets;
        }
        if(!best || score<best.score) best={wire,points,score};
      }
    }
    if(best) best.wire.points=best.points;
  }
}
