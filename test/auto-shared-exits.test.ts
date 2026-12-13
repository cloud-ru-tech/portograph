import { describe, expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import { autoLayout, makeNetwork, parseTopology, renderAutoDrawio, renderAutoSvg, restoreAutoLayout, saveAutoLayout } from '../src/index.js';
import { angularCables } from '../src/auto/angular.js';
import { directCables } from '../src/auto/direct.js';
import { compose, finishDrawing } from '../src/auto/evaluate.js';
import { placeScene } from '../src/auto/place.js';
import { routeCables } from '../src/auto/route.js';
import { mergedRun } from '../src/auto/strokes.js';

const long='TwentyFiveGigabitEthernet1-0-24';
const doc=parseTopology(JSON.stringify({nodes:{a:['p',long],b:['q',long]},
  links:[...Array(3).fill(['a.p','b.q']),['a.'+long,'b.'+long]]}));
const net=makeNetwork(doc);
const scene=placeScene(net,n=>Object.fromEntries(n.items.map(({id,w,h},i)=>[id,{x:600*i,y:0,w,h}])),0);

describe('shared port exits beside wider ports',()=>{
  it.each([{name:'angular',route:angularCables},{name:'tracks',route:routeCables}])('splits the hidden fan at both actual faces in $name',({route})=>{
    const d=compose(net,scene,route(net,scene));
    expect(finishDrawing(net,d,true).errors).toEqual([]);
    const svg=renderAutoSvg(d);
    const xml=new DOMParser().parseFromString(renderAutoDrawio(d),'text/xml');
    const edges=Array.from(xml.getElementsByTagName('mxCell')).filter(c=>c.getAttribute('source')==='pg-port~a~p~1');
    expect(edges).toHaveLength(3);
    for(const [id,prefix,index] of [['a.p','exit',1],['b.q','entry',-2]] as const) {
      const pin=d.pins.find(p=>p.id===id)!;
      expect(pin.w).toBeLessThan(d.pins.find(p=>p.owner===pin.owner && p.id!==id)!.w);
      const ys=d.links.filter(w=>w.from==='a.p').map(w=>{
        const face=w.points.at(index)!;
        expect(face.x).toBe(pin.x+(prefix==='exit'?pin.w:0));
        expect(svg).toContain(face.x+','+face.y);
        return face.y;
      }).sort((a,b)=>a-b);
      const exported=edges.map(e=>pin.y+pin.h*Number(new RegExp(prefix+'Y=([^;]+)').exec(e.getAttribute('style')!)![1])).sort((a,b)=>a-b);
      ys.forEach((y,i)=>{
        expect(exported[i]).toBeCloseTo(y);
        if(i) expect(y-ys[i-1]!).toBeGreaterThan(3);
      });
    }
  });

  it('keeps the recommended drawing and every alternative separated at both ends',()=>{
    const {recommended,alternatives}=autoLayout(doc);
    for(const {drawing} of [recommended,...alternatives]) {
      for(const [id,index] of [['a.p',1],['b.q',-2]] as const) {
        const pin=drawing.pins.find(p=>p.id===id)!;
        const vertical=pin.side==='N'||pin.side==='S';
        const lanes=drawing.links.filter(w=>w.from==='a.p').map(w=>{
          const p=w.points.at(index)!;
          const edge={N:pin.y,S:pin.y+pin.h,W:pin.x,E:pin.x+pin.w};
          expect(vertical?p.y:p.x).toBeCloseTo(edge[pin.side]);
          return vertical?p.x:p.y;
        }).sort((a,b)=>a-b);
        expect(lanes).toHaveLength(3);
        for(let i=1;i<lanes.length;i++) expect(lanes[i]!-lanes[i-1]!).toBeGreaterThan(3);
      }
    }
  });

  it('leaves shared ports to routers with distinct lanes',()=>{
    expect(directCables(net,scene)).toBeUndefined();
  });

  it('retains the unsplit leads of saved angular drawings',()=>{
    const d=compose(net,scene,angularCables(net,scene));
    for(const w of d.links) if(w.from==='a.p') w.points=[w.points[0]!,...w.points.slice(2,-2),w.points.at(-1)!];
    expect(restoreAutoLayout(doc,saveAutoLayout(doc,d)).links).toEqual(d.links);
  });

  it('detects sustained partial contact on exposed runs in either direction',()=>{
    const a={x:0,y:0},b={x:100,y:0},c={x:0,y:0.55},d={x:100,y:6.5};
    expect(mergedRun(a,b,c,d,1.25,true)).toBe(true);
    expect(mergedRun(d,c,b,a,1.25,true)).toBe(true);
    expect(mergedRun(a,b,{x:0,y:1},d,1.25,true)).toBe(false);
    expect(mergedRun(a,b,{x:0,y:-3},{x:100,y:3},1.25,true)).toBe(false);
  });
});
