import { savedName, wrapNodeLabel } from '../text/node-label.js';
import {linkRanks} from './order.js';
import { frameEnds } from '../attachment.js';
import { projectMeshes } from './mesh.js';
import { hasNameStyles, textSizes } from '../class-style.js';
import { compilePlacement } from '../placement/compile.js';
import type { Endpoint, InputDocument, Port } from '../schema.js';
import { linkIds, endpointText } from '../link-id.js';
import { sheetPaint } from '../render/paint.js';
import { resolveNodeIcon } from '../node-style.js';
import { displayText, measureText, PORT_FONT, portPill } from '../text/index.js';
import { card, NAME_FONT, stack, subtitleGap } from './name-box.js';
import { boldLabels, labelMark } from './port-label.js';
import type { Caption, Drawing, Item, Network, Pin } from './types.js';

/** The font of node descriptions and link labels. A port label has its own (`PORT_FONT`). */
export const NOTE_FONT = { size: 9, weight: 400 } as const;

/** Measurement precedes placement, even for peer annotations and port ordinals. */
function caption(text: string, font = 12, weight: 400 | 700 = 700): Caption {
  const size = measureText(text, { fontSize: font, weight });
  return { text: size.lines.join('\n'), font, weight, lineHeight: size.lineHeight,
    w: Math.ceil(size.width) + 4, h: Math.max(1, Math.ceil(size.height)) };
}

function counts(values: string[]): Map<string, number> {
  const result = new Map<string, number>();
  for (const v of values) result.set(v, (result.get(v) ?? 0) + 1);
  return result;
}

const visible = (s?: string) => s && displayText(s) ? s : undefined;
const blankLabel = (item: { label?: string }) => item.label !== undefined && !visible(item.label);

/** Merge `doc.peers` and any duo pairs not already represented in `doc.peers`. */
function effectivePeers(doc: InputDocument): string[][] {
  const peers = doc.peers ? [...doc.peers] : [];
  if (!doc.duos) return peers;
  const seen = new Set(peers.map(group => JSON.stringify([...group].sort())));
  for (const duo of Object.values(doc.duos)) {
    const sig = JSON.stringify([...duo.nodes].sort());
    if (!seen.has(sig)) {
      seen.add(sig);
      peers.push([duo.nodes[0], duo.nodes[1]]);
    }
  }
  return peers;
}

/** Also reserve generated labels. A literal "eth#1" must not masquerade
 * as the first of two ports called eth. */
function uniqueNames() {
  const used = new Set<string>();
  return (name: string, id: string) => {
    let text = name;
    while (used.has(displayText(text))) text += ' [' + id + ']';
    used.add(displayText(text));
    return text;
  };
}

/** Display names for one owner's port list. Occurrences and disambiguators follow declaration order. */
export function portNames(ports: readonly Port[]) {
  const names = counts(ports.map(p => p.name));
  const display = counts(ports.map(p => visible(p.label) ?? p.name));
  const seen = new Map<string, number>();
  const distinct = uniqueNames();
  return ports.map(port => {
    const ordinal = (seen.get(port.name) ?? 0) + 1;
    seen.set(port.name, ordinal);
    const base = visible(port.label) ?? port.name;
    const suffix = names.get(port.name)! > 1 ? '#' + ordinal : '';
    const reference = port.name + suffix;
    const simple = base + suffix, qualified = base === port.name ? simple : base + ' (' + reference + ')';
    const text = distinct(display.get(base)! > 1 ? qualified : simple, reference);
    return { ordinal, text, simple, qualified, reference };
  });
}

// Earlier snapshots draw each overlay independently. Preserve their exact
// geometry when reopened, including when re-saving an old snapshot.
export function snapshotNetwork(doc: InputDocument, drawing: Drawing) {
  // Snapshots predating tile measurement have text-only title boxes.
  // A topology with text sizes, label turns or group ports is newer than both old styles.
  const newer = hasNameStyles(doc) || Object.values(doc.groups).some(g => g.ports?.length);
  const legacy = !newer && !drawing.items.some(b=>b.contentStyle || b.duoId || b.titleSide);
  const source = legacy && doc.sheet?.nodeContent==='card' && !drawing.items.some(b=>b.cardIcon)
    ? {...doc,sheet:{...doc.sheet,nodeContent:undefined}} : doc;
  // Re-measure earlier 10 px bold pills for validation. Never change a saved box.
  const legacyPills = !newer && boldLabels(drawing);
  const savedNames = new Map(drawing.items.map(b => [b.id, b.title?.text]));
  return buildNetwork(source, { savedNames, legacy, legacyPills, expandMeshes: !drawing.items.some(b => b.kind === 'mesh') });
}

export function makeNetwork(doc: InputDocument, options: { expandMeshes?: boolean } = {}): Network {
  return buildNetwork(doc, options);
}

function sheetNames(doc:InputDocument,peers:string[][],legacy=false) {
  const entries = [...Object.entries(doc.nodes), ...Object.entries(doc.groups)];
  const rawName = (id: string, item: { label?: string }): string =>
    blankLabel(item) ? '' : visible(item.label) ?? id;
  if (!legacy) return new Map(entries.map(([id,n])=>[id,rawName(id,n)]));
  const titles = counts(entries.map(([id, n]) => displayText(rawName(id, n))).filter(Boolean));
  const distinctTitle = uniqueNames();
  // Resolve collisions on the complete visible caption in stable ID order.
  // Preserve the authored order here. Only the search sorts its private item list.
  const captions = new Map<string, string>();
  for (const [id, item] of entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    const raw = rawName(id, item);
    const name = raw && (titles.get(displayText(raw)) ?? 0) > 1 ? raw + ' [' + id + ']' : raw;
    const node = Object.hasOwn(doc.nodes, id) ? doc.nodes[id] : undefined;
    const membership = peers.flatMap((relation, i) => relation.includes(id) ? ['Peer ' + (i + 1)] : []);
    const detail = [item.role, ...membership].filter(Boolean).join(' · ');
    const title = node ? [name, detail, visible(node.description)].filter(Boolean).join('\n')
      : [name, item.role].filter(Boolean).join(' · ');
    captions.set(id, title ? distinctTitle(title, id) : '');
  }
  return captions;
}

/** The link ends on each pin, by the side on which they leave (`attachment.ts`). Every end on a node leaves
 * outward. A self-link has two ends on its pin. */
function usesBySide(items: readonly Item[], pins: readonly Pin[], links: Network['links']) {
  const ends = frameEnds(items), byId = new Map(pins.map(p => [p.id, p]));
  const uses = new Map(pins.map(p => [p.id, { inward: 0, outward: 0 }]));
  for (const link of links) {
    const from = byId.get(link.from)!, to = byId.get(link.to)!;
    uses.get(from.id)![ends.inward(from, to) ? 'inward' : 'outward']++;
    uses.get(to.id)![ends.inward(to, from) ? 'inward' : 'outward']++;
  }
  return uses;
}

function buildNetwork(doc: InputDocument, options: { expandMeshes?: boolean; legacyPills?: boolean; legacy?: boolean; savedNames?: Map<string,string> }): Network {
  let pins: Pin[] = [];
  const items: Item[] = [];
  const peers = effectivePeers(doc);
  const captions = sheetNames(doc,peers,options.legacy);
  const sizes = textSizes(doc);
  /** The pins of one port list. A node and a group declare ports in the same way (ADR-0033): one pin for each
   * port, with links or without, that every link on the port shares. Append them one at a time: a list can be
   * longer than the arguments of one call. */
  const namedPins = (owner: { node: string } | { group: string }, ports: readonly Port[], holder: { class?: string }): Pin[] => {
    const id = 'group' in owner ? owner.group : owner.node, found: Pin[] = [];
    for (const [i, { ordinal, text: name }] of portNames(ports).entries()) {
      const port = ports[i]!;
      const key = endpointText({ ...owner, port: port.name, ordinal });
      // Keep the 0.6 routing clearance even for lighter labels. Shrinking
      // the obstacle here also changes the face pitch and can add crossings.
      const reserve = caption(name, 10);
      const label = options.legacyPills ? reserve : caption(name, sizes.port(holder, port) ?? PORT_FONT.fontSize, 400);
      const mark = options.legacyPills ? {} : labelMark(label);
      // A label of another size also reserves its own text, with the same clearance.
      const room = mark.labelStyle ? { w: Math.max(reserve.w, label.w), h: Math.max(reserve.h, label.h) } : reserve;
      const w = Math.max(19, room.w + 5), h = room.h + 3;
      if (!options.legacyPills) {
        const pill = portPill(label.text, { fontSize: label.font, lineHeight: label.lineHeight });
        // A very short name may have less than 24 px of reserved room.
        label.w = Math.min(w, pill.width);
        label.h = Math.min(h, pill.height);
      }
      found.push({ id: key, owner: id, active: false, kind: 'named', label,
        ...mark, ...(sizes.turn(holder, port) === 'always' ? { turn: 'always' as const } : {}), class: port.class, w, h });
    }
    return found;
  };
  const framesOnly=!options.legacy && !Object.keys(doc.nodes).length;
  for (const [id, g] of Object.entries(doc.groups)) {
    const title = caption(captions.get(id)!);
    items.push({ id, kind: 'group', parent: g.parent, title, titleSide: g.titleSide, contentStyle: framesOnly ? 'stacked' : undefined, role: g.role, class: g.class,
      w: title.w + 28, h: title.h + 32, margin: 0 });
    for (const pin of namedPins({ group: id }, g.ports ?? [], g)) pins.push(pin);
  }
  for (const [id, n] of Object.entries(doc.nodes)) {
    const contentStyle=options.legacy ? undefined : doc.sheet?.nodeContent ?? 'stacked';
    const name = captions.get(id)!;
    const columns = doc.sheet?.nodeLabelWrap;
    const font = options.legacy ? 12 : sizes.title(n) ?? NAME_FONT.size;
    const text = options.legacy ? name : options.savedNames
      ? savedName(name, options.savedNames.get(id), columns)
      : wrapNodeLabel(name, { fontSize: font, weight: 700 }, columns);
    const title=caption(text, font);
    const description=!options.legacy && visible(n.description) ? caption(n.description!,NOTE_FONT.size,NOTE_FONT.weight) : undefined;
    const icon=resolveNodeIcon(n);
    const cardIcon=doc.sheet?.nodeContent==='card' ? icon : undefined;
    const stackedIcon=contentStyle==='stacked' ? icon : undefined;
    if (!options.legacy) {
      // A name below the default size keeps the room of the default size.
      const nameHeight=title.text ? Math.max(title.h,caption(title.text,NAME_FONT.size).h) : 0;
      const textHeight=nameHeight+(description ? description.h+(title.text ? subtitleGap : 0) : 0);
      // Reserve a little extra heading width for font fallback and edge ports. A larger name needs its own width.
      const reserve=caption(title.text);
      title.w=Math.max(title.w, reserve.w, description?.w ?? 0, stackedIcon ? stack.tile : 0);
      title.h=Math.max(title.text?reserve.h:1,textHeight+(stackedIcon ? stack.tile+(textHeight ? stack.gap : 0) : 0));
    }
    if (cardIcon) {
      title.w+=card.tile+card.gap;
      title.h=Math.max(title.h,card.tile);
    }
    for (const pin of namedPins({ node: id }, n.ports, n)) pins.push(pin);
    items.push({ id, kind: 'node', parent: n.group || undefined, title, class: n.class,
      role: n.role, icon: n.icon, cardIcon, stackedIcon, description, contentStyle, w: Math.max(48, title.w + 20), h: Math.max(36, title.h + 16), margin: 0 });
  }
  // A duo shares the ordinary frame routing and containment checks.
  // The reserved colon keeps its id distinct from all authored ids.
  if (!options.legacy && doc.duos) {
    const nodes=new Map(items.filter(b=>b.kind==='node').map(b=>[b.id,b]));
    for (const [duoId,duo] of Object.entries(doc.duos)) {
      const a=nodes.get(duo.nodes[0])!, b=nodes.get(duo.nodes[1])!;
      if (a.parent!==b.parent) continue;
      const title=caption(duo.label??'',11);
      if (!title.text) title.h=1;
      const id=':duo:'+duoId;
      items.push({id,duoId,kind:'group',title,titleSide:duo.titleSide,parent:a.parent,
        w:title.w+28,h:title.h+32,margin:0});
      a.parent=b.parent=id;
    }
  }
  if (!items.length) throw new Error('The topology has no nodes or groups to draw');
  const named = new Map(pins.map(p => [p.id, p]));
  const attach = (end: Endpoint, i: number, part: string) => {
    if (end.port !== undefined) {
      const key = endpointText(end);
      const pin = named.get(key);
      if (!pin) throw new Error('Unknown terminal ' + key);
      pin.active = true;
      return key;
    }
    const owner = 'group' in end ? end.group : end.node;
    const id = owner + ':' + i + ':' + part;
    pins.push({ id, owner, kind: 'group' in end ? 'frame' : 'anonymous', w: 6, h: 6, active: true });
    return id;
  };
  const ids = linkIds(doc), paint = sheetPaint(doc);
  const ranks = linkRanks(doc);
  let links: Network['links'] = doc.links.map((link, i) => ({
    id: ids[i]!, from: attach(link.from, ranks[i]!, 'from'), to: attach(link.to, ranks[i]!, 'to'),
    primary: doc.primaryPath?.includes(ids[i]!) ?? false,
    label: visible(link.label) ? caption(link.label!, options.legacy ? 11 : NOTE_FONT.size, NOTE_FONT.weight) : undefined,
    class: link.class, ...paint.cablePattern(link.class),
  }));
  if (!options.expandMeshes) {
    ({ pins, links } = projectMeshes(doc, items, pins, links, text => caption(text, 11), ranks));
  }
  // A mesh tap follows the physical cables in a stable bus/owner order.
  const rank = new Map(ids.map((id,i) => [id, ranks[i]!]));
  links.sort((a,b) => (rank.get(a.id) ?? ids.length) - (rank.get(b.id) ?? ids.length) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const byId = new Map(items.map(item => [item.id, item]));
  const uses = usesBySide(items, pins, links);
  for (const pin of pins) {
    const { inward = 0, outward = 0 } = uses.get(pin.id) ?? {};
    // The two sides of a frame use the same length of the box, so the larger side is enough.
    const lanes = Math.max(inward, outward);
    if (lanes > 1) pin.fan = 4 + 5 * (lanes - 1);
    const item = byId.get(pin.owner)!;
    item.margin = Math.max(item.margin, Math.ceil(Math.max(pin.w, pin.h) / 2));
  }
  const relations = compilePlacement(doc, pins);
  const aspect = doc.sheet?.aspect?.split(':').map(Number);
  return { items, pins, links, peers, flow: doc.sheet?.flow, aspect: aspect && aspect[0]! / aspect[1]!,
    title: visible(doc.title) ? caption(doc.title!, 16) : undefined, ...(relations ? { relations } : {}) };
}
