import {customPaint} from './custom.js';
import type { ExportOptions } from './render.js';
import {autoDrawioDiagnostics, type BindingDocument} from './bind.js';
import {autoSvgDiagnostics, metaSelection} from './svg-meta.js';
import { parseWithDiagnostics, migrateWithDiagnostics, warningToDiagnostic } from '../input.js';
import { restoreFinalLayout, score, placementReport, incompatibleLayout, type LayoutModel } from '../api.js';
import { publish } from '../publish.js';
import { InputError, readYamlWithSource } from '../validation.js';
import { GROUP_PORT_DRAWING_MISMATCH } from './check-group-port-bindings.js';
import { placementFailure } from '../placement/error.js';
import { engineWarning } from '../placement/engine.js';
import { canonicalStatements } from '../placement/statements.js';
import { outcomeEvents } from '../placement/report.js';
import { IncrementalLayoutError, restoreAutoLayout, viewportWarnings, type IncrementalReport, type LayoutSearch } from './index.js';
import { text } from 'node:stream/consumers';

import { lstat, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { autoLayout, autoLayoutParallel, renderAutoDrawio, renderAutoPng, renderAutoSvg, saveAutoLayout } from './index.js';
import type { Drawing, Engine } from './types.js';
import { parseTheme, type AutoTheme } from './snack.js';

export const autoUsage = [
  '       portograph render|layout|score|migrate <file|-> [--output path] [--deadline seconds] [--diagnostics json|text]',
  '       portograph render <map.yaml|saved.layout.json> [--format svg|drawio|png] [--progress] [--timings] [--force]',
  '       portograph render <input.yaml> -o <out.svg|out.drawio|out.png> [--scale 2] [--save-layout layout.json]',
  '       portograph layout <input.yaml> -o <layout.json>',
  '       Both automatic commands accept [--alternatives NEW_DIR] [--engine free|grid|general] [--previous saved.json].',
  '       They also accept [--incremental [--allow-full]] beside --previous.',
  '       --parallel runs placement families in two local workers. --fast uses a smaller search budget.',
  '       --previous gives the saved layout of the topology before an edit. It is read only and breaks close calls.',
  '       On a sheet with placement it also adds candidates, so the result can differ by more than a close call.',
  '       --incremental with --previous draws the edit on that drawing: the other objects keep their places and routes.',
  '       Nearby nodes move only when no valid drawing keeps them in place, or for a clear gain.',
  '       When there is no valid drawing of that kind, the status is 3 and no file is written. --allow-full then permits',
  '       a full layout. --fast, --parallel and --engine apply only to that full layout; --engine needs --allow-full.',
  '       portograph render <input.yaml> --layout <layout.json> -o <out.svg|out.drawio|out.png> [--scale 2]',
  '       Automatic exports accept [--theme auto|light|dark|print|classic] [--no-legend] [--no-title]. Draw.io accepts --icons profile|cisco19.',
  '       SVG accepts --meta key[,key...]: the user meta keys to write as data-meta-<key> attributes. The default writes none.',
].join('\n');

export function exportDrawing(drawing: Drawing, extension: string, scale?: number, theme?: AutoTheme, options:ExportOptions={}, doc?: BindingDocument): string | Buffer {
  if (extension === '.png') return renderAutoPng(drawing, scale, theme, options, doc);
  if (extension === '.drawio') return renderAutoDrawio(drawing, theme, doc, options);
  if (extension === '.svg') return renderAutoSvg(drawing, theme, options, doc);
  throw new Error('Output extension must be .svg, .drawio or .png');
}

const engines = ['free', 'grid', 'general'];

/** Check the file format here. The search checks the geometry and its digest. */
async function readPrevious(path: string): Promise<string> {
  const text = await readFile(path, 'utf8').catch((e: NodeJS.ErrnoException) => {
    throw e.code === 'ENOENT' ? new Error('File not found: ' + path) : e;
  });
  let saved: { portografLayout?: unknown; drawing?: unknown } | undefined;
  try { saved = JSON.parse(text); } catch { /* reported below */ }
  if (saved?.portografLayout !== 1 || !saved.drawing)
    throw new Error('--previous expects a saved Portograf layout (JSON from --save-layout or portograph layout)');
  return text;
}

async function distinctFiles(paths: string[]) {
  const identities = new Set<string>();
  for (const path of paths) {
    const file = await stat(path).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e;
    });
    if (file?.isDirectory()) throw new Error('Expected file: ' + path);
    if (!file) {
      // A dangling symlink could alias another as yet unwritten output.
      if (await lstat(path).catch((e: NodeJS.ErrnoException) => { if (e.code !== 'ENOENT') throw e; }))
        throw new Error('Refusing to write through a dangling symlink: ' + path);
    }
    const identity = file ? file.dev + ':' + file.ino : join(await realpath(dirname(path)), basename(path));
    if (identities.has(identity)) throw new Error('Input, output, layout and previous files must differ');
    identities.add(identity);
  }
}

const switches=['--no-title','--no-legend','--fast','--parallel','--progress','--force','--timings','--incremental','--allow-full'];
const searchOptions=['--engine','--previous','--alternatives','--parallel','--fast','--incremental','--allow-full'];
function command(args:string[]) {
  const verb=args[0]!;
  const flags=new Map<string,string>();
  const allowed=['-o','--diagnostics','--deadline','--force'];
  if (verb==='layout'||verb==='render') allowed.push(...searchOptions,'--theme','--progress');
  if (verb==='render') allowed.push('--icons','--meta','--no-legend','--no-title','--scale','--save-layout','--format','--layout');
  if (verb!=='migrate') allowed.push('--timings');
  let file:string|undefined;
  for(let i=1;i<args.length;i++) {
    const key=args[i]==='--output'?'-o':args[i]!;
    if (key==='-' || !key.startsWith('-')) {
      if(file) throw Error('Expected exactly one input file');
      file=key;
      continue;
    }
    if (!allowed.includes(key)) throw Error('Unexpected argument '+key+' for '+verb+' (see portograph --help)');
    const v=switches.includes(key)?'true':args[++i];
    if (!v || (v.startsWith('-') && !(v==='-' && key==='-o')) || flags.has(key)) throw Error('Expected one value for '+key);
    flags.set(key,v);
  }
  if(!file) throw Error('Expected one input file, or - for stdin');
  if(!['json','text'].includes(flags.get('--diagnostics')??'text')) throw Error('Expected --diagnostics text or json');
  const output=flags.get('-o')??'-';
  const engine=flags.get('--engine') as Engine|undefined;
  if(engine && !engines.includes(engine))throw Error('Expected --engine free, grid or general');
  if(flags.has('--allow-full') && !flags.has('--incremental'))throw Error('--allow-full needs --incremental');
  if(flags.has('--incremental')) {
    if(flags.has('--layout'))throw Error('--incremental draws an edit of a topology: do not use it together with --layout');
    if(!flags.has('--previous'))throw Error('--incremental needs --previous, the saved layout of the topology before the edit');
    // An incremental layout has no search that an engine could restrict.
    if(engine && !flags.has('--allow-full'))throw Error('--engine applies to a full layout: with --incremental, add --allow-full or remove --engine');
  }
  if(verb==='layout' && !flags.has('--alternatives') && flags.has('--theme'))
    throw Error('--theme needs --alternatives when saving layout only');
  const format=flags.get('--format');
  const suffix=extname(output).toLowerCase();
  const ext=format?'.'+format:suffix||'.svg';
  if(verb==='render'&&!['.svg','.drawio','.png'].includes(ext))throw Error('Output extension must be .svg, .drawio or .png');
  const scale=flags.has('--scale')?Number(flags.get('--scale')):undefined;
  if(scale!==undefined && (ext!=='.png'||!(scale>0)||!Number.isFinite(scale)))throw Error('Expected a positive finite --scale for PNG only');
  const theme=parseTheme(flags.get('--theme'));
  const icons=flags.get('--icons');
  if (icons!==undefined && (ext!=='.drawio' || (icons!=='profile' && icons!=='cisco19')))
    throw Error('Expected --icons profile or cisco19 for draw.io only');
  if (flags.has('--meta') && ext!=='.svg') throw Error('Expected --meta for SVG only');
  // Refuse a bad key here, as a usage error, before the layout starts.
  const meta=flags.has('--meta') ? metaSelection(flags.get('--meta')!.split(',')) : undefined;
  const appearance:ExportOptions={icons,legend:!flags.has('--no-legend'),title:!flags.has('--no-title'),...(meta ? {meta} : {})};
  return {file,output,verb,flags,engine,scale,theme,ext,appearance};
}

function report(json:boolean,file:string,event:{code:string;message:string;severity?:string;line?:number;column?:number;path?:string}) {
  const at=[file,event.line,event.column].filter(x=>x!==undefined).join(':');
  process.stderr.write((json?JSON.stringify({kind:'diagnostic',source:file,...event}):
    'portograph: '+(event.severity??'error')+': '+event.code+' at '+at+(event.path?' ('+event.path+')':'')+': '+event.message)+'\n');
}

function looksSaved(source:string) {
  if(!source.trimStart().startsWith('{'))return false;
  try {
    const value=JSON.parse(source);
    return value && ('portografLayout' in value || 'drawing' in value || 'stage' in value || 'document' in value);
  } catch { return false; } // A flow-style YAML mapping need not be JSON.
}

/** The line that names the chosen drawing. An incremental drawing comes from no engine, and it counts its own work. */
function selection({incremental,recommended,alternatives,refused}:LayoutSearch) {
  if(incremental?.level===0) return 'Selected the previous drawing (no geometric edit)';
  if(incremental && incremental.level!=='full') {
    const {proposals,refused:failed}=incremental.work;
    return 'Selected the incremental drawing ('+(proposals-failed)+' valid, '+failed+' rejected)';
  }
  return 'Selected '+recommended.engine+' ('+(1+alternatives.length)+' valid, '+refused.length+' rejected)';
}

/** The short text form of the incremental report. */
function changes({movedNodes,reroutedLinks,crossings}:IncrementalReport) {
  const added=reroutedLinks.filter(l=>l.cause==='new').length;
  return 'Moved nodes: '+movedNodes.length+', rerouted links: '+(reroutedLinks.length-added)+', new links: '+added+
    ', crossings: '+crossings.before+' before, '+crossings.after+' after';
}

/** Each alternative SVG carries the selected `meta` keys, as the main SVG does. */
async function alternatives(dir:string,result:LayoutSearch,model:LayoutModel,theme:AutoTheme,meta?:readonly string[]) {
  await mkdir(dir);
  const candidates=[result.recommended,...result.alternatives];
  const ranking=[];
  for(const [i,c] of candidates.entries()){
    const name=String(i+1).padStart(2,'0');
    const {drawing,...info}=c;
    await writeFile(join(dir,name+'.svg'), renderAutoSvg(drawing,theme,meta ? {meta} : {},model.document));
    await writeFile(join(dir,name+'.json'), saveAutoLayout(model.document,drawing));
    ranking.push({name,...info,...(result.placement ? {placement:placementReport(model.document,drawing)} : {})});
  }
  await writeFile(join(dir,'ranking.json'), JSON.stringify({ranking,refused:result.refused,work:result.work},null,2)+'\n');
}

export async function autoMain(args:string[]):Promise<number> {
  const start=Date.now();
  let json=args.includes('--diagnostics')&&args[args.indexOf('--diagnostics')+1]==='json';
  let source='input',status=2;
  try {
    const {file,output,verb,flags,engine,scale,theme,ext,appearance}=command(args);
    json=flags.get('--diagnostics')==='json';
    source=file;
    const previousPath=flags.get('--previous'), dir=flags.get('--alternatives');
    const replay=flags.get('--layout'), save=flags.get('--save-layout');
    const sidecars=verb==='render' && output!=='-';
    const stem=output.replace(/\.(?:svg|png|drawio)$/i,'');
    const layoutPath=save??(sidecars?stem+'.layout.json':undefined);
    const scorePath=sidecars?stem+'.score.json':undefined;
    const paths=[file,previousPath,replay,output,layoutPath,scorePath].filter((p):p is string=>p!==undefined&&p!=='-');
    // Re-rendering a saved layout to its original image need not rewrite the source.
    const reuse=layoutPath && !save && [file,replay].some(p=>p && resolve(p)===resolve(layoutPath));
    if (reuse) paths.splice(paths.lastIndexOf(layoutPath!),1);
    await distinctFiles(paths);
    if(dir && paths.some(p=>resolve(p)===resolve(dir)))throw Error('Alternatives must have a separate directory');
    const raw=file==='-'?await text(process.stdin):await readFile(file,'utf8');
    const conflicts=new Set<string|undefined>();
    const emit=(event:Parameters<typeof report>[2])=>{
      if(event.code==='PLACEMENT_CONFLICT') conflicts.add(event.path);
      report(json,file,event);
    };
    const entries:[string,string|Buffer][]=[];
    let data:string|Buffer;
    let result:LayoutSearch|undefined,model:LayoutModel|undefined,saved=false;
    if(verb==='migrate'){
      const migrated=migrateWithDiagnostics(raw);
      migrated.diagnostics.forEach(emit);
      if(!migrated.ok)return 2;
      data=migrated.yaml;
    } else {
      saved=looksSaved(raw);
      if(verb==='score' && !saved)throw Error(incompatibleLayout);
      if((saved||replay) && (searchOptions.some(k=>flags.has(k))||flags.has('--progress')))throw Error('Search options cannot be used with saved geometry');
      if(saved){
        if(replay || verb==='layout')throw Error('Expected topology YAML for this command');
        model=restoreFinalLayout(raw);
      }else{
        const parsed=parseWithDiagnostics(raw);
        parsed.diagnostics.forEach(emit);
        if(!parsed.ok)return 2;
        const document=parsed.document;
        if(!flags.has('--force')&&Object.keys(document.nodes).length>1000)throw Error('Over 1000 nodes. Use --force to continue.');
        if(replay){
          model={document,drawing:restoreAutoLayout(document,await readFile(replay,'utf8'))};
        }else{
          const filtered=engineWarning(canonicalStatements(document),engine);
          if(filtered)emit(filtered);
          const previous=previousPath?await readPrevious(previousPath):undefined;
          const options={engine,...(previous===undefined?{}:{previous}),...(flags.has('--fast')?{fast:true}:{}),
            ...(flags.has('--incremental')?{incremental:{allowFull:flags.has('--allow-full')}}:{})};
          if(flags.has('--progress')||process.env.PORTOGRAPH_PROGRESS==='1')
            process.stderr.write(json?'{"kind":"progress","event":"layout"}\n':'portograph: starting layout\n');
          status=3;
          result=flags.has('--parallel')?await autoLayoutParallel(document,options):autoLayout(document,options);
          model={document,drawing:result.recommended.drawing};
          const {incremental}=result;
          if(incremental?.fallback) emit({code:'INCREMENTAL_FALLBACK',severity:'warning',
            message:'No valid drawing keeps the other objects in place, so this is a full layout: '+incremental.fallback.join('; ')});
          emit({code:'LAYOUT_SELECTED',severity:'info',message:selection(result)});
          if(incremental?.warning) emit({code:'INCREMENTAL_CROSSINGS',severity:'warning',message:incremental.warning+' Lay the topology out without --incremental to compare.'});
          if(incremental) {
            if(json) process.stderr.write(JSON.stringify({kind:'incremental',source:file,...incremental})+'\n');
            else emit({code:'INCREMENTAL_LAYOUT',severity:'info',message:changes(incremental)});
          }
        }
      }
      status=3;
      const evaluation=score(model);
      if(evaluation.errors.length)throw Error(evaluation.errors.join('; '));
      if(evaluation.placement) {
        // The input alone proves a conflict, so the reader has named it already, except for a saved file.
        const source=saved ? undefined : readYamlWithSource(raw); // A saved file has no line of the author.
        for(const event of outcomeEvents(evaluation.placement))
          if(event.code==='PLACEMENT_CONFLICT' ? !conflicts.has(event.path) : json || event.severity!=='info') emit(warningToDiagnostic(event,source));
        if(json) process.stderr.write(JSON.stringify({kind:'placement',source:file,statements:evaluation.placement})+'\n');
      }
      if(flags.has('--timings') && (verb==='layout' || (verb==='render' && !sidecars)))
        emit({severity:'info',code:'ELAPSED',message:String(Date.now()-start)+' ms'});
      const summary=JSON.stringify({...evaluation,...(flags.has('--timings')?{elapsedMs:Date.now()-start}:{})},null,2)+'\n';
      const snapshot=verb==='layout'||layoutPath?saveAutoLayout(model.document,model.drawing):'';
      if(verb==='render' || verb==='layout') viewportWarnings(model.drawing,model.document,{...appearance,theme}).forEach(emit);
      if(layoutPath&&!reuse) entries.push([layoutPath,snapshot]);
      if(scorePath)entries.push([scorePath,summary]);
      if(verb==='render' && model.document.css) {
        const {warnings}=customPaint(model.document.css,theme,ext==='.drawio'?'drawio':'svg');
        if(warnings.length)emit({code:'CSS_UNMAPPED',severity:'warning',message:'Unsupported paint rules omitted: '+warnings.join(', ')});
      }
      if(verb==='render' && ext==='.drawio') autoDrawioDiagnostics(model.drawing,model.document).forEach(emit);
      if(verb==='render' && ext==='.svg') autoSvgDiagnostics(model.drawing,appearance.meta,model.document).forEach(emit);
      data=verb==='score'?summary:verb==='layout'?snapshot:exportDrawing(model.drawing,ext,scale,theme,appearance,model.document);
    }
    if(output!=='-')entries.push([output,data]);
    // Once computation is complete the supervisor lets the atomic output
    // transaction finish, even if the destination or stdout is slow.
    if(process.send && process.env.PORTOGRAPH_SUPERVISED==='1'){
      await new Promise<void>((resolve,reject)=>{
        process.once('message',value=>value==='publish'?resolve():reject(Error('Publication denied')));
        process.send!('publish');
      });
    }
    if(dir&&model&&result)await alternatives(dir,result,model,theme,appearance.meta);
    await publish(entries);
    if(output==='-') process.stdout.write(data);
    return 0;
  } catch(e) {
    if (e instanceof InputError && (e.code === GROUP_PORT_DRAWING_MISMATCH || e.code === 'INVALID_TYPE')) {
      report(json, source, { severity: 'error', code: e.code, path: e.path, message: e.message.slice(e.path.length + 2) });
      return 2;
    }
    if (e instanceof IncrementalLayoutError) {
      report(json,source,{severity:'error',code:e.code,message:e.message+' The option --allow-full permits it.'});
      return 3;
    }
    const placed=placementFailure(e);
    if(placed) {
      report(json,source,{severity:'error',...placed.diagnostic});
      return placed.status;
    }
    report(json,source,{severity:'error',code:status===2?'INPUT_ERROR':'PROCESSING_ERROR',message:e instanceof Error?e.message:String(e)});
    return status;
  }
}
