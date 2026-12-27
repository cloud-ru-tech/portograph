import { checkAttachments } from './attachments.js';
import { parseLayout } from '../layout-file/parse.js';
import { checkLayout, isNotApplied } from '../layout-file/check.js';
import type { ResolvedLayout } from '../layout-file/types.js';
import { routeLayout } from '../route/index.js';
import { ownerId } from '../geometry/place-labels.js';
import { endpointKey } from '../layout-file/ends.js';
import type { RouteOptions, RouteResult } from '../route/types.js';
import type { InputDocument } from '../schema.js';
import { checkTopology } from '../layout-file/ends.js';
import { checkBoxes, checkLines } from './picture.js';
import { checkLabels } from './labels.js';
import { cell, layoutDefect, locationAt, sortDefects } from './diagnostics.js';
import { linkIds } from '../link-id.js';
import { nodeLooks } from '../identity.js';
import { displayText } from '../text/index.js';
import type { CheckResult } from './diagnostics.js';
export type { CheckResult, CheckInfo, Defect, DefectCode } from './diagnostics.js';

/** Check the final geometry, even when the router reported errors or drew only some links. */
export function checkPicture(input: InputDocument, layout: ResolvedLayout, result: RouteResult): CheckResult {
  checkTopology(input, layout);
  const boxes = new Map([...result.geometry.nodes, ...result.geometry.groups].map(b => [b.id, b]));
  const lines = checkLines(input, layout, result, boxes);
  // A split named port already explains a pin mismatch on that same link end.
  const splitPins = new Set(result.errors.filter(e => e.code === 'port-identity' && e.ids)
    .flatMap(e => e.links.map(id => id + '\0' + e.ids!.at(-1))));
  const lineDefects = lines.defects.filter(d => d.code !== 'route-attachment'
    || !splitPins.has(d.ids[0] + '\0' + d.ids.at(-1)));
  const defects = [...checkBoxes(input, result.geometry, boxes), ...lineDefects];
  // Two nodes that look the same: the picture cannot show which of them a link, a port or a place belongs to.
  const look = nodeLooks(input), same = new Map<string, string[]>();
  for (const n of result.geometry.nodes) {
    const key = look(n.id, n.label.text);
    same.set(key, [...same.get(key) ?? [], n.id]);
  }
  for (const ids of same.values()) if (ids.length > 1) {
    const first = boxes.get(ids[0]!)!;
    const text = displayText(first.label.text);
    defects.push({ code: 'node-identity', ids, location: cell(first.cell),
      message: `Nodes ${ids.join(', ')} look the same in the picture: label ${JSON.stringify(text)}, the same description, symbol, frames and pill labels. A reader cannot tell which node is which.`,
      hint: `Give ${ids.slice(1).map(id => `nodes.${id}`).join(', ')} a different label or description in the input.` });
  }
  const layouts = new Map(layout.links.map(l => [l.id, l]));
  const busIds = new Set((layout.buses ?? []).map(b => b.id));
  for (const issue of result.errors) {
    if (issue.group !== undefined) {
      defects.push({ code: issue.code, ids: [issue.group], location: `$.ports.${issue.group}`, message: issue.message,
        hint: `Change the title or rectangle of ${issue.group}, or move ports from side ${issue.side}.` });
      continue;
    }
    const { code, link, links } = issue;
    const ids = issue.ids ?? links;
    if (links.some(id => busIds.has(id))) {
      // A router error that names a bus: the line checks above see the same bus pieces.
      const hint = `Edit ${links.map(id => busIds.has(id) ? `buses.${id} (trunk channels or tap sides)` : `links.${id}`).join(' or ')}.`;
      const location = issue.where ? locationAt(result.geometry, issue.where) : `$.buses.${link}`;
      if (code === 'route-through-node') {
        for (const id of ids.slice(1)) if (!defects.some(d => d.code === code && d.ids[0] === link && d.ids[1] === id)) {
          defects.push({ code, ids: [link, id], location: cell(boxes.get(id)!.cell), message: `Bus ${link} goes through node ${id}.`, hint });
        }
        continue;
      }
      if ((code === 'route-overlap' || code === 'fallback-overlap') && lines.defects.some(d => d.code === code && links.every(id => d.ids.includes(id)))) continue;
      if (code === 'frame-line-overlap' && lines.defects.some(d => d.code === code && d.ids[0] === link && d.ids[1] === ids[1])) continue;
      defects.push({ code, ids, location, message: issue.message, hint });
      continue;
    }
    const io = input.links[layouts.get(link)!.index]!;
    const box = boxes.get(ids[1] ?? '') ?? boxes.get(ownerId(io.from));
    const location = issue.where ? locationAt(result.geometry, issue.where) : box ? cell(box.cell) : `$.links.${link}`;
    if (code === 'fallback-timeout') {
      defects.push({ code, ids, location, message: `Fallback timed out on ${ids.length} auto ${ids.length === 1 ? 'link' : 'links'}.`,
        hint: 'Increase --fallback-timeout or replace auto with sides and channels in links.' });
      continue;
    }
    if (code === 'port-align') {
      const node = ids.at(-1)!;
      defects.push({ code, ids, location: boxes.get(node) ? cell(boxes.get(node)!.cell) : `$.ports.${node}`, message: issue.message,
        hint: `Edit ports.${node} (order, gaps or align), or the cells of the linked nodes.` });
      continue;
    }
    const fields = links.map(id => `links.${id}`).join(' or ');
    const hint = code.startsWith('fallback-') ? `Replace auto in ${fields} with sides and channels.`
      : `Edit ${fields} (sides, positions or via).`;
    if ((code === 'route-through-node' || code === 'direct-through-node') && issue.ids) {
      // The router also reports a route that enters its own end.
      for (const id of ids.slice(1)) if (!defects.some(d => d.code === code && d.ids[0] === link && d.ids[1] === id)) {
        defects.push({ code, ids: [link, id], location: cell(boxes.get(id)!.cell), message: `Link ${link} goes through node ${id}.`, hint });
      }
      continue;
    }
    if ((code === 'route-overlap' || code === 'fallback-overlap') &&
      lines.defects.some(d => d.code === code && links.every(id => d.ids.includes(id)))) continue;
    if (code === 'frame-line-overlap' && lines.defects.some(d => d.code === code && d.ids[0] === link && d.ids[1] === ids[1])) continue;
    if (code === 'route-attachment' && issue.end) {
      const key = endpointKey(io[issue.end], link, issue.end);
      if (lines.defects.some(d => d.code === code && d.ids[0] === link && d.ids.includes(key))) continue;
    }
    defects.push({ code, ids, location, message: issue.message, hint });
  }
  const labels = checkLabels(input, result.geometry, result.routes, layout);
  const attachments = checkAttachments(layout, result, labels.ports);
  // A wrong departure or a displaced pill can put the same wire or its
  // caption over that pill. Keep collisions with every other object.
  const wrongEnds = new Set([...lineDefects, ...attachments]
    .filter(d => d.code === 'route-attachment' && input.groups[d.ids[1]!])
    .map(d => d.ids[0] + '\0' + d.ids.at(-1)));
  for (const d of labels.defects) {
    const [a, b] = d.ids;
    if (!wrongEnds.has(a + '\0' + b) && !wrongEnds.has(b + '\0' + a)) defects.push(d);
  }
  // One defect for one wrong end: the line check, or a router port-identity error, may already name it.
  for (const d of attachments) {
    if (d.code === 'route-attachment' && (splitPins.has(d.ids[0] + '\0' + d.ids.at(-1))
      || defects.some(e => e.code === d.code && e.ids[0] === d.ids[0] && e.ids.includes(d.ids.at(-1)!)))) continue;
    defects.push(d);
  }
  const direct = layout.links.filter(l => l.route?.direct).length, corner = layout.links.filter(l => l.route?.corner).length, auto = layout.links.filter(l => !l.route && !l.bus).length;
  const busLinks = layout.links.filter(l => l.bus).length, bus = layout.buses?.length ?? 0;
  const { width, height } = labels;
  return { defects: sortDefects(defects), info: { undrawn: lines.undrawn, width, height, aspect: width / height, bends: lines.bends, crossings: lines.crossings,
    direct, channel: layout.links.length - direct - corner - auto - busLinks, auto, corner, bus, busLinks } };
}

/** Validate the layout file, then inspect the picture made by both routers. */
export async function checkSheet(input: InputDocument, layoutText: string, options: RouteOptions = {}): Promise<CheckResult> {
  const parsed = parseLayout(layoutText);
  const checked = checkLayout(input, parsed);
  const ignored = checked.warnings.filter(isNotApplied);
  const warnings = ignored.length ? { warnings: ignored } : {};
  if (!checked.resolved) {
    const links = new Map(linkIds(input).map((id, i) => [id, input.links[i]!]));
    return { defects: sortDefects(checked.errors.map(issue => layoutDefect(issue, parsed.file, links))), ...warnings };
  }
  const routed = await routeLayout(input, checked.resolved, options);
  return { ...checkPicture(input, checked.resolved, routed), ...warnings };
}
