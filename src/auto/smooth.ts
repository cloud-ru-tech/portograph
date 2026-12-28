import { labelArea } from './link-labels.js';
import { isOuterEnd, type End } from './terminal.js';
import { boxCorners } from '../geometry/rotated-box.js';
import type { Drawing, Point, Rect, Wire } from './types.js';

/** A straight run, an angled bend with coincident cubic controls, or a quarter circle. */
export interface Step { to: Point; via?: Point; arc?: {radius: number; sweep: 0 | 1} }
type Polygon = Point[];
interface Barrier {
  polygon: Polygon;
  left: number; right: number; top: number; bottom: number;
  wire?: Wire;
  segment?: number;
}

const gap = 3; // centreline clearance, including two 2.5 px primary strokes
const mid = (a: Point, b: Point) => ({x:(a.x+b.x)/2, y:(a.y+b.y)/2});
const mix = (a: Point, b: Point, t: number) => ({x:a.x+(b.x-a.x)*t, y:a.y+(b.y-a.y)*t});
const corners = (r: Rect) => [
  {x:r.x,y:r.y}, {x:r.x+r.w,y:r.y}, {x:r.x+r.w,y:r.y+r.h}, {x:r.x,y:r.y+r.h},
];

function barrier(polygon: Polygon): Barrier {
  const x = polygon.map(p=>p.x), y = polygon.map(p=>p.y);
  return {polygon,left:Math.min(...x),right:Math.max(...x),top:Math.min(...y),bottom:Math.max(...y)};
}

// A separating axis with at least the requested gap certifies clearance.
// Failing to find one is conservative, including at a corner or a tangency.
function separate(a: Polygon, b: Polygon, clearance: number) {
  for (const shape of [a,b]) {
    let prev = shape.at(-1)!;
    for (const p of shape) {
      const x = p.y-prev.y, y = prev.x-p.x;
      prev = p;
      if (!x && !y) continue;
      let lo = Infinity, hi = -Infinity, left = Infinity, right = -Infinity;
      for (const v of a) {
        const d = v.x*x+v.y*y;
        lo = Math.min(lo,d); hi = Math.max(hi,d);
      }
      for (const v of b) {
        const d = v.x*x+v.y*y;
        left = Math.min(left,d); right = Math.max(right,d);
      }
      const space = Math.max(left-hi,lo-right);
      if (space > 0 && space*space > clearance*clearance*(x*x+y*y)) return true;
    }
  }
  return false;
}

/** Subdivide a cubic for the clearance check. The control hull of each
 * piece lies within 0.25 px of its chord. Reject pathological inputs. */
function flatten(a: Point, b: Point, c: Point, d: Point, out: Point[], depth = 0): boolean {
  const x = d.x-a.x, y = d.y-a.y;
  function close(p: Point) {
    const t = Math.max(0, Math.min(1, ((p.x-a.x)*x+(p.y-a.y)*y)/(x*x+y*y || 1)));
    return (p.x-a.x-t*x)**2 + (p.y-a.y-t*y)**2 <= 0.25**2;
  }
  if (close(b) && close(c)) { out.push(d); return true; }
  if (depth >= 10) return false;
  const ab=mid(a,b), bc=mid(b,c), cd=mid(c,d);
  const u=mid(ab,bc), v=mid(bc,cd), m=mid(u,v);
  return flatten(a,ab,u,m,out,depth+1) && flatten(m,v,cd,d,out,depth+1);
}

function obstacles(d: Drawing) {
  const blocks: Barrier[] = [];
  if (d.titleBox) blocks.push(barrier(corners(d.titleBox)));
  for (const b of d.items) {
    const box = corners(b);
    if (b.kind !== 'group') blocks.push(barrier(box)); // includes the whole mesh strip
    else {
      blocks.push(barrier(corners(b.titleBox)));
      // Keep crossings on the routed straight runs. Reserve stroke
      // clearance on both sides of the border, leaving the interior free.
      box.forEach((p,i)=>blocks.push(barrier([p,box[(i+1)%4]!])));
    }
  }
  for (const pin of d.pins) blocks.push(barrier(corners(pin)));
  for (const w of d.links) {
    if (w.labelBox) {
      const area=labelArea(w)!;
      blocks.push(barrier(boxCorners(area).map(([x,y])=>({x,y}))));
      if (w.labelSegment!==undefined) {
        // Protect the tangent directly underneath an offset caption too.
        const a=w.points[w.labelSegment]!, b=w.points[w.labelSegment+1]!;
        const dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);
        const t=((area.x+area.w/2-a.x)*dx+(area.y+area.h/2-a.y)*dy)/(len*len);
        const half=area.w/(2*len);
        blocks.push(barrier([mix(a,b,t-half),mix(a,b,t+half)]));
      }
    }
    for (let i=1;i<w.points.length;i++)
      blocks.push({...barrier([w.points[i-1]!,w.points[i]!]),wire:w,segment:i});
  }
  return blocks;
}

function nearby(a: Barrier, b: Barrier) {
  return b.right+gap >= a.left && b.left-gap <= a.right &&
    b.bottom+gap >= a.top && b.top-gap <= a.bottom;
}

function clear(region: Barrier, blocks: Barrier[]) {
  for (const b of blocks) {
    if (!nearby(region,b)) continue;
    if (!separate(region.polygon,b.polygon,gap)) return false;
  }
  return true;
}

/** Keep the lead straight until it clears the entire terminal. Between
 * neighbouring bends, split the run with a short tangent in the middle. */
function reach(bend: Point, other: Point, terminal?: Rect) {
  const dx=Math.abs(bend.x-other.x), dy=Math.abs(bend.y-other.y);
  const length=Math.hypot(dx,dy);
  if (!terminal) return length/2-2;
  const leave = Math.min(dx ? (terminal.w/2+gap+1)/dx : Infinity,
                         dy ? (terminal.h/2+gap+1)/dy : Infinity);
  return length*(1-leave);
}

/** `steps` is the path that SVG draws. `waypoints` is the same path as chords, within 0.25 px: the line that the corner
 * size of draw.io is compared with (`drawioCorners`). */
export interface SmoothPath { steps: Step[]; waypoints: Point[] }

// Four chords follow a quarter circle of radius <= 4 to within
// 4 * (1 - cos(pi/16)) < 0.08 px.
function arcSamples(start: Point, bend: Point, end: Point) {
  const points=[start];
  for (let j=1;j<4;j++) {
    const theta=j*Math.PI/8;
    const u=1-Math.sin(theta), v=1-Math.cos(theta);
    points.push({
      x:bend.x+u*(start.x-bend.x)+v*(end.x-bend.x),
      y:bend.y+u*(start.y-bend.y)+v*(end.y-bend.y),
    });
  }
  points.push(end);
  return points;
}

/** A cubic from A to C with both controls at B is
 * B + (1-t)^3 (A-B) + t^3 (C-B). Between any two parameters it lies
 * inside the triangle formed by B and those two curve points (convexity
 * of both powers). The triangles cover the entire sweep from the old
 * legs to the new curve, including every chord in `waypoints`.
 * Reserve each sweep before trying another, even on the same wire. */
export function smoothCables(d: Drawing): Map<Wire,SmoothPath> {
  const paths = new Map<Wire,SmoothPath>();
  const pins = new Map(d.pins.map(p=>[p.id,p]));
  /** The part of terminal `id` that a lead from end `end` of `wire` must still clear.
   * `reach` measures from the wire end: an outer end (`Wire.outerEnds`) stands on the
   * outer edge of its name, so only the reservation beyond that edge is left. */
  function remaining(wire:Wire,end:End):Rect {
    const t=pins.get(end ? wire.to : wire.from)!;
    if(!isOuterEnd(wire,end)) return t;
    const at=end ? wire.points.at(-1)! : wire.points[0]!, c={x:t.x+t.w/2,y:t.y+t.h/2};
    return {...t,w:t.w-2*Math.abs(at.x-c.x),h:t.h-2*Math.abs(at.y-c.y)};
  }
  const blocks = obstacles(d);
  for (const wire of d.links) {
    const p = wire.points;
    if (p.length < 3) continue;
    const steps: Step[] = [{to:p[0]!}], waypoints = [p[0]!];
    let changed = false;
    for (let i=1;i<p.length-1;i++) {
      const a=p[i-1]!, b=p[i]!, c=p[i+1]!;
      const ax=a.x-b.x, ay=a.y-b.y, cx=c.x-b.x, cy=c.y-b.y;
      const turn = ay*cx-ax*cy;
      if (Math.abs(turn)>1e-5) {
        const incoming=reach(b,a,i===1 ? remaining(wire,0) : undefined);
        const outgoing=reach(b,c,i===p.length-2 ? remaining(wire,1) : undefined);
        // Continuous placement can leave a few millionths of a pixel
        // of drift along a nominally horizontal or vertical run.
        const square=(Math.abs(ax)<1e-5 && Math.abs(cy)<1e-5) ||
          (Math.abs(ay)<1e-5 && Math.abs(cx)<1e-5);
        const limit=Math.min(incoming,outgoing,square ? 4 : Infinity);
        let accepted=false;
        let local: Barrier[] | undefined;
        for (let scale=1; scale*limit >= (square ? 1 : 3); scale/=2) {
          const start=mix(b,a,scale*(square ? limit : incoming)/Math.hypot(ax,ay));
          const end=mix(b,c,scale*(square ? limit : outgoing)/Math.hypot(cx,cy));
          const samples=[start];
          if (!square && (!flatten(start,b,b,end,samples) || samples.length===2)) break;
          if (!local) {
            const bounds=barrier([start,b,end]);
            local=blocks.filter(o=>nearby(bounds,o) &&
              !(o.wire===wire && (o.segment===i || o.segment===i+1)));
          }
          if (square) {
            // Both the circular arc and its chords stay in the triangle
            // between the tangent points and the old corner.
            const region=barrier([start,b,end]);
            if (!clear(region,local)) continue;
            blocks.push(region);
            steps.push({to:start},{to:end,arc:{radius:scale*limit,sweep:turn>0 ? 1 : 0}});
            waypoints.push(...arcSamples(start,b,end));
            accepted=changed=true;
            break;
          }
          const sweep: Barrier[]=[];
          for (let j=1;j<samples.length;j++) {
            const region=barrier([b,samples[j-1]!,samples[j]!]);
            if (!clear(region,local)) break;
            sweep.push(region);
          }
          if (sweep.length!==samples.length-1) continue;
          blocks.push(...sweep);
          steps.push({to:start},{via:b,to:end});
          waypoints.push(...samples);
          accepted=changed=true;
          break;
        }
        if (accepted) continue;
      }
      steps.push({to:b}); waypoints.push(b);
    }
    if (changed) {
      steps.push({to:p.at(-1)!}); waypoints.push(p.at(-1)!);
      paths.set(wire,{steps,waypoints});
    }
  }
  return paths;
}

/** The corners that draw.io paints on a line with `rounded=1` (`mxShape.addPoints`): from each corner back to at most
 * `reach` px, and at most half of the run that is left, a quadratic curve with its control at the corner. */
function nativeCorners(line: readonly Point[], reach: number): Point[][] {
  const curves: Point[][] = [];
  let from = line[0]!;
  for (let i=1;i<line.length-1;i++) {
    const b=line[i]!, c=line[i+1]!, before=Math.hypot(from.x-b.x,from.y-b.y), after=Math.hypot(c.x-b.x,c.y-b.y);
    const start=mix(b,from,Math.min(reach/before,0.5)), end=mix(b,c,Math.min(reach/after,0.5));
    curves.push(Array.from({length:nativeSteps+1},(_,k)=>mix(mix(start,b,k/nativeSteps),mix(b,end,k/nativeSteps),k/nativeSteps)));
    from=end;
  }
  return curves;
}
/** Chords for one native corner. The curve of the widest corner (30 px on both legs) is within 0.25 px of its eight chords. */
const nativeSteps = 8;

/** The largest distance in px from a vertex of one line to the other line, both ways. */
function apart(a: readonly Point[], b: readonly Point[]) {
  const far=(p: Point, line: readonly Point[]) => {
    let best=Infinity;
    for (let i=1;i<line.length;i++) {
      const u=line[i-1]!, v=line[i]!, dx=v.x-u.x, dy=v.y-u.y;
      const t=Math.max(0,Math.min(1,((p.x-u.x)*dx+(p.y-u.y)*dy)/(dx*dx+dy*dy||1)));
      best=Math.min(best,Math.hypot(p.x-u.x-t*dx,p.y-u.y-t*dy));
    }
    return best;
  };
  return Math.max(...a.map(p=>far(p,b)),...b.map(p=>far(p,a)));
}

/** The largest `arcSize` in px that a link gets in draw.io. A person who adds a corner to the link gets the same size
 * there, so a wide curve of the SVG is not followed to its full reach. */
const maxArcSize = 60;
/** Two distances in px that differ by less are one: the sampling of the curves decides no size. */
const tie = 1e-6;

/**
 * The corner size of each link in draw.io, which has one `arcSize` for all corners of a line: half of it is the reach.
 * The returned function takes a link, its exported line (`corners`) and the drawn part of its smoothed path (`curve`).
 * It gives the `arcSize` in even px, or 0 for sharp corners.
 *
 * A size counts only when every corner of the link keeps the clearance that `smoothCables` keeps, also a corner that
 * the SVG draws sharp, and when two corners of the link keep it from each other. Of those sizes and 0 the one nearest to the smoothed path wins, the smaller size on a tie.
 * The swept corners of a link are obstacles for the links after it, as in `smoothCables`.
 */
export function drawioCorners(d: Drawing) {
  const blocks=obstacles(d);
  return (wire: Wire, corners: readonly Point[], curve: readonly Point[]): number => {
    const own=corners.slice(1).map((q,k)=>barrier([corners[k]!,q])), others=blocks.filter(o=>o.wire!==wire);
    let best={size:0,off:apart(corners,curve),swept:[] as Barrier[]};
    for (let size=2;size<=maxArcSize;size+=2) {
      const turns=nativeCorners(corners,size/2);
      const swept=turns.map((turn,i)=>turn.slice(1).map((q,k)=>barrier([corners[i+1]!,turn[k]!,q])));
      const free=swept.every((regions,i)=>{
        const bounds=barrier([turns[i]![0]!,corners[i+1]!,turns[i]!.at(-1)!]);
        const local=[...own.filter((_,k)=>k!==i && k!==i+1),...swept.slice(0,i).flat(),...others].filter(o=>nearby(bounds,o));
        return regions.every(r=>clear(r,local));
      });
      if (!free) continue;
      const off=apart([corners[0]!,...turns.flat(),corners.at(-1)!],curve);
      if (off<best.off-tie) best={size,off,swept:swept.flat()};
    }
    blocks.push(...best.swept);
    return best.size;
  };
}
