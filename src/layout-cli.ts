import { readFile } from 'node:fs/promises';
import { parseInput } from './parse.js';
import { handGroupPortDiagnostic } from './group-port-guard.js';
import { checkLayoutText } from './layout-file/check.js';
import type { LayoutIssue } from './layout-file/types.js';
import { computeGeometry } from './geometry/geometry.js';

export const layoutUsage = [
  'Usage: portograph check-layout <input.yaml> --layout <layout.yaml>',
  '       portograph geometry <input.yaml> --layout <layout.yaml>',
].join('\n');

const line = (i: LayoutIssue) => `${i.severity} ${i.code} ${i.path}: ${i.message}\n`;

/**
 * `check-layout` prints each error and warning on stdout. Exit code 1 when there is an error.
 * `geometry` prints the geometry as JSON on stdout, and the errors and warnings on stderr.
 */
export async function layoutMain(args: string[]): Promise<number> {
  const [command, inputPath, flag, layoutPath] = args;
  if (args.length !== 4 || (command !== 'check-layout' && command !== 'geometry') || flag !== '--layout' || inputPath!.startsWith('-') || layoutPath!.startsWith('-')) {
    process.stderr.write(`${layoutUsage}\n`);
    return 1;
  }
  try {
    const input = parseInput(await readFile(inputPath!, 'utf8'));
    const check = checkLayoutText(input, await readFile(layoutPath!, 'utf8'));
    const issues = [...check.errors, ...check.warnings];
    if (command === 'check-layout') {
      for (const issue of issues) process.stdout.write(line(issue));
      process.stdout.write(`${check.errors.length} errors, ${check.warnings.length} warnings\n`);
      return check.errors.length ? 1 : 0;
    }
    for (const issue of issues) process.stderr.write(line(issue));
    if (!check.resolved) return 1;
    process.stdout.write(`${JSON.stringify(computeGeometry(input, check.resolved), null, 2)}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`${handGroupPortDiagnostic(error) ?? (error instanceof Error ? error.message : 'Failed')}\n`);
    return 1;
  }
}
