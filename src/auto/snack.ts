import { mixHex, washToken } from '../render/network-theme.js';
import { compactLabel } from './port-label.js';
import { cableWidth } from './strokes.js';
import { drawioColour } from '../render/drawio-colour.js';
import type { Body, Terminal, Wire } from './types.js';

/** Portograph network profile, Snack UI default brand (figma-tokens 19.0.5).
 * Columns are light, dark and print. The renderer needs no external kit. */
export type AutoTheme = 'auto' | 'light' | 'dark' | 'print' | 'classic';
type Colour = readonly [string,string,string];
const page:Colour=['#eeeff3','#1c1c24','#ffffff'];
const body:Colour=['#fdfdfd','#242430','#ffffff'];
const text:Colour=['#41424e','#e6e8ef','#000000'];
const support:Colour=['#6d707f','#aaaebd','#4d4d4d'];
const accent:Colour=['#787b8a','#8b8e9b','#5c5c5c'];
const glyph:Colour=['#ffffff',page[1],'#ffffff'];
const decor:Colour=['#dde0ea','#393a46','#e6e6e6'];
function hue(tile:Colour,wash:string) {
  const pill:Colour=[wash,mixHex(body[1],tile[1],0.12),'#f0f0f0'];
  return {tile,pill};
}
const blue=hue(['#5388d1','#749eda','#7a7a7a'],'#d6e2f4');
const violet=hue(['#aa6cc1','#b68bd5','#5c5c5c'],'#e6dcf3');
const pink=hue(['#d1668e','#db85a2','#8c8c8c'],'#f5d9e1');
const orange=hue(['#a56425','#e78940','#2e2e2e'],'#fed8b8');
const slate=hue(['#52687a','#8fa5b6','#424242'],'#dce3e8');
const classes=new Map([['provider',blue],['router',violet],['tbr',pink],['rr',orange]]);
const roles=new Map<string,Colour>([
  ['uplink',[blue.pill[0],blue.pill[1],'#d0d0d0']],
  ['downlink',[slate.pill[0],slate.pill[1],'#f7f7f7']],
  ['peer',[violet.pill[0],violet.pill[1],'#e2e2e2']],
  ['mgmt',[orange.pill[0],orange.pill[1],'#ececec']],
  ['lag',[pink.pill[0],pink.pill[1],'#bdbdbd']],
]);
const overlay:Colour=['#5388d1','#749eda','#707070'];
// Crossed strands keep a consistent colour along the whole cable.
const traces:Colour[]=[
  ['#406e9c','#89b9ef','#414141'],['#b05c31','#efa079','#686868'],
  ['#218071','#69cfbc','#505050'],['#8c558d','#da9cdc','#333333'],
  ['#907020','#e2c76e','#757575'],['#5c6086','#afb5e4','#5c5c5c'],
];

// Index zero retains the normal primary ink. Keep this palette separate
// from ordinary traces so mixed crossings need no colour assignment.
const primaryTraces:Colour[]=[text,
  ['#a44217','#ff995e','#626262'],['#00577b','#68d5ff','#292929'],
  ['#702079','#ee98ff','#767676'],['#00634d','#68e6ab','#181818'],
  ['#92415e','#ff94bb','#494949'],
];

export function parseTheme(value='auto'): AutoTheme {
  if(value==='auto'||value==='light'||value==='dark'||value==='print'||value==='classic')return value;
  throw Error('Expected --theme auto, light, dark, print or classic');
}

export function paint(theme:AutoTheme, target:'svg'|'drawio'|'png') {
  const classic=theme==='classic';
  // draw.io gets a pair for every colour: the two modes for auto, one colour twice for a fixed theme.
  const fixed=(v:string)=>target==='drawio'?drawioColour(v):v;
  const colour=(c:Colour)=>theme==='auto'&&target==='drawio'?drawioColour(c[0],c[1]):
    fixed(c[theme==='dark'?1:theme==='print'?2:0]);
  const kind=(b:Body)=>classes.get(washToken(b.class)??'')??slate;
  const background=classic?fixed('#ffffff'):colour(page);
  const title=classic?fixed('#1d2b33'):colour(text);
  const border=colour(accent);
  const mesh=classic?fixed('#425e99'):colour(overlay);
  return {
    classic,background,title,mesh,secondary:colour(support),
    glyph:colour(glyph),
    tile:(b:Body)=>colour(kind(b).tile),
    label:classic?fixed('#304450'):title,
    // A cable label stands on the page, on a frame or on a node. Its chip differs from
    // all three fills, so it is as visible inside a frame as it is on the page.
    chip:classic?fixed('#d6e0e5'):colour(decor),
    box(group:boolean,depth:number) {
      const fills=['#f3f6f7','#e9eff1','#e0e8eb'];
      return {
        fill:classic?fixed(group?fills[Math.min(depth,2)]!:'#ffffff'):colour(body),
        stroke:classic?fixed(group?'#aebcc4':'#4f6470'):border,
        radius:classic?(group?6:3):8, width:group?1:1.25,
      };
    },
    pin(t:Terminal,owner:Body) {
      const tokens=new Set(t.class?.split(/\s+/));
      let fill=colour(kind(owner).pill),stroke=border,ink=title;
      let dash:string|undefined,opacity:number|undefined;
      if(classic){
        fill=fixed(t.active?'#10594f':'#ffffff');
        stroke=fixed(t.active?'#083e38':'#82949e');
        ink=fixed(t.active?'#ffffff':'#435966');
      }else if(t.kind!=='named'){
        fill=t.active?colour(kind(owner).tile):colour(body);
        stroke=t.active?fill:border;
      }else{
        for(const [role,h] of roles)if(tokens.has(role))fill=colour(h);
        // Keep class and role colours on spare ports. Only an explicit
        // unused status fades them. Retain the old treatment on replay
        // of a label that is not compact.
        if(tokens.has('loopback'))fill=colour(body);
        if(!t.active && !compactLabel(t)){fill=colour(body);ink=colour(support);}
        if(tokens.has('up')||tokens.has('degraded'))stroke=title;
        if(tokens.has('degraded')&&theme==='print')dash='3 1';
        if(tokens.has('down')||tokens.has('admin-down'))dash='2 2';
        if(tokens.has('admin-down')){fill=colour(decor);ink=title;}
        if(tokens.has('unused'))opacity=0.45;
      }
      return {fill,stroke,text:ink,dash,opacity,radius:classic?0:2};
    },
    cable(w:Wire){
      const trace=traces[w.trace??-1];
      const logical=w.class?.split(/\s+/).some(t=>['flow','sync','signal'].includes(t));
      const primary=primaryTraces[w.trace??0]??text;
      const stroke=w.primary?(classic && primary===text?fixed('#22384a'):colour(primary)):trace?colour(trace):
        classic?fixed('#7f939e'):logical?mesh:border;
      const dash=w.solid ? 'none' : logical && theme==='print' && !w.dash ? '8 2 2 2' : w.dash;
      return {stroke,width:cableWidth(w.primary),dash};
    },
  };
}

export type Paint=ReturnType<typeof paint>;

// Attribute selectors leave an explicit light fallback for static SVG readers.
export function mediaStyles(compact = false) {
  // The page colour is the root background, not a fill: the background rule below changes it.
  const colours=[body,support,accent,glyph,decor,...traces,...primaryTraces,
    ...[blue,violet,pink,orange,slate].flatMap(h=>[h.tile,h.pill])];
  const rules=(mode:1|2)=>colours.map(c=>
    '.pg-snack [fill="'+c[0]+'"]{fill:'+c[mode]+'}.pg-snack [stroke="'+c[0]+'"]{stroke:'+c[mode]+'}').join('');
  const port='.pg-snack .pg-port'+(compact?'':'[data-active="true"]')+':not([data-class~="admin-down"]):not([data-class~="loopback"])';
  const printRoles=Array.from(roles,([role,h])=>port+'[data-class~="'+role+'"] rect{fill:'+h[2]+'}').join('');
  const printOverlays=['flow','sync','signal'].map(name=>
    '.pg-snack .pg-cable[data-class~="'+name+'"]:not([stroke-dasharray]){stroke-dasharray:8 2 2 2}').join('');
  // The provider tile and logical overlays share light blue but print
  // in different greys. Scope the override to connectors and bus glyphs.
  const printMesh='.pg-snack .pg-mesh [fill="'+overlay[0]+'"]{fill:'+overlay[2]+'}'+
    '.pg-snack .pg-cable[stroke="'+overlay[0]+'"]{stroke:'+overlay[2]+'}';
  // The root style attribute holds the light background; a rule beats it only with !important. :where() keeps the
  // specificity at zero, so a host page rule with !important still wins in every scheme.
  const background=(mode:1|2)=>':where(svg.pg-snack){background:'+page[mode]+'!important}';
  return '@media screen and (prefers-color-scheme:dark){'+background(1)+rules(1)+'}@media print{'+background(2)+rules(2)+printMesh+printRoles+
    '.pg-snack .pg-port[data-class~="degraded"] rect:not([stroke-dasharray]){stroke-dasharray:3 1}'+printOverlays+'}';
}
