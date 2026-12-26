import { placeLabels } from '../geometry/place-labels.js';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { parseInput } from '../parse.js';
import { handGroupPortDiagnostic } from '../group-port-guard.js';
import { checkLayoutText } from '../layout-file/check.js';
import { routeLayout } from '../route/index.js';
import { renderSvg, renderDrawio, renderPng } from './index.js';
import { autoMain, exportDrawing } from '../auto/cli.js';
import { parseTopology, restoreAutoLayout } from '../auto/index.js';
import { placementReport } from '../api.js';
import { outcomeEvents } from '../placement/report.js';
import { parseTheme, type AutoTheme } from '../auto/snack.js';

export const renderUsage = '       portograph render <input.yaml> --layout <layout.yaml> -o <out.svg|out.drawio|out.png> [--scale 2] [--no-legend] [--preview]';
export async function renderMain(args: string[]): Promise<number> {
  if (args[0] === 'render' && !args.includes('--layout')) return autoMain(args);
  let theme: AutoTheme | undefined;
  let inputPath: string | undefined, layoutPath: string | undefined, outputPath: string | undefined, scale: number | undefined, legend = true, preview = false;
  try {
    if (args[0] !== 'render') throw new Error('Expected render command');
    // --layout replays saved geometry exactly. It never becomes an edit of that geometry.
    if (args.includes('--previous')) throw new Error('--previous applies to an automatic layout: do not use it together with --layout');
    const flags = new Map<string, string>();
    for (let i = 1; i < args.length; i++) {
      const arg = args[i]!;
      if (arg === '--no-legend') { legend = false; continue; }
      if (arg === '--preview') { preview = true; continue; }
      if (['--layout', '-o', '--scale', '--theme'].includes(arg)) {
        const value = args[++i];
        if (!value || value.startsWith('-') || flags.has(arg)) throw new Error(`Expected one value for ${arg}`);
        flags.set(arg, value);
      } else if (arg.startsWith('-') || inputPath) throw new Error(`Unexpected argument ${arg}`);
      else inputPath = arg;
    }
    layoutPath = flags.get('--layout'); outputPath = flags.get('-o');
    if (flags.has('--theme')) theme=parseTheme(flags.get('--theme'));
    if (!inputPath || !layoutPath || !outputPath) throw new Error('Input, --layout and -o are required');
    if (flags.has('--scale')) {
      scale = Number(flags.get('--scale'));
      if (!Number.isFinite(scale) || scale <= 0) throw new Error('PNG scale must be a positive finite number');
      if (extname(outputPath).toLowerCase() !== '.png') throw new Error('--scale is only supported for PNG output');
    }
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : 'Invalid arguments'}\n${renderUsage.trim()}\n`); return 1;
  }
  try {
    const extension = extname(outputPath!).toLowerCase();
    if (!['.svg', '.drawio', '.png'].includes(extension)) throw new Error('Output extension must be .svg, .drawio or .png');
    const outputStat = await stat(outputPath!).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return undefined;
    });
    for (const source of [inputPath!, layoutPath!]) {
      const sourceStat = await stat(source);
      if (resolve(source) === resolve(outputPath!) || outputStat && sourceStat.dev === outputStat.dev && sourceStat.ino === outputStat.ino) {
        throw new Error('Output must differ from the input and layout files');
      }
    }
    const text = await readFile(inputPath!, 'utf8');
    const layoutText = await readFile(layoutPath!, 'utf8');
    if (layoutText.trimStart().startsWith('{') && layoutText.includes('"portografLayout"')) {
      if (preview || !legend) throw new Error('--preview and --no-legend apply only to hand-written layouts');
      const document = parseTopology(text), drawing = restoreAutoLayout(document, layoutText);
      for (const { severity, code, path, message } of outcomeEvents(placementReport(document, drawing))) if (severity !== 'info') process.stderr.write(`${severity} ${code} ${path}: ${message}\n`);
      await writeFile(outputPath!, exportDrawing(drawing, extension, scale, theme));
      return 0;
    }
    if (theme) throw Error('--theme applies to automatic layouts and saved JSON layouts');
    const input = parseInput(text);
    const check = checkLayoutText(input, layoutText);
    for (const issue of [...check.errors, ...check.warnings]) process.stderr.write(`${issue.severity} ${issue.code} ${issue.path}: ${issue.message}\n`);
    // --preview: write the picture also when the layout has errors (the exit code stays 1). A port-align error of the
    // layout check draws its two sides without align; a route error keeps the routes that the router made.
    const layout = check.resolved ?? (preview ? check.preview : undefined);
    if (!layout) return 1;
    const routed = await routeLayout(input, layout);
    for (const issue of [...routed.errors, ...routed.warnings]) process.stderr.write(`${issue.severity} ${issue.code} ${issue.link ?? ''}: ${issue.message}\n`);
    const failed = !check.resolved || routed.errors.length > 0;
    if (failed && !preview) return 1;
    if (failed) process.stderr.write('preview: the layout has errors; the picture shows the even places of the sides with a port-align error, and exit code 1 stays\n');
    const partial = failed && Object.values(input.groups).some(g => g.ports?.length);
    const placed = placeLabels(input, routed.geometry, routed.routes, { layout, preview: partial });
    if (partial) {
      const drawn = new Set(placed.links.map(link => link.id));
      for (const link of layout.links) if (!link.bus && !drawn.has(link.id))
        process.stderr.write(`preview: link ${link.id} has no drawable route and was omitted\n`);
    }
    for (const collision of placed.collisions) process.stderr.write(`warning ${collision.message}\n`);
    const render = extension === '.svg' ? renderSvg : extension === '.drawio' ? renderDrawio : renderPng;
    // A drawio file carries the layout file text only when the layout check and the router give no errors:
    // import-drawio starts from it. The text as given keeps the order of the buses, so the legend is the same.
    const carried = extension === '.drawio' && !failed ? layoutText : undefined;
    const result = render(input, routed.geometry, routed.routes, { scale, legend, placed, preview: partial, ...(carried === undefined ? {} : { layout: carried }) });
    await writeFile(outputPath!, result);
    return failed ? 1 : 0;
  } catch (error) {
    const missing = error instanceof Error && 'code' in error && error.code === 'ENOENT';
    process.stderr.write(`${handGroupPortDiagnostic(error) ?? (missing ? `File not found: ${(error as NodeJS.ErrnoException).path}` : error instanceof Error ? error.message : 'Render failed')}\n`);
    return 1;
  }
}
