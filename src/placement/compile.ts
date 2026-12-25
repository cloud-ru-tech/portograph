import type { InputDocument } from '../schema.js';
import { fail, own } from '../validation.js';
import type { WarningCollector } from '../validation.js';
import { provePlacement } from './heights.js';
import type { PlacementProof } from './heights.js';
import { conflictWarnings } from './report.js';
import { byCode, canonicalStatements, isRequired, statementPath, statementText } from './statements.js';
import type { Operator, Statement } from './statements.js';

/** All of `upper` stands above all of `lower`. Each is a node or a whole group. */
export interface PlacementPair { upper: string; lower: string }
/** `pairs` is the expansion of an `above` statement in (upper, lower) order; a row has none. */
export interface CompiledStatement extends Statement { pairs: PlacementPair[] }
/** One thing that a drawing must hold: an `above` statement, or all required rows that share a node, as one row of `ids`. */
export interface Requirement { operator: Operator; ids: string[]; statements: string[] }

/** The authored tree and the statements as plain data, so a worker can take them. It holds no generated frame or mesh. */
export interface CompiledPlacement {
  /** Canonical order. */
  statements: CompiledStatement[];
  /** By the key of the first statement of each. A check, a count and a message name each one once. */
  requirements: Requirement[];
  /** Every authored node and group, by ID. */
  tree: { id: string; kind: 'node' | 'group'; parent?: string }[];
  /** The items that a statement measures, by ID, with the terminals that each must own in a drawing. */
  measured: { id: string; pins: string[] }[];
  /** What the authored tree alone decides about the statements. */
  proof: PlacementProof;
  /** The keys of the preferences that the requirements permit, in canonical order. Only these have a cost when a drawing misses them. */
  preferences: string[];
}

const parentOf = (doc: InputDocument, id: string) => own(doc.nodes, id)?.group || own(doc.groups, id)?.parent;

/** The frames that hold `id`, from the nearest outwards. */
function ancestry(doc: InputDocument, id: string): string[] {
  const path: string[] = [];
  for (let at = parentOf(doc, id); at !== undefined; at = parentOf(doc, at)) path.push(at);
  return path;
}

/** The readers refuse these trees earlier; direct library input can hold one. Each item is walked once. */
function checkTree(doc: InputDocument, tree: CompiledPlacement['tree']) {
  const checked = new Set<string>();
  for (const { id, kind, parent } of tree) {
    const path = `$.${kind}s.${id}.${kind === 'node' ? 'group' : 'parent'}`;
    if (parent !== undefined && !own(doc.groups, parent)) fail(path, `Unknown group ${parent}`, 'UNKNOWN_REFERENCE');
    const walk = new Set<string>();
    for (let at: string | undefined = id; at !== undefined && !checked.has(at); at = parentOf(doc, at)) {
      if (walk.has(at)) fail(`$.groups.${at}.parent`, 'Group parent cycle', 'GROUP_CYCLE');
      walk.add(at);
    }
    for (const at of walk) checked.add(at);
  }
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

function mergeRequired(statements: readonly Statement[]): Requirement[] {
  let found: Requirement[] = [];
  for (const s of statements.filter(isRequired)) {
    const { operator } = s;
    const met = operator === 'above' ? [] : found.filter(r => r.operator === operator && r.ids.some(id => s.ids.includes(id)));
    found = [...found.filter(r => !met.includes(r)), {
      operator,
      ids: met.length ? [...new Set([...met.flatMap(r => r.ids), ...s.ids])].sort(byCode) : s.ids,
      statements: [...met.flatMap(r => r.statements), s.key].sort(byCode),
    }];
  }
  // No statement is in two of them, so the first keys differ.
  return found.sort((a, b) => byCode(a.statements[0]!, b.statements[0]!));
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
  checkTree(doc, tree);
  const children = new Map(Object.keys(doc.groups).map(id => [id, [] as string[]]));
  for (const { id, parent } of tree) if (parent !== undefined) children.get(parent)!.push(id);
  const compiled = statements.map((s): CompiledStatement => ({ ...s, pairs: s.operator === 'above' ? expand(doc, children, s.ids) : [] }));
  const ids = new Set(compiled.flatMap(s => s.operator === 'sameRow' ? s.ids : s.pairs.flatMap(p => [p.upper, p.lower])));
  const terminals = new Map([...ids].sort(byCode).map(id => [id, [] as string[]]));
  for (const pin of pins) terminals.get(pin.owner)?.push(pin.id);
  const proof = provePlacement({ statements: compiled, tree }), impossible = new Set(proof.conflicts.map(c => c.statement.key));
  return {
    statements: compiled, requirements: mergeRequired(statements), tree,
    measured: [...terminals].map(([id, own]) => ({ id, pins: own.sort(byCode) })),
    proof, preferences: compiled.filter(s => !isRequired(s) && !impossible.has(s.key)).map(s => s.key),
  };
}

/**
 * Prove before a search that the requirements can hold together. A contradiction is an input error with the smallest
 * conflicting set. A preference that contradicts the requirements is a warning. Compiled again on every call: an edit
 * of the topology changes the expansion.
 */
export function requirePossible(doc: InputDocument, onWarning?: WarningCollector, compiled = compilePlacement(doc)): void {
  if (!compiled) return;
  const { contradiction } = compiled.proof;
  if (contradiction) {
    const [first, ...rest] = contradiction.statements.map(s => `${statementPath(s)} ${statementText(s)}`);
    const at = contradiction.statements.reduce((a, b) => b.key < a.key ? b : a);
    fail(statementPath(at), [`${first} conflicts with ${rest.join(' and ')}.`, ...contradiction.facts].join(' '), 'PLACEMENT_CONTRADICTION');
  }
  if (onWarning) conflictWarnings(compiled).forEach(onWarning);
}
