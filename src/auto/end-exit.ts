import { evaluate, eps, type Metrics } from './evaluate.js';
import { ends, closeRuns, preservesGaps } from './end-shape.js';
import { detourScene } from './detour-scene.js';
import { keepsClearance } from './detour.js';
import { chordHalos } from './direct-lines.js';
import { alignLinkLabels } from './link-labels.js';
import { smoothCables } from './smooth.js';
import { exitBox, isOuterEnd, outerEdge, outerMidpoint, takesOuterEnd, visiblePath, visibleTerminal, withOuterEnd, type End } from './terminal.js';
import type { Candidate } from './ranking.js';
import type { Drawing, Network, Point, Terminal, Wire } from './types.js';

/** Why the end correction kept a wrong-edge end at its terminal centre. */
export type EndExitRefusal = 'otherEnd' | 'label' | 'check' | 'ink' | 'shape' | 'closeRun' | 'clearance' | MetricKey;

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

/** How much longer, in px, the ink of a wire may get when end `t` moves to its outer
 * midpoint: half the short side of the painted name box. The stroke then grows by no
 * more than the thickness of the name it leaves from, so the move stays a local change
 * of the end; a move that needs more is a different route, not an end correction.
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

/** The visible length of a wire in px: its path between the painted terminals. */
function ink(w: Wire, a: Terminal, b: Terminal) {
  const path = visiblePath(w.points, visibleTerminal(a), visibleTerminal(b), w);
  let sum = 0;
  for (let i = 1; i < path.length; i++) sum += Math.hypot(path[i]!.x - path[i - 1]!.x, path[i]!.y - path[i - 1]!.y);
  return sum;
}

/** A hairpin or a hook at an end of `after` that `before` did not have there. */
function newEndDefect(before: ReturnType<typeof ends>, after: ReturnType<typeof ends>) {
  return !!after?.some((e, i) => (e.hairpin && !before?.[i]?.hairpin) || (e.hook && !before?.[i]?.hook));
}

/** The end correction of a finished drawing (stage 6, after the final labels).
 *
 * A named port with one link draws its name over the first part of the wire. When the
 * ink leaves the name through another edge than its outer edge, try the middle of the
 * outer edge as the end, on a copy. Bodies, faces, port order, seats, the other points,
 * labels and the canvas stay. Keep the copy only when stage 5 passes the whole drawing,
 * the ink of the wire grows by at most half the short side of
 * the name (`inkAllowance`), it gets no new hairpin, hook or longer close run, keeps its
 * rounded turns and rim (`keepsClearance`), and no metric is worse. Otherwise the end
 * stays at the terminal centre.
 *
 * The ends are visited once in the order of `net.links` (content order, R3), `from`
 * before `to`; each accepted copy is the incumbent of the next trial. The decision is
 * stored on the wire (`Wire.outerEnds`), and replay and exports read it (R1). */
export function correctEndExits(net: Network, base: Candidate): { candidate: Candidate; work: EndExitWork } {
  const work: EndExitWork = { wrongEdge: 0, shared: 0, trials: 0, corrected: 0, carried: 0, refused: {} };
  const pins = new Map(base.drawing.pins.map(p => [p.id, p]));
  let drawing: Drawing = base.drawing, metrics = base.metrics;
  let scene: ReturnType<typeof detourScene> | undefined, curves: ReturnType<typeof smoothCables> | undefined;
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
      let trial: Drawing = { ...drawing, links };
      work.trials++;
      // What the drawing derives from this wire follows it (R1): a chord decides the
      // title halos, and a level label takes its place again beside the moved wire. A
      // label that finds no place refuses the copy.
      if (moved.points.length === 2) trial = { ...trial, items: chordHalos(trial) };
      if (moved.labelBox && moved.labelSegment === undefined) {
        const aligned = alignLinkLabels(trial, new Set([moved.id]));
        const placed = aligned.links[index!]!;
        if (placed.labelBox === moved.labelBox) { refuse('label'); continue; }
        trial = aligned;
        moved = placed;
      }
      const checked = evaluate(net, trial);
      if (checked.errors.length) { refuse('check'); continue; }
      // Judge the ink that the exports paint: the painted name boxes, not the reservations.
      const a = visibleTerminal(pins.get(wire.from)!), b = visibleTerminal(pins.get(wire.to)!);
      // Each moved end brings its own allowance (a carried end too).
      const allowance = inkAllowance(t) + (carried ? inkAllowance(u!) : 0);
      if (ink(moved, a, b) > ink(wire, a, b) + allowance + inkRoundoff) { refuse('ink'); continue; }
      if (newEndDefect(ends(wire, a, b), ends(moved, a, b))) { refuse('shape'); continue; }
      const gaps = closeRuns(wire, a, b, scene ??= detourScene(drawing, net));
      if (!preservesGaps(gaps(wire, a, b), gaps(moved, a, b))) { refuse('closeRun'); continue; }
      if (!keepsClearance(drawing, trial, moved, curves ??= smoothCables(drawing))) { refuse('clearance'); continue; }
      const worse = metricKeys.find(k => checked.metrics[k] > metrics[k] + metricRoundoff);
      if (worse) { refuse(worse); continue; }
      drawing = trial; metrics = checked.metrics;
      scene = curves = undefined;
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
