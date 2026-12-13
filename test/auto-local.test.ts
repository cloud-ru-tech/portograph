import { describe, expect, it } from 'vitest';
import { autoLayout, evaluate, makeNetwork, parseTopology, renderAutoDrawio, renderAutoSvg,
  restoreAutoLayout, saveAutoLayout } from '../src/index.js';
import { compose } from '../src/auto/evaluate.js';
import { bankMoves } from '../src/auto/banks.js';
import { improvePlacement, straightRuns } from '../src/auto/local.js';
import { center, placeScene } from '../src/auto/place.js';
import type { Face, Network, Scene } from '../src/auto/types.js';

function setup(source:string, positions: [number,number][], sides: Face[]) {
  const doc=parseTopology(source), net=makeNetwork(doc);
  const scene=placeScene(net,n=>Object.fromEntries(n.items.map(({id,w,h},i)=>{
    const [x,y]=positions[i]!;
    return [id,{x:x-w/2,y:y-h/2,w,h}];
  })),0,false,undefined,new Map(net.pins.map((p,i)=>[p.id,{side:sides[i]!,order:i}])));
  return {doc,net,scene};
}

function direct(net:Network,scene:Scene) {
  const ends=new Map(scene.pins.map(p=>[p.id,center(p)]));
  return compose(net,scene,net.links.map(l=>({...l,points:[ends.get(l.from)!,ends.get(l.to)!]})));
}

describe('local placement with checked routes',()=>{
  it.each([true,false])('aligns tightly packed port banks on both axes (across=%s)',across=>{
    const {doc,net,scene}=setup('nodes: {a: [p,q,r], b: [p,q,r]}\nlinks: [[a.p,b.p],[b.q,a.q],[a.r,b.r]]',
      across?[[0,0],[520,88]]:[[0,0],[88,520]],across?['E','E','E','W','W','W']:['S','S','S','N','N','N']);
    const drawing=direct(net,scene), seed={drawing,...evaluate(net,drawing)};
    expect(seed.errors).toEqual([]);
    const original=structuredClone(drawing);
    const result=improvePlacement(net,seed)!;
    expect(result.actions).toContain('bank');
    expect(straightRuns(result.drawing)).toBe(3);
    expect(result.metrics.area).toBe(seed.metrics.area);
    expect(result.metrics.crossings).toBe(0);
    expect(result.drawing.links.map(l=>[l.from,l.to])).toEqual(net.links.map(l=>[l.from,l.to]));
    expect(drawing).toEqual(original);
    const restored=restoreAutoLayout(doc,saveAutoLayout(doc,result.drawing));
    expect(renderAutoDrawio(restored)).toEqual(renderAutoDrawio(result.drawing));
    expect(renderAutoSvg(restored)).toEqual(renderAutoSvg(result.drawing));
  });

  it('does not pull an unrelated port through a moving run',()=>{
    const {net,scene}=setup('nodes: {a: [p,q,r], b: [p,q,r], c: [p,q]}\nlinks: [[a.p,b.p],[a.r,b.r],[a.q,c.p],[b.q,c.q]]',
      [[0,0],[500,84],[230,300]],['E','E','E','W','W','W','N','N']);
    expect([...bankMoves(direct(net,scene))]).toEqual([]);
  });

  it('can extend a frame into a free gap but stops at a neighbouring frame',()=>{
    const links='links: [[a.p,b.p],[b.q,a.q],[a.r,b.r]]';
    const {scene}=setup('nodes: {a: [p,q,r], b: [p,q,r]}\n'+links,
      [[0,0],[520,110]],['E','E','E','W','W','W']);
    const doc=parseTopology('groups: {rack: {}, next: {}}\nnodes: {a: {group: rack, ports: [p,q,r]}, b: [p,q,r]}\n'+links);
    const net=makeNetwork(doc);
    scene.items.find(o=>o.id==='a')!.parent='rack';
    for(const g of net.items.filter(o=>o.kind==='group')) {
      const y=g.id==='rack'?-90:190;
      scene.items.push({...g,x:-100,y,w:200,h:140,titleBox:{x:-40,y:y+6,w:g.title.w,h:g.title.h}});
    }
    const drawing=direct(net,scene), seed={drawing,...evaluate(net,drawing)};
    expect(seed.errors).toEqual([]);
    const result=improvePlacement(net,seed)!;
    expect(result.actions).toContain('bank');
    expect(result.drawing.items.find(o=>o.id==='rack')!.h).toBeGreaterThan(140);
    expect(straightRuns(result.drawing)).toBe(3);
    const next=scene.items.find(o=>o.id==='next')!;
    next.y=66;
    next.titleBox.y=72;
    const blocked=direct(net,scene);
    expect(evaluate(net,blocked).errors).toEqual([]);
    expect([...bankMoves(blocked)]).toEqual([]);
  });

  it('uses the spare space of facing slots and repositions a measured link label',()=>{
    const {doc,net,scene}=setup('nodes: {a: [p], b: [q]}\nlinks: [[a.p,b.q,{label: uplink}]]',
      [[0,0],[280,0]],['E','W']);
    scene.pins[0]!.y-=4;
    scene.pins[1]!.y+=4;
    const before=direct(net,scene);
    const label=before.links[0]!.label!;
    before.links[0]!.labelBox={x:100,y:-26,w:label.w,h:label.h};
    const original=structuredClone(before);
    const seed={drawing:before,...evaluate(net,before)};
    expect(seed.errors).toEqual([]);
    const result=improvePlacement(net,seed)!;
    expect(result.actions).toEqual(['align']);
    expect(result.drawing.items).toEqual(before.items);
    expect(straightRuns(result.drawing)).toBe(1);
    expect(result.drawing.links[0]!.labelBox).toBeDefined();
    expect(before).toEqual(original);
    const restored=restoreAutoLayout(doc,saveAutoLayout(doc,result.drawing));
    expect(renderAutoSvg(restored)).toEqual(renderAutoSvg(result.drawing));
    expect(renderAutoDrawio(restored)).toEqual(renderAutoDrawio(result.drawing));
  });

  it('slides a device with its idle bank when port travel alone is insufficient',()=>{
    const {net,scene}=setup('nodes: {a: [p,spare], b: [q]}\nlinks: [[a.p,b.q]]',
      [[0,0],[200,31]],['E','W','W']);
    const drawing=direct(net,scene);
    const result=improvePlacement(net,{drawing,...evaluate(net,drawing)})!;
    expect(result.actions).toContain('shift');
    expect(straightRuns(result.drawing)).toBe(1);
    expect(result.drawing.pins.find(p=>p.id==='a.spare')?.active).toBe(false);
    expect(evaluate(net,result.drawing).errors).toEqual([]);
  });

  it('exchanges sibling positions to untangle a crossed matching',()=>{
    const {net,scene}=setup('nodes: {a: [p], b: [p], c: [p], d: [p]}\nlinks: [[a.p,d.p],[b.p,c.p]]',
      [[0,0],[140,0],[0,200],[140,200]],['S','S','N','N']);
    const drawing=direct(net,scene), seed={drawing,...evaluate(net,drawing)};
    expect(seed.metrics.crossings).toBe(1);
    const result=improvePlacement(net,seed)!;
    expect(result.actions).toEqual(['swap']);
    expect(result.metrics.crossings).toBe(0);
    expect(straightRuns(result.drawing)).toBe(2);
    expect(result.drawing.links.map(l=>[l.from,l.to])).toEqual([['a.p','d.p'],['b.p','c.p']]);
    expect(improvePlacement(net,seed)).toEqual(result);
  });

  it('can turn a backward bank instead of wrapping a lead around the node',()=>{
    const {net,scene}=setup('nodes: {a: [p], b: [q]}\nlinks: [[a.p,b.q]]',
      [[0,0],[260,0]],['W','W']);
    const drawing=compose(net,scene,[{...net.links[0]!,points:[center(scene.pins[0]!),
      {x:-80,y:0},{x:-80,y:-70},{x:120,y:-70},center(scene.pins[1]!)]}]);
    const seed={drawing,...evaluate(net,drawing)};
    expect(seed.errors).toEqual([]);
    const result=improvePlacement(net,seed)!;
    expect(result.actions).toEqual(['turn']);
    expect(result.metrics.bends).toBe(0);
    expect(result.drawing.pins[0]!.side).toBe('E');
  });

  it('reorders adjacent pins without swapping their cable identities',()=>{
    const {net,scene}=setup('nodes: {a: [p,q], b: [p,q]}\nlinks: [[a.p,b.q],[a.q,b.p]]',
      [[0,0],[220,0]],['E','E','W','W']);
    const drawing=direct(net,scene), seed={drawing,...evaluate(net,drawing)};
    expect(seed.metrics.crossings).toBe(1);
    const result=improvePlacement(net,seed)!;
    expect(result.actions).toContain('order');
    expect(result.metrics.crossings).toBe(0);
    expect(evaluate(net,result.drawing).errors).toEqual([]);
  });

  it('keeps already-straight cables and shared fan-outs unchanged',()=>{
    for(const text of ['nodes: {a: [p], b: [q]}\nlinks: [[a.p,b.q]]',
      'nodes: {a: [p], b: [q]}\nlinks: [[a.p,b.q],[a.p,b.q]]']) {
      const doc=parseTopology(text);
      const {recommended}=autoLayout(doc);
      expect(recommended.localMoves).toBeUndefined();
      expect(improvePlacement(makeNetwork(doc),recommended)).toBeUndefined();
    }
  });
});
