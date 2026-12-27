import type { Box, Geometry } from './types.js';
import type { InputDocument, Link } from '../schema.js';
import type { Side } from '../layout-file/types.js';
import type { RoutePoint } from '../route/types.js';
import { overlaps, segmentHitsBox } from './label-check.js';
import { endpointPort } from '../layout-file/ends.js';
import { pillExit } from './port-box.js';
import { inBox, labelHitPoint, overlapPoint, sides } from './segments.js';
import { turnPoint, COLLISION_EPSILON } from './rotated-box.js';

interface Label { id: string; kind: 'node' | 'group title' | 'port' | 'link label'; box: Box; fields: string[]; owner?: string; side?: Side }
interface Picture {
  /** A bus gives one entry for each trunk piece and tap, all with its id and `bus: true`. */
  links: {id:string;link:Link;points:RoutePoint[];labelBox?:Box;fallback:boolean;direct:boolean;bus?:boolean;
    /** The trunk piece that holds the bus caption; `tap`: the node of a tap piece. */
    host?:boolean;tap?:string;tapPort?:string | undefined}[];
  ports: {id:string;owner:string;box:Box;side:Side}[];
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
    ...picture.ports.map(p=>({kind:'port' as const,id:p.id,owner:p.owner,box:p.box,side:p.side,fields:[`ports.${p.owner} (order or side)`]})),
    ...picture.links.flatMap(l=>l.labelBox?[{kind:'link label' as const,id:l.id,box:l.labelBox,fields:[linkField(l.id,true)]}]:[]),
  ];
  const bodies = new Map(geometry.nodes.map(n => [n.id, n.box]));
  const through=new Set<string>();
  for(const route of picture.links)for(const node of geometry.nodes)if(route.points.slice(1).some((p,i)=>segmentHitsBox(route.points[i]!,p,node.box)))through.add(route.id+'\0'+node.id);
  const result:PictureLabelCollision[]=[],reported=new Set<string>();
  const report=(label:Label,id:string,obstacle:string,at:RoutePoint,fields:string[],description:string)=>{
    const pair=[label.id,id].sort().join('\0');if(reported.has(pair))return;reported.add(pair);
    const hint=`Edit ${[...new Set([...label.fields,...fields])].join(' or ')}.`;
    result.push({code:'label-collision',label:label.id,obstacle,ids:[label.id,id],at,hint,message:`label-collision: ${description}; ${hint}`});
  };
  // The frame may pass beneath its own port. The other three sides
  // and every foreign frame line must stay clear of the name.
  for (const label of labels) if (label.kind === 'port' && input.groups[label.owner!]) {
    for (const group of geometry.groups) {
      for (const [index, side] of sides(group.box).entries()) {
        const { a, b } = side;
        if (group.id === label.owner && 'NESW'[index] === label.side) continue;
        if (segmentHitsBox(a,b,label.box)) report(label, group.id, `frame ${group.id}`, labelHitPoint(side,label.box),
          [`groups.${group.id}`], `port ${label.id} crosses frame ${group.id}`);
      }
    }
    for (const node of geometry.nodes) if (overlaps(label.box, node.box))
      report(label,node.id,`node ${node.id}`,overlapPoint(label.box,node.box),[`nodes.${node.id}`],`port ${label.id} overlaps node ${node.id}`);
  }
  // Check a link caption against the full node body, not just its text.
  for(const label of labels.filter(l=>l.kind==='link label'))for(const node of geometry.nodes)if(overlaps(label.box,node.box))
    report(label,node.id,`node ${node.id}`,overlapPoint(label.box,node.box),[`nodes.${node.id}`],`link ${label.id} label overlaps node ${node.id}`);
  for(const [i,label] of labels.entries())for(const other of labels.slice(0,i))if(overlaps(label.box,other.box))
    report(label,other.id,`${other.kind} ${other.id}`,overlapPoint(label.box,other.box),other.fields,`${label.kind} ${label.id} overlaps ${other.kind} ${other.id}`);
  for(const label of labels)for(const route of picture.links){
    // A caption may run along its own line; for a bus only along the trunk piece that holds it, so a hidden junction
    // or tap is reported.
    if(label.kind==='link label'&&label.id===route.id&&(!route.bus||route.host))continue;
    if(label.kind === 'node' && through.has(route.id+'\0'+label.owner))continue;
    // An offset endpoint inside its pill still hides the stub. Attachment
    // checks report the offset. Another tap of this bus, or even
    // the same wire returning through the name, is a collision.
    let first = 0, last = route.points.length;
    if (label.kind === 'port') {
      const start = route.bus ? route.tapPort : endpointPort(route.link.from);
      const end = route.bus ? undefined : endpointPort(route.link.to);
      const attachedStart = start === label.id, attachedEnd = end === label.id;
      const insideStart = attachedStart && inBox(route.points[0]!, label.box);
      const insideEnd = attachedEnd && inBox(route.points.at(-1)!, label.box);
      // A fallback endpoint outside its own node pill already misses its
      // attachment. The port check reports it even if the displaced lead
      // later cuts the box. A route seated in the pill can still return to it.
      if (route.fallback && bodies.has(label.owner!) && ((attachedStart && !insideStart) || (attachedEnd && !insideEnd))) continue;
      if (insideStart) first = pillExit(route.points, label.box, true)?.segment ?? first;
      if (insideEnd) last = pillExit(route.points, label.box, false)?.segment ?? last;
    }
    // A foreign segment already reported through a node is one obstruction,
    // even if it also cuts a pill. Never exempt another segment of the wire.
    const body = label.kind === 'port' && !first && last === route.points.length ? bodies.get(label.owner!) : undefined;
    const i=route.points.findIndex((p,j)=>j>first && j<last && segmentHitsBox(route.points[j-1]!,p,label.box)
      && !(body && segmentHitsBox(route.points[j-1]!,p,body)));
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
