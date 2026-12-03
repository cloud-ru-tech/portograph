import type { LayoutGroup, LayoutModel } from '../../model/layout.js';
import { groupShape } from '../grid.js';

/** Which groups a stage-4 order may turn. The duo writer and restore use the same free-row predicate. */
export function orderTools(model: LayoutModel): { movable: (group: LayoutGroup) => boolean; freeRow: (group: LayoutGroup) => boolean } {
  const parents = new Set(Object.values(model.document.groups).flatMap(group => group.parent === undefined ? [] : [group.parent]));
  const flanked = new Set(Object.values(model.groups).flatMap(group => group.flank ? [group.flank.of] : []));
  const movable = (group: LayoutGroup): boolean => group.bounds !== undefined && group.nodes.length > 0 && !group.flank
    && group.frame === undefined && !parents.has(group.id) && model.document.groups[group.id]?.parent === undefined
    && model.document.groups[group.id]?.shape !== 'bar';
  const freeRow = (group: LayoutGroup): boolean => movable(group) && !flanked.has(group.id) && groupShape(model, group.id) === 'row';
  return { movable, freeRow };
}
