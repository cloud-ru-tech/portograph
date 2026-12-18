import { wrapNodeLabel } from '../text/node-label.js';
import type {Node,NodeContentStyle} from '../schema.js';
import {resolveNodeIcon} from '../node-style.js';
import type {GeometryStyle} from './style.js';
import {estimateText, type TextMeasure} from './measure.js';
import type {Box} from './types.js';

export function measureNodeContent(node:Node,id:string,style:GeometryStyle,measure:TextMeasure,arrangement:NodeContentStyle='stacked',columns?:number) {
  // The default box rounds outward. Wrap on unrounded advances before that step.
  const width = measure === estimateText ? undefined : (text: string) => measure(text, style.nodeFont).width;
  const label=wrapNodeLabel(node.label??id,style.nodeFont,columns,width);
  const name=measure(label,style.nodeFont);
  const description=node.description?measure(node.description,style.descriptionFont):undefined;
  const iconName=resolveNodeIcon(node), iconSize=iconName?Math.max(1,style.iconSize-8):0;
  const textWidth=Math.max(name.width,description?.width??0);
  const textHeight=name.height+(description?style.descriptionGap+description.height:0);
  const iconBand=iconName?(arrangement==='card'?iconSize+style.iconGap:style.iconSize):0;
  return {label,name,description,iconName,iconSize,textWidth,textHeight,arrangement,
    width:arrangement==='card'?textWidth+iconBand:Math.max(textWidth,iconSize),
    height:arrangement==='card'?Math.max(textHeight,iconSize):textHeight+iconBand};
}
export function placeNodeContent(content:ReturnType<typeof measureNodeContent>,area:Box,style:GeometryStyle) {
  const card=content.arrangement==='card';
  const x=area.x+(area.w-content.width)/2,y=area.y+(area.h-content.height)/2;
  const textX=card?x+(content.iconName?content.iconSize+style.iconGap:0):area.x+(area.w-content.textWidth)/2;
  const textY=card?area.y+(area.h-content.textHeight)/2:y+(content.iconName?style.iconSize:0);
  const textBox=(width:number,height:number,at:number):Box=>({x:card?textX:textX+(content.textWidth-width)/2,y:at,w:width,h:height});
  return {label:textBox(content.name.width,content.name.height,textY),
    description:content.description?textBox(content.description.width,content.description.height,textY+content.name.height+style.descriptionGap):undefined,
    icon:content.iconName?{x:card?x:area.x+(area.w-content.iconSize)/2,y:card?area.y+(area.h-content.iconSize)/2:y,w:content.iconSize,h:content.iconSize}:undefined,
    textAlign:card?'start' as const:'middle' as const};
}
