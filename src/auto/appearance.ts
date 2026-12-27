import { customPaint } from './custom.js';
import { onFrame } from '../attachment.js';
import { OVERLAY_CLASSES } from '../render/network-theme.js';
import { authorClass, classes, type Attributes } from '../render/xml.js';
import type { Body, Terminal, Wire } from './types.js';
import type { AutoTheme } from './snack.js';

const part=(name:string,cls?:string)=>classes(name,authorClass(cls));
export function bodyPath(b:Body, label=false) {
  const name=b.duoId?'duo':b.kind;
  return [name==='node'?'nodes':'groups',part(name,b.class),
    part(name+(label?'-label':name==='node'?'-body':'-box'),b.class)];
}
/** A port hangs on its owner: `.node` or `.group`, with the class of that owner. */
export function pinPath(t:Terminal,owner:Body,label=false) {
  const name=onFrame(owner)?'group':'node';
  return [name+'s',part(name,owner.class),'ports',part('port',t.class),part(label?'pill-label':'pill',t.class)];
}
export function wirePath(w:Wire,label=false) {
  const overlay=w.class?.split(/\s+/).some(t=>OVERLAY_CLASSES.includes(t));
  return ['links',part('link',w.class),part(label?'link-label':overlay?'link-line overlay-line':'link-line',w.class)];
}

/** Only the paint resolver supplies CSS values. Structural names and geometry
 * stay under renderer control even for untrusted YAML. */
export function svgAppearance(css:string|undefined,theme:AutoTheme) {
  const light=customPaint(css,theme,'svg');
  const media=theme==='auto' && css ? [
    ['screen and (prefers-color-scheme:dark)',customPaint(css,'dark','svg')],
    ['print',customPaint(css,'print','svg')],
  ] as const : [];
  const styles:string[]=[];
  const ids=new Map<string,number>();
  function attrs(path:string[]): Attributes {
    if(!css) return {};
    const skin=light.resolve(path);
    if(!media.length) return skin;
    const key=JSON.stringify(path);
    if(!ids.has(key)) {
      const blocks=media.map(([query,resolver])=>[query,Object.entries(resolver.resolve(path))] as const);
      const id=blocks.some(([,entries])=>entries.length)?ids.size+1:0;
      ids.set(key,id);
      for(const [query,entries] of blocks) if(entries.length) {
        const rule=entries.map(([key,v])=>key+':'+v+'!important').join(';');
        styles.push('@media '+query+'{.pg-snack [data-paint="'+id+'"]{'+rule+'}}');
      }
    }
    const id=ids.get(key);
    return id?{...skin,'data-paint':id}:skin;
  }
  return {attrs,styles};
}
export type SvgAppearance=ReturnType<typeof svgAppearance>;

export function cellAppearance(css:string|undefined,theme:AutoTheme) {
  const resolver=customPaint(css,theme,'drawio');
  return (path:string[],text=false): Attributes=>{
    if(!css) return {};
    const ink=resolver.resolve(path);
    const attrs:Attributes={};
    const opacity=ink.opacity===undefined ? 1 : Number(ink.opacity);
    if(text) {
      if(ink.fill) attrs.fontColor=ink.fill;
      if(ink.opacity || ink['fill-opacity']) attrs.textOpacity=100*opacity*Number(ink['fill-opacity']??1);
      return attrs;
    }
    if(ink.fill) attrs.fillColor=ink.fill;
    if(ink.stroke) attrs.strokeColor=ink.stroke;
    if(ink.opacity) attrs.opacity=100*opacity;
    if(ink['stroke-opacity']) attrs.strokeOpacity=100*Number(ink['stroke-opacity']);
    if(ink['fill-opacity']) attrs.fillOpacity=100*Number(ink['fill-opacity']);
    const dash=ink['stroke-dasharray'];
    if(dash) {
      attrs.dashed=dash==='none'?0:1;
      attrs.dashPattern=dash==='none'?undefined:dash;
      attrs.fixDash=1;
    }
    return attrs;
  };
}
