import { correctEndExits } from '../end-exit.js';
import { sizeUnit } from '../evaluate.js';
import { seatedOutward } from '../place.js';
import { keepsPreferences } from '../preferences.js';
import { byGain, gainOf, gainSteps, GAIN, hopeful, noWorse, passes, type Gain, type GainLimit } from './gain.js';
import { keepPrevious, type Kept } from './keep.js';
import { matchPrevious, type Contents, type Match } from './match.js';
import { mend, type Failed } from './mend.js';
import { propose, taskOf, type Choice, type Drawn, type Task } from './propose.js';
import { leavesAlone, nearby, repairs, shortShift, type Order, type Relax } from './relax.js';
import { describe, IncrementalLayoutError, type IncrementalReport } from './report.js';
import { effort } from './stage.js';
import type { WireWork } from './wires.js';
import type { Candidate } from '../ranking.js';
import type { Drawing, Network } from '../types.js';

export { IncrementalLayoutError, type IncrementalReport } from './report.js';
export type { Contents } from './match.js';

/** The complete drawings that one search can try (R4): for one level or one step of level 2, and for one trial of a clear
 * gain, which starts from a valid drawing. */
const PROPOSALS = 48;
const GAIN_PROPOSALS = 10;
/** The price of one untidy place, in units of the cost of a drawing: about one crossing on a sheet of ten links. */
const UNTIDY = 0.4;
/** The price of one size unit of way of a moved node, in the same units. The motion of the other nodes counts before it. */
const WAY = 0.05;
/** A search starts no other drawing after this many checked runs (`WireWork.scans`): some seconds of work. The search of
 * level 1 can use the double while it has no valid drawing, since each move of level 2 needs that reason. All steps of
 * level 2 together have the second number, and all trials of a clear gain the third. The first drawing of each search is
 * still tried until all together reach `LAST_SCANS`. */
const SCANS = 5_000_000;
const REPAIR_SCANS = 5_000_000;
const LAST_SCANS = 45_000_000;
const GAIN_SCANS = 1_500_000;

type Trial = Drawn & { counts: Map<string, number> };
type Refused = Failed;
type Better = (a: Drawn, b: Drawn) => boolean;

/** Everything that the searches of one edit share. */
interface Edit { net: Network; old: Drawing; match: Match; unit: number; outward: boolean; work: IncrementalReport['work'] }
/** `crowded`: an object of the edit had no place beside the others that meets every condition, in one of the drawings.
 * `anywhere`: `best` comes from the search in all free room (`Relax.anywhere`). */
interface Found { best?: Drawn; trials: Drawn[]; reasons: string[]; kept: Kept; crowded?: boolean; anywhere?: boolean }

const priceOf = (edit: Edit, d: Drawn) => d.metrics.cost + UNTIDY * d.untidy + WAY * d.moved.way / edit.unit;
/** The order of valid drawings: the preferred relations of the standing objects, less motion of them, no linked port
 * that went with a side, fewer new centres of grown nodes, fewer new routes of old links, fewer clear detours of the drawn links,
 * fewer new objects out of every row and column, then the cost with a small price for untidy places and long moves. */
const calmer = (edit: Edit): Better => (a, b) => (a.lost - b.lost || a.pushed - b.pushed || Math.sign(a.dragged) - Math.sign(b.dragged) || a.moved.nodes - b.moved.nodes || a.obstructed - b.obstructed || a.detours - b.detours || a.astray - b.astray ||
  priceOf(edit, a) - priceOf(edit, b) + 1e-9) < 0;

/** The descent of one search: change one choice, draw the whole sheet, keep the better drawing. A first choice without a
 * valid drawing is corrected before that (`mend`). */
function search(edit: Edit, relax: Relax, better: Better, proposals: number, scans: number, first = scans): Found {
  const { net, old, match, unit, outward, work } = edit, tasks = new Map<string, Task>();
  /** The standing part for the chosen growths, made once for each: the other choices do not change it. */
  const taskFor = (choice: Choice) => {
    const pick = (id: string) => choice.get('grow ' + id) ?? 0, key = JSON.stringify([...choice].filter(([k, n]) => n && k.startsWith('grow ')).sort());
    const task = tasks.get(key) ?? taskOf(net, old, match, keepPrevious(net, old, match, relax, pick), relax, unit, outward);
    tasks.set(key, task);
    return task;
  };
  const { kept } = taskFor(new Map());
  const trials: Drawn[] = [], reasons = new Set<string>(), wires: WireWork = { wires: 0, scans: 0, exhausted: 0 };
  if (kept.refused.length && !kept.growths.size) return { trials, reasons: kept.refused.map(r => r.error), kept };
  let count = 0;
  function attempt(choice: Choice): Trial | Refused {
    count++;
    const counts = new Map<string, number>(), result = propose(taskFor(choice), choice, counts, wires);
    if ('drawing' in result) { trials.push(result); return { ...result, counts }; }
    work.refused++;
    for (const error of result.errors) if (reasons.size < 20) reasons.add(error);
    return { ...result, counts };
  }
  const tried = new Set<string>(['']), ownerOf = new Map(net.pins.map(p => [p.id, p.owner])), linkOf = new Map(net.links.map(l => [l.id, l])), parentOf = new Map(net.items.map(b => [b.id, b.parent]));
  const keyOf = (c: Choice) => [...c].filter(([, n]) => n).sort(([a], [b]) => a < b ? -1 : 1).map(([k, n]) => k + '=' + n).join('|');
  const over = (id: string): string[] => { const up = parentOf.get(id); return up === undefined ? [id] : [id, ...over(up)]; };
  /** Whether a question is about an object of a fault, about what is in it, or about a frame round it. */
  const concerns = (key: string, fault: ReadonlySet<string>) => {
    const [kind] = key.split(' ', 1), id = key.slice(kind!.length + 1), link = linkOf.get(id);
    const objects = kind === 'gap' ? [link!.from, link!.to].map(pin => ownerOf.get(pin)!) : [ownerOf.get(id) ?? id];
    return objects.some(o => over(o).some(up => fault.has(up)) || [...fault].some(f => over(f).includes(o)));
  };
  const spent = (limit: number) => count >= proposals || wires.scans >= limit;
  const fresh = (next: Choice, limit: number) => {
    const id = keyOf(next);
    if (tried.has(id)) return 'known' as const;
    if (spent(limit)) return undefined;
    tried.add(id);
    return attempt(next);
  };
  let choice: Choice = new Map(), best: Trial | undefined;
  const begin = attempt(choice);
  if ('drawing' in begin) best = begin; else { const found = mend<Trial>(begin, concerns, next => fresh(next, first)); if (found) { best = found.drawn; choice = found.choice; } }
  for (let improved = !!best; best && improved;) {
    improved = false;
    // The questions in a fixed order: growths, places, port variants, seats (the ids are sorted in the network).
    for (const [key, options] of best.counts) for (let n = 0; n < options; n++) {
      const next = new Map([...choice, [key, n]]), trial = fresh(next, scans);
      if (!trial || trial === 'known' || !('drawing' in trial) || !better(trial, best)) continue;
      best = trial; choice = next; improved = true;
    }
  }
  work.proposals += count; work.wires += wires.wires; work.scans += wires.scans; work.exhausted += wires.exhausted;
  return { ...(best ? { best } : {}), trials, reasons: [...reasons], kept, crowded: [...tasks.values()].some(t => [...t.places.values()].some(p => p.crowded)) };
}

/**
 * Draw an edited topology on the previous drawing. Stage 5 (`evaluate`) checks each drawing in full, and no partial
 * route and no estimate selects a result.
 *
 * Level 1: everything that the edit does not touch stays in its old coordinates: nodes, frames, linked ports and wires.
 * Removed objects leave their gap. A new object takes free space near its neighbours, and a frame grows for it when no
 * sibling has to move. An old link gets another route only when a new object stands on it.
 *
 * Level 2: when level 1 has no valid drawing, the objects round the edit give up a little more in each step (`repairs`),
 * and the first step with a valid drawing gives the result. When level 1 has one only in the free room of a frame, a drawing
 * of level 2 with less motion that moves nothing but objects of the edit comes first (`leavesAlone`). Else a node near the
 * edit moves only for a clear gain (`limit`).
 */
export function layoutIncrement(net: Network, old: Drawing, contents?: Contents, limit: GainLimit = GAIN): { candidate: Candidate; report: IncrementalReport } {
  const { base, level, reasons, edit, kept, anywhere } = standing(net, old, contents);
  if (!base) throw new IncrementalLayoutError(reasons);
  const gain = level === 1 ? clearGain(edit, kept, base, limit, anywhere) : undefined, { drawing, metrics, links, ports } = gain?.drawn ?? base;
  const first: Candidate = { engine: 'general', variant: -1, strategy: 'incremental', drawing, metrics };
  const { candidate } = links.size ? correctEndExits(net, first, new Set(links.keys())) : { candidate: first };
  const report = describe(net, old, candidate.drawing, edit.match, { links, ports }, gain ? 2 : level, edit.work);
  return { candidate, report: gain ? { ...report, gain: { crossings: gain.crossings, detours: gain.detours } } : report };
}

function editOf(net: Network, old: Drawing, contents?: Contents): Edit {
  return { net, old, match: matchPrevious(net, old, contents), unit: sizeUnit(net), outward: seatedOutward(old.pins), work: { proposals: 0, refused: 0, wires: 0, scans: 0, exhausted: 0 } };
}

/** Whether the order matters in which the objects take their size or place: two boxes grow, or a required relation joins two new nodes. */
const several = ({ net, match }: Edit, { grow }: Kept) => grow > 1 || !!net.relations?.requirements.some(r => r.ids.filter(id => !match.bodies.has(id)).length > 1);

const FIRM: Relax = { released: new Set(), firm: true };
/** The search of level 1. After a removal each box that stands keeps its size too, while a valid drawing exists so. When an
 * object of the edit has no place beside the others, it looks at all free room of its frame, but not with `beside`. */
function atPlace(edit: Edit, proposals: number, scans: number, order?: Order, beside = false): Found {
  const firm = edit.match.edit.removal ? search(edit, FIRM, calmer(edit), proposals, scans, 2 * scans) : undefined;
  if (firm?.best) return firm;
  const spent = edit.work.scans;
  let first: Found | undefined, crowded = false;
  for (const anywhere of [false, true]) {
    if (anywhere && (beside || !crowded)) break;
    // One object can take the room or the height that a later one needs, so they take their size and place once more in the
    // reverse order.
    for (const turn of order ? [order] : ['rows', 'rows back'] as const) {
      const left = 4 * scans - (edit.work.scans - spent);
      if (first && (left <= 0 || (!order && turn === 'rows back' && !several(edit, first.kept)))) continue;
      const found = search(edit, { released: new Set(), anywhere, order: turn }, calmer(edit), proposals, scans, Math.min(left, 2 * scans));
      first ??= found;
      if (found.best) return anywhere ? { ...first, best: found.best, anywhere } : found;
      crowded ||= !!found.crowded;
    }
  }
  return first!;
}

/** The drawing with the least motion: at level 1, or at the first step of level 2 that has one. An object in the free room
 * of its frame can go far from its old place. Then a drawing of level 2 comes first when it moves less, leaves alone all that
 * the author did not change, and keeps the preferred relations of the first one. When there is none, one that moves such
 * nodes a very short way comes first too, if it saves a changed node a long one and is no worse to read (`shortShift`). */
function standing(net: Network, old: Drawing, contents?: Contents) {
  const edit = editOf(net, old, contents), still = atPlace(edit, PROPOSALS, SCANS), { kept, anywhere } = still;
  let { reasons } = still;
  const { best } = still, first = best && { edit, kept, base: best, level: 1 as const, reasons, anywhere };
  if (first && !anywhere) return first;
  const spent = edit.work.scans, left = () => REPAIR_SCANS - (edit.work.scans - spent);
  const steps = repairs(nearby(net, old, edit.match, kept)), again: Relax[][] = !first && several(edit, kept) ? steps.map(step => step.map(relax => ({ ...relax, order: 'rows back' }))) : [];
  const better = calmer(edit), least = (list: Drawn[]) => list.reduce<Drawn | undefined>((a, b) => a && !better(b, a) ? a : b, undefined);
  let short: Drawn | undefined;
  for (const step of [...steps, ...again]) {
    const found = step.flatMap(relax => edit.work.scans < LAST_SCANS ? search(edit, relax, better, PROPOSALS, left()) : []);
    const calm = best ? found.flatMap(f => f.trials).filter(d => effort(d.moved) < effort(best.moved) && keepsPreferences(net, best.drawing, d.drawing)) : [];
    const base = least(best ? calm.filter(d => leavesAlone(edit.match, d.drawing)) : found.flatMap(f => f.best ?? []));
    if (base) return { edit, kept, base, level: 2 as const, reasons, anywhere: false };
    if (best) short ??= least(calm.filter(d => shortShift(edit.match, best.drawing, d.drawing, edit.unit) && noWorse(best, d, edit.unit)));
    // The reasons that stay when more objects may move are the ones that a reader can act on.
    const open = found.flatMap(f => f.reasons);
    if (open.length) reasons = [...new Set(open)];
  }
  if (short) return { edit, kept, base: short, level: 2 as const, reasons, anywhere: false };
  return first ?? { edit, kept, base: undefined, level: 2 as const, reasons, anywhere: false };
}

/** The links of the edit that `base` had to draw. One that keeps its old route brings nothing new to read. */
const ownLinks = ({ match }: Edit, base: Drawn) => new Set([...base.links.keys()].filter(id => match.edit.wires.has(id)));

/** The drawings of each trial with a node near the edit in another place, compared with the valid drawing `base` of level 1.
 * They look for places in all free room when `base` needed that. */
function gains(edit: Edit, kept: Kept, base: Drawn, anywhere = false): Gain[][] {
  const measure = gainOf(base, ownLinks(edit, base), edit.unit), found: Gain[][] = [], spent = edit.work.scans;
  const better: Better = (a, b) => (byGain(measure(a), measure(b)) || priceOf(edit, a) - priceOf(edit, b) + 1e-9) < 0;
  for (const relax of gainSteps(nearby(edit.net, edit.old, edit.match, kept))) {
    const left = GAIN_SCANS - (edit.work.scans - spent);
    if (left <= 0) break;
    found.push(search(edit, { ...relax, anywhere }, better, GAIN_PROPOSALS, left).trials.map(measure));
  }
  return found;
}

/** The best of `list` that passes `limit` and keeps each preferred relation that `base` keeps. Equal gains at an equal price
 * go by the order of the steps. */
function choose(edit: Edit, base: Drawn, list: readonly Gain[], limit: GainLimit): Gain | undefined {
  const order = (a: Gain, b: Gain) => byGain(a, b) || priceOf(edit, a.drawn) - priceOf(edit, b.drawn);
  return list.filter(g => passes(g, limit) && keepsPreferences(edit.net, base.drawing, g.drawn.drawing)).reduce<Gain | undefined>((a, b) => a && order(a, b) <= 0 ? a : b, undefined);
}

function clearGain(edit: Edit, kept: Kept, base: Drawn, limit: GainLimit, anywhere?: boolean): Gain | undefined {
  return hopeful(base, ownLinks(edit, base), edit.unit, limit) ? choose(edit, base, gains(edit, kept, base, anywhere).flat(), limit) : undefined;
}

/** The valid drawing of level 1 and the choice of each limit from the same trials: for the measurement of the limit. */
export function compareLimits(net: Network, old: Drawing, limits: readonly GainLimit[], contents?: Contents) {
  const { base, level, edit, kept, anywhere } = standing(net, old, contents);
  if (!base || level !== 1) return;
  const own = ownLinks(edit, base), trials = limits.some(limit => hopeful(base, own, edit.unit, limit)) ? gains(edit, kept, base, anywhere) : [], list = trials.flat();
  return { base, trials, price: (d: Drawn) => priceOf(edit, d), choices: limits.map(limit => hopeful(base, own, edit.unit, limit) ? choose(edit, base, list, limit) : undefined) };
}

/** The drawing of level 1 alone, from a search with `more` times the work: the edit corpus uses it to check that no node
 * moved without need. `firm`: only a drawing where no standing box grows. `order`: only with the nodes that grow in this order.
 * `beside`: only with each object of the edit beside the others, and not in the free room of its frame. */
export function levelOne(net: Network, old: Drawing, contents: Contents, more = 1, firm = false, order?: Order, beside = false): Drawing | undefined {
  const edit = editOf(net, old, contents);
  return (firm ? search(edit, FIRM, calmer(edit), more * PROPOSALS, more * SCANS) : atPlace(edit, more * PROPOSALS, more * SCANS, order, beside)).best?.drawing;
}

const IDLE = { proposals: 0, refused: 0, wires: 0, scans: 0, exhausted: 0 };
const NO_CAUSES = { links: new Map(), ports: new Map() };

/** The report of an input without an edit: the previous drawing itself is the result. `net` is the network that the
 * replay reads (`snapshotNetwork`): an old file can hold the links of a mesh one by one. */
export function unchanged(net: Network, drawing: Drawing, contents?: Contents): IncrementalReport {
  return describe(net, drawing, drawing, matchPrevious(net, drawing, contents), NO_CAUSES, 1, IDLE);
}

/** The report of the ordinary layout that `allowFull` permits after an incremental one found no drawing. */
export function fullReport(net: Network, old: Drawing, next: Drawing, reasons: string[], contents?: Contents): IncrementalReport {
  return describe(net, old, next, matchPrevious(net, old, contents), NO_CAUSES, 'full', IDLE, reasons);
}
