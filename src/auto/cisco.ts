import type { Rect } from './types.js';

/** The Cisco badge includes its background. For clouds use the editor's
 * solid silhouette over a separate tile, as in Portograph 0.5.1. */
export function ciscoBadge(key:string,tile:Rect,fill:string,glyph:string) {
  if(!['router','server','switch','cloud'].includes(key)) return;
  const cloud=key==='cloud';
  const w=cloud ? tile.w*0.75 : tile.w;
  const h=w*(cloud ? 30/50 : key==='server' ? 50/64 : 1);
  return {
    box:{x:tile.x+(tile.w-w)/2,y:tile.y+(tile.h-h)/2,w,h},
    backdrop:cloud ? {rounded:1,fillColor:fill,strokeColor:'none'} : undefined,
    shape:{shape:cloud?'cloud':'mxgraph.cisco19.rect',
      prIcon:cloud?undefined:key==='switch'?'l2_switch':key,
      fillColor:cloud?glyph:fill,strokeColor:cloud?'none':glyph,
      sketch:0,aspect:'fixed',points:'[]'},
  };
}
