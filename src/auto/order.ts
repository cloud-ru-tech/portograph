import { endpointText } from '../link-id.js';
import type { InputDocument } from '../schema.js';
import type { Network } from './types.js';

function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** What an author wrote on a link beside its ends and its id. Links between the same ends that differ in nothing here
 * are interchangeable. */
export const linkContent = (link: InputDocument['links'][number]) =>
  [link.class, link.label, Object.entries(link.meta ?? {}).sort(([a],[b]) => compare(a,b))] as const;

/** Resolve ports and assign public parallel-link IDs in source order first.
 * Only interchangeable cables may tie here. A rank names their anonymous
 * terminals and seeds the search without exposing input order to the solver. */
export function linkRanks(doc: InputDocument) {
  const links = doc.links.map((link, index) => ({
    index,
    key: JSON.stringify([endpointText(link.from), endpointText(link.to),
      link.id, ...linkContent(link)]),
  }));
  const ranks: number[] = [];
  links.sort((a,b) => compare(a.key,b.key) || a.index - b.index)
    .forEach(({index}, rank) => { ranks[index] = rank; });
  return ranks;
}

/** Only sort the fresh solver arrays. Document order, including each device's
 * port list, stays intact for serialization, migration and draw.io bindings. */
export function orderForSearch(net: Network) {
  const kind = { group: 0, node: 1, mesh: 2 };
  net.items.sort((a,b) => kind[a.kind] - kind[b.kind] || compare(a.id,b.id));
  const ownerRank = new Map(net.items.map((item,i) => [item.id,i]));
  const pinRank = new Map(net.pins.map((pin,i) => [pin.id,i]));
  net.pins.sort((a,b) => ownerRank.get(a.owner)! - ownerRank.get(b.owner)! ||
    (a.kind === 'named' && b.kind === 'named' ? pinRank.get(a.id)! - pinRank.get(b.id)! :
      a.kind === 'named' ? -1 : b.kind === 'named' ? 1 : compare(a.id,b.id)));
  return net;
}
