import { readFile, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseInput } from '../parse.js';
import { importDrawio } from './index.js';
import { HAND_GROUP_PORTS_UNSUPPORTED } from '../group-port-guard.js';
import { InputError } from '../validation.js';

export const importDrawioUsage = '       portograph import-drawio <input.yaml> <edited.drawio> -o <layout.yaml> [--accept-reports]';

/** Data tool: read a drawio file that the owner edited, and write the layout file. See docs/drawio-import.md. */
export async function importDrawioMain(args: string[]): Promise<number> {
  const accept = args.includes('--accept-reports');
  const [command, inputPath, drawioPath, flag, outputPath, ...rest] = args.filter(a => a !== '--accept-reports');
  if (command !== 'import-drawio' || !inputPath || !drawioPath || flag !== '-o' || !outputPath || rest.length
    || [inputPath, drawioPath, outputPath].some(a => a.startsWith('-'))) {
    process.stderr.write(`${importDrawioUsage.trim()}\n`);
    return 1;
  }
  try {
    const outputStat = await stat(outputPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return undefined;
    });
    for (const source of [inputPath, drawioPath]) {
      const sourceStat = await stat(source);
      if (resolve(source) === resolve(outputPath) || outputStat && sourceStat.dev === outputStat.dev && sourceStat.ino === outputStat.ino) {
        throw new Error('Output must differ from the input and drawio files');
      }
    }
    const result = await importDrawio(parseInput(await readFile(inputPath, 'utf8')), await readFile(drawioPath, 'utf8'));
    await writeFile(outputPath, result.layout, 'utf8');
    for (const warning of result.warnings ?? []) process.stderr.write(`${warning}\n`);
    for (const report of result.reports) process.stderr.write(`report ${report}\n`);
    for (const error of result.errors) process.stderr.write(`${error}\n`);
    // A report is an owner edit that the layout file does not give as drawn: it fails unless the owner accepts it.
    if (result.reports.length && !accept) process.stderr.write(`${result.reports.length} edit(s) are not in the layout file as drawn; read the reports, or run again with --accept-reports\n`);
    return result.errors.length || (result.reports.length && !accept) ? 1 : 0;
  } catch (error) {
    if (error instanceof InputError && error.code === HAND_GROUP_PORTS_UNSUPPORTED) {
      process.stderr.write(`${error.code} ${error.message}\n`);
      return 1;
    }
    const missing = error instanceof Error && 'code' in error && error.code === 'ENOENT';
    process.stderr.write(`${missing ? `File not found: ${(error as NodeJS.ErrnoException).path}` : error instanceof Error ? error.message : 'Import failed'}\n`);
    return 1;
  }
}
