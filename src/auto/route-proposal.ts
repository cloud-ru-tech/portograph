import { compose, scoreRoutes, type Metrics } from './evaluate.js';
import { routeCables } from './route.js';
import { clearExits, directCables, openChannel } from './direct.js';
import { angularCables, spread } from './angular.js';
import { isViolation } from '../placement/measure.js';
import type { Scene, Wire, Drawing, Network } from './types.js';

export interface Draft {
  drawing: Drawing;
  metrics: Metrics;
  router: 'direct' | 'channel' | 'tracks' | 'angular';
}

/** The same routing and obstacle checks apply to every ordinary placement.
 * General starts can compare two routes before choosing a placement to refine. */
export function routeProposal(net: Network, scene: Scene, mode: {
  fan?: boolean;
  compare?: boolean;
  retry: 'none' | 'spread' | 'full';
}) {
  const drafts: Draft[] = [];
  const failures = new Set<string>();
  function attempt(placed: Scene, router: Draft['router'], route: () => Wire[] | undefined) {
    try {
      const wires = route();
      if (!wires) return;
      const drawing = compose(net, placed, wires);
      const { errors, metrics } = scoreRoutes(net, drawing);
      if (errors.length) {
        failures.add(errors[0]!);
        for (const error of errors) if (isViolation(error)) failures.add(error);
        return;
      }
      const draft = {drawing, metrics, router};
      drafts.push(draft);
      return draft;
    } catch (error) {
      failures.add(error instanceof Error ? error.message : String(error));
      return;
    }
  }

  if (mode.fan && attempt(scene, 'direct', () => directCables(net,scene)?.map(w=>
    ({...w,points:[w.points[0]!,w.points.at(-1)!]})))) return drafts;

  const direct = attempt(scene,'direct',()=>directCables(net,scene));
  if (direct) {
    if (direct.metrics.shallowCrossings) {
      const wider = openChannel(net,direct.drawing);
      if (wider) attempt(wider,'channel',()=>directCables(net,wider,true));
    }
    if (!mode.compare || !direct.metrics.crossings) return drafts;
  }

  // Search line of sight first when the exact track grid would be expensive.
  const busy = net.links.length * (net.pins.length + net.items.length) > 40000;
  const tracks = () => attempt(scene,'tracks',()=>routeCables(net,scene));
  if (!busy && tracks() && !mode.compare) return drafts;
  attempt(scene,'angular',()=>angularCables(net,scene));
  if (drafts.length) return drafts;
  if (busy && mode.retry==='full' && tracks()) return drafts;

  if (mode.retry!=='none') {
    for (const scale of [1.5, 2.5, 4]) {
      const larger = spread(scene, scale);
      clearExits(larger);
      if (attempt(larger,'direct',()=>directCables(net,larger)) ||
          attempt(larger,'angular',()=>angularCables(net,larger))) return drafts;
    }
  }
  throw new Error([...failures].join('; ') || 'No valid route for placement');
}
