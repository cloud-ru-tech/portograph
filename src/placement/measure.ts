import { eps, validBox } from '../auto/box.js';
import type { Scene, Terminal } from '../auto/types.js';
import type { CompiledPlacement, CompiledStatement } from './compile.js';
import { isRequired, statementPath, statementText } from './statements.js';
import type { Statement } from './statements.js';

/** The one measurement of placement relations. Every check, count and report of a relation reads this. */

/** The rendering allowance of one common row height, in px, inclusive (R10): the largest less the smallest node centre. */
export const rowTolerance = 0.5;
const rowHolds = (range: number) => range <= rowTolerance;
/** Touching holds; the stage 5 tolerance takes the floating-point noise. */
const gapHolds = (gap: number) => gap >= -eps;

/** The error code of a missed requirement. A refusal holds only texts, so each text starts with it. */
export const VIOLATION = 'PLACEMENT_VIOLATION';
export const isViolation = (error: string) => error.startsWith(VIOLATION + ': ');

/** One edge of an extent: its height in px, and the terminal that makes it (the body otherwise). */
interface Edge { y: number; terminal?: Terminal }
interface Extent { top: Edge; bottom: Edge; centre: number }

export interface PlacementRecord extends Statement {
  held: boolean;
  /** A row: the range of its node centres in px. A required row that shares a node with other required rows has their common range. */
  range?: number;
  /** `above`: the smallest signed distance in px over its comparisons. Absent when the frame has no other member. */
  gap?: number;
  /** The two nodes at the ends of the range (absent when all centres are equal), or the upper and the lower item of the smallest gap. */
  limiting?: [string, string];
  /** The terminals that make the smallest gap. */
  terminals?: { upper?: Terminal; lower?: Terminal };
}

function index<T>(items: readonly T[], id: (item: T) => string) {
  const found = new Map<string, T[]>();
  for (const item of items) {
    const list = found.get(id(item));
    if (list) list.push(item); else found.set(id(item), [item]);
  }
  return found;
}

/** The extents of the measured items, each from exactly its expected body and terminals (R5, R11). */
function extents(measured: CompiledPlacement['measured'], scene: Scene, errors: string[]) {
  const bodies = index(scene.items, b => b.id), byId = index(scene.pins, p => p.id), byOwner = index(scene.pins, p => p.owner);
  const result = new Map<string, Extent>();
  for (const { id, pins } of measured) {
    const before = errors.length, body = bodies.get(id)?.[0];
    if (!body || !validBox(body)) { errors.push('Missing or invalid body ' + id); continue; }
    if (bodies.get(id)!.length > 1) errors.push('Duplicate body ' + id);
    const expected = new Set(pins);
    for (const p of byOwner.get(id) ?? []) if (!expected.has(p.id)) errors.push(`Unexpected port ${p.id} on ${id}`);
    const terminals = pins.flatMap(pin => {
      const found = byId.get(pin) ?? [], p = found[0];
      if (!p || p.owner !== id || !validBox(p)) { errors.push('Missing or invalid port ' + pin); return []; }
      if (found.length > 1) errors.push('Duplicate port ' + pin);
      return [p];
    });
    if (errors.length > before) continue;
    const extent: Extent = { top: { y: body.y }, bottom: { y: body.y + body.h }, centre: body.y + body.h / 2 };
    for (const terminal of terminals) {
      if (terminal.y < extent.top.y) extent.top = { y: terminal.y, terminal };
      if (terminal.y + terminal.h > extent.bottom.y) extent.bottom = { y: terminal.y + terminal.h, terminal };
    }
    result.set(id, extent);
  }
  return result;
}

function row(ids: readonly string[], at: ReadonlyMap<string, Extent>) {
  if (ids.some(id => !at.has(id))) return;
  // The IDs are sorted, so a strict comparison keeps the lowest ID of equal heights.
  let high = ids[0]!, low = ids[0]!;
  for (const id of ids) {
    if (at.get(id)!.centre < at.get(high)!.centre) high = id;
    if (at.get(id)!.centre > at.get(low)!.centre) low = id;
  }
  const range = at.get(low)!.centre - at.get(high)!.centre;
  return { held: rowHolds(range), range, ...(high === low ? {} : { limiting: [high, low] as [string, string] }) };
}

function above({ pairs }: CompiledStatement, at: ReadonlyMap<string, Extent>) {
  let least: Pick<PlacementRecord, 'gap' | 'limiting' | 'terminals'> = {};
  for (const { upper, lower } of pairs) {
    const a = at.get(upper)?.bottom, b = at.get(lower)?.top;
    if (!a || !b) return;
    const gap = b.y - a.y;
    if (least.gap !== undefined && gap >= least.gap) continue;
    least = { gap, limiting: [upper, lower], terminals: { ...(a.terminal ? { upper: a.terminal } : {}), ...(b.terminal ? { lower: b.terminal } : {}) } };
  }
  return { held: least.gap === undefined || gapHolds(least.gap), ...least };
}

/**
 * Measure every statement on the boxes of a scene, in world y. `errors` names missing, duplicate, unexpected or
 * non-finite geometry of a measured item, also for a preference; a statement on it has no record.
 */
export function measurePlacement(compiled: CompiledPlacement, scene: Scene): { errors: string[]; records: PlacementRecord[] } {
  const errors: string[] = [], at = extents(compiled.measured, scene, errors);
  // Each merged row is measured once, for all statements that form it.
  const merged = new Map(compiled.requirements.flatMap(({ operator, ids, statements }) => {
    if (operator !== 'sameRow') return [];
    const measure = row(ids, at);
    return statements.map(key => [key, measure] as const);
  }));
  const records = compiled.statements.flatMap(statement => {
    const measure = statement.operator === 'above' ? above(statement, at)
      : isRequired(statement) ? merged.get(statement.key) : row(statement.ids, at);
    const { pairs: _pairs, ...authored } = statement;
    return measure ? [{ ...authored, ...measure }] : [];
  });
  return { errors, records };
}

/** The records of each requirement: one statement, or all statements of a merged row. Without wrong geometry only. */
export const requiredRecords = (compiled: CompiledPlacement, records: readonly PlacementRecord[]): PlacementRecord[][] =>
  compiled.requirements.map(r => records.filter(record => r.statements.includes(record.key)));

/** A large value needs no fraction beyond 0.01 px, a small one six decimals. A miss that would then read as held is
 * printed in full. The sign stays. */
function px(value: number, holds: (value: number) => boolean) {
  const short = Number(value.toFixed(Math.abs(value) < 1 ? 6 : 2));
  return String(holds(short) && !holds(value) ? value : short).replace('-', '−') + ' px';
}
export const rangeText = (range: number) => px(range, rowHolds);
export const gapText = (gap: number) => px(gap, gapHolds);
const face = { N: 'north', E: 'east', S: 'south', W: 'west' };
const at = (terminal: Terminal) => `the ${face[terminal.side]} port of ${terminal.owner} (${terminal.id})`;

/** What the boxes show for one statement, or for the statements of one merged row, for a person. */
export function placementText(records: readonly PlacementRecord[], name: (s: Statement) => string = statementText): string {
  const { ids, held, range, gap, limiting, terminals } = records[0]!;
  const text = `${records.map(name).join(' and ')} ${held ? records.length > 1 ? 'hold' : 'holds' : 'failed'}${records.length > 1 ? ' as one row' : ''}`;
  if (range !== undefined) return `${text}. Centre range ${rangeText(range)}${limiting ? ` between ${limiting.join(' and ')}` : ''}.`;
  if (gap === undefined || !limiting) return text + '. No other member to compare.';
  // An expanded statement names the member that it meets.
  const other = limiting.find(id => !ids.includes(id));
  const ports = [terminals?.upper, terminals?.lower].flatMap(t => t ? [at(t)] : []);
  return `${text}${other === undefined ? '' : ` against ${other}`}. Gap ${gapText(gap)}${ports.length ? ' at ' + ports.join(' and ') : ''}.`;
}

/**
 * The refusals of a drawing: wrong geometry of a measured item, and each missed requirement once, in canonical order.
 * And the keys of the preferences that hold, of those that the requirements permit.
 */
export function checkPlacement(compiled: CompiledPlacement, scene: Scene): { errors: string[]; held: string[] } {
  const { errors, records } = measurePlacement(compiled, scene);
  const holds = new Set(records.filter(r => r.held).map(r => r.key));
  return {
    errors: [...errors, ...requiredRecords(compiled, records).filter(r => r.length && !r[0]!.held)
      .map(r => `${VIOLATION}: ${placementText(r, s => `${statementPath(s)} ${statementText(s)}`)}`)],
    held: compiled.preferences.filter(key => holds.has(key)),
  };
}
export const placementErrors = (compiled: CompiledPlacement, scene: Scene): string[] => checkPlacement(compiled, scene).errors;
