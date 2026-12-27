import { stringify } from 'yaml';
import { channelName } from './route.js';
import { parsePortsValue } from './parse.js';
import { portSlotOwner } from './types.js';
import type { AttachEnd, CellRect, ResolvedLayout, ResolvedPortSlot } from './types.js';

export const cellText = (r: CellRect): string => {
  const t = (a: number, b: number) => a === b ? `${a}` : `${a}-${b}`;
  return `${t(r.rows.start, r.rows.end)} ${t(r.cols.start, r.cols.end)}`;
};
/** A YAML key that reads back as the same string: `01`, `true`, `null` and `1e3` get quotes. */
const key = (id: string): string => stringify(id).trimEnd();

/**
 * Canonical writer: sections in the order layout, nodes, groups, ports, buses, links; entries in input order;
 * groups only with a non-default rectangle or title anchor; via without the adjacent channels;
 * `a-a` as `a`. A position number is written one time for each attachment point, on its first end in input order,
 * and not on a side with one point. Keys get quotes when YAML would read them as another value. Comments are not kept.
 */
export function stringifyLayout(layout: ResolvedLayout): string {
  const ends = [...layout.links.flatMap(l => l.route ? [l.route.from, l.route.to] : []), ...(layout.buses ?? []).flatMap(b => b.taps)];
  const sideOf = (e: AttachEnd) => `${e.owner.kind} ${e.owner.id} ${e.side}`;
  const pointOf = (e: AttachEnd) => `${sideOf(e)} ${e.point}`;
  const pointsOnSide = new Map<string, Set<string>>();
  const fixed = new Map<string, number>();
  const slotEnds: AttachEnd[] = (layout.ports ?? []).map(p => ({ owner: portSlotOwner(p), point: p.point, side: p.side, position: p.order, order: 0 }));
  for (const e of [...ends, ...slotEnds]) {
    pointsOnSide.set(sideOf(e), (pointsOnSide.get(sideOf(e)) ?? new Set()).add(e.point));
    if (e.position !== undefined) fixed.set(pointOf(e), e.position);
  }
  const written = new Set<string>();
  const endText = (e: AttachEnd) => {
    if (e.placed) return 'P';
    const position = fixed.get(pointOf(e));
    const first = !written.has(pointOf(e));
    written.add(pointOf(e));
    return position !== undefined && first && pointsOnSide.get(sideOf(e))!.size > 1 ? `${e.side}${position}` : e.side;
  };
  const lines = ['layout: 1', 'nodes:'];
  // `fill` on a node in one cell has no effect, so the canonical form drops it.
  const spans = (r: CellRect) => r.rows.end > r.rows.start || r.cols.end > r.cols.start;
  // Size words: each node of a set names the first node of the set, except that first node.
  const sizeText = (n: ResolvedLayout['nodes'][number]) => (['height', 'width'] as const).map(a => n[a] !== undefined && n[a] !== n.id ? ` ${a}=${n[a]}` : '').join('');
  for (const n of layout.nodes) lines.push(`  ${key(n.id)}: ${cellText(n.rect)}${n.fill && spans(n.rect) ? ' fill' : ''}${sizeText(n)}`);
  const titleText = (g: ResolvedLayout['groups'][number]) => g.titleAnchor && (g.titleAnchor.vertical !== 'top' || g.titleAnchor.horizontal !== 'left') ? `${g.titleAnchor.vertical} ${g.titleAnchor.horizontal}` : '';
  // Edge words, as size words: each group of an edge set names the first group of the set, except that first group.
  const edgeText = (g: ResolvedLayout['groups'][number]) => (['N', 'E', 'S', 'W'] as const).flatMap(s => g.edges?.[s] !== undefined && g.edges[s] !== g.id ? [`${s}=${g.edges[s]}`] : []).join(' ');
  const explicit = layout.groups.filter(g => g.explicit || titleText(g) || edgeText(g));
  if (explicit.length) {
    lines.push('groups:');
    for (const g of explicit) lines.push(`  ${key(g.id)}: ${[g.explicit ? cellText(g.rect) : '', titleText(g), edgeText(g)].filter(Boolean).join(' ')}`);
  }
  if (layout.ports?.length) {
    lines.push('ports:');
    for (const [kind, owners] of [['node', layout.nodes], ['group', layout.groups]] as const) {
      for (const { id } of owners) {
        const own = layout.ports.filter(p => p[kind] === id);
        if (!own.length) continue;
        const sides = (['N', 'E', 'S', 'W'] as const).map(side => own.filter(p => p.side === side).sort((a, b) => a.order - b.order)).filter(g => g.length);
        lines.push(`  ${key(id)}: ${sides.map(g => `${g[0]!.side}${g[0]!.align ? ' align' : ''} ${portRunsText(g)}`).join(' ')}`);
      }
    }
  }
  if (layout.buses?.length) {
    lines.push('buses:');
    // Buses by id (code-unit order). The default tap side is written only when a bare tap reads it; else it is the
    // side of most bare taps (ties in the order N E S W), or N when all taps are on declared ports.
    const byId = [...layout.buses].sort((x, y) => x.id < y.id ? -1 : x.id > y.id ? 1 : 0);
    for (const b0 of byId) {
      const bare = b0.taps.filter(t => !t.placed);
      const count = (side: string) => bare.filter(t => t.side === side).length;
      const side = bare.some(t => t.side === b0.side) ? b0.side : bare.length ? (['N', 'E', 'S', 'W'] as const).reduce((m, x) => count(x) > count(m) ? x : m, 'N' as const) : 'N';
      const b = { ...b0, side };
      const taps = bare.filter(t => t.side !== b.side || (t.position !== undefined && pointsOnSide.get(sideOf(t))!.size > 1))
        .map(t => `${t.owner.id}=${t.position !== undefined && pointsOnSide.get(sideOf(t))!.size > 1 ? `${t.side}${t.position}` : t.side}`);
      const members = 'class' in b.members ? ['class', b.members.class] : ['links', ...b.links];
      lines.push(`  ${key(b.id)}: ${[...b.trunk.map(channelName), b.side, ...taps, ...members].join(' ')}${b.labelPosition === undefined || b.labelPosition === 0.5 ? '' : ` @${b.labelPosition}`}`);
    }
  }
  const drawn = layout.links.filter(l => !l.bus);
  lines.push(drawn.length ? 'links:' : 'links: {}');
  for (const l of drawn) {
    const r = l.route;
    lines.push(`  ${key(l.id)}: ${r ? [endText(r.from), endText(r.to), ...(r.inline ? ['inline'] : r.direct ? ['direct'] : r.corner ? ['corner'] : r.via.map(channelName))].join(' ') : 'auto'}${l.labelPosition === undefined || l.labelPosition === 0.5 ? '' : ` @${l.labelPosition.toFixed(3).replace(/\.?0+$/, '') || '0'}`}`);
  }
  if (!layout.nodes.length) lines[1] = 'nodes: {}';
  return `${lines.join('\n')}\n`;
}

// A port named N, E, S or W keeps its `#1`: the bare letter starts a side group.
const slotName = (p: ResolvedPortSlot) => p.port ? (p.port.ordinal === 1 && !/^(?:[NESW]|align)$/.test(p.port.name) ? p.port.name : `${p.port.name}#${p.port.ordinal}`) : '-';

/**
 * The slots of one side, with a run of three or more ports as a range (`p1..p8`, `100G#1..4`). A range is written
 * only when the parser reads it back as the same ports, so the zero padding and the ordinals stay.
 */
function portRunsText(slots: ResolvedPortSlot[]): string {
  const out: string[] = [];
  const same = (text: string, run: ResolvedPortSlot[]) => {
    const back = parsePortsValue(`N ${text}`);
    return !('error' in back) && back[0]!.slots.length === run.length
      && back[0]!.slots.every((s, k) => 'name' in s ? s.name === run[k]!.port?.name && s.ordinal === run[k]!.port?.ordinal : !run[k]!.port);
  };
  const rangeText = (run: ResolvedPortSlot[]) => {
    const a = run[0]!.port, b = run.at(-1)!.port;
    if (!a || !b) return undefined;
    if (a.name === b.name) return `${a.name}#${a.ordinal}..${b.ordinal}`;
    return a.ordinal === 1 && b.ordinal === 1 ? `${a.name}..${b.name}` : undefined;
  };
  for (let i = 0; i < slots.length;) {
    let best = i;
    for (let j = slots.length - 1; j >= i + 2; j--) { const t = rangeText(slots.slice(i, j + 1)); if (t && same(t, slots.slice(i, j + 1))) { best = j; break; } }
    if (best > i) { out.push(rangeText(slots.slice(i, best + 1))!); i = best + 1; } else out.push(slotName(slots[i++]!));
  }
  const text = out.join(' ');
  // The same read-back guarantee for the whole side as for each range.
  if (!same(text, slots)) throw new Error(`port list "${text}" does not read back as the same ports`);
  return text;
}
