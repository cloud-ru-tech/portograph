import { stringify } from 'yaml';
import type { YamlSource } from '../validation.js';

export type LegacyDiagnosticSeverity = 'error' | 'warning' | 'info';
export interface LegacyDiagnostic {
  code: string;
  message: string;
  path: string;
  severity: LegacyDiagnosticSeverity;
  line?: number;
  column?: number;
}

export type LegacyMigrationResult =
  | { ok: true; yaml: string; diagnostics: LegacyDiagnostic[] }
  | { ok: false; diagnostics: LegacyDiagnostic[] };

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const SIDES = ['top', 'right', 'bottom', 'left'] as const;

/**
 * Import legacy d3-fd `diagram:` YAML into schema-v2 YAML, preserving d3-fd's exact
 * per-name interface consumption order as explicit `node.ifname#n` endpoints.
 * Adapted from pre-ADR-0030 `src/migrate/index.ts`.
 */
export function migrateLegacyToV2(source: YamlSource): LegacyMigrationResult {
  const diagnostics: LegacyDiagnostic[] = [];
  const report = (code: string, path: string, message: string, severity: LegacyDiagnosticSeverity = 'error'): void => {
    const at = source.locate(path);
    diagnostics.push({ code, path, message, severity, ...(at ? { line: at.line, column: at.column } : {}) });
  };
  const failed = (): boolean => diagnostics.some(d => d.severity === 'error');

  const expectMap = (value: unknown, path: string): Map<string, unknown> => {
    if (value instanceof Map) {
      const out = new Map<string, unknown>();
      for (const [k, v] of value) {
        if (typeof k !== 'string') report('INVALID_TYPE', path, 'Map keys must be strings');
        else out.set(k, v);
      }
      return out;
    }
    report('INVALID_TYPE', path, 'Expected a map');
    return new Map();
  };
  const expectList = (value: unknown, path: string): unknown[] => {
    if (Array.isArray(value)) return value;
    report('INVALID_TYPE', path, 'Expected a list');
    return [];
  };
  const expectString = (value: unknown, path: string): string | undefined => {
    if (typeof value === 'string') return value;
    report('INVALID_TYPE', path, 'Expected a string');
    return undefined;
  };
  const expectIdentifier = (value: unknown, path: string): string | undefined => {
    if (typeof value === 'string' && ID_RE.test(value)) return value;
    report('BAD_IDENTIFIER', path, 'Expected an identifier containing letters, digits, underscores or hyphens, starting with a letter or digit');
    return undefined;
  };
  const copyStrings = (input: Map<string, unknown>, output: Map<string, unknown>, allowed: readonly string[], path: string): void => {
    for (const key of allowed) if (input.has(key)) {
      const value = expectString(input.get(key), `${path}.${key}`);
      if (value !== undefined) output.set(key, value);
    }
  };
  const warnDropped = (input: Map<string, unknown>, supported: readonly string[], path: string): void => {
    for (const key of input.keys()) if (!supported.includes(key)) {
      report('MIGRATION_IGNORED', `${path}.${key}`, `Legacy ${key} has no equivalent and was omitted`, 'warning');
    }
  };

  const root = source.root;
  for (const key of root.keys()) if (key !== 'diagram') report('UNKNOWN_KEY', `$.${key}`, `Unknown key ${key}`);
  const legacy = expectMap(root.get('diagram'), '$.diagram');
  warnDropped(legacy, ['css', 'locations', 'nodes', 'links'], '$.diagram');

  const output = new Map<string, unknown>([['portograph', 2]]);
  copyStrings(legacy, output, ['css'], '$.diagram');

  const groups = new Map<string, Map<string, unknown>>();
  const groupPaths = new Map<string, string>();
  for (const [index, value] of expectList(legacy.has('locations') ? legacy.get('locations') : [], '$.diagram.locations').entries()) {
    const path = `$.diagram.locations[${index}]`;
    const fields = expectMap(value, path);
    const id = expectIdentifier(fields.get('id'), `${path}.id`);
    if (id === undefined) continue;
    if (groups.has(id)) { report('MIGRATION_DUPLICATE_ID', `${path}.id`, `Duplicate location ${id}`); continue; }
    const group = new Map<string, unknown>();
    copyStrings(fields, group, ['label'], path);
    warnDropped(fields, ['id', 'label'], path);
    groups.set(id, group);
    groupPaths.set(id, path);
  }
  output.set('groups', groups);

  const nodes = new Map<string, Map<string, unknown>>();
  const interfaces = new Map<string, number>();
  const nodeGroups = new Map<string, string>();
  for (const [index, value] of expectList(legacy.get('nodes'), '$.diagram.nodes').entries()) {
    const path = `$.diagram.nodes[${index}]`;
    const fields = expectMap(value, path);
    const id = expectIdentifier(fields.get('id'), `${path}.id`);
    if (id === undefined) continue;
    if (nodes.has(id)) { report('MIGRATION_DUPLICATE_ID', `${path}.id`, `Duplicate node ${id}`); continue; }
    const node = new Map<string, unknown>();
    const group = expectIdentifier(fields.get('location'), `${path}.location`);
    if (group !== undefined) {
      node.set('group', group);
      nodeGroups.set(id, group);
    }
    copyStrings(fields, node, ['class', 'description', 'icon'], path);
    warnDropped(fields, ['id', 'location', 'class', 'description', 'icon', 'interfaces'], path);
    if (fields.has('interfaces')) {
      const ports: Map<string, unknown>[] = [];
      for (const [portIndex, portValue] of expectList(fields.get('interfaces'), `${path}.interfaces`).entries()) {
        const portPath = `${path}.interfaces[${portIndex}]`;
        const portFields = expectMap(portValue, portPath);
        const name = expectIdentifier(portFields.get('name'), `${portPath}.name`);
        if (name === undefined) continue;
        const port = new Map<string, unknown>([['name', name]]);
        if (portFields.has('side')) {
          const side = portFields.get('side');
          if (typeof side === 'string' && SIDES.includes(side as typeof SIDES[number])) port.set('side', side);
          else report('INVALID_TYPE', `${portPath}.side`, `Expected one of ${SIDES.join(', ')}`);
        }
        warnDropped(portFields, ['name', 'side'], portPath);
        ports.push(port);
        const key = `${id}.${name}`;
        interfaces.set(key, (interfaces.get(key) ?? 0) + 1);
      }
      node.set('ports', ports);
    }
    nodes.set(id, node);
  }
  output.set('nodes', nodes);

  const usage = new Map<string, number>();
  const resolveEnd = (value: unknown, path: string): { endpoint: string; group?: string } | undefined => {
    const text = expectString(value, path);
    if (text === undefined) return undefined;
    const match = /^([A-Za-z0-9][A-Za-z0-9_-]*)\s+([A-Za-z0-9][A-Za-z0-9_-]*)$/.exec(text.trim());
    const node = match?.[1], name = match?.[2];
    if (node === undefined || name === undefined) {
      report('MIGRATION_ENDPOINT', path, 'Expected "node interfaceName"');
      return undefined;
    }
    const key = `${node}.${name}`;
    const ordinal = (usage.get(key) ?? 0) + 1;
    if (!interfaces.has(key)) {
      report('UNKNOWN_REFERENCE', path, `Unknown legacy interface ${text}`);
      return undefined;
    }
    if (ordinal > (interfaces.get(key) ?? 0)) {
      report('MIGRATION_INTERFACE_EXHAUSTED', path, `No unused interface ${text}; cannot preserve the wiring`);
      return undefined;
    }
    usage.set(key, ordinal);
    const group = nodeGroups.get(node);
    return group !== undefined ? { endpoint: `${key}#${ordinal}`, group } : { endpoint: `${key}#${ordinal}` };
  };

  const links: unknown[][] = [];
  for (const [index, value] of expectList(legacy.has('links') ? legacy.get('links') : [], '$.diagram.links').entries()) {
    const path = `$.diagram.links[${index}]`;
    const fields = expectMap(value, path);
    warnDropped(fields, ['source', 'target', 'class', 'description'], path);
    const from = resolveEnd(fields.get('source'), `${path}.source`);
    const to = resolveEnd(fields.get('target'), `${path}.target`);
    const linkOptions = new Map<string, unknown>();
    copyStrings(fields, linkOptions, ['class'], path);
    if (fields.has('description')) {
      const label = expectString(fields.get('description'), `${path}.description`);
      if (label !== undefined) linkOptions.set('label', label);
    }
    if (from && to) {
      links.push(linkOptions.size ? [from.endpoint, to.endpoint, linkOptions] : [from.endpoint, to.endpoint]);
    }
  }
  output.set('links', links);

  if (failed()) return { ok: false, diagnostics };
  return { ok: true, yaml: stringify(output, { lineWidth: 0 }), diagnostics };
}
