import { correctEndExits } from '../end-exit.js';
import { sizeUnit } from '../evaluate.js';
import { seatedOutward } from '../place.js';
import { keepsPreferences } from '../preferences.js';
import { byGain, gainOf, gainSteps, GAIN, hopeful, passes, type Gain, type GainLimit } from './gain.js';
import { keepPrevious, type Kept } from './keep.js';
import { matchPrevious, type Contents, type Match } from './match.js';
import { propose, taskOf, type Choice, type Drawn, type Fault, type Task } from './propose.js';
import { nearby, repairs, type Relax } from './relax.js';
import { describe, IncrementalLayoutError, type IncrementalReport } from './report.js';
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
interface Refused extends Fault { counts: Map<string, number> }
type Better = (a: Drawn, b: Drawn) => boolean;

/** Everything that the searches of one edit share. */
interface Edit { net: Network; old: Drawing; match: Match; unit: number; outward: boolean; work: IncrementalReport['work'] }
interface Found { best?: Drawn; trials: Drawn[]; reasons: string[]; kept: Kept }

const priceOf = (edit: Edit, d: Drawn) => d.metrics.cost + UNTIDY * d.untidy + WAY * d.moved.way / edit.unit;
/** The order of valid drawings: the preferred relations of the standing objects, less motion of them, no linked port
 * that went with a side, fewer new centres of grown nodes, fewer new routes of old links, fewer clear detours of the drawn links,
 * fewer new objects out of every row and column, then the cost with a small price for untidy places and long moves. */
const calmer = (edit: Edit): Better => (a, b) => (a.lost - b.lost || a.pushed - b.pushed || Math.sign(a.dragged) - Math.sign(b.dragged) || a.moved.nodes - b.moved.nodes || a.obstructed - b.obstructed || a.detours - b.detours || a.astray - b.astray ||
  priceOf(edit, a) - priceOf(edit, b) + 1e-9) < 0;

/** The descent of one search: change one choice, draw the whole sheet, keep the better drawing. */
function search(edit: Edit, relax: Relax, better: Better, proposals: number, scans: number, first = scans): Found {
  const { net, old, match, unit, outward, work } = edit, { released } = relax, tasks = new Map<string, Task>();
  /** The standing part for the chosen growths, made once for each: the other choices do not change it. */
  const taskFor = (choice: Choice) => {
    const pick = (id: string) => choice.get('grow ' + id) ?? 0, key = JSON.stringify([...choice].filter(([k, n]) => n && k.startsWith('grow ')).sort());
    const task = tasks.get(key) ?? taskOf(net, old, match, keepPrevious(net, old, match, relax, pick), released, unit, outward);
    tasks.set(key, task);
    return task;
  };
  const { kept } = taskFor(new Map());
  const trials: Drawn[] = [], reasons = new Set<string>(), wires: WireWork = { wires: 0, scans: 0, exhausted: 0 };
  if (kept.refused.length && !kept.growths.size) return { trials, reasons: kept.refused, kept };
  let count = 0;
  function attempt(choice: Choice): Trial | Refused {
    count++;
    const counts = new Map<string, number>(), result = propose(taskFor(choice), choice, counts, wires);
    if ('drawing' in result) { trials.push(result); return { ...result, counts }; }
    work.refused++;
    for (const error of result.errors) if (reasons.size < 20) reasons.add(error);
    return { ...result, counts };
  }
  let choice: Choice = new Map(), best = attempt(choice);
  const tried = new Set<string>(['']);
  const keyOf = (c: Choice) => [...c].filter(([, n]) => n).sort(([a], [b]) => a < b ? -1 : 1).map(([k, n]) => k + '=' + n).join('|');
  const ownerOf = new Map(net.pins.map(p => [p.id, p.owner]));
  /** The questions in a fixed order: growths, places, port variants, seats (the ids are sorted in the network). While there
   * is no drawing, the ones at the fault come first (`Fault.at`). */
  const questions = (now: Trial | Refused) => {
    const at = 'drawing' in now ? undefined : now.at, near = ([key]: [string, number]) => { const id = key.slice(key.indexOf(' ') + 1); return at?.has(ownerOf.get(id) ?? id) ? 0 : 1; };
    return [...now.counts].sort((a, b) => near(a) - near(b));
  };
  for (let improved = true; improved;) {
    improved = false;
    for (const [key, options] of questions(best)) for (let n = 0; n < options; n++) {
      const next = new Map([...choice, [key, n]]), id = keyOf(next);
      if (tried.has(id) || count >= proposals || wires.scans >= ('drawing' in best ? scans : first)) continue;
      tried.add(id);
      const trial = attempt(next);
      if (!('drawing' in trial) || ('drawing' in best && !better(trial, best))) continue;
      best = trial; choice = next; improved = true;
    }
  }
  work.proposals += count; work.wires += wires.wires; work.scans += wires.scans; work.exhausted += wires.exhausted;
  return { ...('drawing' in best ? { best } : {}), trials, reasons: [...reasons], kept };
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
 * and the first step with a valid drawing gives the result. When level 1 has one, a node near the edit moves only for a
 * clear gain (`limit`).
 */
export function layoutIncrement(net: Network, old: Drawing, contents?: Contents, limit: GainLimit = GAIN): { candidate: Candidate; report: IncrementalReport } {
  const { base, level, reasons, edit, kept } = standing(net, old, contents);
  if (!base) throw new IncrementalLayoutError(reasons);
  const gain = level === 1 ? clearGain(edit, kept, base, limit) : undefined, { drawing, metrics, links, ports } = gain?.drawn ?? base;
  const first: Candidate = { engine: 'general', variant: -1, strategy: 'incremental', drawing, metrics };
  const { candidate } = links.size ? correctEndExits(net, first, new Set(links.keys())) : { candidate: first };
  const report = describe(net, old, candidate.drawing, edit.match, { links, ports }, gain ? 2 : level, edit.work);
  return { candidate, report: gain ? { ...report, gain: { crossings: gain.crossings, detours: gain.detours } } : report };
}

function editOf(net: Network, old: Drawing, contents?: Contents): Edit {
  return { net, old, match: matchPrevious(net, old, contents), unit: sizeUnit(net), outward: seatedOutward(old.pins), work: { proposals: 0, refused: 0, wires: 0, scans: 0, exhausted: 0 } };
}

const FIRM: Relax = { released: new Set(), firm: true };
/** The search of level 1. After a removal each box that stands keeps its size too, while a valid drawing exists so. */
function atPlace(edit: Edit, proposals: number, scans: number): Found {
  const firm = edit.match.edit.removal ? search(edit, FIRM, calmer(edit), proposals, scans, 2 * scans) : undefined;
  return firm?.best ? firm : search(edit, { released: new Set() }, calmer(edit), proposals, scans, 2 * scans);
}

/** The drawing with the least motion: at level 1, or at the first step of level 2 that has one. */
function standing(net: Network, old: Drawing, contents?: Contents) {
  const edit = editOf(net, old, contents), still = atPlace(edit, PROPOSALS, SCANS), { kept } = still;
  let { reasons } = still;
  if (still.best) return { edit, kept, base: still.best, level: 1 as const, reasons };
  const spent = edit.work.scans, left = () => REPAIR_SCANS - (edit.work.scans - spent);
  for (const step of repairs(nearby(net, old, edit.match, kept))) {
    const found = step.flatMap(relax => edit.work.scans < LAST_SCANS ? search(edit, relax, calmer(edit), PROPOSALS, left()) : []), better = calmer(edit);
    const base = found.flatMap(f => f.best ?? []).reduce<Drawn | undefined>((a, b) => a && !better(b, a) ? a : b, undefined);
    if (base) return { edit, kept, base, level: 2 as const, reasons };
    // The reasons that stay when more objects may move are the ones that a reader can act on.
    const open = found.flatMap(f => f.reasons);
    if (open.length) reasons = [...new Set(open)];
  }
  return { edit, kept, base: undefined, level: 2 as const, reasons };
}

/** The links of the edit that `base` had to draw. One that keeps its old route brings nothing new to read. */
const ownLinks = ({ match }: Edit, base: Drawn) => new Set([...base.links.keys()].filter(id => match.edit.wires.has(id)));

/** The drawings of each trial with a node near the edit in another place, compared with the valid drawing `base` of level 1. */
function gains(edit: Edit, kept: Kept, base: Drawn): Gain[][] {
  const measure = gainOf(base, ownLinks(edit, base), edit.unit), found: Gain[][] = [], spent = edit.work.scans;
  const better: Better = (a, b) => (byGain(measure(a), measure(b)) || priceOf(edit, a) - priceOf(edit, b) + 1e-9) < 0;
  for (const relax of gainSteps(nearby(edit.net, edit.old, edit.match, kept))) {
    const left = GAIN_SCANS - (edit.work.scans - spent);
    if (left <= 0) break;
    found.push(search(edit, relax, better, GAIN_PROPOSALS, left).trials.map(measure));
  }
  return found;
}

/** The best of `list` that passes `limit` and keeps each preferred relation that `base` keeps. Equal gains at an equal price
 * go by the order of the steps. */
function choose(edit: Edit, base: Drawn, list: readonly Gain[], limit: GainLimit): Gain | undefined {
  const order = (a: Gain, b: Gain) => byGain(a, b) || priceOf(edit, a.drawn) - priceOf(edit, b.drawn);
  return list.filter(g => passes(g, limit) && keepsPreferences(edit.net, base.drawing, g.drawn.drawing)).reduce<Gain | undefined>((a, b) => a && order(a, b) <= 0 ? a : b, undefined);
}

function clearGain(edit: Edit, kept: Kept, base: Drawn, limit: GainLimit): Gain | undefined {
  return hopeful(base, ownLinks(edit, base), edit.unit, limit) ? choose(edit, base, gains(edit, kept, base).flat(), limit) : undefined;
}

/** The valid drawing of level 1 and the choice of each limit from the same trials: for the measurement of the limit. */
export function compareLimits(net: Network, old: Drawing, limits: readonly GainLimit[], contents?: Contents) {
  const { base, level, edit, kept } = standing(net, old, contents);
  if (!base || level !== 1) return;
  const own = ownLinks(edit, base), trials = limits.some(limit => hopeful(base, own, edit.unit, limit)) ? gains(edit, kept, base) : [], list = trials.flat();
  return { base, trials, price: (d: Drawn) => priceOf(edit, d), choices: limits.map(limit => hopeful(base, own, edit.unit, limit) ? choose(edit, base, list, limit) : undefined) };
}

/** The drawing of level 1 alone, from a search with `more` times the work: the edit corpus uses it to check that no node
 * moved without need. `firm`: only a drawing where no standing box grows. */
export function levelOne(net: Network, old: Drawing, contents: Contents, more = 1, firm = false): Drawing | undefined {
  const edit = editOf(net, old, contents);
  return (firm ? search(edit, FIRM, calmer(edit), more * PROPOSALS, more * SCANS) : atPlace(edit, more * PROPOSALS, more * SCANS)).best?.drawing;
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
