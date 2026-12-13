import { evaluate } from './evaluate.js';
import { buildModel } from './grid/model.js';
import { preservesTracing, type Candidate } from './ranking.js';
import { stabilityCost } from './stability.js';
import type { Drawing, Face, Network, Rect } from './types.js';

/** Each pair of sibling stages contributes one direction, even with many
 * parallel cables. Look through wrappers enclosing the entire network. */
function runsBackwards(net: Network, drawing: Drawing) {
  const model = buildModel(net);
  let scope = model.containers[0]!;
  while (!scope.intra.length) {
    const linked = scope.members.filter(i => model.linked[i]);
    if (linked.length !== 1 || !model.isGroup[linked[0]!]) return false;
    scope = model.containers[model.contOf[linked[0]!]!]!;
  }
  const bodies = new Map(drawing.items.map(b => [b.id,b]));
  const stages = scope.members.map(i => {
    const box = bodies.get(model.ids[i]!)!;
    return {box, next: [] as number[], incoming: 0, depth: 0, left: box.x};
  });
  for (const {a,b,m,dir} of scope.intra) {
    if (Math.abs(dir) !== m) return false; // traffic both ways
    const [from,to] = dir > 0 ? [a,b] : [b,a];
    stages[from]!.next.push(to);
    stages[to]!.incoming++;
  }

  // Topological traversal. Carry the leftmost source of all longest paths
  // to each stage so neither a side branch nor a shortcut decides the axis.
  const queue = stages.filter(s => !s.incoming);
  let depth = 0;
  for (const stage of queue) {
    for (const index of stage.next) {
      const t = stages[index]!;
      const distance = stage.depth + 1;
      if (distance > t.depth) {
        t.depth = distance;
        t.left = stage.left;
        depth = Math.max(depth,distance);
      } else if (distance === t.depth) t.left = Math.min(t.left,stage.left);
      if (--t.incoming === 0) queue.push(t);
    }
  }
  // Leave cycles, single hops, and vertical or folded paths alone. All
  // deepest destinations must lie wholly left of their respective sources.
  return depth >= 2 && queue.length === stages.length &&
    stages.every(s => s.depth !== depth || s.box.x + s.box.w <= s.left);
}

const reflectedFace: Record<Face,Face> = {N:'N', S:'S', W:'E', E:'W'};

/** Reflect coordinates alone. Text, icons and rotated labels stay readable,
 * the sheet title stays left aligned, and each cable retains its endpoints. */
function reflect(d: Drawing): Drawing {
  const sum = 2*d.canvas.x + d.canvas.w;
  const box = <T extends Rect>(r: T): T => ({...r, x:sum-r.x-r.w});
  return {
    ...d,
    items:d.items.map(b => ({...box(b), titleBox:box(b.titleBox)})),
    pins:d.pins.map(p => ({...box(p), side:reflectedFace[p.side]})),
    links:d.links.map(w => ({...w,
      points:w.points.map(p => ({...p, x:sum-p.x})),
      labelBox:w.labelBox && box(w.labelBox),
    })),
  };
}

/** Compare one reflected finalist. The original remains available for review. */
export function orientPipeline(net: Network, base: Candidate, previous?: Drawing): Candidate | undefined {
  // A logical bus has a fixed title at its left end and no directed stages.
  if (net.flow || net.links.length < 2 || net.items.some(b => b.mesh) || !runsBackwards(net,base.drawing)) return;
  const drawing = reflect(base.drawing);
  const {metrics, errors} = evaluate(net,drawing);
  if (errors.length || !preservesTracing(base.metrics,metrics) || metrics.bends > base.metrics.bends) return;
  const stability = previous && stabilityCost(previous,drawing);
  if (previous && stability !== undefined && stability > (stabilityCost(previous,base.drawing) ?? stability)) return;
  return {...base, drawing, metrics, stabilityCost:stability, revisions:[...base.revisions ?? [], 'orient']};
}
