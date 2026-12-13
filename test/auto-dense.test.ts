import { describe, expect, it } from 'vitest';
import { autoLayout, evaluate, makeNetwork, parseTopology, renderAutoDrawio, restoreAutoLayout, saveAutoLayout } from '../src/index.js';
import { densePlacement } from '../src/auto/dense.js';
import { rankCandidates } from '../src/auto/index.js';

function grouped(){
  const nodes:Record<string,{group:string}>={};
  const groups={root:{},a:{parent:'root'},b:{parent:'root'},c:{parent:'b'},d:{parent:'b'}};
  const links:[string,string,{label:string}?][]=[];
  for(let i=0;i<4;i++)nodes['u'+i]={group:'a'};
  for(let j=0;j<8;j++){
    const v='v'+j;
    nodes[v]={group:j%2?'c':'d'};
    for(let i=0;i<4;i++){
      if(i===1 && j===3)continue;
      links.push(j%2?[v,'u'+i]:['u'+i,v]);
    }
  }
  links.push(['u0','v2'],['u2','u3'],['v3','v5',{label:'peer'}]);
  return {nodes,groups,links};
}

describe('dense connections between frames',()=>{
  it('only credits better clearance when other tracing measures hold',()=>{
    const seed=autoLayout(parseTopology('nodes: {a: [], b: []}\nlinks: [[a,b]]')).recommended;
    const first={...seed,metrics:{...seed.metrics,crowdedBends:1,bends:3}};
    const clear={...seed,metrics:{...seed.metrics,cost:seed.metrics.cost+0.1}};
    const candidates=[first,clear];
    rankCandidates(candidates);
    expect(candidates[0]).toBe(clear);
    for (const key of ['crossings','maxCrossingsPerLink','shallowCrossings','bends'] as const) {
      const tradeoff={...clear,metrics:{...clear.metrics,[key]:first.metrics[key]+1}};
      const comparison=[tradeoff,first];
      rankCandidates(comparison);
      expect(comparison[0]).toBe(first);
    }
    const expensive={...clear,metrics:{...clear.metrics,cost:seed.metrics.cost+20}};
    const comparison=[expensive,first];
    rankCandidates(comparison);
    expect(comparison[0]).toBe(first);
  });

  it('keeps reversed, parallel and labelled links through nested frames',()=>{
    const doc=parseTopology(JSON.stringify(grouped()));
    const net=makeNetwork(doc);
    const {recommended,alternatives}=autoLayout(doc);
    const choice=[recommended,...alternatives].find(c=>c.strategy==='dense')!;
    const drawing=choice.drawing;
    expect(evaluate(net,drawing).errors).toEqual([]);
    expect(drawing.links).toHaveLength(doc.links.length);
    expect(drawing.links.find(l=>l.label)?.labelBox).toBeDefined();
    // The later route refinement can move individual anonymous ports.
    const start=densePlacement(net)!(0,false);
    for(const id of ['u0','u1']){
      const sides=start.pins.filter(p=>p.owner===id).map(p=>p.side);
      expect(new Set(sides)).toEqual(new Set(['W','E']));
    }
    const saved=saveAutoLayout(doc,drawing);
    expect(renderAutoDrawio(restoreAutoLayout(doc,saved))).toEqual(renderAutoDrawio(drawing));
  });

  it('ignores a sparse cut inflated by repeated parallel links',()=>{
    const graph=grouped();
    graph.links=Array.from({length:36},(_,i)=>['u'+(i%4),'v'+(i%8)]);
    const net=makeNetwork(parseTopology(JSON.stringify(graph)));
    expect(densePlacement(net)).toBeUndefined();
  });

  it('counts a turn close to another cable once and keeps real junctions invalid',()=>{
    const doc=parseTopology('nodes: {a: [], b: []}\nlinks: [[a,b],[a,b]]');
    const net=makeNetwork(doc);
    const drawing=autoLayout(doc).recommended.drawing;
    const [a,b]=drawing.links[0]!.points;
    const c=drawing.links[1]!.points[0]!;
    const check=(gap:number)=>{
      const x=(a!.x+b!.x)/2,y=(a!.y+b!.y)/2;
      const scale=gap/Math.hypot(c.x-a!.x,c.y-a!.y);
      drawing.links[1]!.points.splice(1,drawing.links[1]!.points.length-2,{
        x:x+scale*(c.x-a!.x),y:y+scale*(c.y-a!.y),
      });
      return evaluate(net,drawing);
    };
    const close=check(1),clear=check(5);
    expect(close.errors).toEqual([]);
    expect(close.metrics.crossings).toBe(0);
    expect(close.metrics.crowdedBends).toBe(1);
    expect(clear.metrics.crowdedBends).toBe(0);
    expect(close.metrics.cost).toBeGreaterThan(clear.metrics.cost);
    expect(check(0).errors.join()).toContain('Ambiguous cable junction');
  });
});
