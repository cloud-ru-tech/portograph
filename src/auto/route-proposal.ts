import { hasFrameEnd } from '../attachment.js';
import { compose, scoreRoutes, type Metrics } from './evaluate.js';
import { routeCables } from './route.js';
import { clearExits, directCables, openChannel } from './direct.js';
import { angularCables, spread } from './angular.js';
import { placementErrors } from '../placement/measure.js';
import type { Scene, Wire, Drawing, Network } from './types.js';

export interface Draft {
  drawing: Drawing;
  metrics: Metrics;
  router: 'direct' | 'channel' | 'tracks' | 'angular';
}

/** A changed scene of the proposal that missed a requirement and was not routed. */
export interface RefusedRetry {
  retry: 'channel' | 'spread';
  errors: string[];
}

let frameRetries = 0;
/** Orthogonal routes tried on a spread scene so far in this process (R4), as `inspectionCount` counts checks:
 * a search reads the difference, and the count never changes a drawing. */
export const frameRetryCount = () => frameRetries;

/** The same routing and obstacle checks apply to every ordinary placement.
 * General starts can compare two routes before choosing a placement to refine.
 * The caller has checked the placement relations of `scene`. */
export function routeProposal(net: Network, scene: Scene, mode: {
  fan?: boolean;
  compare?: boolean;
  retry: 'none' | 'spread' | 'full';
}): { drafts: Draft[]; refused: RefusedRetry[] } {
  const drafts: Draft[] = [], refused: RefusedRetry[] = [], result = {drafts, refused};
  const failures = new Set<string>();
  function attempt(placed: Scene, router: Draft['router'], route: () => Wire[] | undefined) {
    try {
      const wires = route();
      if (!wires) return;
      const drawing = compose(net, placed, wires);
      const { errors, metrics } = scoreRoutes(net, drawing);
      if (errors.length) {
        failures.add(errors[0]!);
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

  /** A retry moves boxes, so check its relations before the router. */
  function admits(placed: Scene, retry: RefusedRetry['retry']) {
    const errors = net.relations ? placementErrors(net.relations,placed) : [];
    if (!errors.length) return true;
    refused.push({retry, errors});
    return false;
  }

  if (mode.fan && attempt(scene, 'direct', () => directCables(net,scene)?.map(w=>
    ({...w,points:[w.points[0]!,w.points.at(-1)!]})))) return result;

  const direct = attempt(scene,'direct',()=>directCables(net,scene));
  if (direct) {
    if (direct.metrics.shallowCrossings) {
      const wider = openChannel(net,direct.drawing);
      if (wider && admits(wider,'channel')) attempt(wider,'channel',()=>directCables(net,wider,true));
    }
    if (!mode.compare || !direct.metrics.crossings) return result;
  }

  // Search line of sight first when the exact track grid would be expensive.
  const busy = net.links.length * (net.pins.length + net.items.length) > 40000;
  const tracks = () => attempt(scene,'tracks',()=>routeCables(net,scene));
  if (!busy && tracks() && !mode.compare) return result;
  attempt(scene,'angular',()=>angularCables(net,scene));
  if (drafts.length) return result;
  if (busy && mode.retry==='full' && tracks()) return result;

  if (mode.retry!=='none') {
    // A link on a frame stays on one side of it, so its channel can be narrower than the mesh of the
    // slanted runs. Then try the tracks on the spread scene too: at most once a scale, and not on a
    // sheet for which the track grid is expensive.
    const retryTracks = !busy && hasFrameEnd(scene);
    // The loop of a labelled self-link can need more room inside a small frame than any plain route.
    for (const scale of net.labelLoops ? [1.5, 2.5, 4, 6, 9] : [1.5, 2.5, 4]) {
      const larger = spread(scene, scale);
      clearExits(larger);
      if (!admits(larger,'spread')) continue;
      if (attempt(larger,'direct',()=>directCables(net,larger)) ||
          attempt(larger,'angular',()=>angularCables(net,larger))) return result;
      if (retryTracks) {
        frameRetries++;
        if (attempt(larger,'tracks',()=>routeCables(net,larger))) return result;
      }
    }
  }
  // The refused retries come after the routing errors: the start itself held its relations.
  throw new Error([...(failures.size ? failures : ['No valid route for placement']), ...refused.flatMap(r=>r.errors)].join('; '));
}
