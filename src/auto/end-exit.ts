import { evaluate, eps, traceColours, type Metrics } from './evaluate.js';
import { ends, closeRuns, preservesGaps } from './end-shape.js';
import { detourScene } from './detour-scene.js';
import { keepsClearance } from './detour.js';
import { chordHalos } from './direct-lines.js';
import { alignLinkLabels } from './link-labels.js';
import { smoothCables } from './smooth.js';
import { cableWidth } from './strokes.js';
import { exitBox, isOuterEnd, nameOutline, outerEdge, outerMidpoint, takesOuterEnd, visibleLength, visiblePath, visibleTerminal, withOuterEnd, type End } from './terminal.js';
import type { Candidate } from './ranking.js';
import type { Drawing, Network, Point, Rect, Terminal, Wire } from './types.js';

/** Why the end correction kept a wrong-edge end at its terminal centre. */
export type EndExitRefusal = 'otherEnd' | 'check' | 'halo' | 'label' | 'ink' | 'graze' | 'shape' | 'closeRun' | 'clearance' | MetricKey | 'trace';

/** The counted work of the end correction on one drawing. Each wrong-edge end is
 * tried once, so `trials` is at most the number of named port ends of the sheet. */
export interface EndExitWork {
  /** Ends on a named port with one link whose ink leaves the name through another edge. */
  wrongEdge: number;
  /** Ends on a shared named port that leave through another edge. The pass does not move them. */
  shared: number;
  /** Wrong-edge ends tried: one complete drawing for each, except an `otherEnd` refusal. */
  trials: number;
  /** Wrong-edge ends moved to the outer midpoint. */
  corrected: number;
  /** Other ends of the same straight wires that moved with them, so that they do not
   * leave their names through another edge after the move. */
  carried: number;
  /** Wrong-edge ends kept, by the first reason that refused the copy. */
  refused: Partial<Record<EndExitRefusal, number>>;
}

// Every metric in which a lower value is better. The canvas does not change,
// so area and aspect stay; they are compared all the same.
const metricKeys = ['crossings','maxCrossingsPerLink','shallowCrossings','crowdedBends','traceTurns','bends',
  'length','area','againstFlow','peerDistance','refinementCost','cost'] as const satisfies readonly (keyof Metrics)[];
type MetricKey = typeof metricKeys[number];

/** Roundoff of a sum of metrics that adds the same terms in the same order, in the
 * unit of each metric (px, a count or a cost). It answers "is this metric worse?". */
const metricRoundoff = 1e-8;
/** Roundoff of the visible length of one wire, in px. */
const inkRoundoff = 1e-8;

/** How much longer, in px, the ink of a wire may get for each end that moves to its
 * outer midpoint: half the short side of the painted name box of that end, that is half
 * the thickness of the name. A wire whose two ends move (a carried end, or two trials on
 * one wire) may grow by the sum of the two. The move stays a local change of the end; a
 * move that needs more is a different route, not an end correction.
 * Owner ruling 2026-12-20: "allow a small length increase". */
export function inkAllowance(t: Terminal) {
  const box = visibleTerminal(t);
  return Math.min(box.w, box.h) / 2;
}

/** Whether `point`, where the ink of an end leaves the painted name of `t`, is on
 * the outer edge of that name (the corners included). */
function onOuterEdge(t: Terminal, point: Point) {
  const edge = outerEdge(t);
  return Math.abs(point[edge.normal] - edge.depth) <= eps &&
    point[edge.along] >= edge.from - eps && point[edge.along] <= edge.to + eps;
}

/** Whether the ink of end `end` of `w` on the named port `t` leaves the painted
 * name through another edge than its outer edge. The clip is the one of the exports
 * (`exitBox`). A path that never leaves the name has no visible exit. */
export function leavesWrongEdge(t: Terminal, w: Wire, end: End) {
  if (t.kind !== 'named' || isOuterEnd(w, end)) return false;
  const exit = exitBox(end ? [...w.points].reverse() : w.points, visibleTerminal(t));
  return exit.left && !onOuterEdge(t, exit.point);
}

/** The distance in px from the segment `a`-`b` to the box `r` (0 when they meet). */
function segmentGap(a: Point, b: Point, r: Rect) {
  const inside = (p: Point) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
  if (inside(a) || inside(b)) return 0;
  const corners = [{ x: r.x, y: r.y }, { x: r.x + r.w, y: r.y }, { x: r.x + r.w, y: r.y + r.h }, { x: r.x, y: r.y + r.h }];
  const cross = (p: Point, q: Point, o: Point) => (q.x - p.x) * (o.y - p.y) - (q.y - p.y) * (o.x - p.x);
  for (let i = 0; i < 4; i++) {
    const c = corners[i]!, d = corners[(i + 1) % 4]!;
    if (cross(a, b, c) * cross(a, b, d) <= 0 && cross(c, d, a) * cross(c, d, b) <= 0) return 0;
  }
  const toSegment = (p: Point, u: Point, v: Point) => {
    const dx = v.x - u.x, dy = v.y - u.y, len = dx * dx + dy * dy;
    const k = len ? Math.max(0, Math.min(1, ((p.x - u.x) * dx + (p.y - u.y) * dy) / len)) : 0;
    return Math.hypot(p.x - u.x - k * dx, p.y - u.y - k * dy);
  };
  let gap = Infinity;
  for (let i = 0; i < 4; i++) {
    const c = corners[i]!, d = corners[(i + 1) % 4]!;
    gap = Math.min(gap, toSegment(c, a, b), toSegment(a, c, d), toSegment(b, c, d));
  }
  return gap;
}

/** Whether the painted stroke of `w` touches the painted name of its outer end `end`
 * anywhere but where it leaves it. The painted name is the visible box grown by half
 * its outline (`nameOutline`), with square corners (a rounded corner lies inside); the
 * stroke reaches half its width (`cableWidth`) from its centre line. The bound is in px:
 * every corner of the outer edge ahead of the first run, and every later run, stays at
 * least half the stroke width from the painted name. A first run that turns from the
 * outer normal toward a corner so far that the stroke grazes that corner is refused. */
export function grazesName(w: Wire, end: End, t: Terminal, a: Terminal, b: Terminal) {
  const path = visiblePath(w.points, a, b, w);
  const z = end ? path.reverse() : path;
  const half = nameOutline / 2, reach = cableWidth(!!w.primary) / 2;
  const box = visibleTerminal(t);
  const name: Rect = { x: box.x - half, y: box.y - half, w: box.w + 2 * half, h: box.h + 2 * half };
  const edge = outerEdge(t), out = t.side === 'N' || t.side === 'W' ? -1 : 1;
  const start = z[0]!, next = z[1];
  if (!next) return false;
  const dx = next.x - start.x, dy = next.y - start.y, len = Math.hypot(dx, dy);
  if (!len) return true;
  for (const along of [edge.from - half, edge.to + half]) {
    const corner = { [edge.along]: along, [edge.normal]: edge.depth + out * half } as unknown as Point;
    const x = corner.x - start.x, y = corner.y - start.y;
    // A corner behind the start of the run does not meet it.
    if (x * dx + y * dy <= 0) continue;
    if (Math.abs(x * dy - y * dx) / len < reach) return true;
  }
  for (let i = 2; i < z.length; i++) if (segmentGap(z[i - 1]!, z[i]!, name) < reach) return true;
  return false;
}

/** A hairpin or a hook at an end of `after` that `before` did not have there. */
function newEndDefect(before: ReturnType<typeof ends>, after: ReturnType<typeof ends>) {
  return !!after?.some((e, i) => (e.hairpin && !before?.[i]?.hairpin) || (e.hook && !before?.[i]?.hook));
}

/** Whether two lists of bodies carry the same title halos. */
function sameHalos(a: Drawing['items'], b: Drawing['items']) {
  return a.length === b.length && a.every((x, i) => !!x.titleHalo === !!b[i]!.titleHalo);
}

/** Whether two drawings place every link label in the same box and class. */
function sameLabels(a: Drawing, b: Drawing) {
  return a.links.every((w, i) => {
    const v = b.links[i]!;
    return w.labelSegment === v.labelSegment && JSON.stringify(w.labelBox) === JSON.stringify(v.labelBox);
  });
}

function sameValues<T>(a: readonly T[], b: readonly T[]) {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/** The end correction of a finished drawing (stage 6, after the final labels).
 *
 * A named port with one link draws its name over the first part of the wire. When the
 * ink leaves the name through another edge than its outer edge, try the middle of the
 * outer edge as the end, on a copy. Bodies, faces, port order, seats, the other points,
 * labels, title halos, trace colours and the canvas stay: the copy must derive the same
 * halos, labels and colours as the incumbent by the functions of their stages, which the
 * pass compares and never writes. Keep the copy only when stage 5 passes the whole
 * drawing, the ink of the wire grows by at most half the short side of each moved name
 * (`inkAllowance`), its stroke does not graze a moved name (`grazesName`), it gets no new
 * hairpin, hook or longer close run, keeps its rounded turns and rim (`keepsClearance`),
 * and no metric is worse. Otherwise the end stays at the terminal centre.
 *
 * The ends are visited once in the order of `net.links` (content order, R3), `from`
 * before `to`; each accepted copy is the incumbent of the next trial. The decision is
 * stored on the wire (`Wire.outerEnds`), and replay and exports read it (R1). */
export function correctEndExits(net: Network, base: Candidate): { candidate: Candidate; work: EndExitWork } {
  const work: EndExitWork = { wrongEdge: 0, shared: 0, trials: 0, corrected: 0, carried: 0, refused: {} };
  const pins = new Map(base.drawing.pins.map(p => [p.id, p]));
  let drawing: Drawing = base.drawing, metrics = base.metrics;
  let scene: ReturnType<typeof detourScene> | undefined, curves: ReturnType<typeof smoothCables> | undefined;
  // What the stages derive from the incumbent: computed once for each incumbent.
  let derived: { halos?: Drawing['items']; labels?: Drawing; traces?: (number | undefined)[] } = {};
  const refuse = (reason: EndExitRefusal) => { work.refused[reason] = (work.refused[reason] ?? 0) + 1; };
  // A trial replaces one wire in place, so the positions stay.
  const at = new Map(base.drawing.links.map((w, i) => [w.id, i]));
  for (const link of net.links) {
    for (const end of [0, 1] as const) {
      const index = at.get(link.id);
      const wire = index === undefined ? undefined : drawing.links[index];
      const t = wire && pins.get(end ? wire.to : wire.from);
      if (!wire || !t || !leavesWrongEdge(t, wire, end)) continue;
      if (t.fan) { work.shared++; continue; }
      work.wrongEdge++;
      const points = wire.points.slice();
      points[end ? points.length - 1 : 0] = outerMidpoint(t);
      let moved: Wire = { ...wire, points, outerEnds: withOuterEnd(wire.outerEnds, end) };
      // On a straight wire the move turns the run at the other end too. When that
      // end then leaves its name through another edge, it moves with this end, or,
      // on a name that cannot take an outer end, the copy is refused.
      const other = (1 - end) as End, u = pins.get(other ? wire.to : wire.from);
      let carried = 0;
      if (u && !leavesWrongEdge(u, wire, other) && leavesWrongEdge(u, moved, other)) {
        if (!takesOuterEnd(u)) { work.trials++; refuse('otherEnd'); continue; }
        points[other ? points.length - 1 : 0] = outerMidpoint(u);
        moved = { ...moved, outerEnds: withOuterEnd(moved.outerEnds, other) };
        carried = 1;
      }
      const links = drawing.links.slice();
      links[index!] = moved;
      const trial: Drawing = { ...drawing, links };
      work.trials++;
      const checked = evaluate(net, trial);
      if (checked.errors.length) { refuse('check'); continue; }
      // What other stages derive from the wires stays as it is (R1): the pass compares it
      // by the functions of those stages and never writes it. A move that would need
      // another title halo or another place or class of a link label is refused.
      if (!sameHalos(chordHalos(trial), derived.halos ??= chordHalos(drawing))) { refuse('halo'); continue; }
      if (!sameLabels(alignLinkLabels(trial), derived.labels ??= alignLinkLabels(drawing))) { refuse('label'); continue; }
      // Judge the ink that the exports paint: the painted name boxes, not the reservations.
      const a = visibleTerminal(pins.get(wire.from)!), b = visibleTerminal(pins.get(wire.to)!);
      // Each moved end brings its own allowance (a carried end too).
      const allowance = inkAllowance(t) + (carried ? inkAllowance(u!) : 0);
      if (visibleLength(moved, a, b) > visibleLength(wire, a, b) + allowance + inkRoundoff) { refuse('ink'); continue; }
      if (([0, 1] as const).some(e => isOuterEnd(moved, e) && grazesName(moved, e, pins.get(e ? moved.to : moved.from)!, a, b))) { refuse('graze'); continue; }
      if (newEndDefect(ends(wire, a, b), ends(moved, a, b))) { refuse('shape'); continue; }
      const gaps = closeRuns(wire, a, b, scene ??= detourScene(drawing, net));
      if (!preservesGaps(gaps(wire, a, b), gaps(moved, a, b))) { refuse('closeRun'); continue; }
      if (!keepsClearance(drawing, trial, moved, curves ??= smoothCables(drawing))) { refuse('clearance'); continue; }
      const worse = metricKeys.find(k => checked.metrics[k] > metrics[k] + metricRoundoff);
      if (worse) { refuse(worse); continue; }
      if (!sameValues(traceColours(net, trial), derived.traces ??= traceColours(net, drawing))) { refuse('trace'); continue; }
      drawing = trial; metrics = checked.metrics;
      scene = curves = undefined;
      derived = {};
      work.corrected++;
      work.carried += carried;
    }
  }
  if (!work.corrected) return { candidate: base, work };
  const shift = metrics.cost - base.metrics.cost;
  // Other searches found the drawing before the correction, not this one.
  const { alsoFoundBy: _, ...kept } = base;
  return {
    candidate: {
      ...kept, drawing, metrics, revisions: [...(base.revisions ?? []), 'end-exit'],
      ...(base.selectionCost === undefined ? {} : { selectionCost: base.selectionCost + shift }),
    },
    work,
  };
}
