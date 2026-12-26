import type { InputDocument } from '../schema.js';
import { measureText } from '../text/index.js';
import { LEGEND_STYLE as S } from '../geometry/style.js';
import { sheetPaint } from './paint.js';
import { legendClasses } from '../class-style.js';
import { resolveNodeIcon } from '../node-style.js';
import { iconPath } from './icons.js';
import { NETWORK_PORT_ROLES, NETWORK_PORT_STATUS } from './network-theme.js';
export interface LegendEntry { key:string; kind:'node'|'port'|'link'|'bus'; value?:string; icon?:string; label:string; x:number; y:number; w:number }
const STATUS_TOKENS=new Set(NETWORK_PORT_STATUS.map(([name])=>name));
/**
 * Port classes as in the older tool: one entry for each role token of a port class (a token that is not a status
 * such as admin-down), known roles in profile order first. A port without a class
 * has no entry.
 */
function portRoleEntries(input: InputDocument, shown: ReturnType<typeof legendClasses>): LegendEntry[] {
  const seen:string[]=[];
  for(const owner of [...Object.values(input.nodes), ...Object.values(input.groups)])for(const port of owner.ports ?? [])for(const token of (shown(port.class)??'').split(/\s+/))
    if(token&&!STATUS_TOKENS.has(token)&&!seen.includes(token))seen.push(token);
  const order=(t:string)=>{const i=NETWORK_PORT_ROLES.findIndex(([name])=>name===t);return i<0?NETWORK_PORT_ROLES.length:i;};
  // Group declarations have no order. Keep the existing node legend on old sheets.
  const framed = Object.values(input.groups).some(g => g.ports?.length);
  return [...seen].sort((a,b)=>order(a)-order(b)||(framed ? (a < b ? -1 : a > b ? 1 : 0) : seen.indexOf(a)-seen.indexOf(b)))
    .map(role=>({key:`port:${encodeURIComponent(role)}`,kind:'port' as const,value:role,label:titleCase(role),x:0,y:0,w:0}));
}
const NODE_NAMES:Record<string,string>={provider:'Provider',router:'Router',tbr:'Transit border router',rr:'Route reflector'};
const LINK_NAMES:Record<string,string>={dotted:'Dotted link',dashed:'Dashed link',signal:'Signal link'};
const titleCase=(text:string)=>text.replace(/[-_]+/g,' ').replace(/\b\w/g,c=>c.toUpperCase());
/** Input has no class-label table. Known profile names take precedence over title-cased class names. */
/** `buses`: one legend line for each bus, with its short label and the full sentence, in the style of its line. */
export function makeLegend(input: InputDocument, width:number, top:number, buses:{id:string;link:{class?:string};legend:string}[]=[]) {
  const entries:LegendEntry[]=[],paint=sheetPaint(input),shown=legendClasses(input);
  // One candidate for each class string and, for nodes, each icon that a node of that class really shows (explicit
  // icons included). Candidates with the same paint and icon share one entry. A key tags an absent class with an empty
  // class part, so a class named "default" has its own key.
  const key=(kind:string,value:string|undefined,variant?:string)=>`${kind}:${value===undefined?'':encodeURIComponent(value)}${variant===undefined?'':`@${encodeURIComponent(variant)}`}`;
  for(const kind of ['node','link'] as const){
    if(kind==='link')entries.push(...portRoleEntries(input,shown));
    const candidates:{value?:string;icon?:string}[]=[];
    if(kind==='node')for(const n of Object.values(input.nodes))candidates.push({value:shown(n.class)?.trim()||undefined,icon:resolveNodeIcon(n)});
    else for(const l of input.links)candidates.push({value:shown(l.class)?.trim()||undefined});
    const unique=[...new Map(candidates.map(c=>[JSON.stringify([c.value??null,c.icon??null]),c])).values()]
      .sort((a,b)=>a.value===b.value?(a.icon??'').localeCompare(b.icon??''):a.value===undefined?1:b.value===undefined?-1:a.value<b.value?-1:1);
    const variants=new Map<string|undefined,number>();
    for(const c of unique)variants.set(c.value,(variants.get(c.value)??0)+1);
    const merged=new Map<string,LegendEntry>();
    for(const {value,icon} of unique){
      const label=value?(kind==='node'?NODE_NAMES[value]:LINK_NAMES[value])??titleCase(value):`Default ${kind}`;
      // The drawn glyph, not the icon name: two unknown names draw one star.
      const signature=JSON.stringify([kind,kind==='node'?paint.node(value):paint.link(value),icon===undefined?null:iconPath(icon)]);
      const previous=merged.get(signature);
      if(previous){if(!previous.label.split(', ').includes(label))previous.label+=`, ${label}`;continue;}
      const entry:LegendEntry={key:key(kind,value,variants.get(value)!>1?icon??'':undefined),kind,value,icon,label,x:0,y:0,w:0};
      merged.set(signature,entry);entries.push(entry);
    }
  }
  // Buses in code-unit order of their ids, as the canonical layout file writes them: the order of the buses in a
  // layout file does not move the legend.
  for(const b of [...buses].sort((x,y)=>x.id<y.id?-1:x.id>y.id?1:0))entries.push({key:`bus:${encodeURIComponent(b.id)}`,kind:'bus',value:b.link.class?.trim()||undefined,label:b.legend,x:0,y:0,w:0});
  if(!entries.length)return undefined;
  // A legend line is one line: a line break in a name (a node label in a bus sentence) becomes a space.
  for(const entry of entries)entry.label=entry.label.replace(/\s*[\r\n]+\s*/g,' ');
  for(const entry of entries)entry.w=Math.ceil(measureText(entry.label,{fontSize:S.fontSize}).width)+S.swatch+S.labelGap;
  const canvasWidth=Math.max(width,...entries.map(e=>e.w+2*S.margin));
  let x:number=S.margin,y=top+S.margin;
  for(const entry of entries){
    if(x>S.margin&&x+entry.w>canvasWidth-S.margin){x=S.margin;y+=S.rowStep;}
    entry.x=x;entry.y=y;x+=entry.w+S.entryGap;
  }
  return {entries,width:canvasWidth,height:y+S.swatch+S.margin};
}
