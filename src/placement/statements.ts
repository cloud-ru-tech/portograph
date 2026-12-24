import { PLACEMENT_STRENGTHS } from '../schema.js';
import type { InputDocument, PlacementRelation, PlacementStrength } from '../schema.js';
import { fail, identifier, keys, list, map, own } from '../validation.js';

/** The authored statements of `placement`, and their one canonical form (ADR-0031). */

export type Operator = 'sameRow' | 'above';
type Items = Pick<InputDocument, 'nodes' | 'groups'>;

/** One statement in canonical form: the IDs of a row sorted, the direction of `above` kept, the strength explicit. */
export interface Statement {
  operator: Operator;
  ids: string[];
  strength: PlacementStrength;
  /** The place in the authored list, for diagnostics only. */
  index: number;
  /** Operator and IDs. Two statements with one key are the same statement. */
  key: string;
}

export const byCode = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
export const isRequired = (s: Pick<Statement, 'strength'>) => s.strength === 'required';
export const statementPath = (s: Pick<Statement, 'index'>) => `$.placement[${s.index}]`;
export const statementText = (s: Pick<Statement, 'operator' | 'ids'>) => `${s.operator} [${s.ids.join(', ')}]`;

// A space sorts before every character of an ID, so the order of the keys is the order of (operator, ID sequence).
const keyOf = (operator: Operator, ids: readonly string[]) => [operator, ...ids].join(' ');
const canonicalIds = (operator: Operator, ids: readonly string[]) => operator === 'sameRow' ? [...ids].sort() : [...ids];

function readStatement(value: unknown, path: string, doc: Items): PlacementRelation {
  const fields = map(value, path);
  keys(fields, ['sameRow', 'above', 'strength'], path);
  if (fields.has('sameRow') === fields.has('above')) fail(path, 'Needs exactly one of sameRow or above', 'INVALID_TYPE');
  const operator: Operator = fields.has('sameRow') ? 'sameRow' : 'above', at = `${path}.${operator}`;
  const operands = list(fields.get(operator), at);
  if (operator === 'above' && operands.length !== 2) fail(at, 'Expected exactly two IDs: the upper item, then the lower item', 'INVALID_TYPE');
  if (operands.length < 2) fail(at, 'Expected at least two node IDs', 'INVALID_TYPE');
  const members = new Set<string>();
  const ids = operands.map((operand, i) => {
    const p = `${at}[${i}]`;
    if (typeof operand === 'string' && /[.#]/.test(operand)) fail(p, 'Needs an ID, without a port suffix', 'BAD_IDENTIFIER');
    const id = identifier(operand, p);
    if (!own(doc.nodes, id)) {
      if (!own(doc.groups, id)) fail(p, `Unknown ${operator === 'above' ? 'node or group' : 'node'} ${id}`, 'UNKNOWN_REFERENCE');
      if (operator === 'sameRow') fail(p, `sameRow needs nodes. ${id} is a group`, 'UNKNOWN_REFERENCE');
    }
    if (members.has(id)) fail(p, operator === 'above' ? `above compares ${id} with itself` : `sameRow repeats ${id}`, 'DUPLICATE_MEMBER');
    members.add(id);
    return id;
  });
  let strength: PlacementStrength | undefined;
  if (fields.has('strength')) {
    strength = PLACEMENT_STRENGTHS.find(s => s === fields.get('strength'));
    if (!strength) fail(`${path}.strength`, `Expected ${PLACEMENT_STRENGTHS.join(' or ')}`, 'INVALID_TYPE');
  }
  return { ...(operator === 'sameRow' ? { sameRow: ids } : { above: ids as [string, string] }), ...(strength ? { strength } : {}) };
}

/** Read `placement` against the authored nodes and groups. Keep the authored order of the statements and of the row members. */
export function readPlacement(value: unknown, doc: Items): PlacementRelation[] {
  const seen = new Set<string>();
  return list(value, '$.placement').map((item, index) => {
    const path = `$.placement[${index}]`, relation = readStatement(item, path, doc);
    const { key, ...statement } = canonical(relation, index);
    if (seen.has(key)) fail(path, `${statementText(statement)} is repeated`, 'DUPLICATE_RELATION');
    seen.add(key);
    return relation;
  });
}

function canonical(relation: PlacementRelation, index: number): Statement {
  const operator = 'sameRow' in relation ? 'sameRow' : 'above';
  const ids = canonicalIds(operator, 'sameRow' in relation ? relation.sameRow : relation.above);
  return { operator, ids, strength: relation.strength ?? 'required', index, key: keyOf(operator, ids) };
}

/** The canonical statements of a document in key order. Direct library input passes the same checks as YAML. */
export function canonicalStatements(doc: Items & Pick<InputDocument, 'placement'>): Statement[] {
  if (doc.placement === undefined) return [];
  const source: unknown = doc.placement;
  const value = Array.isArray(source)
    ? source.map((item: unknown) => item && typeof item === 'object' && !Array.isArray(item) && !(item instanceof Map)
      ? new Map(Object.entries(item).filter(([, field]) => field !== undefined)) : item)
    : source;
  // The keys are distinct, so the order is total.
  return readPlacement(value, doc).map(canonical).sort((a, b) => byCode(a.key, b.key));
}
