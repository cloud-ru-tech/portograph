import type { LayoutModel } from '../model/index.js';
import { WrapPlacementRefusal } from './placement-refusal.js';
import { countedBundleMerge, provedRefusal, wrapDropsOf } from './wrap-refusal-proof.js';
import { portId } from './skeleton-graph.js';
import { withLayoutMutation } from './mutation.js';

/** Stage 7e. The checked finalizer plans capacity and derives all bundle geometry atomically. */
export function bundles(model: LayoutModel): LayoutModel {
  if (model.rowWraps?.length) {
    // A counted merge converges and spreads again. It cannot consume the bar's fixed
    // vertical drops. Keep the requested merge in the one-line retry.
    const refused = (model.wrapRequests ?? []).flatMap(request => {
      if (request.state !== 'wrap') return [];
      const drop = wrapDropsOf(model, request.group).find(({ link }) => link.bundle !== undefined
        && model.document.links[link.sourceIndex]?.route === 'merge' && countedBundleMerge(model, link.bundle));
      return drop === undefined ? [] : [{ source: request.source, ...provedRefusal({
        kind: 'bundle-bent', bundle: drop.link.bundle!, link: drop.link.id, port: portId(drop.far), why: 'counted-merge',
      }) }];
    });
    if (refused.length) throw new WrapPlacementRefusal(refused, 'bundles');
  }
  return withLayoutMutation(model, 'bundles', () => {});
}
export { prepareBundleGeometry } from './bundle-geometry.js';
export { rebuildBundlePaths, BundleFeasibilityError } from './bundle-paths.js';
