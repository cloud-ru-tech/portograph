/**
 * The final comparison of `import-drawio`: no owner edit is lost in silence.
 *
 * Three drawio files take part, cell by cell, by id: the original export (O, rendered again from the carried
 * layout), the edited file (E) and the export of the result layout (R), with the same export options. Each
 * property of a cell that the owner changed (E differs from O) must be in R as drawn in E; else it is a report.
 * A property that the owner did not change is not compared: the result can move it as a consequence of an edit.
 *
 * Places are compared as grid places (a track or a channel on each axis), not as pixels: the result centres a node
 * in its cell and puts a line in a lane, and the tracks have other sizes. A line compares by its sides and the
 * channels that it goes along.
 */
import { endpointPort, within } from '../layout-file/ends.js';
import { cellText } from '../layout-file/serialize.js';
import { portSlotOwner } from '../layout-file/types.js';
import type { PillEdit } from './ports.js';
import { alongAfter } from '../render/drawio-cells.js';
import { endSide, pillPlace } from './ports.js';
import { iconPath } from '../render/icons.js';
import { sameDrawioValue } from '../render/drawio-colour.js';
import type { InputDocument } from '../schema.js';
import type { ResolvedLayout, Side } from '../layout-file/types.js';
import { absoluteBox, edgePoints, sameLine } from './model.js';
import type { Box, DrawioCell, Point } from './model.js';

/** The kinds of cell that the hand writer binds since GitHub issue 27 (docs/drawio-binding-contract.md, section 7). */
const BOUND_KINDS: ReadonlySet<string> = new Set(['node', 'port', 'group', 'link', 'link-label', 'node-icon']);
/** The keys of a wrapper that are not data: the cell id and its text. */
const CELL_TEXT: ReadonlySet<string> = new Set(['id', 'label']);
/** The root keys that the import reads itself: the carried layout and the export options. */
const ROOT_CARRIED: ReadonlySet<string> = new Set([...CELL_TEXT, 'pg-layout', 'pg-legend', 'pg-node-whitespace', 'pg-form']);

/** Pixel tolerance for sizes and for the places of cells that the import does not read. */
const PX = 1;

/** The track bands of one axis in pixels, in the order of the track numbers. */
export class Locator {
  constructor(private readonly bands: { start: number; end: number }[]) {}
  /** The starts and ends of the tracks, in order. */
  knots(): number[] { return this.bands.flatMap(b => [b.start, b.end]); }
  /** Nearest span of the given length to a translated rectangle. The
   * original boundaries can have new numbers after a node inserted tracks. */
  nearestSpan(first: number, last: number, length: number, delta: number): number {
    const middle = (start: number, end: number) => (this.bands[start - 1]!.start + this.bands[end - 1]!.end) / 2;
    const target = middle(first, last) + delta;
    let best = 1, distance = Infinity;
    for (let end = length; end <= this.bands.length; end++) {
      const start = end - length + 1, d = Math.abs(middle(start, end) - target);
      if (d < distance) { best = start; distance = d; }
    }
    return best;
  }
  /** A quarter of the middle track size (at least the pixel tolerance). */
  quarter(): number {
    const sizes = this.bands.map(b => b.end - b.start).sort((a, b) => a - b);
    return Math.max(PX, (sizes[Math.floor(sizes.length / 2)] ?? 0) / 4);
  }
  /** `T<n>`: in track n. `C<n>`: in the channel after track n (`C0` before the first track). */
  at(v: number): { kind: 'T' | 'C'; n: number } {
    let best = -1;
    this.bands.forEach((b, i) => {
      if (v >= b.start - 0.5 && v <= b.end + 0.5 && (best < 0 || Math.abs(v - (b.start + b.end) / 2) < Math.abs(v - (this.bands[best]!.start + this.bands[best]!.end) / 2))) best = i;
    });
    if (best >= 0) return { kind: 'T', n: best + 1 };
    return { kind: 'C', n: this.bands.filter(b => b.end < v).length };
  }
}
export interface Space { rows: Locator; cols: Locator }
const label = (l: { kind: 'T' | 'C'; n: number }, axis: 'h' | 'v') => l.kind === 'T' ? `${axis === 'h' ? 'row' : 'column'} ${l.n}` : `channel ${axis}${l.n}`;

export interface CompareInput {
  input: InputDocument;
  original: ResolvedLayout;
  result: ResolvedLayout;
  O: Map<string, DrawioCell>;
  E: Map<string, DrawioCell>;
  R: Map<string, DrawioCell>;
  /** Grid places in the pixels of O and E (with the tracks that the import added). */
  edited: Space;
  /** Grid places in the pixels of R. */
  rendered: Space;
  /** True when the owner moved or resized the vertex (a child of a frame that was resized at its left or top is not). */
  changed: (id: string) => boolean;
  /** The number of an original track after insertions during the snap. */
  originalTrack: (axis: 'rows' | 'cols', n: number) => number;
  /** The pills with a place that the import accepted, and if a person dragged them there. Only these have an edited order. */
  pillEdits: ReadonlyMap<string, PillEdit>;
  /** Property and cell pairs already reported while reading the layout. */
  reported: ReadonlySet<string>;
  /** The file has no `pg-legend` (an older export): a missing legend cell is not a report. */
  legendUnknown?: boolean;
}

const near = (a: number, b: number, t = PX) => Math.abs(a - b) <= t;
const centre = (b: Box): Point => [b.x + b.w / 2, b.y + b.h / 2];
const round = (n: number) => Math.round(n);
/** Two boxes overlap by more than the pixel tolerance on both axes. */
const overlap = (a: Box, b: Box) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > PX && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > PX;

// A file exported before the profile redesign can still contain the original
// generated node or legend tile. Only the matching glyph may differ. Changes
// to the image, its colours, or the choice of symbol remain reportable.
const olderGlyphs = {
  router: 'M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5',
  switch: 'M4 6h16M4 12h16M4 18h16',
  server: 'M4 4h16v4H4zM4 10h16v4H4zM4 16h16v4H4z',
};
function originalTile(id: string, generated?: string, edited?: string) {
  if (!generated || !edited || !(id.startsWith('pg:icon:') || id.startsWith('pg:legend:'))) return false;
  return Object.entries(olderGlyphs).some(([name,path]) =>
    generated.replace(encodeURIComponent(iconPath(name)),encodeURIComponent(path)) === edited);
}

/** Map a changed centre to the item that was dragged. A child can move
 * on the page even when its place in its parent has not changed. */
function vertexEdits(c: CompareInput, nodes: Set<string>, groups: Set<string>) {
  const local = new Map<string, Box>(), carried = new Map<string, string>(), moved = new Set<string>();
  const edited = new Map<string, Box>();
  for (const id of [...nodes, ...groups]) {
    const eb = absoluteBox(c.E, id), ob = absoluteBox(c.O, id);
    if (!eb || !ob) continue;
    edited.set(id, eb);
    const parent = c.E.get(id)?.parent;
    if (parent !== c.O.get(id)?.parent) continue; // parent report
    if (parent && groups.has(parent)) {
      const a = absoluteBox(c.O, parent), b = absoluteBox(c.E, parent);
      if (a && b && (!near(a.x, b.x, 0.5) || !near(a.y, b.y, 0.5))) {
        ob.x += b.x - a.x;
        ob.y += b.y - a.y;
        if (near(eb.x, ob.x, 0.5) && near(eb.y, ob.y, 0.5) && near(eb.w, ob.w, 0.5) && near(eb.h, ob.h, 0.5)) {
          carried.set(id, parent);
          continue;
        }
      }
    }
    local.set(id, ob);
    if ((!near(eb.x, ob.x, 0.5) && near(eb.w, ob.w, 0.5)) || (!near(eb.y, ob.y, 0.5) && near(eb.h, ob.h, 0.5))) moved.add(id);
  }

  const drag = (id: string) => {
    while (carried.has(id)) id = carried.get(id)!;
    return moved.has(id) ? id : undefined;
  };
  const crossings = new Map<string, Set<string>>();
  if (!moved.size) return { local, carried, moved, crossings };
  const note = (id: string, text: string) => {
    if (!crossings.has(id)) crossings.set(id, new Set());
    crossings.get(id)!.add(text);
  };
  for (const [id, box] of edited) {
    const owner = drag(id), [x, y] = centre(box);
    // Either the item or the surrounding frame can cross the other.
    for (const group of groups) {
      const frame = edited.get(group), by = owner ?? drag(group);
      if (!frame || !by || (groups.has(id) && within(c.input, id, group))) continue;
      const inside = x > frame.x && x < frame.x + frame.w && y > frame.y && y < frame.y + frame.h;
      if (inside === within(c.input, group, id)) continue;
      // Count a carried frame and its members only once per crossing.
      const subject = owner ? (nodes.has(owner) ? 'the node' : 'part of the frame') : `the centre of ${id}`;
      note(by, `${subject} is ${inside ? 'inside' : 'outside'} frame ${group} only in drawio`);
    }
    if (!owner || owner === id || !nodes.has(id)) continue;
    for (const other of nodes) {
      const b = edited.get(other);
      if (b && drag(other) !== owner && overlap(box, b) && !overlap(absoluteBox(c.R, id)!, absoluteBox(c.R, other)!)) {
        note(owner, `${id} overlaps ${other} in drawio, but the layout puts them in separate cells`);
      }
    }
  }
  return { local, carried, moved, crossings };
}

export function compareRenders(c: CompareInput) {
  const out: string[] = [];
  const say = (kind: string, id: string, text: string) => { if (!c.reported.has(`${kind} ${id}`)) out.push(`${kind} ${id}: ${text}`); };
  const nodes = new Set(c.original.nodes.map(n => n.id)), groups = new Set(c.original.groups.map(g => g.id));
  const links = new Map(c.original.links.filter(l => !l.bus).map(l => [l.id, l]));
  // The input file has no parent for a bus: the export puts it in a frame, so a drop in another cell is a move.
  const buses = new Set((c.original.buses ?? []).map(b => b.id));
  const pillOwner = new Map<string, string>((c.original.ports ?? []).flatMap(s => s.port ? [[`pg:port:${s.point}`, portSlotOwner(s).id]] : []));
  const pills = new Set(pillOwner.keys());
  const portFrames = new Set((c.original.ports ?? []).flatMap(s => s.group === undefined ? [] : [s.group]));
  const edits = portFrames.size ? vertexEdits(c, nodes, groups) : undefined;
  const overlapPairs = new Set<string>();
  const placedPorts = new Set((c.original.ports ?? []).filter(s => s.port).map(s => s.point));

  // A file from before the binding (GitHub issue 27): its root has no `pg-schema`, and no cell of the reference render
  // is still bound in it. A cell counts as bound only when its id is in the reference render (O), its `pg-kind` is a
  // bound kind and the same as in O, and its owner key (`pg-id`, or `pg-of` for a label or an icon) is the same as in
  // O. An added cell or a `pg-kind` typed by hand on an old cell does not make the file new. A new file whose owner
  // deleted `pg-schema` keeps its bound cells, so it stays a new file and the deletion is a data edit of the root.
  // The writer before gave the root and each cell of a bound kind no attributes, so the original side (O) of those
  // cells is an empty set: a lost attribute that the old writer did give (a bus trunk: tooltip, links, pg-kind) and an
  // attribute that the owner added are reported, and the attributes that only the new writer gives are not. The
  // edited file (E) and the result (R) keep their real attributes. A file with no bound cell at all (an empty sheet)
  // and no `pg-schema` reads as legacy.
  const bound = (id: string, e: DrawioCell): boolean => {
    const o = c.O.get(id)?.attrs, kind = e.attrs['pg-kind'];
    if (!o || kind === undefined || !BOUND_KINDS.has(kind) || o['pg-kind'] !== kind) return false;
    const owner = o['pg-id'] !== undefined ? 'pg-id' : 'pg-of';
    return o[owner] !== undefined && e.attrs[owner] === o[owner];
  };
  const legacy = c.E.get('pg:root')?.attrs['pg-schema'] === undefined && ![...c.E].some(([id, e]) => bound(id, e));
  // A root with no `pg-schema` and a cell of the reference with a bound `pg-kind` can be an old file that the owner
  // tagged by hand, or a new file whose binding data the owner deleted. The legacy rule picks one; the owner learns
  // that the choice can be wrong, and that a binding edit can be missing from the reports.
  const unschemed = c.E.get('pg:root')?.attrs['pg-schema'] === undefined;
  if (unschemed && [...c.E].some(([id, e]) => c.O.has(id) && BOUND_KINDS.has(e.attrs['pg-kind'] ?? ''))) {
    say('origin', 'pg:root', 'the file has binding cells but no pg-schema; it may be an old export, or binding data was deleted in drawio; binding edits may be missing from this report');
  }
  const written = (id: string, attrs: Readonly<Record<string, string>>): Readonly<Record<string, string>> =>
    legacy && !portFrames.size && (id === 'pg:root' || BOUND_KINDS.has(attrs['pg-kind'] ?? '')) ? {} : attrs;
  /** Each attribute (except `skip`) that the owner changed in drawio and that the result does not have. */
  const data = (id: string, e: DrawioCell, o: DrawioCell, r: DrawioCell | undefined, skip: ReadonlySet<string>) => {
    const before = written(id, o.attrs);
    const attrs = [...new Set([...Object.keys(before), ...Object.keys(e.attrs)])].filter(k => !skip.has(k) && before[k] !== e.attrs[k] && e.attrs[k] !== r?.attrs[k]);
    if (attrs.length) say('data', id, `${attrs.join(', ')} changed in drawio; the layout file cannot hold it`);
  };
  for (const id of c.E.keys()) if (!c.O.has(id)) say('added', id, 'a new cell; the layout file has no place for it, and the input file holds the content');
  for (const [id, o] of c.O) {
    const e = c.E.get(id), r = c.R.get(id);
    // The root meta is data like the meta of a cell. The import reads the carried layout and the export options itself.
    if (id === 'pg:root') { if (e) data(id, e, o, r, ROOT_CARRIED); continue; }
    if (!e && c.legendUnknown && id.startsWith('pg:legend:')) continue;
    if (!e) { say('missing', id, 'the drawio file has no such cell; the layout file cannot delete it'); continue; }
    if (e.value !== o.value && e.value !== r?.value) say('text', id, `the text is "${e.value}" in drawio; the layout file holds no text, edit the input file`);
    if (e.vertex && !buses.has(id) && e.parent !== o.parent && e.parent !== r?.parent) say('parent', id, `the cell is in ${e.parent ?? 'no parent'} in drawio, but in ${o.parent} in the input file`);
    // Style keys: each key that the owner changed must be in the result. A key that the import reads on this kind of
    // cell is compared below by what it draws.
    const read = links.has(id) ? LINK_STYLE : groups.has(id) ? GROUP_STYLE : NONE;
    const keys = [...new Set([...o.style.keys(), ...e.style.keys()])].filter(k => !read.has(k) && !sameDrawioValue(o.style.get(k), e.style.get(k)) && !sameDrawioValue(e.style.get(k), r?.style.get(k))
      // A file from before this key has turned labels without it. A person who switches it off writes a 0.
      && !(k === 'labelAutoRotate' && !e.style.has(k))
      && !(k === 'image' && originalTile(id, o.style.get(k), e.style.get(k))));
    if (keys.length) say('style', id, `${keys.map(k => `${k}=${e.style.get(k) ?? '(none)'}`).join(', ')} in drawio; the layout file holds no style, edit the input file`);
    data(id, e, o, r, CELL_TEXT);
    if (e.collapsed && !o.collapsed) say('folded', id, 'the frame is folded in drawio; the layout file holds no fold state, so the next export opens it');
    if (!r) {
      // A refused automatic route has no edge in the preview. Its absence
      // must not suppress a moved label or a floating pin on the edited edge.
      if (links.has(id)) link(id, e, o, undefined);
      continue;
    }

    if (nodes.has(id) || groups.has(id)) {
      const eb = absoluteBox(c.E, id);
      if (!eb) { say('missing', id, 'missing geometry for this cell'); continue; }
      if (edits?.carried.has(id) || (!edits?.moved.has(id) && !c.changed(id))) continue;
      const ob = edits?.local.get(id) ?? absoluteBox(c.O, id)!, rb = absoluteBox(c.R, id)!;
      const crossed = edits?.crossings.has(id) ?? false;
      if (nodes.has(id)) node(id, eb, ob, rb, crossed);
      else frame(id, eb, ob, rb, crossed);
    } else if (pills.has(id)) pill(id);
    else if (links.has(id)) link(id, e, o, r);
    else raw(id, e, o, r);
  }
  return { reports: out, crossings: edits?.crossings };

  // A crossing already explains the move. Keep any independent size loss on that same line.
  function sizeReport(kind: 'size' | 'frame', id: string, text: string) {
    const reasons = edits?.crossings.get(id);
    if (reasons) reasons.add(text);
    else say(kind, id, text);
  }

  function node(id: string, eb: Box, ob: Box, rb: Box, crossed: boolean) {
    if ((!near(eb.w, ob.w, 0.5) || !near(eb.h, ob.h, 0.5)) && (!near(eb.w, rb.w) || !near(eb.h, rb.h))) {
      sizeReport('size', id, `the box is ${round(eb.w)} × ${round(eb.h)} px in drawio, but ${round(rb.w)} × ${round(rb.h)} px in the layout`);
    }
    const n = c.result.nodes.find(x => x.id === id)!;
    const [x, y] = centre(eb), row = c.edited.rows.at(y), col = c.edited.cols.at(x);
    if (crossed) return;
    const inside = (l: { kind: 'T' | 'C'; n: number }, r0: number, r1: number) => l.kind === 'T' ? l.n >= r0 && l.n <= r1 : l.n >= r0 && l.n < r1;
    if (!inside(row, n.rect.rows.start, n.rect.rows.end) || !inside(col, n.rect.cols.start, n.rect.cols.end)) {
      say('place', id, `the centre is in ${label(row, 'h')}, ${label(col, 'v')} in drawio, but the layout cell is ${n.rect.rows.start}${n.rect.rows.end > n.rect.rows.start ? `-${n.rect.rows.end}` : ''} ${n.rect.cols.start}${n.rect.cols.end > n.rect.cols.start ? `-${n.rect.cols.end}` : ''}`);
      return;
    }
    // A drag in the cell is quiet, but not a drag that puts the box on another node: the snap takes the overlap away.
    const hits = [...nodes].filter(m => {
      if (m === id || overlapPairs.has(`${m}\n${id}`)) return false;
      const em = absoluteBox(c.E, m), rm = absoluteBox(c.R, m);
      return !!em && !!rm && overlap(eb, em) && !overlap(rb, rm);
    });
    for (const m of hits) overlapPairs.add(`${id}\n${m}`);
    if (hits.length) say('place', id, `the box overlaps ${hits.join(', ')} in drawio, but not in the layout: the import puts each node in its own cell`);
  }

  function frame(id: string, eb: Box, ob: Box, rb: Box, crossed: boolean) {
    const before = c.original.groups.find(g => g.id === id)!.rect;
    const after = c.result.groups.find(g => g.id === id)!.rect;
    // Older sheets compare the channels after a resize. A whole-frame
    // move there is compared through the places of the members.
    if (!portFrames.size && near(eb.w, ob.w, 0.5) && near(eb.h, ob.h, 0.5)) return;
    const far: string[] = [];
    function edge(name: string, axis: 'rows' | 'cols', end: 'start' | 'end', old: number, draw: number, result: number) {
      const from = c.edited[axis], to = c.rendered[axis];
      const p = from.at(draw), q = to.at(result);
      if (portFrames.size) {
        if (near(old, draw, 0.5)) return;
        // Any channel position is valid once a different track is reached.
        const sameTrack = c.originalTrack(axis, before[axis][end]) === after[axis][end];
        if (sameTrack && !near(toResult(draw, from, to), result)) {
          far.push(`the ${name} edge snapped back`);
          return;
        }
      }
      if (p.kind !== q.kind || p.n !== q.n) far.push(`the ${name} edge is in ${label(p, axis === 'rows' ? 'h' : 'v')}`);
    }
    function axis(key: 'rows' | 'cols', old: number, draw: number, result: number, oldSize: number, size: number, finalSize: number) {
      const vertical = key === 'rows';
      if (portFrames.size && near(size, oldSize, 0.5)) {
        if (crossed || near(draw, old, 0.5)) return;
        // The child's own drag starts at the carried position, but the grid is absolute.
        const original = absoluteBox(c.O, id)!, origin = vertical ? original.y : original.x;
        const first = c.originalTrack(key, before[key].start), last = c.originalTrack(key, before[key].end);
        const length = before[key].end - before[key].start + 1;
        const startAt = (position: number) => c.edited[key].nearestSpan(first, last, length, position - origin);
        const carried = near(old, origin, 0.5) ? first : startAt(old), target = startAt(draw);
        const span = after[key], move = vertical ? 'vertical move' : 'horizontal move';
        if (span.end - span.start + 1 !== length) far.push(`the ${move} changed the number of ${key}`);
        else if (span.start === carried && span.end === carried + last - first) far.push(`the ${move} snapped back`);
        else if (span.start !== target) far.push(`the ${move} missed the nearest ${vertical ? 'row' : 'column'} span starting at ${target}`);
        return;
      }
      edge(vertical ? 'top' : 'left', key, 'start', old, draw, result);
      edge(vertical ? 'bottom' : 'right', key, 'end', old + oldSize, draw + size, result + finalSize);
    }
    axis('rows', ob.y, eb.y, rb.y, ob.h, eb.h, rb.h);
    axis('cols', ob.x, eb.x, rb.x, ob.w, eb.w, rb.w);
    if (far.length) sizeReport('frame', id, portFrames.size ? `${far.join(', ')}. The layout gives rectangle ${cellText(after)}`
      : `${far.join(', ')} in drawio, but a frame line of the layout is in a channel at the edge of its rectangle`);
  }

  /**
   * A pill: its side and its order among the pills of the side, on the box of its declared owner (the import reads it
   * so). drawio can put a dragged pill in another parent; that is the `parent` report.
   */
  function pill(id: string) {
    const owner = pillOwner.get(id)!;
    const frame = groups.has(owner);
    const place = (cells: Map<string, DrawioCell>) => {
      const at = (k: string) => cells === c.E ? c.pillEdits.get(k)?.place : pillPlace(cells, owner, k, frame);
      const me = at(id);
      if (!me) return undefined;
      const rank = [...pills].filter(k => {
        if (pillOwner.get(k) !== owner || !c.pillEdits.has(k)) return false;
        const p = at(k);
        return p && p.side === me.side && p.along < me.along;
      }).length;
      return { ...me, rank };
    };
    // A pill with no accepted place has its report from the reading, or is gone.
    const edit = c.pillEdits.get(id);
    if (!edit?.dragged) return;
    const o = place(c.O), e = place(c.E), r = place(c.R);
    if (!o || !e || !r) return;
    if (frame) {
      const box = absoluteBox(c.E, id)!;
      const hit = [...pills].find(k => {
        if (k === id || pillOwner.get(k) !== owner) return false;
        if (!c.pillEdits.has(k)) return false;
        const other = absoluteBox(c.E, k);
        return other && overlap(box, other);
      });
      if (hit) { say('port', id, `the pill overlaps ${hit} in drawio, but each port has its own slot`); return; }
    }
    // A drag within one rank can exchange a port with a gap. If the slot did not follow it, the layout cannot express that
    // distance. The slot of the result counts where it is on the edited size of the side. The absolute pill of a node, in an
    // older file, compares by its side and rank only.
    if ((frame || e.relative) && e.side === o.side && e.rank === o.rank && e.side === r.side && e.rank === r.rank) {
      const slot = e.relative ? alongAfter(r.along, r.length, e.length) : r.along;
      if (!edit.slotted && !near(e.along, slot) && (e.relative || !near(e.along, o.along, e.same))) say('port', id, `the pill moved along side ${e.side} in drawio, but the layout places it at its slot`);
      else if (!frame && !near(e.off, r.off)) say('port', id, `the pill moved across side ${e.side} in drawio, but the layout places it on the side`);
      return;
    }
    if (e.side !== r.side || e.rank !== r.rank) say('port', id, `the pill is number ${e.rank + 1} on side ${e.side} in drawio, but number ${r.rank + 1} on side ${r.side} in the layout`);
  }

  function link(id: string, e: DrawioCell, o: DrawioCell, r: DrawioCell | undefined) {
    const reconnected = e.source !== o.source || e.target !== o.target;
    if (reconnected) {
      say('ends', id, 'the edge has other ends in drawio; the layout file keeps the ends of the input link');
      // Reconnecting an unlabelled edge can reset its relative geometry without moving a label.
      if (!e.value && !o.value) return;
    }
    // The label of the link: the layout file holds a fraction along the line, and the import does not read a drag. draw.io also
    // writes a new fraction when a person drags a run, so the fraction of a link without a label says nothing.
    const g = (x: DrawioCell) => x.geometry;
    if (g(e) && g(o) && (((e.value || o.value) && !near(g(e)!.x, g(o)!.x, 1e-3)) || !near(g(e)!.y, g(o)!.y, 0.5) || !near(g(e)!.offset[0], g(o)!.offset[0], 0.5) || !near(g(e)!.offset[1], g(o)!.offset[1], 0.5))) {
      say('label', id, 'the link label moved in drawio; the import does not read a label place, the label fraction of the layout file stays');
    }
    if (reconnected) return;
    const l = links.get(id)!, inputLink = c.input.links[l.index]!;
    const ends = [inputLink.from, inputLink.to];
    const ports = ends.map(x => {
      const point = endpointPort(x);
      return point && placedPorts.has(point) ? point : undefined;
    });
    const anchors = [o.source!, o.target!];
    const terminal = (cells: Map<string, DrawioCell>, cell: DrawioCell, k: 0 | 1): { at: Point; side: Side; off: number; rel: Point } | undefined => {
      const box = absoluteBox(cells, anchors[k]!);
      const p = k === 0 ? 'exit' : 'entry';
      const fx = cell.style.get(`${p}X`), fy = cell.style.get(`${p}Y`);
      if (!box || fx === undefined || fy === undefined) return undefined;
      const at: Point = [box.x + Number(fx) * box.w + Number(cell.style.get(`${p}Dx`) ?? 0), box.y + Number(fy) * box.h + Number(cell.style.get(`${p}Dy`) ?? 0)];
      return { at, ...endSide(cells, ends[k]!, anchors[k]!, at), rel: [at[0] - box.x, at[1] - box.y] };
    };
    /** A link on a node port starts at the edge of the pill. The comparison of two lines starts them at the side of the node, so
     * the size of the pill does not count. */
    const stub = (cells: Map<string, DrawioCell>, k: 0 | 1, { at, side }: { at: Point; side: Side }): Point[] => {
      const end = ends[k]!, box = 'node' in end && anchors[k] !== end.node ? absoluteBox(cells, end.node) : undefined;
      if (!box) return [];
      return [across(side) ? [side === 'W' ? box.x : box.x + box.w, at[1]] : [at[0], side === 'N' ? box.y : box.y + box.h]];
    };
    let ends_changed = false, floating = false;
    for (const k of [0, 1] as const) {
      // Compare both pin styles on the same box. A resize changes the
      // absolute pin and can tilt the line to its unchanged waypoints. A port that a person makes wider is no edit of its link.
      const onPort = anchors[k]!.startsWith('pg:port:');
      const te = terminal(c.E, e, k), to = terminal(portFrames.size || onPort ? c.E : c.O, o, k), tr = r && terminal(c.R, r, k);
      if (!te && to && absoluteBox(c.E, anchors[k]!)) {
        ends_changed = floating = true;
        const reason = ports[k] ? `the layout keeps the declared port ${ports[k]}`
          : `the import takes side ${tr?.side ?? '?'}, which faces the other end or the next waypoint, and the layout does not keep the exact point`;
        say('end', id, `the ${k === 0 ? 'from' : 'to'} end has no pinned point in drawio (a floating end); ${reason}`);
        continue;
      }
      if (!te || !to || (near(te.rel[0], to.rel[0], 0.5) && near(te.rel[1], to.rel[1], 0.5))) continue;
      ends_changed = true;
      // The pin of the result counts on the edited box too, or a new size of the port can hide a new pin.
      const kept = onPort && r ? terminal(c.E, r, k) : undefined;
      if (onPort && (!kept || !near(te.rel[0], kept.rel[0]) || !near(te.rel[1], kept.rel[1]))) {
        const end = ends[k]!, other = ends[1 - k]!, port = anchors[k]!.replace('pg:port:', '');
        const stays = 'node' in end ? `the end on the port ${port}` : `the ${within(c.input, end.group, 'group' in other ? other.group : other.node) ? 'inward' : 'outward'} end on ${port}`;
        say('end', id, `the ${k === 0 ? 'from' : 'to'} pin moved in drawio; the layout keeps ${stays}`);
      }
      if (onPort || ports[k]) continue;
      if (te.off > PX) say('end', id, `the ${k === 0 ? 'from' : 'to'} end is ${round(te.off)} px off the side of its node in drawio; a link end is on the side`);
      else if (tr && te.side !== tr.side) say('end', id, `the ${k === 0 ? 'from' : 'to'} end is on side ${te.side} in drawio, but on side ${tr.side} in the layout`);
    }
    if (!r) return; // The router error already identifies the missing route.
    const pathChanged = !sameLine(c.O, o, c.E, e, 0.5);
    const style = e.style.get('edgeStyle') ?? 'none';
    const formChanged = style !== (o.style.get('edgeStyle') ?? 'none') || e.style.get('elbow') !== o.style.get('elbow');
    // A connector style that the comparison cannot draw exactly: its line is not known, so it is a report.
    if (formChanged && !DRAWN.has(style)) say('path', id, `connector style ${style} is not read; the layout draws the line of its route`);
    else if (floating) { /* The drawn line is not known: the end report names the edge. */ }
    else if (pathChanged || ends_changed || formChanged) {
      const sig = (cells: Map<string, DrawioCell>, cell: DrawioCell, space: Space) => {
        const a = terminal(cells, cell, 0), b = terminal(cells, cell, 1), pts = edgePoints(cells, cell);
        const line = [...(a ? stub(cells, 0, a) : []), ...(a ? [a.at] : []), ...pts, ...(b ? [b.at] : []), ...(b ? stub(cells, 1, b) : [])];
        return { sides: `${a?.side ?? '?'} ${b?.side ?? '?'}`, straight: pts.length === 0, channels: channelsOf(line, space) };
      };
      const se = sig(c.E, e, c.edited), sr = sig(c.R, r, c.rendered);
      const direct = c.result.links.find(x => x.id === id)?.route?.direct;
      const same = se.sides === sr.sides && (direct && se.straight ? true : se.channels.join(' ') === sr.channels.join(' '));
      if (!same) say('path', id, `drawn ${se.sides} through ${se.channels.join(' ') || 'no channel'} in drawio, but ${sr.sides} through ${sr.channels.join(' ') || 'no channel'} in the layout`);
      else {
        // The same sides and channels can still be another line: a part that goes back, or a corner that the result
        // draws straight. Compare the drawn lines in pixels, the edited one moved into the grid of the result.
        const drawn = (cells: Map<string, DrawioCell>, cell: DrawioCell) => {
          const a = terminal(cells, cell, 0), b = terminal(cells, cell, 1);
          return a && b ? [...stub(cells, 0, a), ...drawnLine(a.at, edgePoints(cells, cell), b.at, cell.style, a.side, b.side), ...stub(cells, 1, b)] : undefined;
        };
        const le = drawn(c.E, e), lr = drawn(c.R, r);
        if (le && lr) {
          const move = (p: Point): Point => [toResult(p[0], c.edited.cols, c.rendered.cols), toResult(p[1], c.edited.rows, c.rendered.rows)];
          const far = lineDistance(le, move, lr, c.rendered);
          const slanted = (l: Point[]) => l.slice(1).some((p, i) => !near(p[0], l[i]![0]) && !near(p[1], l[i]![1]));
          if (slanted(le) !== slanted(lr)) say('path', id, `drawn ${slanted(le) ? 'with a slanted part' : 'with corners'} in drawio, but ${slanted(lr) ? 'with a slanted part' : 'with corners'} in the layout`);
          else if (far) say('path', id, `the drawn line goes to ${fmtPoint(far)} in drawio, more than a quarter track from the line of the layout (a part that goes back, or another form)`);
        }
      }
    }
  }

  /** A cell that the import does not read (a decoration, the legend, a bus): its place must not change. draw.io changes the parent
   * of an edge on its own, so that is not an edit. */
  function raw(id: string, e: DrawioCell, o: DrawioCell, r: DrawioCell) {
    const sameGeo = (a: DrawioCell, b: DrawioCell, t: number) => {
      const x = a.geometry, y = b.geometry;
      if (!x || !y) return !x && !y;
      const pts = (p: Point[], q: Point[]) => p.length === q.length && p.every((v, i) => near(v[0], q[i]![0], t) && near(v[1], q[i]![1], t));
      const pt = (p?: Point, q?: Point) => (!p && !q) || (!!p && !!q && near(p[0], q[0], t) && near(p[1], q[1], t));
      return near(x.x, y.x, t) && near(x.y, y.y, t) && near(x.w, y.w, t) && near(x.h, y.h, t) && pt(x.offset, y.offset) && pts(x.points, y.points)
        && pt(x.sourcePoint, y.sourcePoint) && pt(x.targetPoint, y.targetPoint) && (a.edge || a.parent === b.parent) && a.source === b.source && a.target === b.target;
    };
    if (sameGeo(o, e, 0.5) || sameGeo(r, e, PX)) return;
    say('moved', id, `the ${e.edge ? 'line' : 'cell'} moved in drawio; the import does not read it, code places it`);
  }
}

/** Style keys that the import reads on a link (its ends and its form) and on a group (its title anchor). */
const LINK_STYLE = new Set(['exitX', 'exitY', 'entryX', 'entryY', 'exitDx', 'exitDy', 'entryDx', 'entryDy', 'exitPerimeter', 'entryPerimeter', 'edgeStyle', 'jettySize']);
const GROUP_STYLE = new Set(['align', 'verticalAlign', 'spacingLeft', 'spacingRight', 'spacingTop', 'spacingBottom']);
const NONE = new Set<string>();

/**
 * The channels that a line goes along, in order: a sample of the line every 2 px, and a channel each time the sample
 * is in a channel on one axis and in a track on the other (a crossing of two channels and a track cell add nothing).
 */
function channelsOf(line: Point[], space: Space): string[] {
  const out: string[] = [];
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1]!, line[i]!], steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 2));
    for (let s = 0; s <= steps; s++) {
      const x = a[0] + (b[0] - a[0]) * s / steps, y = a[1] + (b[1] - a[1]) * s / steps;
      const row = space.rows.at(y), col = space.cols.at(x);
      const name = row.kind === 'C' && col.kind === 'T' ? `h${row.n}` : col.kind === 'C' && row.kind === 'T' ? `v${col.n}` : undefined;
      if (name && out.at(-1) !== name) out.push(name);
    }
  }
  return out;
}

const fmtPoint = (p: Point) => `(${round(p[0])}, ${round(p[1])})`;
const across = (s: Side) => s === 'E' || s === 'W';
/** Edge styles that drawio draws with horizontal and vertical parts only. */
const SQUARE = new Set(['orthogonalEdgeStyle', 'elbowEdgeStyle']);
/** The edge styles whose line the comparison draws: straight parts, and the square styles. */
const DRAWN = new Set(['none', ...SQUARE]);

/**
 * The line of an edge as drawio draws it (an approximation): the ends, the waypoints, and for a square edge style the
 * corners that drawio adds. A waypoint of a square line that is not a corner is a segment handle: it gives the place
 * of one part, and the parts turn at each handle.
 */
export function drawnLine(a: Point, points: Point[], b: Point, style: Map<string, string>, from: Side, to: Side): Point[] {
  const kind = style.get('edgeStyle') ?? 'none';
  const all = [a, ...points, b];
  if (!SQUARE.has(kind)) return all;
  const flat = (p: Point, q: Point) => near(p[0], q[0]) || near(p[1], q[1]);
  if (all.slice(1).every((p, i) => flat(p, all[i]!))) return all;
  const out: Point[] = [a];
  if (!points.length) {
    // drawio elbow: across the middle; `elbow=vertical` turns the other way. Orthogonal: by the sides of the ends.
    const vertical = kind === 'elbowEdgeStyle' ? style.get('elbow') === 'vertical' : !across(from) && !across(to);
    if (kind !== 'elbowEdgeStyle' && across(from) !== across(to)) out.push(across(from) ? [b[0], a[1]] : [a[0], b[1]]);
    else if (vertical) { const y = (a[1] + b[1]) / 2; out.push([a[0], y], [b[0], y]); }
    else { const x = (a[0] + b[0]) / 2; out.push([x, a[1]], [x, b[1]]); }
    return [...out, b];
  }
  if (kind === 'elbowEdgeStyle' && points.length === 1) {
    const p = points[0]!;
    out.push(...(style.get('elbow') === 'vertical' ? [[a[0], p[1]], [b[0], p[1]]] as Point[] : [[p[0], a[1]], [p[0], b[1]]] as Point[]));
    return [...out, b];
  }
  let cur = a, vertical = across(from);
  for (const p of points) {
    cur = vertical ? [p[0], cur[1]] : [cur[0], p[1]];
    out.push(cur);
    vertical = !vertical;
  }
  out.push(vertical ? [b[0], cur[1]] : [cur[0], b[1]], b);
  return out;
}

/**
 * A pixel coordinate of the edited file in the pixels of the result: the same fraction of the same track or channel
 * (the grids have other sizes). Outside the grid, and when the grids do not match, the same distance to the grid.
 */
function toResult(v: number, from: Locator, to: Locator): number {
  const a = from.knots(), b = to.knots();
  if (!a.length || a.length !== b.length) return v - (a[0] ?? 0) + (b[0] ?? 0);
  if (v <= a[0]!) return b[0]! - (a[0]! - v);
  if (v >= a.at(-1)!) return b.at(-1)! + (v - a.at(-1)!);
  const i = a.findIndex((k, j) => v >= k && v <= a[j + 1]!);
  const f = a[i + 1]! - a[i]! > 0 ? (v - a[i]!) / (a[i + 1]! - a[i]!) : 0;
  return b[i]! + f * (b[i + 1]! - b[i]!);
}

/**
 * The first point of the edited line that no walk along the result line in the same direction keeps near (discrete
 * Fréchet distance over samples every 2 px, the edited samples moved by `move`), or undefined when the lines match. Near: on each axis within a quarter of
 * the middle track size, or anywhere in the same channel (the result puts a line in a lane of the channel).
 */
function lineDistance(edited: Point[], move: (p: Point) => Point, result: Point[], space: Space): Point | undefined {
  const sample = (l: Point[]) => {
    const out: Point[] = [l[0]!];
    for (let i = 1; i < l.length; i++) {
      const [p, q] = [l[i - 1]!, l[i]!], n = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / 2));
      for (let k = 1; k <= n; k++) out.push([p[0] + (q[0] - p[0]) * k / n, p[1] + (q[1] - p[1]) * k / n]);
    }
    return out;
  };
  const drawn = sample(edited), p = drawn.map(move), q = sample(result);
  const tx = space.cols.quarter(), ty = space.rows.quarter();
  const axisNear = (u: number, v: number, t: number, l: Locator) => {
    if (Math.abs(u - v) <= t) return true;
    const x = l.at(u), y = l.at(v);
    return x.kind === 'C' && y.kind === 'C' && x.n === y.n;
  };
  const ok = (i: number, j: number) => axisNear(p[i]![0], q[j]![0], tx, space.cols) && axisNear(p[i]![1], q[j]![1], ty, space.rows);
  // reach[j]: the walk can be at edited sample i and result sample j.
  let reach = q.map(() => false);
  for (let i = 0; i < p.length; i++) {
    const next = q.map(() => false);
    for (let j = 0; j < q.length; j++) {
      if (!ok(i, j)) continue;
      next[j] = i === 0 && j === 0 ? true : (i > 0 && (reach[j]! || (j > 0 && reach[j - 1]!))) || (j > 0 && next[j - 1]!);
    }
    if (!next.some(Boolean)) return drawn[i];
    reach = next;
  }
  return reach[q.length - 1] ? undefined : drawn.at(-1);
}
