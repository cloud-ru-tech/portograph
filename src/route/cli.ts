import { readFile } from 'node:fs/promises';
import { parseInput } from '../parse.js';
import { handGroupPortDiagnostic } from '../group-port-guard.js';
import { checkLayoutText } from '../layout-file/check.js';
import { routeLayout } from './index.js';

export const routeUsage = 'Usage: portograph route <input.yaml> --layout <layout.yaml> [--fallback-timeout <ms>]';

/**
 * `route` prints the Routes JSON on stdout. Layout errors and warnings and route errors and warnings go to stderr,
 * one line each. The exit code is 1 when there is an error; then stdout is empty.
 */
export async function routeMain(args: string[]): Promise<number> {
  const [command, inputPath, flag, layoutPath, timeoutFlag, timeoutText] = args;
  const timeout = timeoutText === undefined ? undefined : Number(timeoutText);
  const badTimeout = args.length === 6 && (timeoutFlag !== '--fallback-timeout' || !Number.isFinite(timeout) || timeout! <= 0);
  if ((args.length !== 4 && args.length !== 6) || badTimeout || command !== 'route' || flag !== '--layout' || inputPath!.startsWith('-') || layoutPath!.startsWith('-')) {
    process.stderr.write(`${routeUsage}\n`);
    return 1;
  }
  try {
    const input = parseInput(await readFile(inputPath!, 'utf8'));
    const check = checkLayoutText(input, await readFile(layoutPath!, 'utf8'));
    for (const i of [...check.errors, ...check.warnings]) process.stderr.write(`${i.severity} ${i.code} ${i.path}: ${i.message}\n`);
    if (!check.resolved) return 1;
    const result = await routeLayout(input, check.resolved, timeout === undefined ? {} : { fallbackTimeoutMs: timeout });
    for (const i of [...result.errors, ...result.warnings]) process.stderr.write(`${i.severity} ${i.code} ${i.group === undefined ? '$.links.' + i.link : '$.ports.' + i.group}: ${i.message}\n`);
    if (result.errors.length) return 1;
    process.stdout.write(`${JSON.stringify(result.routes, null, 2)}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`${handGroupPortDiagnostic(error) ?? (error instanceof Error ? error.message : 'Failed')}\n`);
    return 1;
  }
}
