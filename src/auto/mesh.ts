import { endpointText } from '../link-id.js';
import { OVERLAY_CLASSES } from '../render/network-theme.js';
import type { InputDocument } from '../schema.js';
import type { Cable, Caption, Item, Pin } from './types.js';

// Portograph's network profile treats these as logical relationships.
// Never infer a logical relationship from density, a label or a dashed stroke.
const overlay = new Set(OVERLAY_CLASSES);

export type MeshMember = [id: string, from: string, to: string];

/**
 * Whether a cable is the tap of a mesh bus: one of its two ends is on a mesh item. A tap stands for no single link.
 * Each export asks here, so the SVG kind `bus-tap` and the missing draw.io link binding cannot disagree.
 */
export function isMeshTap(cable: Pick<Cable, 'from' | 'to'>, pins: ReadonlyMap<string, Pick<Pin, 'owner'>>, items: ReadonlyMap<string, Pick<Item, 'kind'>>): boolean {
  return [cable.from, cable.to].some(id => items.get(pins.get(id)?.owner ?? '')?.kind === 'mesh');
}

function commonFrame(items: Item[], owners: string[]): string | undefined {
  const parent = new Map(items.map(b => [b.id, b.parent]));
  const ancestors = (id: string) => {
    const path = new Set<string>();
    for (let p = parent.get(id); p && !path.has(p); p = parent.get(p)) path.add(p);
    return path;
  };
  const paths = owners.map(ancestors);
  return [...paths[0]!].find(p => paths.every(path => path.has(p)));
}

/** Collapse only complete, equivalent components. An incomplete graph can
 * contain many triangles. Combining those can misrepresent missing pairs. */
export function projectMeshes(doc: InputDocument, items: Item[], pins: Pin[], links: Cable[],
  measure: (text: string) => Caption, ranks: number[]) {
  const classes = new Map<string, Map<string, number[]>>();
  doc.links.forEach(({from, to, class: name}, i) => {
    if (!name || !overlay.has(name) || !('node' in from) || !('node' in to)) return;
    if (!classes.has(name)) classes.set(name, new Map());
    const graph = classes.get(name)!;
    for (const id of [from.node, to.node]) {
      if (!graph.has(id)) graph.set(id, []);
      graph.get(id)!.push(i);
    }
  });
  const used = new Set<number>(), taps: Cable[] = [];
  const byId = new Map(pins.map(p => [p.id, p]));
  const replaced = new Set<string>();
  for (const [name, graph] of classes) {
    const visited = new Set<string>();
    for (const start of graph.keys()) {
      if (visited.has(start)) continue;
      const owners = new Set([start]), indices = new Set<number>();
      for (const id of owners) {
        visited.add(id);
        for (const i of graph.get(id)!) {
          indices.add(i);
          owners.add(byId.get(links[i]!.from)!.owner);
          owners.add(byId.get(links[i]!.to)!.owner);
        }
      }
      const n = owners.size;
      if (n < 3 || indices.size !== n * (n - 1) / 2) continue;
      const order = [...indices].sort((a,b) => a-b);
      const label = doc.links[order[0]!]!.label;
      const nodes = [...owners].sort();
      const pairs = new Set<string>(), ends = new Map<string, string>();
      const eligible = order.every(i => {
        const link = links[i]!;
        if (link.primary || doc.links[i]!.label !== label) return false;
        const a = byId.get(link.from)!, b = byId.get(link.to)!;
        const pair = JSON.stringify([a.owner,b.owner].sort());
        if (a.owner === b.owner || pairs.has(pair)) return false;
        pairs.add(pair);
        for (const p of [a,b]) {
          const key = p.kind === 'named' ? p.id : '';
          if (ends.has(p.owner) && ends.get(p.owner) !== key) return false;
          ends.set(p.owner,key);
        }
        return true;
      });
      if (!eligible) continue;

      // ':' cannot occur in an authored identifier. Preserve original link
      // identity and endpoint text independently of generated tap order.
      const id = ':mesh:' + order.reduce((first,i) => Math.min(first,ranks[i]!),links.length);
      const title = measure((label?.trim() || name) + ' mesh (' + n + ' nodes)');
      const mesh: MeshMember[] = order.map(i => {
        used.add(i);
        const l = links[i]!, source = doc.links[i]!;
        replaced.add(l.from); replaced.add(l.to);
        return [l.id, endpointText(source.from), endpointText(source.to)];
      });
      items.push({ id, kind: 'mesh', parent: commonFrame(items,nodes), class: name, mesh, title,
        w: title.w + n*48 + 28, h: title.h + 10, margin: 3 });
      nodes.forEach((owner,j) => {
        const tap = id + ':' + j, from = ends.get(owner) || tap + ':source', to = tap + ':joint';
        if (!ends.get(owner)) pins.push({id:from,owner,kind:'anonymous',w:6,h:6,active:true});
        pins.push({id:to,owner:id,kind:'anonymous',w:6,h:6,active:true});
        const {dash,solid}=links[order[0]!]!;
        taps.push({id:tap,from,to,primary:false,class:name,dash,solid});
      });
    }
  }
  if (!used.size) return {pins,links};
  return {
    pins: pins.filter(p => p.kind !== 'anonymous' || !replaced.has(p.id)),
    links: [...links.filter((_,i) => !used.has(i)), ...taps],
  };
}
