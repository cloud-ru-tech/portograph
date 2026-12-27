import { eps } from './box.js';
import { expand } from './routing/labels.js';
import { awayFromFace, leadTurn, visiblePath, withoutMidpoints } from './terminal.js';
import type { ClippingTerminal } from './terminal.js';
import type { Point, Rect, Terminal, Wire } from './types.js';

const right = (a: Rect) => a.x + a.w;
const bottom = (a: Rect) => a.y + a.h;

/** Whether a run of a polyline has a point in the open box `r`. Exact: the caller applies its tolerance
 * to `r`, one time. */
function polylineMeets(points: readonly Point[], r: Rect) {
  return points.some((v,i)=>{
    const u=points[i-1];
    if (!u) return false;
    let from=0, to=1;
    for (const [a,b,lo,hi] of [[u.x,v.x,r.x,right(r)],[u.y,v.y,r.y,bottom(r)]] as const) {
      if (a===b) { if (a<=lo || a>=hi) return false; continue; }
      const s=(lo-a)/(b-a), t=(hi-a)/(b-a);
      from=Math.max(from,Math.min(s,t)); to=Math.min(to,Math.max(s,t));
    }
    return from<to;
  });
}

/** Check the first visible run and crossings of an endpoint's own frame. Autos with
 * directed pins leave normally. Authored routes can leave diagonally and later
 * cross the frame, but the hidden lead and the first visible run must agree.
 * Roundoff within eps (px) does not count as a run or a frame crossing. */
export function checkFrameSides(wire: Pick<Wire, 'points' | 'outerEnds'>, terminals: readonly [ClippingTerminal, ClippingTerminal],
  end: 0 | 1, frame: Rect, side: Terminal['side'], inward: boolean,
  pin?: 'auto' | { authoredTolerance: number }): 'departure' | 'crossing' | undefined {
  const { points } = wire;
  if (points.length < 2) return 'departure';
  const seen = visiblePath(withoutMidpoints(points), ...terminals, wire);
  if (end) seen.reverse();
  const start = seen[0]!, next = seen.findIndex(p => Math.hypot(p.x - start.x, p.y - start.y) >= eps);
  if (next < 0 && pin) return 'departure';
  const reached = next < 0 ? start : leadTurn([start, ...seen.slice(next)])?.[1] ?? seen.at(-1)!;
  if (pin) {
    const tolerance = pin === 'auto' ? eps : pin.authoredTolerance;
    const advances = (a: Point, b: Point) => (inward ? -1 : 1) * awayFromFace({ side }, a, b) > tolerance;
    if (!advances(start, reached)) return 'departure';
    if (pin !== 'auto') {
      const at = points.at(end ? -1 : 0)!, lead = points.at(end ? -2 : 1)!;
      return advances(at, lead) && advances(at, start) ? undefined : 'departure';
    }
    const drift = side === 'N' || side === 'S' ? reached.x - start.x : reached.y - start.y;
    if (Math.abs(drift) > eps) return 'departure';
  }
  // Compare places at the far edge of the frame line. Taking their difference first can round at eps.
  const shift = inward ? -eps : eps;
  const limit = { x: side === 'E' ? right(frame) + shift : frame.x - shift, y: side === 'S' ? bottom(frame) + shift : frame.y - shift };
  const away = awayFromFace({ side }, limit, reached);
  if (!(inward ? away < 0 : away > 0)) return 'departure';
  if (inward ? points.some(p => p.x < frame.x - eps || p.y < frame.y - eps || p.x > right(frame) + eps || p.y > bottom(frame) + eps)
    : polylineMeets(points, expand(frame, -eps))) return 'crossing';
}
