import { describe, expect, it } from 'vitest';
import {
  autoLayout, evaluate, makeNetwork, parseTopology, renderAutoDrawio, renderAutoSvg, restoreAutoLayout, saveAutoLayout,
} from '../src/index.js';
import { fabricTrials } from '../src/auto/fabric.js';
import { orderBoundaries } from '../src/auto/boundary.js';
import { fanPlacement } from '../src/auto/fan.js';
import { center } from '../src/auto/place.js';
import type { Placement } from '../src/auto/types.js';

// Sides have no names, role annotations or hints in common. Alternate
// direction to check that detection uses adjacency rather than in-degree.
function fabric(m:number,n:number,hosts=false){
  const u=Array.from({length:m},(_,i)=>'cliff'+i);
  const v=Array.from({length:n},(_,i)=>'bay'+i);
  const nodes:Record<string,{ports:string[],group?:string}>={};
  const groups:Record<string,object>={};
  const links:string[][]=[];
  for(const a of u)nodes[a]={ports:v.slice()};
  for(const [j,b] of v.entries()){
    nodes[b]={ports:u.slice()};
    for(const [i,a] of u.entries()){
      const edge=[a+'.'+b,b+'.'+a];
      links.push((i+j)%2?edge.reverse():edge);
    }
    if(hosts){
      const host='cape'+j;
      nodes[host]={ports:['p'],group:'edge'};
      nodes[b].group='island'+j;
      groups['island'+j]={};
      nodes[b].ports.push('extra');
      links.push([b+'.extra',host+'.p']);
    }
  }
  if(hosts){
    groups.edge={};
    groups.backbone={};
    for(const a of u)nodes[a]!.group='backbone';
  }
  return {nodes,groups,links};
}

describe('four-sided search',()=>{
  it('keeps sibling frames separate by folding the smaller partition onto one arm',()=>{
    const graph=fabric(4,8);
    graph.groups={outer:{},one:{parent:'outer'},two:{parent:'outer'}};
    for (const [id,n] of Object.entries(graph.nodes)) n.group=id.startsWith('bay')?'one':'two';
    const doc=parseTopology(JSON.stringify(graph));
    const net=makeNetwork(doc);
    const {recommended,alternatives}=autoLayout(doc);
    const forks=[recommended,...alternatives].filter(c=>c.fabric?.move==='fork');
    expect(forks.length).toBeGreaterThan(0);
    for(const f of forks){
      expect(evaluate(net,f.drawing).errors).toEqual([]);
      expect(f.drawing.links).toHaveLength(graph.links.length);
      expect(f.drawing.items.filter(b=>b.parent==='outer')).toHaveLength(2);
    }
  });

  it('compares five moves on a smaller fabric with reversed links and an intact host frame',()=>{
    const doc=parseTopology(JSON.stringify(fabric(8,16,true)));
    const net=makeNetwork(doc);
    const trial=fabricTrials(net,true).find(t=>t.horizontal && t.bands===2)!;
    const original=trial.draw(1);
    const base=evaluate(net,original).metrics;
    expect(trial.moves).toEqual(['split','arc','spacing','banks','hosts']);
    for (const move of trial.moves) {
      const d=trial.draw(1,move);
      const {errors,metrics}=evaluate(net,d);
      expect(errors).toEqual([]);
      expect(d.items.filter(b=>b.parent==='edge')).toHaveLength(16);
      expect(d.links).toHaveLength(net.links.length);
      expect(d.pins).toHaveLength(net.pins.length);
      const leaves=d.items.filter(b=>b.id.startsWith('bay')).map(center);
      const spines=d.items.filter(b=>b.id.startsWith('cliff')).map(center);
      if (move==='split') expect(spines.filter(b=>b.y<0)).toHaveLength(5);
      if (move==='arc') expect(new Set(leaves.map(b=>b.y)).size).toBeGreaterThan(2);
      if (move==='spacing') expect(leaves[1]!.x-leaves[0]!.x).toBeLessThan(leaves[7]!.x-leaves[6]!.x);
      if (move==='banks') {
        const pins=d.pins.filter(p=>p.owner==='cliff0');
        expect(new Set(pins.map(p=>p.side)).size).toBe(4);
        for (const p of pins) if(p.side==='N'||p.side==='S') expect(p.textRotation).toBe(-90);
      }
      if (move==='hosts') {
        expect(metrics.maxCrossingsPerLink).toBeLessThan(base.maxCrossingsPerLink);
        expect(metrics.crossings).toBeLessThan(base.crossings);
        expect(renderAutoDrawio(restoreAutoLayout(doc,saveAutoLayout(doc,d)))).toBe(renderAutoDrawio(d));
      }
    }
  });

  it('moves both arms independently and preserves cable endpoints on either axis',()=>{
    const graph=fabric(8,12);
    graph.nodes.cliff3!.ports.push('spare','mgmt');
    const net=makeNetwork(parseTopology(JSON.stringify(graph)));
    for (const trial of fabricTrials(net,true).filter(t=>t.bands===2)) {
      expect(trial.maxCrossBands).toBe(4);
      for (const columns of [1,2,3,4]) {
        const d=trial.draw(columns);
        const {errors}=evaluate(net,d);
        expect(errors).toEqual([]);
        const levels=(prefix:string,axis:'x'|'y')=>new Set(d.items
          .filter(b=>b.id.startsWith(prefix)).map(b=>center(b)[axis])).size;
        expect(levels('cliff',trial.horizontal?'x':'y')).toBe(columns);
        expect(levels('bay',trial.horizontal?'y':'x')).toBe(2);
        expect(d.links).toHaveLength(graph.links.length);
        expect(d.pins.filter(p=>!p.active)).toHaveLength(2);
      }
    }
  });

  it('tries several stagger depths on each axis with physical ports, hosts and nested groups',()=>{
    const source=fabric(4,10,true);
    source.groups.outside={};
    source.groups.edge={parent:'outside'};
    const doc=parseTopology(JSON.stringify(source));
    const net=makeNetwork(doc);
    const trials=fabricTrials(net);
    for(const horizontal of [false,true]){
      const options=trials.filter(t=>t.horizontal===horizontal);
      expect(options.map(t=>t.bands)).toEqual([1,2,3,4]);
      for(const t of options){
        const d=t.draw();
        const {metrics,errors}=evaluate(net,d);
        expect(errors).toEqual([]);
        expect(metrics.maxCrossingsPerLink).toBeLessThanOrEqual(metrics.crossings);
        expect(d.links).toHaveLength(50);
        expect(d.pins).toHaveLength(100);
        const levels=d.items.filter(b=>b.id.startsWith('bay')).map(b=>center(b)[horizontal?'y':'x']);
        expect(new Set(levels).size).toBe(t.bands);
        expect(renderAutoDrawio(restoreAutoLayout(doc,saveAutoLayout(doc,d)))).toBe(renderAutoDrawio(d));
      }
    }
  });

  it('automatically recommends a wide candidate when it clears crossings and preserves the alternatives',()=>{
    const doc=parseTopology(JSON.stringify(fabric(4,8)));
    const {recommended:r,alternatives}=autoLayout(doc);
    expect(r.fabric).toBeDefined();
    expect(r.metrics.aspect).toBeCloseTo(16/9,1);
    expect(r.metrics.crossings).toBeLessThan(6*28);
    expect(alternatives.some(c=>!c.fabric)).toBe(true);
    const choices=[r,...alternatives].map(c=>c.fabric);
    expect(choices.some(f=>f && !f.compact)).toBe(true);
    expect(choices.some(f=>f?.compact && f.axis==='horizontal' && f.columns===2)).toBe(true);
    expect(choices.some(f=>f?.compact && f.axis==='vertical' && f.rows===2)).toBe(true);
    expect(renderAutoSvg(restoreAutoLayout(doc,saveAutoLayout(doc,r.drawing)))).toBe(renderAutoSvg(r.drawing));
  });

  it('uses the requested aspect, unequal arms and anonymous pins',()=>{
    const source=fabric(5,9);
    const doc=parseTopology(JSON.stringify({
      sheet:{aspect:'4:3'},
      nodes:Object.fromEntries(Object.keys(source.nodes).map(id=>[id,[]])),
      links:source.links.map(row=>row.map(p=>p.split('.')[0])),
    }));
    const net=makeNetwork(doc);
    const d=fabricTrials(net)[0]!.draw();
    const {metrics,errors}=evaluate(net,d);
    expect(errors).toEqual([]);
    expect(metrics.aspect).toBeCloseTo(4/3,1);
    expect(metrics.crossings).toBe(4*16);
    expect(metrics.maxCrossingsPerLink).toBe(2*4);
  });

  it('keeps idle banks on both fabric members and their hosts',()=>{
    const graph=fabric(4,8,true);
    graph.nodes.cliff0!.ports.push('spare');
    graph.nodes.cape0!.ports.push('mgmt');
    const net=makeNetwork(parseTopology(JSON.stringify(graph)));
    const d=fabricTrials(net)[0]!.draw();
    expect(evaluate(net,d).errors).toEqual([]);
    expect(d.pins.filter(p=>!p.active)).toHaveLength(2);
    for (const trial of fabricTrials(net,true)) {
      const turned = trial.draw();
      expect(evaluate(net,turned).errors).toEqual([]);
      for (const p of turned.pins) {
        expect(p.textRotation).toBe(p.side==='N'||p.side==='S' ? -90 : undefined);
      }
    }
  });

  it('leaves missing edges, shared pins, parallel links and cable labels to the general search',()=>{
    for(const mutation of ['hole','shared','parallel','label']){
      const graph=fabric(3,5);
      if(mutation==='hole')graph.links.pop();
      if(mutation==='shared')graph.links[1]![1]=graph.links[0]![0]!;
      if(mutation==='parallel')graph.links.push(graph.links[0]!);
      if(mutation==='label')Object.assign(graph.links[0]!,{2:{label:'transit'}});
      expect(fabricTrials(makeNetwork(parseTopology(JSON.stringify(graph))))).toEqual([]);
    }
  });
});

describe('boundary and fan candidates',()=>{
  it('orders a nested block by outside neighbours, moving its descendants and keeping the frame fixed',()=>{
    const doc=parseTopology(`groups: {west: {}, sub: {parent: west}, east: {}}
nodes: {a: {group: sub}, b: {group: west}, x: {group: east}, y: {group: east}}
links: [[a,y],[b,x]]`);
    const box=(x:number,y:number,w=40,h=20)=>({x,y,w,h});
    const boxes:Placement={west:box(0,0,180,240),sub:box(10,30,120,80),a:box(50,74),b:box(50,185),
      east:box(500,0,160,240),x:box(550,55),y:box(550,170)};
    const after=orderBoundaries(makeNetwork(doc),structuredClone(boxes));
    expect(after.west).toEqual(boxes.west);
    expect(after.a!.y).toBeGreaterThan(after.b!.y);
    expect(after.a!.y-after.sub!.y).toBe(44);
  });
  it('keeps linked fan branches together and refuses two independent hubs',()=>{
    const doc=parseTopology(`nodes: {hub: [a,b,c,d], a: [], b: [], c: [], d: []}
links: [[hub.a,a],[hub.b,b],[hub.c,c],[hub.d,d],[a,c],[b,d]]`);
    const net=makeNetwork(doc);
    const p=fanPlacement(net)!(net,0);
    expect(center(p.a!).y).toBe(center(p.c!).y);
    expect(center(p.b!).y).toBe(center(p.d!).y);
    expect(autoLayout(doc).alternatives.some(c=>c.strategy==='fan')).toBe(true);
    const other=makeNetwork(parseTopology('nodes: {a: [], b: [], c: [], d: [], e: []}\nlinks: [[a,c],[a,d],[a,e],[b,c],[b,d],[b,e]]'));
    expect(fanPlacement(other)).toBeUndefined();
  });
});
