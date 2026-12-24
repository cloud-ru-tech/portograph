import type { InputDocument } from '../schema.js';
import { fail, own } from '../validation.js';
import type { WarningCollector } from '../validation.js';
import { provePlacement } from './heights.js';
import { canonicalStatements, statementPath, statementText } from './statements.js';
import type { Statement } from './statements.js';

/** All of `upper` stands above all of `lower`. Each is a node or a whole group. */
export interface PlacementPair { upper: string; lower: string }
/** `pairs` is the expansion of an `above` statement in (upper, lower) order; a row has none. */
export interface CompiledStatement extends Statement { pairs: PlacementPair[] }
/** Required rows that share a node, merged: one height for all of `ids`. */
export interface RowComponent { ids: string[]; statements: string[] }

/** The authored tree and the statements as plain data, so a worker can take them. It holds no generated frame or mesh. */
export interface CompiledPlacement {
  /** Canonical order. */
  statements: CompiledStatement[];
  rows: RowComponent[];
  /** Every authored node and group, by ID. */
  tree: { id: string; kind: 'node' | 'group'; parent?: string }[];
  /** The items that a statement measures, by ID, with the terminals that each must own in a drawing. */
  measured: { id: string; pins: string[] }[];
}

const byCode = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const parentOf = (doc: InputDocument, id: string) => own(doc.nodes, id)?.group || own(doc.groups, id)?.parent;

/** The frames that hold `id`, from the nearest outwards. */
function ancestry(doc: InputDocument, id: string): string[] {
  const path: string[] = [], seen = new Set([id]);
  for (let at = parentOf(doc, id); at !== undefined; at = parentOf(doc, at)) {
    // Only direct library input can hold a cycle here: the readers refuse it earlier.
    if (seen.has(at)) fail(`$.groups.${at}.parent`, 'Group parent cycle', 'GROUP_CYCLE');
    seen.add(at);
    path.push(at);
  }
  return path;
}

/**
 * The comparisons of `above: [first, second]`. When one operand holds the other, the inner one is compared with every
 * other member of the outer one: at each frame on the path between them, all children except the next frame on it.
 */
function expand(doc: InputDocument, children: ReadonlyMap<string, string[]>, [first, second]: readonly string[]): PlacementPair[] {
  const others = (inner: string, outer: string): string[] | undefined => {
    const path = ancestry(doc, inner), depth = path.indexOf(outer);
    if (depth < 0) return;
    const on = new Set([inner, ...path.slice(0, depth)]);
    return path.slice(0, depth + 1).flatMap(frame => children.get(frame)!.filter(id => !on.has(id))).sort(byCode);
  };
  const below = others(first!, second!);
  if (below) return below.map(lower => ({ upper: first!, lower }));
  const over = others(second!, first!);
  if (over) return over.map(upper => ({ upper, lower: second! }));
  return [{ upper: first!, lower: second! }];
}

function mergeRows(statements: readonly Statement[]): RowComponent[] {
  let rows: RowComponent[] = [];
  for (const s of statements) {
    if (s.operator !== 'sameRow' || s.strength !== 'required') continue;
    const met = rows.filter(row => row.ids.some(id => s.ids.includes(id)));
    rows = rows.filter(row => !met.includes(row));
    rows.push({
      ids: [...new Set([...met.flatMap(row => row.ids), ...s.ids])].sort(byCode),
      statements: [...met.flatMap(row => row.statements), s.key].sort(byCode),
    });
  }
  // The components are disjoint, so their first IDs differ.
  return rows.sort((a, b) => byCode(a.ids[0]!, b.ids[0]!));
}

/**
 * Compile the statements against the authored tree, before duos get their frames and overlay links their mesh bars.
 * `pins` are the terminals of the measured network. Undefined without a statement.
 */
export function compilePlacement(doc: InputDocument, pins: readonly { id: string; owner: string }[] = []): CompiledPlacement | undefined {
  const statements = canonicalStatements(doc);
  if (!statements.length) return;
  const tree: CompiledPlacement['tree'] = [
    ...Object.keys(doc.nodes).map(id => ({ id, kind: 'node' as const })),
    ...Object.keys(doc.groups).map(id => ({ id, kind: 'group' as const })),
  ].map(item => {
    const parent = parentOf(doc, item.id);
    return parent === undefined ? item : { ...item, parent };
  }).sort((a, b) => byCode(a.id, b.id));
  const children = new Map(Object.keys(doc.groups).map(id => [id, [] as string[]]));
  for (const { id, parent } of tree) if (parent !== undefined) children.get(parent)?.push(id);
  const compiled = statements.map((s): CompiledStatement => ({ ...s, pairs: s.operator === 'above' ? expand(doc, children, s.ids) : [] }));
  const ids = new Set(compiled.flatMap(s => s.operator === 'sameRow' ? s.ids : s.pairs.flatMap(p => [p.upper, p.lower])));
  const terminals = new Map([...ids].sort(byCode).map(id => [id, [] as string[]]));
  for (const pin of pins) terminals.get(pin.owner)?.push(pin.id);
  return {
    statements: compiled, rows: mergeRows(statements), tree,
    measured: [...terminals].map(([id, own]) => ({ id, pins: own.sort(byCode) })),
  };
}

/**
 * Prove before a search that the requirements can hold together. A contradiction is an input error with the smallest
 * conflicting set. A preference that contradicts the requirements is a warning. Compiled again on every call: an edit
 * of the topology changes the expansion.
 */
export function requirePossible(doc: InputDocument, onWarning?: WarningCollector, compiled = compilePlacement(doc)): void {
  if (!compiled) return;
  const { contradiction, conflicts } = provePlacement(compiled);
  if (contradiction) {
    const [first, ...rest] = contradiction.statements.map(s => `${statementPath(s)} ${statementText(s)}`);
    const at = contradiction.statements.reduce((a, b) => b.key < a.key ? b : a);
    fail(statementPath(at), [`${first} conflicts with ${rest.join(' and ')}.`, ...contradiction.facts].join(' '), 'PLACEMENT_CONTRADICTION');
  }
  for (const { statement, witness } of conflicts) onWarning?.({
    code: 'PLACEMENT_CONFLICT', path: statementPath(statement), severity: 'warning',
    message: [`Preferred ${statementText(statement)} contradicts required ${witness.statements.filter(s => s.key !== statement.key)
      .map(s => `${statementPath(s)} ${statementText(s)}`).join(' and ')}.`, ...witness.facts].join(' '),
  });
}
