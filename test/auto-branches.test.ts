import { describe, expect, it } from 'vitest';
import {
  autoLayout, evaluate, makeNetwork, parseTopology, renderAutoSvg, restoreAutoLayout, saveAutoLayout,
} from '../src/index.js';
import { branchPlacement } from '../src/auto/branches.js';
import { center } from '../src/auto/place.js';
import type { Placement } from '../src/auto/types.js';

describe('branch and ring trials',()=>{
  it('folds a ring in cycle order including parallel links and a disconnected component',()=>{
    const doc=parseTopology(`nodes: {a: [], c: [], b: [], f: [], d: [], e: [], x: [], y: []}
links: [[a,b],[b,c],[c,d],[d,e],[e,f],[f,a],[a,b],[x,y]]`);
    const net=makeNetwork(doc);
    const place=branchPlacement(net)!;
    for(const i of [0,1]){
      const boxes=place(net,i);
      const positions=['a','b','c','d','e','f'].map(id=>center(boxes[id]!));
      const axis=i?'x':'y',other=i?'y':'x';
      expect(new Set(positions.map(p=>p[other])).size).toBe(2);
      expect(positions[0]![axis]).toBe(positions[5]![axis]);
      expect(positions[2]![axis]).toBe(positions[3]![axis]);
      expect(boxes).toEqual(place(net,i));
    }
    const {recommended,alternatives}=autoLayout(doc);
    const candidate=[recommended,...alternatives].find(c=>c.strategy==='branches')!;
    expect(candidate.drawing.links).toHaveLength(8);
    expect(evaluate(net,candidate.drawing).errors).toEqual([]);
  });

  it('packs repeated nested branches from the outside contact inwards on either axis',()=>{
    const doc=parseTopology(`groups: {outer: {}, red: {parent: outer}, blue: {parent: outer}}
nodes:
  gateway: {group: outer}
  a: {group: red}
  b: {group: red}
  c: {group: red}
  d: {group: blue}
  e: {group: blue}
  f: {group: blue}
links: [[gateway,a],[gateway,d],[a,b],[a,c],[d,e],[d,f]]`);
    const net=makeNetwork(doc);
    const place=branchPlacement(net)!;
    for (const i of [0,1]) {
      const boxes:Placement=place(net,i);
      const delta=(id:string,parent:string)=>({
        x:boxes[id]!.x-boxes[parent]!.x,
        y:boxes[id]!.y-boxes[parent]!.y,
      });
      expect(delta('a','red')).toEqual(delta('d','blue'));
      expect(delta('b','red')).toEqual(delta('e','blue'));
      const axis=i?'x':'y';
      expect(boxes.gateway![axis]).toBeLessThan(boxes.a![axis]);
      expect(boxes.a![axis]).toBeLessThan(boxes.b![axis]);
    }
    const {recommended,alternatives}=autoLayout(doc);
    for(const c of [recommended,...alternatives]){
      expect(evaluate(net,c.drawing).errors).toEqual([]);
      expect(renderAutoSvg(restoreAutoLayout(doc,saveAutoLayout(doc,c.drawing)))).toBe(renderAutoSvg(c.drawing));
    }
  });

  it('retains the original when simplifying a clear route between frames',()=>{
    const doc=parseTopology(`groups: {west: {}, east: {}}
nodes:
  a: {group: west}
  b: {group: west}
  c: {group: east}
  d: {group: east}
links: [[a,c],[b,c],[b,d]]`);
    const {recommended,alternatives}=autoLayout(doc);
    const all=[recommended,...alternatives];
    const shorter=all.find(c=>c.shortened)!;
    const original=all.find(c=>c.engine===shorter.engine && c.variant===shorter.variant && !c.shortened)!;
    expect(shorter.metrics.crossings).toBe(0);
    expect(shorter.metrics.bends).toBeLessThan(original.metrics.bends);
    expect(shorter.metrics.length).toBeLessThanOrEqual(original.metrics.length);
  });
});
