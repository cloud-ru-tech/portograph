import { describe, expect, it } from 'vitest';
import { autoLayout, evaluate, makeNetwork, parseTopology, renderAutoDrawio, renderAutoSvg,
  restoreAutoLayout, saveAutoLayout } from '../src/index.js';
import { sharedHubTrials } from '../src/auto/shared-hubs.js';
import { center } from '../src/auto/place.js';
import { hits } from '../src/auto/routing/visibility.js';

function example(sizes:number[], count=3, bridge=true, named=false) {
  const groups:Record<string,{parent?:string}>={site:{},room:{parent:'site'}};
  const nodes:Record<string,{group:string;ports:string[]}>={};
  const links:string[][]=[];
  const hubs=['north','south','third'].slice(0,count);
  const total=sizes.reduce((a,b)=>a+b);
  for(const id of hubs) {
    groups[id+'Box']={parent:'room'};
    nodes[id]={group:id+'Box',ports:named?Array.from({length:total+1},(_,i)=>'p'+i):[]};
  }
  if(bridge) {
    nodes.mid={group:'room',ports:named?['in','out']:[]};
    links.push(named?['mid.in','north.p'+total]:['mid','north'],
      named?['south.p'+total,'mid.out']:['south','mid']);
  }
  let k=0;
  for(const [g,size] of sizes.entries()){
    const group='section'+g;
    groups[group]={parent:'room'};
    for(let i=0;i<size;i++,k++){
      const id='unit'+k;
      nodes[id]={group,ports:named?['up','up','up','spare']:[]};
      for(const [index,hub] of hubs.entries()){
        const ends=named?[id+'.up#'+(index+1),hub+'.p'+k]:[id,hub];
        links.push(k%2?ends:ends.reverse());
      }
    }
  }
  return {groups,nodes,links};
}

describe('shared-hubs placement',()=>{
  it('keeps pods together and the dual-connected device between its hubs',()=>{
    const source=example([2,2,2,2]);
    source.links.reverse();
    const doc=parseTopology(JSON.stringify(source));
    const {recommended,alternatives}=autoLayout(doc,{engine:'grid'});
    const choices=[recommended,...alternatives];
    expect(choices.some(c=>c.strategy!=='shared-hubs')).toBe(true);
    const candidate=choices.find(c=>c.strategy==='shared-hubs')!;
    const d=candidate.drawing;
    const at=(id:string)=>center(d.items.find(b=>b.id===id)!);
    expect(at('mid').y).toBeGreaterThan(at('north').y);
    expect(at('mid').y).toBeLessThan(at('south').y);
    expect(new Set([0,1,2,3].map(i=>at('section'+i).x)).size).toBe(2);
    expect(d.links).toHaveLength(source.links.length);
    expect(candidate.metrics.crowdedBends).toBe(0);
    const fanColors=new Set<number>();
    for(const hub of ['north','south','third']) {
      const ids=new Set(d.pins.filter(p=>p.owner===hub).map(p=>p.id));
      const wires=d.links.filter(w=>ids.has(w.from)||ids.has(w.to));
      expect(new Set(wires.map(w=>w.trace)).size).toBe(1);
      fanColors.add(wires[0]!.trace!);
    }
    expect(fanColors.size).toBe(3);
    for(const w of d.links){
      const parents=d.pins.filter(p=>p.id===w.from||p.id===w.to)
        .map(p=>d.items.find(b=>b.id===p.owner)!.parent);
      for(const box of d.items.filter(b=>b.id.startsWith('section')&&!parents.includes(b.id)))
        expect(w.points.slice(1).some((p,i)=>hits(w.points[i]!,p,box))).toBe(false);
    }
    expect(autoLayout(doc,{engine:'free'}).recommended.engine).toBe('free');
  });

  it.each([[1,3,2,1],[2,2,2,2,2,2]])('preserves nested frames and named, repeated and idle ports (%i first)',(...sizes)=>{
    const source=example(sizes,3,true,true);
    const doc=parseTopology(JSON.stringify(source)), net=makeNetwork(doc);
    const trials=sharedHubTrials(net);
    expect(trials).toHaveLength(2);
    for(const trial of trials){
      const d=trial()!;
      expect(evaluate(net,d).errors).toEqual([]);
      expect(d.pins.filter(p=>!p.active)).toHaveLength(sizes.reduce((n,k)=>n+k)+1);
      const inner=d.items.find(b=>b.id==='room')!;
      for(const w of d.links) for(const p of w.points)
        expect(p.x>inner.x && p.x<inner.x+inner.w).toBe(true);
      const back=restoreAutoLayout(doc,saveAutoLayout(doc,d));
      expect(renderAutoSvg(back)).toEqual(renderAutoSvg(d));
      expect(renderAutoDrawio(back)).toEqual(renderAutoDrawio(d));
    }
  });

  it('works with two hubs, one intact leaf group and a link label',()=>{
    const source=example([5],2,false);
    const net=makeNetwork(parseTopology(JSON.stringify({...source,
      links:source.links.map((ends,i)=>i===0?[...ends,{label:'uplink'}]:ends)})));
    const drawing=sharedHubTrials(net)[0]!()!;
    expect(evaluate(net,drawing).errors).toEqual([]);
    expect(drawing.links[0]!.labelBox).toBeDefined();
  });

  it('keeps partially connected pod members together and preserves the separate attachment',()=>{
    const source=example([2,2,2,2],3,true,true);
    // Omit a different hub on three leaves. Declared ports remain idle.
    const missing=new Set(['north.p0','south.p2','third.p7']);
    source.links=source.links.filter(ends=>!ends.some(id=>missing.has(id))).reverse();
    const doc=parseTopology(JSON.stringify(source)), net=makeNetwork(doc);
    const trials=sharedHubTrials(net);
    expect(trials.length).toBeGreaterThan(0);
    for(const trial of trials){
      const d=trial()!;
      expect(evaluate(net,d).errors).toEqual([]);
      expect(d.links.map(w=>[w.from,w.to])).toEqual(net.links.map(w=>[w.from,w.to]));
      expect(d.pins.filter(p=>!p.active)).toHaveLength(8+1+2*missing.size);
      const at=(id:string)=>center(d.items.find(b=>b.id===id)!);
      expect(at('mid').x).toEqual(at('north').x);
      for(const i of [0,2,6]) expect(at('unit'+i).x).toEqual(at('unit'+(i+1)).x);
      const back=restoreAutoLayout(doc,saveAutoLayout(doc,d));
      expect(renderAutoDrawio(back)).toEqual(renderAutoDrawio(d));
      expect(renderAutoSvg(back)).toEqual(renderAutoSvg(d));
    }
  });

  it.each([2,3])('recognises %i hubs even when one has fewer than four links',count=>{
    const source=example([2,2],count,false);
    source.links=source.links.filter(ends=>!ends.includes('north') || ends.includes('unit0') || ends.includes('unit1'));
    const doc=parseTopology(JSON.stringify(source)), net=makeNetwork(doc);
    const choices=sharedHubTrials(net);
    expect(choices.length).toBeGreaterThan(0);
    for(const trial of choices) {
      const d=trial()!;
      expect(evaluate(net,d).errors).toEqual([]);
      expect(d.links).toHaveLength(source.links.length);
      expect(d.pins).toHaveLength(2*source.links.length);
    }
  });

  it('tries all outer hubs if every leaf is missing a connection and none stands alone',()=>{
    const source=example([2,2,2],3,false);
    source.links=source.links.filter((_,i)=>i%3!==Math.floor(i/3)%3);
    const net=makeNetwork(parseTopology(JSON.stringify(source)));
    const outer=new Set<string>();
    for(const trial of sharedHubTrials(net)) {
      const d=trial()!;
      expect(evaluate(net,d).errors).toEqual([]);
      const hubs=d.items.filter(b=>['north','south','third'].includes(b.id));
      outer.add(hubs.sort((a,b)=>b.y-a.y)[0]!.id);
    }
    expect(outer.size).toBe(3);
  });

  it('orders sibling subgroups by surviving links without pulling a leaf out of a nested pod',()=>{
    const source=example([2,2,2],3,false);
    source.groups.inner={parent:'section0'};
    source.nodes.unit0!.group='inner';
    source.links=source.links.filter(ends=>!(ends.includes('unit0') && ends.includes('north')));
    const net=makeNetwork(parseTopology(JSON.stringify(source)));
    const d=sharedHubTrials(net)[0]!()!;
    expect(evaluate(net,d).errors).toEqual([]);
    const at=(id:string)=>center(d.items.find(b=>b.id===id)!);
    expect(at('unit0').x).toBe(at('unit1').x);
    expect(at('unit0').y).toBeGreaterThan(at('unit1').y);
  });

  it('leaves parallel links, shared terminals, disconnected leaves and mixed groups to other strategies',()=>{
    for(const change of ['parallel','shared','disconnected','mixed']){
      const source=example([2,2,2],3,true,true);
      if(change==='parallel') source.links.push(['north','unit0.spare']);
      if(change==='shared') source.links[5]![1]='north.p0';
      if(change==='disconnected') source.links.splice(-3);
      if(change==='mixed') source.nodes.north!.group='section0';
      const net=makeNetwork(parseTopology(JSON.stringify(source)));
      expect(sharedHubTrials(net).some(draw=>draw()!==undefined)).toBe(false);
    }
  });
});
