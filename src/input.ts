import { convertV2Root } from './convert.js';
import { migrateLegacyToV2 } from './migrate/legacy.js';
import { parseDocument, parseTopology } from './parse.js';
import type { InputDocument } from './schema.js';
import { stringifyInput } from './serialize.js';
import { InputError, readYamlWithSource } from './validation.js';
import type { InputWarning, YamlSource } from './validation.js';

export type DiagnosticSeverity = 'error' | 'warning' | 'info';

export interface InputDiagnostic {
  code: string;
  message: string;
  path: string;
  severity: DiagnosticSeverity;
  line?: number;
  column?: number;
}

export type SourceDiagnostic = InputDiagnostic;

export type ParseResult =
  | { ok: true; document: InputDocument; diagnostics: InputDiagnostic[] }
  | { ok: false; diagnostics: InputDiagnostic[] };

export type MigrationResult =
  | { ok: true; yaml: string; diagnostics: InputDiagnostic[] }
  | { ok: false; diagnostics: InputDiagnostic[] };

export class ParseError extends Error {
  readonly diagnostics: InputDiagnostic[];
  constructor(diagnostics: InputDiagnostic[]) {
    super(diagnostics.filter(d => d.severity === 'error').map(d => {
      const at = d.line !== undefined && d.column !== undefined ? `${d.line}:${d.column} ` : '';
      return `${at}${d.path}: ${d.message}`;
    }).join('\n') || 'Invalid input');
    this.name = 'ParseError';
    this.diagnostics = diagnostics;
  }
}

function withLocation(source: YamlSource, diagnostic: InputDiagnostic): InputDiagnostic {
  if (diagnostic.line !== undefined && diagnostic.column !== undefined) return diagnostic;
  const at = source.locate(diagnostic.path);
  return at ? { ...diagnostic, line: at.line, column: at.column } : diagnostic;
}

function fromError(error: unknown, source?: YamlSource): InputDiagnostic {
  if (error instanceof InputError) {
    const prefix = `${error.path}: `;
    const message = error.message.startsWith(prefix) ? error.message.slice(prefix.length) : error.message;
    const base: InputDiagnostic = {
      code: error.code,
      message,
      path: error.path,
      severity: 'error',
      ...(error.line !== undefined ? { line: error.line } : {}),
      ...(error.column !== undefined ? { column: error.column } : {}),
    };
    return source ? withLocation(source, base) : base;
  }
  return {
    code: 'INVALID_INPUT',
    message: error instanceof Error ? error.message : 'Invalid input',
    path: '$',
    severity: 'error',
  };
}

/** With the line and the column of its path, when there is a text. Internal, for the CLI: no package entry exports it. */
export function warningToDiagnostic(warning: InputWarning, source?: YamlSource): InputDiagnostic {
  const base: InputDiagnostic = {
    code: warning.code,
    message: warning.message,
    path: warning.path,
    severity: warning.severity ?? 'warning',
    ...(warning.line !== undefined ? { line: warning.line } : {}),
    ...(warning.column !== undefined ? { column: warning.column } : {}),
  };
  return source ? withLocation(source, base) : base;
}

/**
 * Parse YAML into an internal `InputDocument` (`portograf: 1`), accepting:
 * - `portograph: 3` (header optional for automatic topology)
 * - `portograph: 2` (converted with dropped-field and coercion warnings)
 * - `portograf: 1`
 */
export function parseWithDiagnostics(text: string): ParseResult {
  let source: YamlSource;
  try {
    source = readYamlWithSource(text);
  } catch (error) {
    return { ok: false, diagnostics: [fromError(error)] };
  }
  const diagnostics: InputDiagnostic[] = source.warnings.map(w => warningToDiagnostic(w, source));
  const { root } = source;
  if (root.has('diagram') && !root.has('portograph') && !root.has('portograf')) {
    diagnostics.push(withLocation(source, {
      code: 'LEGACY_DIAGRAM',
      path: '$.diagram',
      message: 'Legacy d3-fd diagram: input must be migrated first with portograph migrate',
      severity: 'error',
    }));
    return { ok: false, diagnostics };
  }
  if (root.has('portograph') && root.has('portograf')) {
    diagnostics.push(withLocation(source, {
      code: 'VERSION_CONFLICT',
      path: '$.portograf',
      message: 'Cannot specify both portograph and portograf',
      severity: 'error',
    }));
    return { ok: false, diagnostics };
  }
  if (root.get('portograph') === 2) {
    try {
      const converted = convertV2Root(root);
      for (const field of converted.dropped) {
        diagnostics.push(withLocation(source, {
          code: 'V2_FIELD_DROPPED',
          path: field.path,
          message: field.reason,
          severity: 'warning',
        }));
      }
      for (const w of converted.warnings) diagnostics.push(warningToDiagnostic(w, source));
      return { ok: true, document: converted.document, diagnostics };
    } catch (error) {
      diagnostics.push(fromError(error, source));
      return { ok: false, diagnostics };
    }
  }
  try {
    const document = parseDocument(root, true, w => {
      diagnostics.push(warningToDiagnostic(w, source));
    });
    return { ok: true, document, diagnostics };
  } catch (error) {
    diagnostics.push(fromError(error, source));
    return { ok: false, diagnostics };
  }
}

/** Parse YAML into an internal `InputDocument`, throwing `ParseError` on failure. */
export function parse(text: string): InputDocument {
  const result = parseWithDiagnostics(text);
  if (!result.ok) throw new ParseError(result.diagnostics);
  return result.document;
}

/**
 * Migrate legacy d3-fd (`diagram:`), Portograph v2 (`portograph: 2`), `portograf: 1`,
 * or v3/headerless YAML into canonical `portograph: 3` YAML.
 */
export function migrateWithDiagnostics(text: string): MigrationResult {
  let source: YamlSource;
  try {
    source = readYamlWithSource(text);
  } catch (error) {
    return { ok: false, diagnostics: [fromError(error)] };
  }
  const diagnostics: InputDiagnostic[] = source.warnings.map(w => warningToDiagnostic(w, source));
  const { root } = source;
  if (root.has('diagram') && !root.has('portograph') && !root.has('portograf')) {
    const legacy = migrateLegacyToV2(source);
    diagnostics.push(...legacy.diagnostics);
    if (!legacy.ok) return { ok: false, diagnostics };
    try {
      const v2Source = readYamlWithSource(legacy.yaml);
      const converted = convertV2Root(v2Source.root);
      for (const field of converted.dropped) {
        diagnostics.push({
          code: 'V2_FIELD_DROPPED',
          path: field.path,
          message: field.reason,
          severity: 'warning',
        });
      }
      for (const w of converted.warnings) diagnostics.push(warningToDiagnostic(w));
      const yaml = stringifyInput(converted.document, { header: 'portograph' });
      parseTopology(yaml);
      return { ok: true, yaml, diagnostics };
    } catch (error) {
      diagnostics.push(fromError(error));
      return { ok: false, diagnostics };
    }
  }
  const parsed = parseWithDiagnostics(text);
  if (!parsed.ok) return { ok: false, diagnostics: parsed.diagnostics };
  const yaml = stringifyInput(parsed.document, { header: 'portograph' });
  parseTopology(yaml);
  return { ok: true, yaml, diagnostics: parsed.diagnostics };
}

/** Migrate supported YAML into canonical `portograph: 3` YAML, throwing `ParseError` on failure. */
export function migrate(text: string): string {
  const result = migrateWithDiagnostics(text);
  if (!result.ok) throw new ParseError(result.diagnostics);
  return result.yaml;
}
