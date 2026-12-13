import type { Box, Geometry } from './types.js';
import type { InputDocument, Link } from '../schema.js';
import type { RoutePoint } from '../route/types.js';
import { overlaps, segmentHitsBox } from './label-check.js';
import { labelHitPoint, overlapPoint } from './segments.js';
import { turnPoint, COLLISION_EPSILON } from './rotated-box.js';

interface Label { id: string; kind: 'node' | 'group title' | 'port' | 'link label'; box: Box; fields: string[]; owner?: string; ends?: string[] }
interface Picture {
  /** A bus gives one entry for each trunk piece and tap, all with its id and `bus: true`. */
  links: {id:string;link:Link;points:RoutePoint[];labelBox?:Box;fallback:boolean;direct:boolean;bus?:boolean;
    /** The trunk piece that holds the bus caption; `tap`: the node of a tap piece. */
    host?:boolean;tap?:string}[];
  /** `ends`: the links and buses that end on the pill; they meet it on purpose. */
  ports: {id:string;owner:string;box:Box;ends?:string[]}[];
  dots: {id:string;link:string;owner:string;point:RoutePoint;radius:number;box:Box}[];
}
export interface PictureLabelCollision {
  code:'label-collision'; label:string; obstacle:string; message:string;
  ids:string[]; at:RoutePoint; hint:string;
}
/** The single label-collision list for check and render. Duplicated symptoms share one object pair. */
export function pictureLabelCollisions(input: InputDocument, geometry: Geometry, picture: Picture): PictureLabelCollision[] {
  const byRoute=new Map(picture.links.map(l=>[l.id,l]));
  const linkField=(id:string,label=false)=>byRoute.get(id)?.bus?`buses.${id} (${label?'@fraction, ':''}trunk channels or tap sides)`:`links.${id} (${label?'@fraction, ':''}${byRoute.get(id)?.fallback?'replace auto with a coarse route':byRoute.get(id)?.direct?'sides or coarse route':'sides or via'})`;
  const labels:Label[]=[
    ...geometry.nodes.map(n=>({kind:'node' as const,id:n.id,owner:n.id,box:n.label.box,fields:[`nodes.${n.id}`]})),
    ...geometry.nodes.flatMap(n=>n.description?[{kind:'node' as const,id:n.id,owner:n.id,box:n.description.box,fields:[`nodes.${n.id}`]}]:[]),
    ...geometry.groups.map(g=>({kind:'group title' as const,id:g.id,box:g.label.box,fields:[`groups.${g.id} (title anchor)`]})),
    ...picture.ports.map(p=>({kind:'port' as const,id:p.id,owner:p.owner,box:p.box,ends:p.ends??[],fields:[`ports.${p.owner} (order or side)`]})),
    ...picture.links.flatMap(l=>l.labelBox?[{kind:'link label' as const,id:l.id,box:l.labelBox,fields:[linkField(l.id,true)]}]:[]),
  ];
  const through=new Set<string>();
  for(const route of picture.links)for(const node of geometry.nodes)if(route.points.slice(1).some((p,i)=>segmentHitsBox(route.points[i]!,p,node.box)))through.add(route.id+'\0'+node.id);
  const result:PictureLabelCollision[]=[],reported=new Set<string>();
  const report=(label:Label,id:string,obstacle:string,at:RoutePoint,fields:string[],description:string)=>{
    const pair=[label.id,id].sort().join('\0');if(reported.has(pair))return;reported.add(pair);
    const hint=`Edit ${[...new Set([...label.fields,...fields])].join(' or ')}.`;
    result.push({code:'label-collision',label:label.id,obstacle,ids:[label.id,id],at,hint,message:`label-collision: ${description}; ${hint}`});
  };
  // Check a link caption against the full node body, not just its text.
  for(const label of labels.filter(l=>l.kind==='link label'))for(const node of geometry.nodes)if(overlaps(label.box,node.box))
    report(label,node.id,`node ${node.id}`,overlapPoint(label.box,node.box),[`nodes.${node.id}`],`link ${label.id} label overlaps node ${node.id}`);
  for(const [i,label] of labels.entries())for(const other of labels.slice(0,i))if(overlaps(label.box,other.box))
    report(label,other.id,`${other.kind} ${other.id}`,overlapPoint(label.box,other.box),other.fields,`${label.kind} ${label.id} overlaps ${other.kind} ${other.id}`);
  for(const label of labels)for(const route of picture.links){
    // A caption may run along its own line; for a bus only along the trunk piece that holds it, so a hidden junction
    // or tap is reported.
    if(label.kind==='link label'&&label.id===route.id&&(!route.bus||route.host))continue;
    if(label.ends?.includes(route.id))continue;
    if(label.owner&&through.has(route.id+'\0'+label.owner))continue;
    const i=route.points.findIndex((p,j)=>j>0&&segmentHitsBox(route.points[j-1]!,p,label.box));
    const what=route.tap?`The tap of bus ${route.id} at node ${route.tap}`:route.bus?`Bus ${route.id}`:`Link ${route.id}`;
    if(i>0)report(label,route.tap??route.id,route.tap?`tap ${route.id}:${route.tap}`:`link ${route.id}`,labelHitPoint({a:route.points[i-1]!,b:route.points[i]!},label.box),route.id===label.id?[]:[linkField(route.id)],`${what} crosses ${label.kind} ${label.id}`);
  }
  // A named port pill intentionally meets its endpoint. Captions and group titles must leave dots visible.
  for(const label of labels.filter(l=>l.kind==='link label'||l.kind==='group title'))for(const dot of picture.dots){
    const p=turnPoint(dot.point,[label.box.x+label.box.w/2,label.box.y+label.box.h/2],-(label.box.rotation??0));
    const dx=p[0]-Math.max(label.box.x,Math.min(p[0],label.box.x+label.box.w));
    const dy=p[1]-Math.max(label.box.y,Math.min(p[1],label.box.y+label.box.h));
    if(Math.hypot(dx,dy)<dot.radius-COLLISION_EPSILON)report(label,dot.id,`dot ${dot.id}`,dot.point,[linkField(dot.link)],`${label.kind} ${label.id} covers dot ${dot.id}`);
  }
  return result;
}
