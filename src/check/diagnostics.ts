import type { Geometry } from '../geometry/types.js';
import { cellText } from '../layout-file/serialize.js';
import type { CellRect, LayoutFile, LayoutIssue, IssueCode } from '../layout-file/types.js';
import type { Link } from '../schema.js';
import { ownerId } from '../geometry/place-labels.js';
import type { RouteIssueCode, RoutePoint } from '../route/types.js';

export type DefectCode = IssueCode | RouteIssueCode | 'input-invalid' | 'node-overlap' | 'node-containment'
  | 'group-containment' | 'frame-line-overlap' | 'label-collision'
  /** A declared port is not drawn one time, on its side, at one place. */
  | 'port-place'
  /** Two nodes look the same: label, description, symbol, frames and pill labels. */
  | 'node-identity';
export interface Defect { code: DefectCode; ids: string[]; location: string; message: string; hint: string }
export interface CheckInfo {
  width: number; height: number; aspect: number; bends: number; crossings: number;
  direct: number; channel: number; auto: number; corner: number; undrawn: number;
  /** Buses, and the member links that they draw. */
  bus: number; busLinks: number;
}
export interface CheckResult {
  defects: Defect[];
  info?: CheckInfo;
  /** What the hand layout does not apply (`size-not-applied`, `placement-not-applied`). No defect, and absent when there is nothing to say. */
  warnings?: LayoutIssue[];
}

export const cell = (rect: CellRect) => `cell ${cellText(rect)}`;
export function locationAt(geometry: Geometry, [x, y]: RoutePoint): string {
  const inside = (v: number, band: { start: number; size: number }) => v >= band.start && v < band.start + band.size;
  const channels = geometry.channels.filter(c => inside(c.axis === 'h' ? y : x, c)).map(c => c.name);
  if (channels.length) return channels.join(' ');
  const row = geometry.rows.find(r => inside(y, r)), col = geometry.cols.find(c => inside(x, c));
  return row && col ? `cell ${row.index} ${col.index}` : `pixel ${x.toFixed(1)} ${y.toFixed(1)}`;
}

export function layoutDefect(issue: LayoutIssue, file: LayoutFile | undefined, links: Map<string, Link>): Defect {
  const { code, message, path } = issue;
  // Link IDs can contain dots (named ports), so only split off the section.
  const [, section, id] = /^\$\.(nodes|groups|links)\.(.+)$/s.exec(path) ?? [];
  const link = section === 'links' && id ? links.get(id) : undefined;
  const ends = link ? [ownerId(link.from), ownerId(link.to)] : [];
  const rect = section === 'links' ? ends.map(end => file?.nodes.get(end) ?? file?.groups.get(end)).find(Boolean)
    : id ? (section === 'groups' ? file?.groups : file?.nodes)?.get(id) : undefined;
  const primary = id ? [id] : [];
  const ids = issue.ids ?? (code === 'link-missing' ? [...primary, ...ends] : primary);
  const location = issue.where ?? (rect ? cell(rect) : path);
  let hint = `Edit ${path === '$' ? 'the layout YAML' : path}.`;
  if (code === 'group-empty') hint = `Give groups.${ids.at(-1)} a rectangle.`;
  if (code === 'group-overlap' || code === 'group-foreign-node') hint = `Edit ${path} or the affected cells in nodes.`;
  return { code, ids: [...new Set(ids)], location, message, hint };
}

// Fatal syntax and routing failures precede the defects in the resulting picture.
const priority: DefectCode[] = [
  'input-invalid', 'yaml', 'version', 'root-field', 'section', 'fallback-timeout', 'fallback-end', 'fallback-failed',
  'link-missing', 'port-align', 'port-place', 'route-attachment', 'port-identity', 'point-capacity', 'port-side', 'port-position',
  'direct-through-node', 'route-through-node', 'route-overlap', 'fallback-overlap', 'frame-line-overlap',
  'node-identity', 'node-overlap', 'cell-overlap', 'node-containment', 'group-containment', 'group-overlap', 'label-collision',
];
const rank = new Map(priority.map((code, i) => [code, i]));
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

export function sortDefects(defects: Defect[]): Defect[] {
  return defects.sort((a, b) => (rank.get(a.code) ?? priority.length) - (rank.get(b.code) ?? priority.length)
    || compare(a.code, b.code) || compare(a.ids.join('\0'), b.ids.join('\0'))
    || compare(a.location, b.location) || compare(a.message, b.message));
}

export function formatDefect(d: Defect): string {
  const ids = d.code === 'fallback-timeout' && d.ids.length > 3
    ? `${d.ids.slice(0, 3).join(', ')} and ${d.ids.length - 3} more` : d.ids.join(', ');
  return [d.code, ids, `at ${d.location}`, d.message, d.hint].filter(Boolean).join(' | ').replace(/[\r\n]+/g, ' ');
}

/** The text limit applies to each code. The library and JSON retain every cause. */
export function formatDefects(defects: Defect[], max: number): string[] {
  if (!defects.length) return [];
  const groups = new Map<DefectCode, Defect[]>();
  for (const defect of defects) {
    let group = groups.get(defect.code);
    if (!group) groups.set(defect.code, group = []);
    group.push(defect);
  }
  const counts = [...groups].map(([code, entries]) => `${code} ${entries.length}`);
  const lines = [[`defects ${defects.length}`, ...counts].join(' | ')];
  for (const [code, entries] of groups) {
    const shown = max ? Math.min(entries.length, max) : entries.length;
    for (const defect of entries.slice(0, shown)) lines.push(formatDefect(defect));
    if (shown < entries.length) lines.push(`... ${entries.length - shown} more ${code} (use --json or --max 0)`);
  }
  return lines;
}
