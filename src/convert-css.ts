import type {ClassStyle, LineStyle} from './schema.js';
import type {DroppedField} from './convert.js';
const PATTERNS: Record<string, LineStyle> = {'none':'solid','1 3':'dotted','2 3':'short-dashed','4 4':'dashed','6 4':'long-dashed'};
/**
 * The CSS text without comments, and a mask of the same length in which each character of a quoted string or an escape
 * is `x`. Braces and semicolons in the mask are structure; in the text they can be content.
 */
function lex(source: string): {text: string; mask: string} {
  let text='',mask='',quote='';
  for(let i=0;i<source.length;i++){
    const c=source[i]!;
    if(c==='\\'){const pair=source.slice(i,i+2);text+=pair;mask+='x'.repeat(pair.length);i++;continue;}
    if(quote){text+=c;mask+='x';if(c===quote)quote='';continue;}
    if(c==='"'||c==="'"){quote=c;text+=c;mask+='x';continue;}
    if(c==='/'&&source[i+1]==='*'){const end=source.indexOf('*/',i+2);i=end<0?source.length:end+1;text+=' ';mask+=' ';continue;}
    text+=c;mask+=c;
  }
  return {text,mask};
}
/** Import only flat .link-line.<class> rules and a small exact dash vocabulary. Never evaluate CSS. */
export function convertLineCss(value: unknown): {classes: Record<string,ClassStyle>; dropped: DroppedField[]} {
  const classes: Record<string,ClassStyle>={}, dropped:DroppedField[]=[];
  const drop=(path:string)=>dropped.push({path,reason:'Unsupported CSS removed; only flat .link-line.<class> stroke-dasharray rules with supported patterns are kept'});
  if(typeof value!=='string'){drop('$.css');return {classes,dropped};}
  const {text:css,mask}=lex(value);
  let start=0,index=0;
  while(start<css.length){
    if(!css.slice(start).trim())break;
    const open=mask.indexOf('{',start),path=`$.css.rules[${index++}]`;
    // A top-level statement such as `@layer base;` ends at its semicolon; the next rule starts after it.
    const semicolon=mask.indexOf(';',start);
    if(semicolon>=0&&(open<0||semicolon<open)){drop(path);start=semicolon+1;continue;}
    if(open<0){drop(path);break;}
    let depth=1,end=open+1;
    while(end<css.length&&depth){if(mask[end]==='{')depth++;if(mask[end]==='}')depth--;end++;}
    if(depth){drop(path);break;}
    const selector=css.slice(start,open).trim(),body=css.slice(open+1,end-1),bodyMask=mask.slice(open+1,end-1);start=end;
    const match=/^\.link-line\.([A-Za-z][A-Za-z0-9_-]*)$/.exec(selector);
    if(!match||/[{}]/.test(bodyMask)){drop(path);continue;}
    let from=0;
    const declarations:string[]=[];
    for(let i=0;i<=bodyMask.length;i++)if(i===bodyMask.length||bodyMask[i]===';'){declarations.push(body.slice(from,i));from=i+1;}
    for(const [i,declaration] of declarations.entries()){
      if(!declaration.trim())continue;
      const dash=/^\s*stroke-dasharray\s*:\s*(none|\d+(?:[\s,]+\d+)*)\s*$/i.exec(declaration);
      const pattern=dash?.[1]!.toLowerCase().trim().replace(/[\s,]+/g,' ');
      const line=pattern===undefined?undefined:PATTERNS[pattern];
      if(!line){drop(`${path}.declarations[${i}]`);continue;}
      // Moving a repeated key to the end preserves the precedence of the last supported rule.
      delete classes[match[1]!];classes[match[1]!]={line};
    }
  }
  if(!Object.keys(classes).length && dropped.length)drop('$.css');
  return {classes,dropped};
}
