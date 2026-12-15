import { isMap, isScalar, isSeq, LineCounter, parseDocument } from 'yaml';
import type { Document, Node as YamlNode } from 'yaml';
import { ROLES } from './schema.js';
import type { Meta, Role } from './schema.js';

export interface SourceLocation { line: number; column: number }
export interface InputWarning {
  code: string;
  path: string;
  message: string;
  severity?: 'warning' | 'info';
  line?: number;
  column?: number;
}
export type WarningCollector = (warning: InputWarning) => void;

export class InputError extends Error {
  readonly path: string;
  readonly code: string;
  readonly line?: number;
  readonly column?: number;
  constructor(path: string, message: string, options?: { code?: string; line?: number; column?: number }) {
    super(`${path}: ${message}`);
    this.name = 'InputError';
    this.path = path;
    this.code = options?.code ?? 'INVALID_INPUT';
    if (options?.line !== undefined) this.line = options.line;
    if (options?.column !== undefined) this.column = options.column;
  }
}
export function fail(path: string, message: string, code?: string): never {
  throw new InputError(path, message, code === undefined ? undefined : { code });
}

export interface YamlSource {
  root: Map<string, unknown>;
  warnings: InputWarning[];
  locate: (path: string) => SourceLocation | undefined;
}

/** Locate a JSONPath in the parsed YAML AST (deepest existing key or list item). */
function locatePath(ast: Document.Parsed, lines: LineCounter, path: string): SourceLocation | undefined {
  let node: unknown = ast.contents;
  let offset: number | undefined = (node as YamlNode | null)?.range?.[0];
  let rest = path.startsWith('$') ? path.slice(1) : path;
  while (rest !== '') {
    const index = /^\[(\d+)\]/.exec(rest);
    if (isMap(node) && rest.startsWith('.')) {
      const fits = node.items.filter(item => isScalar(item.key) && rest.startsWith(`.${String(item.key.value)}`)
        && (rest.length === String(item.key.value).length + 1 || rest[String(item.key.value).length + 1] === '.' || rest[String(item.key.value).length + 1] === '['));
      const pair = fits.sort((a, b) => String((b.key as { value: unknown }).value).length - String((a.key as { value: unknown }).value).length)[0];
      if (pair === undefined) break;
      rest = rest.slice(String((pair.key as { value: unknown }).value).length + 1);
      offset = (pair.key as YamlNode).range?.[0] ?? offset;
      node = pair.value;
    } else if (isSeq(node) && index !== null) {
      const item = node.items[Number(index[1])];
      if (item === undefined) break;
      rest = rest.slice(index[0].length);
      offset = (item as YamlNode).range?.[0] ?? offset;
      node = item;
    } else break;
  }
  if (offset === undefined) return undefined;
  const { line, col } = lines.linePos(offset);
  return { line, column: col };
}

/** Keep declaration order, even for numeric IDs. Bound YAML alias expansion and retain line/column lookup. */
export function readYamlWithSource(text: string): YamlSource {
  const lines = new LineCounter();
  try {
    const doc = parseDocument(text, { merge: true, stringKeys: true, prettyErrors: false, lineCounter: lines });
    if (doc.errors.length) {
      const err = doc.errors[0]!;
      const start = err.pos[0];
      const at = typeof start === 'number' ? lines.linePos(start) : undefined;
      throw new InputError('$', `Invalid YAML: ${err.message}`, {
        code: 'INVALID_YAML',
        ...(at ? { line: at.line, column: at.col } : {}),
      });
    }
    const warnings: InputWarning[] = doc.warnings.map(w => {
      const start = w.pos[0];
      const at = typeof start === 'number' ? lines.linePos(start) : undefined;
      return {
        code: 'YAML_WARNING',
        path: '$',
        message: w.message,
        severity: 'warning',
        ...(at ? { line: at.line, column: at.col } : {}),
      };
    });
    const locate = (path: string): SourceLocation | undefined => locatePath(doc, lines, path);
    const root = map(doc.toJS({ mapAsMap: true, maxAliasCount: 100 }), '$');
    return { root, warnings, locate };
  } catch (error) {
    if (error instanceof InputError) throw error;
    fail('$', error instanceof Error ? error.message : 'Invalid YAML', 'INVALID_YAML');
  }
}

/** Keep declaration order, even for numeric IDs. Bound YAML alias expansion. */
export function readYaml(text: string): Map<string, unknown> {
  return readYamlWithSource(text).root;
}

export function map(value: unknown, path: string): Map<string, unknown> {
  if (!(value instanceof Map)) fail(path, 'Expected a map', 'INVALID_TYPE');
  for (const key of value.keys()) if (typeof key !== 'string') fail(path, 'Expected string keys', 'INVALID_TYPE');
  return value;
}
export function list(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) fail(path, 'Expected a list', 'INVALID_TYPE');
  return value;
}
export function keys(value: Map<string, unknown>, allowed: readonly string[], path: string): void {
  for (const key of value.keys()) if (!allowed.includes(key)) fail(`${path}.${key}`, `Unknown field ${key}`, 'UNKNOWN_KEY');
}
export function string(value: unknown, path: string): string {
  if (typeof value !== 'string') fail(path, 'Expected a string', 'INVALID_TYPE');
  return value;
}
/** A display label: strings stay as written (including empty); finite numbers coerce to text with LABEL_COERCED. */
export function labelString(value: unknown, path: string, onWarning?: WarningCollector): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const text = String(value);
    onWarning?.({
      code: 'LABEL_COERCED',
      path,
      message: `label was read as the number ${text} and is shown as the text "${text}"; quote the label to keep the exact text`,
      severity: 'warning',
    });
    return text;
  }
  return string(value, path);
}
export function identifier(value: unknown, path: string): string {
  const text = string(value, path);
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(text)) fail(path, 'Expected an ID with letters, digits, underscores or hyphens; start with a letter or digit', 'BAD_IDENTIFIER');
  return text;
}
export function strings(fields: Map<string, unknown>, names: readonly string[], path: string, onWarning?: WarningCollector): Record<string, string> {
  return Object.fromEntries(names.filter(key => fields.has(key)).map(key => [
    key,
    key === 'label' ? labelString(fields.get(key), `${path}.${key}`, onWarning) : string(fields.get(key), `${path}.${key}`),
  ]));
}
/** The own entry of a record. An inherited name such as `constructor` and an absent record give `undefined`. */
export function own<T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;
}
// Object.keys promotes integer keys. Remember source order for YAML output
// only when a mapping contains such a key, keeping the public records plain.
const declarationOrder = new WeakMap<object, string[]>();
export function put<T>(record: Record<string, T>, key: string, value: T): void {
  let order = declarationOrder.get(record);
  if (!order && /^\d+$/.test(key)) {
    order = Object.keys(record);
    declarationOrder.set(record, order);
  }
  if (order && !Object.hasOwn(record, key)) order.push(key);
  Object.defineProperty(record, key, { value, enumerable: true, writable: true, configurable: true });
}
export function declaredEntries<T>(record: Record<string, T>): [string, T][] {
  const order = declarationOrder.get(record);
  if (!order) return Object.entries(record);
  // Respect deletions and append any IDs added since parsing.
  const remaining = new Set(Object.keys(record));
  const keys = order.filter(key => remaining.delete(key));
  return keys.concat([...remaining]).map(key => [key, record[key]!]);
}

/** A meta key is an XML attribute name a draw.io cell can carry without a namespace (schema 1). */
const META_KEY = /^[A-Za-z_][A-Za-z0-9_-]*$/;
/** Keys draw.io or the binding contract own on a cell (docs/drawio-binding-contract.md). */
const RESERVED_META = /^(?:pg-.*|id|label|placeholders|xml.*)$/i;

/** The text for a `meta:` value of another type. */
export const META_SCALAR = 'Expected a string, a finite number or a boolean';

export interface MetaFault { code: 'BAD_META_KEY' | 'RESERVED_META_KEY' | 'INVALID_TYPE'; message: string }

export function metaKeyFault(key: string): MetaFault | undefined {
  if (!META_KEY.test(key)) return { code: 'BAD_META_KEY', message: 'A meta key starts with a letter or an underscore and contains letters, digits, underscores or hyphens' };
  if (RESERVED_META.test(key)) return { code: 'RESERVED_META_KEY', message: `The meta key ${key} is reserved; the pg- prefix, id, label, placeholders and xml are not available` };
  return undefined;
}

/** A `meta:` value: a string, a finite number or a boolean. Each export asks here. */
export const isMetaScalar = (value: unknown): value is string | number | boolean =>
  typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));

export function metaValueFault(value: unknown, key: string): MetaFault | undefined {
  // draw.io interprets this metadata as a hyperlink. Check both YAML
  // and programmatic documents before writing it to a cell.
  if (key.toLowerCase() === 'link') {
    if (typeof value === 'string' && !/[\s\p{Cc}]/u.test(value) &&
        (/^#.+/.test(value) || (/^(?:https?:\/\/|mailto:).+/i.test(value) && URL.canParse(value)))) return undefined;
    return { code: 'INVALID_TYPE', message: 'A draw.io link needs an HTTP, HTTPS, mailto or #fragment destination' };
  }
  if (isMetaScalar(value)) return undefined;
  return { code: 'INVALID_TYPE', message: META_SCALAR };
}

/** Read and validate a `meta:` flat map of scalars (string, finite number, boolean). */
export function readMeta(value: unknown, path: string): Meta | undefined {
  const result: Meta = {};
  for (const [key, item] of map(value, path)) {
    const at = `${path}.${key}`;
    const fault = metaKeyFault(key) ?? metaValueFault(item, key);
    if (fault !== undefined) fail(at, fault.message, fault.code);
    put(result, key, item as string | number | boolean);
  }
  return Object.keys(result).length ? result : undefined;
}

export function role(value: unknown, path: string): Role {
  for (const role of ROLES) if (value === role) return role;
  fail(path, `Expected a semantic role: ${ROLES.join(', ')}`, 'INVALID_TYPE');
}
export function aspect(value: unknown, path: string): string {
  const text = string(value, path);
  const match = /^\s*(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)\s*$/.exec(text);
  const w = Number(match?.[1]), h = Number(match?.[2]), ratio = w / h;
  if (!Number.isFinite(w) || !Number.isFinite(h) || !Number.isFinite(ratio) || w <= 0 || h <= 0 || ratio <= 0) fail(path, 'Expected a quoted W:H ratio with two positive finite decimals', 'INVALID_TYPE');
  return `${match![1]}:${match![2]}`;
}
