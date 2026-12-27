import { Document, isMap, isSeq } from 'yaml';
import type { InputDocument, Port } from './schema.js';
import { endpointText } from './link-id.js';
import { declaredEntries, list } from './validation.js';

export interface StringifyOptions {
  /** Header to emit: `portograph: 3` (default) or `portograf: 1` for older readers. */
  header?: 'portograf' | 'portograph';
}

/** Use the short forms for ports and links. The parser accepts both forms. */
export function stringifyInput(doc: InputDocument, options: StringifyOptions = {}): string {
  const portFields = (ports: Port[] | undefined, path: string) => {
    if (ports === undefined || !list(ports, path).length) return {};
    return { ports: ports.map(port => port && typeof port.name === 'string' && Object.keys(port).length === 1 ? port.name : port) };
  };
  const nodes = new Map(declaredEntries(doc.nodes).map(([id, node]) => {
    const { ports, ...content } = node;
    return [id, { ...content, group: node.group || undefined, ...portFields(ports, `$.nodes.${id}.ports`) }];
  }));
  const links = doc.links.map(link => {
    const { from, to, ...linkOptions } = link;
    const ends = [endpointText(from), endpointText(to)];
    return Object.keys(linkOptions).length ? [...ends, linkOptions] : ends;
  });
  // Canonical root order: header, title, css, meta, sheet and class line styles before content.
  const { portograf, title, css, meta, sheet, classes, duos, peers, primaryPath } = doc;
  const groups = new Map(declaredEntries(doc.groups).map(([id, { ports, ...content }]) => [id, {
    ...content, ...portFields(ports, `$.groups.${id}.ports`),
  }]));
  const duoEntries = duos && Object.keys(duos).length ? new Map(declaredEntries(duos)) : undefined;
  const header = options.header !== 'portograf' ? { portograph: 3 } : { portograf };
  const root = { ...header, title, css, meta, sheet, classes, groups, nodes, duos: duoEntries, links, peers, primaryPath, placement: doc.placement?.length ? doc.placement : undefined };
  const yaml = new Document(Object.fromEntries(Object.entries(root).filter(([, value]) => value !== undefined)));
  for (const key of ['groups', 'nodes', 'duos', 'classes']) {
    const entries = yaml.get(key, true);
    if (isMap(entries)) for (const pair of entries.items) if (isMap(pair.value)) pair.value.flow = true;
  }
  for (const key of ['links', 'peers']) {
    const entries = yaml.get(key, true);
    if (isSeq(entries)) for (const entry of entries.items) if (isSeq(entry)) entry.flow = true;
  }
  const relations = yaml.get('placement', true);
  if (isSeq(relations)) for (const entry of relations.items) if (isMap(entry)) entry.flow = true;
  return yaml.toString({ lineWidth: 120, flowCollectionPadding: false });
}
