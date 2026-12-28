import { readFile, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseTopology } from './parse.js';
import { convertV2 } from './convert.js';
import { stringifyInput } from './serialize.js';
import { layoutMain, layoutUsage } from './layout-cli.js';
import { renderMain, renderUsage } from './render/cli.js';
import { autoMain, autoUsage } from './auto/cli.js';
import { routeMain, routeUsage } from './route/cli.js';

import { checkMain, checkUsage } from './check/cli.js';
import { importDrawioMain, importDrawioUsage } from './drawio-import/cli.js';

const usage = 'Usage: portograph <command> [arguments]\n       portograph convert <v2.yaml> -o <out.yaml>';

export async function main(args: string[]): Promise<number> {
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    process.stdout.write(`${usage}\n${autoUsage}\n${layoutUsage}\n${routeUsage}\n${renderUsage}\n${checkUsage}\n${importDrawioUsage}\n`);
    return 0;
  }
  if (args[0] === 'check') return checkMain(args);
  if (['layout','score','migrate'].includes(args[0]!)) return autoMain(args);
  // An incremental layout is automatic only: the automatic command refuses it beside --layout, with status 2.
  if (args[0]==='render' && (args.includes('--incremental') || args.includes('--allow-full'))) return autoMain(args);
  if (args[0]==='render' && args.includes('--layout')) {
    const path=args[args.indexOf('--layout')+1];
    if(path && !args.includes('--preview') &&
       (path.endsWith('.json') || (await readFile(path,'utf8').catch(()=>'' )).includes('"portografLayout"'))) return autoMain(args);
    const manual:string[]=[];
    for (let i=0;i<args.length;i++){
      if(args[i]==='--deadline'){i++;continue;}
      manual.push(args[i]==='--output'?'-o':args[i]!);
    }
    return renderMain(manual);
  }
  if (args[0] === 'import-drawio') return importDrawioMain(args);
  if (args[0] === 'render') return renderMain(args);
  if (args[0] === 'route') return routeMain(args);
  if (args[0] === 'check-layout' || args[0] === 'geometry') return layoutMain(args);
  if (args.length !== 4 || args[0] !== 'convert' || args[2] !== '-o' || args[1]!.startsWith('-') || args[3]!.startsWith('-')) {
    process.stderr.write(`${usage}\n`);
    return 1;
  }
  try {
    const inputPath = resolve(args[1]!), outputPath = resolve(args[3]!);
    const inputStat = await stat(inputPath);
    const outputStat = await stat(outputPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return undefined;
    });
    if (inputPath === outputPath || (outputStat && inputStat.dev === outputStat.dev && inputStat.ino === outputStat.ino)) {
      throw new Error('Input and output must be different files');
    }
    const { document, dropped } = convertV2(await readFile(args[1]!, 'utf8'));
    const text = stringifyInput(document,{header:'portograph'});
    parseTopology(text);
    await writeFile(args[3]!, text, 'utf8');
    for (const field of dropped) process.stderr.write(`Dropped ${field.path}: ${field.reason}\n`);
    process.stderr.write(`Converted; ${dropped.length} dropped field entries.\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : 'Conversion failed'}\n`);
    return 1;
  }
}
