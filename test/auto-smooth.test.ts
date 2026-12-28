import { describe, expect, it } from 'vitest';
import { renderAutoDrawio, renderAutoSvg } from '../src/auto/render.js';
import { smoothCables } from '../src/auto/smooth.js';
import type { Body, Drawing, Point, Wire } from '../src/auto/types.js';

const p = (x: number,y: number) => ({x,y});
function example(): Drawing {
  const title={text:'N',font:12,weight:700 as const,lineHeight:14,w:12,h:14};
  const items: Body[]=[0,200].map((x,i)=>({
    id:'n'+i,kind:'node',title,margin:3,x:x-20,y:-40,w:40,h:40,
    titleBox:{x:x-6,y:-30,w:12,h:14},
  }));
  return {
    items, canvas:{x:-40,y:-60,w:280,h:180},
    pins:items.map((n,i)=>({id:'p'+i,owner:n.id,kind:'anonymous',active:true,side:'S',
      x:n.x+17,y:-3,w:6,h:6})),
    links:[{id:'one',from:'p0',to:'p1',points:[p(0,0),p(100,100),p(200,0)],
      primary:true,dash:'6 2'}],
  };
}
function other(...points: Point[]): Wire {
  return {id:'two',from:'a',to:'b',primary:false,points};
}
const path = (d: Drawing) => smoothCables(d).get(d.links[0]!);

describe('clearance checked cubic bends',()=>{
  it('uses the bend twice as a control, keeping straight leads and the original route',()=>{
    const d=example(), before=structuredClone(d);
    const curve=path(d)!;
    const near=(x:number,y:number)=>({x:expect.closeTo(x,8),y:expect.closeTo(y,8)});
    expect(curve.steps).toEqual([{to:p(0,0)},{to:near(7,7)},
      {via:p(100,100),to:near(193,7)},{to:p(200,0)}]);
    expect(renderAutoSvg(d)).toMatch(/M0,0 L[^ ]+ C100,100 100,100 [^ ]+ L200,0/);
    expect(renderAutoSvg(d)).toContain('stroke-dasharray="6 2"');
    expect(renderAutoSvg(d,'classic')).toContain('points="0,0 100,100 200,0"');
    expect(d).toEqual(before);
  });

  it('exports one editable connector through the corner, which draw.io rounds',()=>{
    const d=example(), xml=renderAutoDrawio(d), samples=path(d)!.waypoints;
    expect(xml.match(/ edge="1"/g)).toHaveLength(1);
    // Both ends are dots, which have no cell: the connector ends on the two node cells.
    expect(xml).toContain('source="pg-node~n0" target="pg-node~n1"');
    expect(samples).toContainEqual(p(100,76.75));
    // The samples only choose the corner size. The file stores the corner (100,100), moved by the canvas origin.
    expect(xml.match(/<mxPoint /g)).toHaveLength(1);
    expect(xml).toContain('<mxPoint x="140" y="160"');
    expect(xml).toContain('edgeStyle=none;rounded=1;arcSize=60;');
  });

  it('leaves straight, duplicate and tiny turns alone',()=>{
    const d=example(), wire=d.links[0]!;
    for(const points of [[p(0,0),p(200,0)],
      [p(0,0),p(0,0),p(200,0)],[p(0,0),p(4,4),p(200,0)]]){
      wire.points=points;
      expect(path(d)).toBeUndefined();
    }
  });

  it.each(['node','port','title','label','frame title','bus'])('shrinks around a %s in the swept area',kind=>{
    const d=example(), box={x:98,y:75,w:4,h:4};
    const body={...d.items[0]!,...box,id:'block',titleBox:box};
    if(kind==='node') d.items.push(body);
    if(kind==='bus') d.items.push({...body,kind:'mesh'});
    if(kind==='port') d.pins.push({...d.pins[0]!,...box,id:'idle',active:false});
    if(kind==='title') d.titleBox=box;
    if(kind==='label') d.links[0]!.labelBox=box;
    if(kind==='frame title') d.items.push({...body,kind:'group',x:-40,y:-40,w:280,h:180});
    expect(path(d)!.steps[1]!.to.x).toBeCloseTo(53.5);
  });

  it('keeps a crossing on the original straight segment, outside the smoothed part',()=>{
    const d=example();
    d.links.push(other(p(40,20),p(40,55)));
    const curve=path(d)!;
    expect(curve.steps[1]!.to.x).toBeGreaterThan(40);
    expect(curve.waypoints[0]).toEqual(p(0,0));
    expect(curve.waypoints[1]).toEqual({x:expect.closeTo(53.5,8),y:expect.closeTo(53.5,8)});
  });

  it('refuses a near miss, including a non-adjacent run of the same wire',()=>{
    const d=example();
    d.links.push(other(p(85,102),p(120,102)));
    expect(path(d)).toBeUndefined();
    d.links.pop();
    d.links[0]!.points.push(p(220,102),p(85,102));
    expect(path(d)?.steps.some(s=>s.via?.x===100) ?? false).toBe(false);
  });

  it('protects the boundary of a group without blocking bends inside it',()=>{
    const d=example();
    const frame: Body={...d.items[0]!,id:'frame',kind:'group',x:-25,y:-45,w:250,h:145};
    d.items.push(frame);
    expect(path(d)).toBeUndefined();
    frame.h+=10;
    expect(path(d)).toBeDefined();
  });

  it('shortens an angled curve whose stroke would brush the outside of a frame',()=>{
    const d=example();
    const box={x:92,y:16,w:16,h:59.5};
    d.items.push({...d.items[0]!,...box,id:'frame',kind:'group',
      titleBox:{x:94,y:22,w:12,h:14}});
    // With no stroke clearance the full cubic reaches y=76.75.
    // The primary stroke alone extends 1.25 pixels on either side.
    expect(path(d)!.steps[1]!.to.x).toBeCloseTo(53.5);
  });

  it('can smooth the next corner when the first one is blocked',()=>{
    const d=example();
    d.links[0]!.points=[p(0,0),p(50,90),p(150,90),p(200,0)];
    d.links.push(other(p(40,92),p(60,92)));
    const steps=path(d)!.steps;
    expect(steps[1]).toEqual({to:p(50,90)});
    expect(steps.filter(s=>s.via).map(s=>s.via)).toEqual([p(150,90)]);
  });
});

describe('circular corners on square runs',()=>{
  function square(height=90) {
    const d=example();
    d.links[0]!.points=[p(0,0),p(0,height),p(200,height),p(200,0)];
    return d;
  }

  it('keeps drifting square bends circular while smoothing genuinely slanted runs',()=>{
    const d=square();
    d.links[0]!.points[1]!.y+=2.1e-6;
    expect(path(d)!.steps.flatMap(s=>s.arc?[s.arc.radius]:[])).toEqual([4,4]);
    expect(renderAutoSvg(d)).not.toMatch(/ C[0-9]/);
    d.links[0]!.points[1]!.y+=1;
    expect(path(d)!.steps.some(s=>s.via)).toBe(true);
  });

  it('trims just four pixels at either end of a long run, with no Bézier commands',()=>{
    const d=square();
    const svg=renderAutoSvg(d);
    expect(svg).toContain('d="M0,0 L0,86 A4,4 0 0 0 4,90 L196,90 A4,4 0 0 0 200,86 L200,0"');
    expect(renderAutoSvg(d,'classic')).toContain('points="0,0 0,90 200,90 200,0"');
    const points=path(d)!.waypoints;
    for (const {x,y} of points.slice(1,6))
      expect(Math.hypot(x-4,y-86)).toBeCloseTo(4,10);
    expect(renderAutoDrawio(d).match(/ edge="1"/g)).toHaveLength(1);
  });

  it('shrinks around a crossing and keeps a blocked corner sharp',()=>{
    const d=square();
    d.links.push(other(p(6,80),p(6,100)));
    expect(path(d)!.steps.filter(s=>s.arc).map(s=>s.arc!.radius)).toEqual([2,4]);
    d.links[1]=other(p(2,80),p(2,100));
    const steps=path(d)!.steps;
    expect(steps[1]).toEqual({to:p(0,90)});
    expect(steps.filter(s=>s.arc)).toHaveLength(1);
  });

  it('keeps straight port leads and limits short inside runs',()=>{
    expect(path(square(9))!.steps.filter(s=>s.arc).map(s=>s.arc!.radius)).toEqual([2,2]);
    expect(path(square(7))).toBeUndefined();
    const d=example();
    d.links[0]!.points=[p(0,0),p(0,60),p(8,60),p(8,90),p(200,90),p(200,0)];
    expect(path(d)!.steps.filter(s=>s.arc).slice(0,2).map(s=>s.arc)).toEqual([
      {radius:2,sweep:0},{radius:2,sweep:1},
    ]);
  });
});
