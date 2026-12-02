import { duoPortKey, duoSourceKey } from '../model/duo-link-key.js';
import type { LayoutLink, LayoutModel } from '../model/layout.js';

/** Translate stable member identities to links in this model. A kept member keeps its attachments. */
export function duoLinksByIdentity(model: LayoutModel): ReadonlyMap<string, LayoutLink> {
  const result = new Map<string, LayoutLink>();
  const source = model.document.duos;
  if (source === undefined) return result;
  const partners = new Map(source.order.flatMap(id => {
    const [left, right] = source.byId[id]!.nodes;
    return [[left, right] as const, [right, left] as const];
  }));
  for (const link of model.links) {
    const ends = link.attachments;
    if (ends === undefined || partners.get(ends.from.node) !== ends.to.node) continue;
    const authored = model.document.links[link.sourceIndex]!;
    // Author id first, then the directed concrete ends. The source distinguishes expansion
    // from a direct link. For identical sources the authored occurrence is the last key.
    const sourceKey = authored.id === undefined ? duoSourceKey(authored) : null;
    // Pad the occurrence to keep its numeric order in the string key.
    const occurrence = String(authored.duoOccurrence ?? 0).padStart(String(Number.MAX_SAFE_INTEGER).length, '0');
    const key = JSON.stringify([authored.id, duoPortKey(ends.from), duoPortKey(ends.to), sourceKey, occurrence]);
    if (result.has(key)) throw new Error(`Duplicate duo link identity ${key}`);
    result.set(key, link);
  }
  return result;
}
