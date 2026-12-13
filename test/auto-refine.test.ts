import { expect, it } from 'vitest';
import { evaluate, makeNetwork, parseTopology } from '../src/index.js';
import { compose } from '../src/auto/evaluate.js';
import { center, placeScene } from '../src/auto/place.js';
import { refine } from '../src/auto/refine.js';

it('keeps the same detour around a device when distant devices trigger spatial indexing',()=>{
  function route(extra:number) {
    const distant=Object.fromEntries(Array.from({length:extra},(_,i)=>['far'+i,[]]));
    const net=makeNetwork(parseTopology(JSON.stringify({
      nodes:{a:['p'],b:['p'],block:[],...distant},links:[['a.p','b.p']],
    })));
    const scene=placeScene(net,n=>Object.fromEntries(n.items.map(({id,w,h},i)=>{
      const x=i<3?[-240,240,0][i]!:(i-20)*140;
      return [id,{x:x-w/2,y:(i<3?0:900)-h/2,w,h}];
    })),0);
    const [a,b]=scene.pins.map(center);
    const points=[a!,{x:-90,y:0},{x:-90,y:140},{x:90,y:140},{x:90,y:0},b!];
    const before=compose(net,scene,[{...net.links[0]!,points}]);
    const after=refine(before);
    expect(evaluate(net,compose(net,after,after.links)).errors).toEqual([]);
    expect(after.links[0]!.points.length).toBeGreaterThan(2);
    expect(after.links[0]!.points.length).toBeLessThan(points.length);
    return after.links;
  }
  expect(route(40)).toEqual(route(0));
});
