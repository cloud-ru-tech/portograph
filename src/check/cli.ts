import { parseArgs } from 'node:util';
import { readFile } from 'node:fs/promises';
import { sizesNotApplied } from '../class-style.js';
import { parseInput } from '../parse.js';
import { InputError } from '../validation.js';
import { checkSheet } from './index.js';
import { formatDefects } from './diagnostics.js';
import type { CheckResult } from './diagnostics.js';

export const checkUsage = 'Usage: portograph check <input.yaml> --layout <layout.yaml> [--json] [--max <n>] [--fallback-timeout <ms>]';

export async function checkMain(args: string[]): Promise<number> {
  let input: string, layout: string, json: boolean, max: number, timeout: number | undefined;
  try {
    const { values, positionals, tokens } = parseArgs({ args: args.slice(1), allowPositionals: true, tokens: true,
      options: { layout: { type: 'string' }, json: { type: 'boolean' }, max: { type: 'string' }, 'fallback-timeout': { type: 'string' } } });
    const flags = tokens.filter(t => t.kind === 'option').map(t => t.name);
    if (new Set(flags).size !== flags.length || positionals.length !== 1 || !values.layout) throw new Error();
    input = positionals[0]!;
    layout = values.layout;
    json = values.json ?? false;
    max = Number(values.max ?? 30);
    if ((values.max !== undefined && !/^\d+$/.test(values.max)) || !Number.isSafeInteger(max)) throw new Error();
    timeout = values['fallback-timeout'] === undefined ? undefined : Number(values['fallback-timeout']);
    if (timeout !== undefined && (!Number.isFinite(timeout) || timeout <= 0 || timeout > 2147483647)) throw new Error();
  } catch {
    process.stderr.write(`${checkUsage}\n`);
    return 2;
  }
  let files: [string, string];
  try {
    files = await Promise.all([readFile(input, 'utf8'), readFile(layout, 'utf8')]);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : 'Cannot read file'}\n`);
    return 2;
  }
  let result: CheckResult;
  try {
    const document = parseInput(files[0]), sizes = sizesNotApplied(document);
    if (sizes) process.stderr.write(`${sizes.severity} ${sizes.code} ${sizes.path}: ${sizes.message}\n`);
    result = await checkSheet(document, files[1], { fallbackTimeoutMs: timeout });
  } catch (error) {
    if (!(error instanceof InputError)) throw error;
    result = { defects: [{ code: 'input-invalid', ids: [], location: error.path, message: error.message, hint: `Edit ${error.path} in the input file.` }] };
  }
  if (json) process.stdout.write(`${JSON.stringify(result.defects, null, 2)}\n`);
  else for (const line of formatDefects(result.defects, max)) process.stdout.write(`${line}\n`);
  const i = result.info;
  const partial = i?.undrawn ? `partial (${i.undrawn} ${i.undrawn === 1 ? 'link' : 'links'} not drawn) | ` : '';
  const info = i ? `info | ${partial}canvas ${i.width} x ${i.height} px | aspect ${i.aspect.toFixed(3)} | bends ${i.bends} | crossings ${i.crossings} | direct ${i.direct} | channel ${i.channel} | auto ${i.auto} | corner ${i.corner} | bus ${i.bus} (${i.busLinks} links)`
    : 'info | unavailable until the input and layout files validate';
  (json ? process.stderr : process.stdout).write(`${info}\n`);
  return result.defects.length ? 1 : 0;
}
