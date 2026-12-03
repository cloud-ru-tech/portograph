import { rectOverlap, segmentRectDistance } from '../geometry/planar.js';
import type { Rect } from '../model/geometry.js';
import { equal } from '../model/json-equality.js';
import { stageReached, type DuoLabelPlace, type DuoRefusal, type DuoStripBlocker, type DuoStripWitness, type Owner, type LayoutLabel, type LayoutLink, type LayoutModel, type LayoutPort, type PlacedDuo } from '../model/layout.js';
import { duoLinksByIdentity } from '../resolve/duo-links.js';
import { keptDuoEntries } from '../resolve/duos.js';
import { effectiveLayer } from '../score/model.js';
import { measureText } from '../text/index.js';
import { DEFAULT_STROKE_WIDTHS, linkStrokeWidth, pathStrokeWidth } from '../theme/geometry.js';
import { groupShape } from './grid.js';
import { LINK_LABEL_GEOMETRY as labelGeometry } from './link-label-geometry.js';
import { rebuildNodeGeometry } from './node-geometry.js';
import { neighbourPitch } from './pair-pitch.js';
import { pathEnd } from './path-end.js';
import { DuoPlacementRefusal } from './placement-refusal.js';
import { lateralPillInset } from './port-insets.js';
import { findPort } from './row-paths.js';
import { labelPillReach, rowLabelNeed } from './row-label-room.js';
import { compareId, nodeGap, portId } from './skeleton-graph.js';
import { duoWitnessFault, readableStripBox as readable } from './read/duo-strip-witness.js';
import { PLACEMENT_EPS } from './tolerance.js';

// The facing pills retain the same visible wire as other row neighbours (pair.md §3).
export const PILL_WIRE_GAP = 8;

type Duo = ReturnType<typeof keptDuoEntries>[number][1];
type End = { key: string; link: LayoutLink; left: LayoutPort; right: LayoutPort };
export type DuoWidth = { width: number; places: ReadonlyMap<string, DuoLabelPlace>; widthGuard?: DuoStripWitness };
const right = (box: Rect): number => box.x + box.width;
const same = (a: number, b: number): boolean => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= PLACEMENT_EPS;


function endsOf(model: LayoutModel, duo: Duo, links = duoLinksByIdentity(model)): End[] {
  return duo.links.map(key => {
    const link = links.get(key), refs = link?.attachments;
    if (link === undefined || refs === undefined) throw new Error(`Missing duo link ${key}`);
    const [a, b] = refs.from.node === duo.left ? [refs.from, refs.to] : [refs.to, refs.from];
    const left = findPort(model, a), right = findPort(model, b);
    if (left === undefined || right === undefined) throw new Error(`Missing facing port on duo link ${link.id}`);
    return { key, link, left, right };
  });
}

/** The pair's gap is read by the row pack before and after the freeze. */
export function duoGap(model: LayoutModel, left: string, right: string, offers?: Map<string, DuoWidth>): number | undefined {
  if (model.duos === undefined) return undefined;
  const entry = keptDuoEntries(model).find(([, duo]) => duo.left === left && duo.right === right);
  if (entry === undefined) return undefined;
  const saved = model.freeze?.placedDuos?.find(duo => duo.id === entry[0]);
  if (saved !== undefined) return saved.strip.x1;
  const offer = duoWidth(model, entry[1], endsOf(model, entry[1]));
  offers?.set(entry[0], offer);
  return offer.width;
}

function labelText(model: LayoutModel, link: LayoutLink): string | undefined {
  return model.document.links[link.sourceIndex]?.label || undefined;
}

export function duoLabelMeasure(text: string) {
  return measureText(text, { fontSize: labelGeometry.fontSize, weight: labelGeometry.fontWeight });
}

function labelFloor(model: LayoutModel, end: End, place: DuoLabelPlace): number {
  const on = rowLabelNeed(model, end.link, end.left, end.right, false).gap;
  // The margin along the wire does not apply above it. Keep the pill clearance and the text halo.
  return place === 'on' ? on : on - 2 * (labelGeometry.shortenMargin - labelGeometry.halo);
}

function bareWidth(model: LayoutModel, duo: Duo): number {
  const reach = (id: string, side: 'right' | 'left'): number => Math.max(0, ...model.nodes[id]!.ports
    .filter(port => port.side === side && port.ref.anonymous !== true)
    .map(port => labelPillReach(port) + DEFAULT_STROKE_WIDTHS.pill / 2));
  const a = reach(duo.left, 'right'), b = reach(duo.right, 'left');
  return Math.max(nodeGap(model, duo.left, duo.right), a + b + (a > 0 && b > 0 ? PILL_WIRE_GAP : 0));
}

function widthFor(model: LayoutModel, duo: Duo, ends: End[], places: ReadonlyMap<string, DuoLabelPlace>): number {
  return Math.max(bareWidth(model, duo), ...ends.map(end => {
    const place = places.get(end.key);
    return place === undefined ? 0 : labelFloor(model, end, place);
  }));
}

/** The only obstacles a stage-5 width offer can move neither with the pair nor with its row. */
function fixedBlocker(model: LayoutModel, duo: Duo, strip: Rect): DuoStripBlocker | undefined {
  const lane = model.lanes.find(lane => rectOverlap(strip, lane.bounds));
  if (lane !== undefined) return { kind: 'lane', id: lane.id, owner: lane.owner, bounds: { ...lane.bounds } };
  const boxes = Object.values(model.groups).flatMap(group => {
    if (group.nodes.includes(duo.left) || group.nodes.includes(duo.right) || !readable(group.bounds) || !rectOverlap(strip, group.bounds)) return [];
    const shape = groupShape(model, group.id);
    const kind = group.flank !== undefined ? 'flank' : shape === 'grid' || shape === 'bar' ? 'box' : undefined;
    return kind === undefined ? [] : [{ kind, id: group.id, owner: group.owner, bounds: { ...group.bounds } } satisfies DuoStripBlocker];
  });
  return boxes.sort((a, b) => a.bounds.x - b.bounds.x || compareId(a.id, b.id))[0];
}

function widthWitness(model: LayoutModel, duo: Duo, width: number): DuoStripWitness | undefined {
  const a = model.nodes[duo.left]?.bounds, b = model.nodes[duo.right]?.bounds;
  if (!readable(a) || !readable(b)) return undefined;
  const strip = { x: right(a), y: a.y, width, height: Math.min(a.height, b.height) };
  const blocker = fixedBlocker(model, duo, strip);
  return blocker === undefined ? undefined : { strip, blocker };
}

function duoWidth(model: LayoutModel, duo: Duo, ends: End[]): DuoWidth {
  const on = Math.max(bareWidth(model, duo), ...ends.map(end => labelText(model, end.link) ? labelFloor(model, end, 'on') : 0));
  const guard = widthWitness(model, duo, on);
  const places = new Map(ends.flatMap(end => {
    if (labelText(model, end.link) === undefined) return [];
    const offered = guard === undefined ? undefined : { ...guard.strip, width: labelFloor(model, end, 'on') };
    return [[end.key, offered !== undefined && rectOverlap(offered, guard!.blocker.bounds) ? 'above' : 'on'] as const];
  }));
  return { places, width: widthFor(model, duo, ends, places), ...(guard === undefined ? {} : { widthGuard: guard }) };
}

/** Stage 5 honours authored order first, then the post-sort left face. The right face breaks a tie.
 * Before the face has engine slots, the parser's concrete port order is meaningful. Link id is last. */
function orderStack(model: LayoutModel, duo: Duo, ends: End[]): End[] {
  if (duo.stack.kind === 'authored') {
    const byId = new Map(ends.map(end => [end.key, end]));
    return duo.stack.links.map(id => byId.get(id)!);
  }
  const offered = (node: string, side: 'left' | 'right'): boolean =>
    model.farEndOrder?.some(face => face.node === node && face.side === side) === true;
  const first = !offered(duo.left, 'right') && offered(duo.right, 'left') ? 'right' : 'left';
  const second = first === 'left' ? 'right' : 'left';
  const slot = (port: LayoutPort): number => port.engineOrder ?? model.nodes[port.ref.node]!.ports.indexOf(port);
  return [...ends].sort((a, b) => slot(a[first]) - slot(b[first]) || slot(a[second]) - slot(b[second]) || compareId(a.key, b.key));
}

const half = (link: LayoutLink): number => linkStrokeWidth({ strokeWidth: link.strokeWidth ?? DEFAULT_STROKE_WIDTHS.path }) / 2;

function stackGeometry(model: LayoutModel, duo: Duo, ends: End[], places: ReadonlyMap<string, DuoLabelPlace>) {
  const left = model.nodes[duo.left]!, right = model.nodes[duo.right]!;
  const top = ends[0], bottom = ends.at(-1);
  const labelHalf = (end: End): number => places.get(end.key) !== 'on' ? 0 : duoLabelMeasure(labelText(model, end.link)!).height / 2 + labelGeometry.halo;
  const above = (end: End): number => places.get(end.key) !== 'above' ? 0 : duoLabelMeasure(labelText(model, end.link)!).height + labelGeometry.normalGap + half(end.link);
  const head = top === undefined ? 0 : Math.max(above(top), labelHalf(top));
  const steps = ends.slice(1).map((b, i) => {
    const a = ends[i]!;
    const pitch = Math.max(neighbourPitch(left, 'right', a.left.ref, b.left.ref), neighbourPitch(right, 'left', a.right.ref, b.right.ref));
    const over = above(b);
    if (over > 0) return Math.max(pitch, over + Math.max(labelHalf(a), half(a.link) + labelGeometry.normalGap));
    return Math.max(pitch, Math.max(labelHalf(a), half(a.link)) + Math.max(labelHalf(b), half(b.link)));
  });
  const corner = Math.max(lateralPillInset(left, 'right'), lateralPillInset(right, 'left'));
  const low = Math.max(corner, head), high = Math.max(corner, bottom === undefined ? 0 : labelHalf(bottom));
  const span = steps.reduce((sum, step) => sum + step, 0);
  return { steps, span, height: low + span + high, topAt: (height: number) => Math.max(low, Math.min(height - high - span, (height - span) / 2)) };
}

/** Hold one stack, on both faces. `width` was decided as the row was packed. */
export function placeDuos(model: LayoutModel, widths: ReadonlyMap<string, DuoWidth>): { records?: PlacedDuo[]; resized?: true } {
  const kept = keptDuoEntries(model);
  if (!kept.length) return {};
  const byLink = duoLinksByIdentity(model), refused: DuoRefusal[] = [];
  const placed: PlacedDuo[] = [];
  const moved: string[] = [];
  let resized = false;
  for (const [id, duo] of kept) {
    const a = model.nodes[duo.left]!, b = model.nodes[duo.right]!;
    const ends = orderStack(model, duo, endsOf(model, duo, byLink));
    const widthOffer = widths.get(id);
    if (widthOffer === undefined) throw new Error(`Duo ${id} has no width reservation from rowGap`);
    const { places, width, widthGuard } = widthOffer;
    const stack = stackGeometry(model, duo, ends, places);
    const { steps } = stack;
    for (const node of [a, b]) if (ends.length && node.bounds!.height < stack.height) {
      resized = true;
      node.size!.height = stack.height;
      node.bounds!.height = stack.height;
    }
    const height = Math.min(a.bounds!.height, b.bounds!.height);
    const held = widthGuard === undefined ? undefined : { ...widthGuard, strip: { ...widthGuard.strip, width } };
    const witness = held !== undefined && rectOverlap(held.strip, held.blocker.bounds) ? held : widthWitness(model, duo, width);
    if (witness !== undefined) { refused.push(stripRefusal(id, witness)); continue; }
    const record: PlacedDuo = { id, strip: { x0: 0, x1: width, y0: 0, y1: height }, links: [],
      ...(widthGuard !== undefined && [...places.values()].includes('above') ? { widthGuard } : {}) };
    let y = stack.topAt(height);
    for (const [i, end] of ends.entries()) {
      end.left.engineOrder = i;
      end.right.engineOrder = i;
      end.left.anchor = { x: right(a.bounds!), y: a.bounds!.y + y };
      end.right.anchor = { x: b.bounds!.x, y: a.bounds!.y + y };
      const pitch = steps[i], label = places.get(end.key);
      record.links.push({ link: end.key, y, ...(pitch === undefined ? {} : { pitch }), ...(label === undefined ? {} : { label }) });
      y += pitch ?? 0;
    }
    moved.push(duo.left, duo.right);
    placed.push(record);
  }
  if (refused.length) throw new DuoPlacementRefusal(refused, 'sides-two');
  rebuildNodeGeometry(model, moved, 'current');
  return { records: placed, ...(resized ? { resized: true } : {}) };
}

export function duoStrips(model: LayoutModel): { id: string; bounds: Rect }[] {
  if (model.freeze?.placedDuos === undefined) return [];
  return model.freeze.placedDuos.map(item => {
    const duo = model.duos!.byId[item.id]!;
    const box = model.nodes[duo.left]!.bounds!;
    const s = item.strip;
    return { id: item.id, bounds: { x: right(box) + s.x0, y: box.y + s.y0, width: s.x1 - s.x0, height: s.y1 - s.y0 } };
  });
}

export function duoLinkSeats(model: LayoutModel): Map<string, PlacedDuo['links'][number]> {
  if (!model.freeze?.placedDuos?.length) return new Map();
  const byLink = duoLinksByIdentity(model);
  return new Map(model.freeze.placedDuos.flatMap(duo => duo.links.map(seat => [byLink.get(seat.link)!.id, seat] as const)));
}

export function placedDuoLink(model: LayoutModel, link: LayoutLink): boolean {
  return model.freeze?.placedDuos !== undefined && duoLinkSeats(model).has(link.id);
}

export function duoPath(model: LayoutModel, link: LayoutLink) {
  const from = pathEnd(model, link, 'from'), to = pathEnd(model, link, 'to');
  if (from === undefined || to === undefined) throw new Error(`Unreadable path ends on duo link ${link.id}`);
  return { owner: { ...link.owner }, layer: effectiveLayer(link), fixed: true, ...pathStrokeWidth({ strokeWidth: link.strokeWidth ?? DEFAULT_STROKE_WIDTHS.path }),
    segments: [{ from: { ...from }, to: { ...to }, owner: { ...link.owner } }] };
}

/** Same label box for the stage-9 consumer and the publication check. */
export function duoLabelBox(run: ReturnType<typeof duoPath>['segments'][number], link: LayoutLink, place: DuoLabelPlace, text: string): Rect {
  const { width, height } = duoLabelMeasure(text);
  const x = (run.from.x + run.to.x - width) / 2;
  const y = place === 'on' ? run.from.y - height / 2 : run.from.y - half(link) - labelGeometry.normalGap - height;
  return { x, y, width, height };
}

/** Rule 6. This is a geometry check, not an exemption based on a diagnostic. */
function foreignInStrip(model: LayoutModel, duo: Duo, ends: End[], strip: Rect): string | undefined {
  const fixed = fixedBlocker(model, duo, strip);
  if (fixed !== undefined) return `${fixed.kind} ${fixed.id}`;
  const links = new Set(ends.map(({ link }) => link.id));
  for (const node of Object.values(model.nodes)) if (node.id !== duo.left && node.id !== duo.right) {
    if (readable(node.bounds) && rectOverlap(strip, node.bounds)) return `body ${node.id}`;
    if (node.ports.some(port => port.pill !== undefined && rectOverlap(strip, port.pill.bounds))) return `pill of ${node.id}`;
  }
  for (const link of model.links) if (!links.has(link.id) && [...link.path?.segments ?? [], ...link.fixedSegments ?? [],
    ...link.sharedRuns?.from ?? [], ...link.sharedRuns?.to ?? []].some(run => segmentRectDistance(run, strip) <= PLACEMENT_EPS)) return `segment of ${link.id}`;
  for (const label of model.labels) if (label.bounds !== undefined && label.omitted !== true && rectOverlap(strip, label.bounds)
    && !(label.owner.kind === 'link' && links.has(label.owner.id) && label.role === 'link')
    && !(label.role === 'pill' && label.port !== undefined && ends.some(end => [end.left, end.right].some(port => portId(port.ref) === portId(label.port!))))) {
    return `label ${label.id}`;
  }
}

/** The writer and both restore paths read this predicate. D5 adds the frame and title check (rule 7). */
export function placedDuosFault(model: LayoutModel): { id: string; why: string } | undefined {
  const records = model.freeze?.placedDuos;
  if (!stageReached(model.stage, 'sides-two')) return records === undefined ? undefined : { id: 'placedDuos', why: 'requires stage 5' };
  const kept = new Map(keptDuoEntries(model));
  if (records === undefined && !kept.size) return undefined;
  if (!Array.isArray(records)) return { id: kept.keys().next().value ?? 'placedDuos', why: 'missing or unreadable placed duo records' };
  if (!records.length && !kept.size) return { id: 'placedDuos', why: 'unexpected empty record' };
  const seen = new Set<string>(), byLink = duoLinksByIdentity(model);
  for (const record of records) {
    if (record == null || typeof record.id !== 'string') return { id: 'placedDuos', why: 'unreadable record' };
    const { id } = record;
    if (seen.has(id)) return { id, why: 'duplicate record' };
    const duo = kept.get(id);
    if (duo === undefined) return { id, why: 'unexpected record' };
    seen.add(id);
    const a = model.nodes[duo.left], b = model.nodes[duo.right];
    const group = model.document.nodes[duo.left]?.group;
    if (a === undefined || b === undefined || !readable(a.bounds) || !readable(b.bounds) || group === undefined
      || model.document.nodes[duo.right]?.group !== group || !same(a.bounds.y, b.bounds.y)) return { id, why: 'unreadable bodies or unequal row top' };
    if (model.groups[group] === undefined || b.bounds.x <= right(a.bounds)) return { id, why: 'nodes are not in left-to-right order' };
    const s = record.strip, height = Math.min(a.bounds.height, b.bounds.height);
    if (s == null || !same(s.x0, 0) || !same(s.y0, 0) || !same(s.x1, b.bounds.x - right(a.bounds)) || !same(s.y1, height)) {
      return { id, why: 'strip differs from its facing edges' };
    }
    const strip = { x: right(a.bounds), y: a.bounds.y, width: s.x1, height };
    if (model.groups[group]!.nodes.some(node => node !== duo.left && node !== duo.right && readable(model.nodes[node]?.bounds)
      && rectOverlap(strip, model.nodes[node]!.bounds!))) return { id, why: 'another body stands between the duo' };
    const ends = endsOf(model, duo, byLink), endById = new Map(ends.map(end => [end.key, end]));
    if (!Array.isArray(record.links) || record.links.length !== ends.length) return { id, why: 'unreadable or incomplete stack' };
    const guard = record.widthGuard;
    if (guard !== undefined && duoWitnessFault(model, duo, guard) !== undefined) return { id, why: 'invalid label width refusal' };
    const members = new Set<string>(), places = new Map<string, DuoLabelPlace>(), ordered: End[] = [];
    for (const [i, seat] of record.links.entries()) {
      const end = seat == null ? undefined : endById.get(seat.link);
      if (end === undefined || members.has(seat.link)) return { id, why: 'unexpected or repeated stack member' };
      const text = labelText(model, end.link);
      if (text === undefined ? seat.label !== undefined : seat.label !== 'on' && seat.label !== 'above') return { id, why: `unreadable label place on ${end.link.id}` };
      if (seat.label !== undefined) {
        const blocked = guard !== undefined && rectOverlap({ ...guard.strip, width: labelFloor(model, end, 'on') }, guard.blocker.bounds);
        if ((seat.label === 'above') !== blocked) return { id, why: `label place on ${end.link.id} does not match the width refusal` };
      }
      if (seat.label !== undefined) places.set(end.key, seat.label);
      members.add(seat.link);
      ordered.push(end);
      const y = strip.y + seat.y;
      if (end.left.engineOrder !== i || end.right.engineOrder !== i || !same(end.left.anchor?.y ?? NaN, y) || !same(end.right.anchor?.y ?? NaN, y)
        || (duo.stack.kind === 'authored' && duo.stack.links[i] !== seat.link)) return { id, why: `stack order or level differs on ${end.link.id}` };
      if (stageReached(model.stage, 'rows')) {
        const expected = duoPath(model, end.link), run = expected.segments[0]!;
        if (end.link.removed === true || !equal(end.link.path, expected)) return { id, why: `path differs on ${end.link.id}` };
        if (stageReached(model.stage, 'link-labels') && text !== undefined && seat.label !== undefined) {
          const labels = model.labels.filter(label => label.owner.kind === 'link' && label.owner.id === end.link.id && label.role === 'link');
          const label = labels[0], wanted = duoLabelBox(run, end.link, seat.label, text), measured = duoLabelMeasure(text);
          if (labels.length !== 1 || label === undefined || label.omitted === true || label.text !== text || (label.onLine === true) !== (seat.label === 'on')
            || label.layer !== effectiveLayer(end.link) || label.textRotation !== 0 || label.turnedSize !== undefined
            || label.lineHeight !== measured.lineHeight || !equal(label.lines, measured.lines)
            || !equal(label.support, { kind: 'link-segment', link: end.link.id, segment: 0 })
            || !readable(label.bounds) || !same(label.bounds.x, wanted.x) || !same(label.bounds.y, wanted.y)
            || !same(label.bounds.width, wanted.width) || !same(label.bounds.height, wanted.height)) return { id, why: `drawn label differs on ${end.link.id}` };
        }
      }
    }
    if (guard !== undefined && (![...places.values()].includes('above') || !same(guard.strip.width,
      widthFor(model, duo, ends, new Map(ends.filter(end => labelText(model, end.link) !== undefined).map(end => [end.key, 'on']))))
      || rectOverlap({ ...guard.strip, width: s.x1 }, guard.blocker.bounds))) return { id, why: 'invalid label width refusal' };
    const stack = stackGeometry(model, duo, ordered, places);
    if (height + PLACEMENT_EPS < stack.height && ordered.length) return { id, why: 'strip height does not hold the stack' };
    let y = stack.topAt(height);
    for (const [i, seat] of record.links.entries()) {
      const pitch = stack.steps[i];
      if (!same(seat.y, y) || (pitch === undefined ? seat.pitch !== undefined : seat.pitch === undefined || !same(seat.pitch, pitch))) {
        return { id, why: `invalid neighbour pitch or slot at ${seat.link}` };
      }
      y += pitch ?? 0;
    }
    if (!same(s.x1, widthFor(model, duo, ends, places))) return { id, why: 'strip width differs from its reserved floor' };
    for (const [node, side, expected] of [[a, 'right', ends.map(end => end.left)], [b, 'left', ends.map(end => end.right)]] as const) {
      const ports = node.ports.filter(port => port.side === side);
      if (ports.length !== expected.length || ports.some(port => !expected.includes(port))) return { id, why: `foreign or missing port on ${node.id}.${side}` };
    }
    const foreign = foreignInStrip(model, duo, ends, strip);
    if (foreign !== undefined) return { id, why: `${foreign} meets the strip` };
  }
  for (const id of kept.keys()) if (!seen.has(id)) return { id, why: 'missing record' };
}

/** The two facing edges move by one delta. A move of neither is legal. */
export function holdsDuoMembers(model: LayoutModel, moving: readonly string[]): boolean {
  if (model.freeze?.placedDuos === undefined) return true;
  const members = new Set(moving);
  return keptDuoEntries(model).every(([, duo]) => members.has(duo.left) === members.has(duo.right));
}

/** Row repack visits the pair at its left member and moves both together. */
export function placedDuoPartners(model: LayoutModel): ReadonlyMap<string, string> {
  return new Map(model.freeze?.placedDuos === undefined ? [] : keptDuoEntries(model).map(([, duo]) => [duo.left, duo.right]));
}

function stripRefusal(id: string, witness: DuoStripWitness): DuoRefusal {
  return { id, reason: 'strip', text: `${witness.blocker.kind} ${witness.blocker.id} meets the strip`, ...witness };
}

/** Lane offers and the lane writer meet the same strip reservation. */
export function stripInWay(model: LayoutModel, bounds: Rect) {
  return duoStrips(model).find(strip => rectOverlap(strip.bounds, bounds));
}

export function refuseDuoLanes(model: LayoutModel, lanes: readonly { id: string; owner: Owner; bounds: Rect }[]): void {
  const refused = new Map<string, DuoRefusal>();
  for (const strip of duoStrips(model)) {
    const lane = lanes.find(lane => rectOverlap(strip.bounds, lane.bounds));
    if (lane === undefined) continue;
    const blocker = { kind: 'lane' as const, id: lane.id, owner: lane.owner, bounds: { ...lane.bounds } };
    refused.set(strip.id, stripRefusal(strip.id, { strip: strip.bounds, blocker }));
  }
  if (refused.size) throw new DuoPlacementRefusal([...refused.values()], 'lanes');
}

/** The cut applies only to the single, measured segment this reservation supports. SVG and G3 use this check. */
export function onDuoLine(model: LayoutModel, label: LayoutLabel, link: LayoutLink, segment: number): boolean {
  if (segment !== 0 || model.freeze?.placedDuos === undefined || label.onLine !== true || label.role !== 'link'
    || label.owner.kind !== 'link' || label.owner.id !== link.id || !equal(label.support, { kind: 'link-segment', link: link.id, segment })) return false;
  if (duoLinkSeats(model).get(link.id)?.label !== 'on' || link.path?.segments.length !== 1 || link.path.fixed !== true) return false;
  const text = labelText(model, link), expected = duoPath(model, link);
  return text !== undefined && label.text === text && equal(link.path, expected)
    && equal(label.bounds, duoLabelBox(expected.segments[0]!, link, 'on', text));
}
