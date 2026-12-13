import { describe, expect, it } from 'vitest';
import { evaluate, makeNetwork, parseTopology, renderAutoSvg, restoreAutoLayout, saveAutoLayout } from '../src/index.js';
import { directCables, openChannel } from '../src/auto/direct.js';
import { compose } from '../src/auto/evaluate.js';
import { center, placeScene } from '../src/auto/place.js';
import { orientGroups } from '../src/auto/orient.js';
import { refine } from '../src/auto/refine.js';

describe('crossing reduction', () => {
  it('moves anonymous ends to untangle a fan without moving devices or switching links', () => {
    const doc=parseTopology('nodes: {hub: [], left: [], right: []}\nlinks: [[hub,left],[hub,right]]');
    const net=makeNetwork(doc);
    const scene=placeScene(net,n=>Object.fromEntries(n.items.map(({id,w,h},i)=>{
      const x=[0,-95,95][i]!;
      return [id,{x:x-w/2,y:i?145:0,w,h}];
    })),0);
    const [a,b]=scene.pins.filter(p=>p.owner==='hub');
    [a!.x,b!.x]=[b!.x,a!.x];
    const byId=new Map(scene.pins.map(p=>[p.id,center(p)]));
    const links=net.links.map(l=>({...l,points:[byId.get(l.from)!,byId.get(l.to)!]}));
    const before=compose(net,scene,links);
    expect(evaluate(net,before).metrics.crossings).toBe(1);
    const result=refine(before);
    const d=compose(net,result,result.links);
    expect(evaluate(net,d).errors).toEqual([]);
    expect(evaluate(net,d).metrics.crossings).toBe(0);
    expect(d.items).toEqual(before.items);
    expect(d.links.map(l=>[l.from,l.to])).toEqual(links.map(l=>[l.from,l.to]));
    expect(refine(before)).toEqual(result);
    expect(evaluate(net,before).metrics.crossings).toBe(1);
    expect(renderAutoSvg(restoreAutoLayout(doc,saveAutoLayout(doc,d)))).toBe(renderAutoSvg(d));
  });

  it('opens a shallow crossing without changing the wiring or adding a detour',()=>{
    const net=makeNetwork(parseTopology('nodes: {a: [p], b: [p], c: [p], d: [p]}\nlinks: [[a.p,d.p],[b.p,c.p]]'));
    const scene=placeScene(net,n=>Object.fromEntries(n.items.map(({id,w,h},i)=>
      [id,{x:(i%2)*1800,y:i<2?0:130,w,h}])),0);
    const before=compose(net,scene,directCables(net,scene)!);
    const widened=openChannel(net,before)!;
    const after=compose(net,widened,directCables(net,widened,true)!);
    expect(evaluate(net,before).metrics.shallowCrossings).toBe(1);
    const {errors,metrics}=evaluate(net,after);
    expect(errors).toEqual([]);
    expect(metrics.crossings).toBe(1);
    expect(metrics.shallowCrossings).toBe(0);
    expect(after.canvas.h).toBeGreaterThan(before.canvas.h);
    expect(before.items[2]!.y).toBe(130);
  });

  it('turns the contents of a nested frame toward the connected devices',()=>{
    const net=makeNetwork(parseTopology(`groups: {outer: {}, inner: {parent: outer}}
nodes: {a: {group: inner}, b: {group: inner}, c: [], d: []}
links: [[a,d],[b,c]]`));
    const rect=(x:number,y:number,w=60,h=40)=>({x,y,w,h});
    const boxes={outer:rect(0,0,350,240),inner:rect(20,50,310,160),
      a:rect(60,130),b:rect(230,130),c:rect(60,330),d:rect(230,330)};
    const oriented=orientGroups(net,structuredClone(boxes));
    expect(oriented.a!.x).toBeGreaterThan(oriented.b!.x);
    expect(oriented.outer).toEqual(boxes.outer);
    expect(oriented.inner).toEqual(boxes.inner);
  });

  it('preserves named ports and reserves label space when simplifying a cable',()=>{
    const doc=parseTopology('nodes: {a: [one], b: [two]}\nlinks: [[a.one,b.two,{label: uplink}]]');
    const net=makeNetwork(doc);
    const scene=placeScene(net,n=>Object.fromEntries(n.items.map(({id,w,h},i)=>
      [id,{x:i*360,y:0,w,h}])),1);
    const [a,b]=scene.pins.map(center);
    const l=net.links[0]!;
    const before=compose(net,scene,[{...l,points:[a!,{x:130,y:a!.y},{x:130,y:92},{x:280,y:92},{x:280,y:b!.y},b!],
      labelBox:{x:165,y:100,w:l.label!.w,h:l.label!.h}}]);
    const result=refine(before);
    const after=compose(net,result,result.links);
    expect(after.pins).toEqual(before.pins);
    expect(evaluate(net,after).errors).toEqual([]);
    expect(after.links[0]!.points).toHaveLength(2);
    expect(after.links[0]!.label!.text).toBe('uplink');
  });
});
