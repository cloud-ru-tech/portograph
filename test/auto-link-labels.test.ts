import { readFileSync } from 'node:fs';
import { parse } from '../src/input.js';
import { expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import { autoLayout, evaluate, makeNetwork, renderAutoDrawio, renderAutoSvg,
  restoreAutoLayout, saveAutoLayout } from '../src/auto/index.js';
import { alignLinkLabels, labelArea } from '../src/auto/link-labels.js';
import { GRAVITY_LIMIT, GRAVITY_SLACK, labelLean, readingAngle } from '../src/geometry/link-label.js';
import { boxBounds } from '../src/geometry/rotated-box.js';
import type { Drawing, Point } from '../src/auto/types.js';

/** The reading direction of text on the line with this direction vector. */
const labelAngle=(dx:number,dy:number)=>readingAngle(labelLean(dx,dy));
const slope=(degrees:number)=>[1,Math.tan(degrees*Math.PI/180)] as const;
it.each([[1,0,0],[0,2,-90],[1,1,45],[-1,1,-45],[0.000002,40,-90],[100,0.000001,0]] as const)(
  'reads left to right on a line that leans at most 60.5 degrees and bottom to top on a vertical, for (%d,%d) in either direction',(dx,dy,degrees)=>{
    expect(labelAngle(dx,dy)).toBeCloseTo(degrees);
    expect(labelAngle(-dx,-dy)).toBeCloseTo(degrees);
  });

it.each([[59.9,59.9],[60,60],[60.1,60.1],[60.4,60.4],[60.6,-119.4],[74,-106],[81,-99],[89.9,-90.1]])(
  'gravity: a backslash line at %d degrees reads at %d degrees, in either direction',(line,text)=>{
    const [dx,dy]=slope(line);
    expect(labelAngle(dx,dy)).toBeCloseTo(text,9);
    expect(labelAngle(-dx,-dy)).toBeCloseTo(text,9);
  });

it.each([[50,86.6],[50,86.61],[3.33,3.33*Math.sqrt(3)],[1,Math.sqrt(3)],[100,173.2],[100,173.21]])(
  'gravity: a hexagon slope (%d, %d) is unturned and the same bits in both directions',(dx,dy)=>{
    const angle=labelAngle(dx,dy);
    expect(angle).toBeGreaterThan(59.9);
    expect(angle).toBeLessThan(60.1);
    expect(Object.is(labelAngle(-dx,-dy),angle)).toBe(true);
    expect(Object.is(labelAngle(dx,-dy),labelAngle(-dx,dy))).toBe(true);
  });

it.each([-45,-60.1,-81,-89.9])('gravity: a slash line at %d degrees keeps its angle',(degrees)=>{
  const dy=Math.tan(degrees*Math.PI/180);
  expect(labelAngle(1,dy)).toBeCloseTo(degrees,9);
  expect(labelAngle(-1,-dy)).toBeCloseTo(degrees,9);
});

it('gravity: the lean is in [-90, 90), the reading angle is in (-119.5, 60.5], both directions give the same bits',()=>{
  const ends=[59.9,60,60.4,60.5,60.5000001,60.6,89.99,90,120,239.9,240.6,300];
  for (const d of [...Array.from({length:3600},(_,i)=>i/10),...ends]) {
    const dx=Math.cos(d*Math.PI/180),dy=Math.sin(d*Math.PI/180);
    const lean=labelLean(dx,dy), a=labelAngle(dx,dy);
    expect(lean).toBeGreaterThanOrEqual(-90);
    expect(lean).toBeLessThan(90);
    expect(a).toBeGreaterThan(GRAVITY_LIMIT+GRAVITY_SLACK-180);
    expect(a).toBeLessThanOrEqual(GRAVITY_LIMIT+GRAVITY_SLACK);
    expect(Object.is(labelLean(-dx,-dy),lean)).toBe(true);
    expect(Object.is(labelAngle(-dx,-dy),a)).toBe(true);
    // The gravity rule turns the lean by a half turn or leaves it: the same line.
    expect(readingAngle(lean)===lean || readingAngle(lean)===lean-180).toBe(true);
    expect(a).toBe(readingAngle(lean));
  }
  // The first turned lean is the first one above the limit plus the slack.
  expect(readingAngle(GRAVITY_LIMIT+GRAVITY_SLACK)).toBe(GRAVITY_LIMIT+GRAVITY_SLACK);
  expect(readingAngle(GRAVITY_LIMIT+GRAVITY_SLACK+1e-9)).toBeLessThan(0);
});

function sample(points:Point[]):Drawing {
  return {canvas:{x:-100,y:-100,w:400,h:400},items:[],pins:[],links:[
    {id:'a',from:'u',to:'v',primary:false,points,
      label:{text:'line',font:9,weight:400,w:32,h:12,lineHeight:12},
      labelBox:{x:52,y:44,w:32,h:12}},
  ]};
}

it('follows the local run beside the label, independent of endpoint order',()=>{
  const points=[{x:0,y:0},{x:100,y:100},{x:240,y:100}];
  const d=sample(points);
  const a=alignLinkLabels(d).links[0]!, b=alignLinkLabels(sample([...points].reverse())).links[0]!;
  expect(a.labelSegment).toBe(0);
  expect(b.labelSegment).toBe(1);
  const box=labelArea(a)!;
  expect(box.rotation).toBe(45);
  expect(labelArea(b)!.rotation).toBe(45);
  expect(box.x).toBeCloseTo(labelArea(b)!.x);
  expect(a.labelBox!.w).toBeCloseTo((32+12)/Math.SQRT2);
  expect(d.links[0]!.labelSegment).toBeUndefined();
});

it('turns the caption of a steep backslash cable to read bottom to top, in either direction, and moves nothing',()=>{
  // 73 degrees below the horizontal, leaning right as it goes down: the old rule read it top to bottom.
  const points=[{x:0,y:0},{x:30,y:100}], lean=Math.atan(100/30)*180/Math.PI;
  const forward=alignLinkLabels(sample(points)).links[0]!, backward=alignLinkLabels(sample([...points].reverse())).links[0]!;
  for (const w of [forward,backward]) {
    expect(w.labelSegment).toBe(0);
    const area=labelArea(w)!;
    // All geometry keeps the lean, so the stored box is that of the unturned rule and no label moves. The gate compares saved layouts bit for bit.
    expect(area.rotation).toBe(lean);
    const own=boxBounds(area);
    for (const k of ['x','y','w','h'] as const) expect(w.labelBox![k]).toBeCloseTo(own[k],9);
    // Only the writers turn the lean to the reading direction.
    expect(readingAngle(area.rotation!)).toBeCloseTo(lean-180,9);
    expect(readingAngle(area.rotation!)).toBeLessThan(-90);
  }
  for (const k of ['x','y','w','h'] as const) expect(backward.labelBox![k]).toBeCloseTo(forward.labelBox![k],9);
  const shallow=alignLinkLabels(sample([{x:0,y:0},{x:100,y:100*Math.tan(59*Math.PI/180)}])).links[0]!;
  expect(readingAngle(labelArea(shallow)!.rotation!)).toBeCloseTo(59,9);
});

it('switches sides to keep clear of an unrelated wire and a group rim',()=>{
  for (const frame of [false,true]) {
    const d=sample([{x:50,y:0},{x:50,y:100}]);
    if (frame) d.items.push({id:'group',kind:'group',x:60,y:-40,w:100,h:200,margin:0,
      title:d.links[0]!.label!,titleBox:{x:70,y:-30,w:32,h:12}});
    else d.links.push({id:'other',primary:false,from:'m',to:'n',points:[{x:60,y:0},{x:60,y:100}]});
    const result=alignLinkLabels(d).links[0]!;
    expect(result.labelSegment).toBe(0);
    expect(result.labelBox!.x+result.labelBox!.w).toBeLessThan(50);
  }
});

/** A drop that leaves one frame and enters another. The fixed positions of the search all cross a
 * rim or meet a terminal, so the caption fits only in the room between the two rims. */
function drop(top:number,room:number,length:number,reversed=false):Drawing {
  const points=[{x:50,y:0},{x:50,y:length}];
  const d=sample(reversed?points.reverse():points), wire=d.links[0]!;
  wire.label={...wire.label!,w:44,h:11};
  wire.labelBox={x:2,y:82,w:44,h:11};
  const pin=(id:string,y:number)=>({id,owner:id,kind:'anonymous' as const,active:true,side:'S' as const,x:47,y,w:6,h:6});
  d.pins.push(pin('u',-3),pin('v',length-3));
  const frame=(id:string,y:number,h:number)=>({id,kind:'group' as const,x:-60,y,w:220,h,margin:0,
    title:wire.label!,titleBox:{x:-50,y:y+(id==='upper'?4:h-16),w:44,h:11}});
  d.items.push(frame('upper',-80,top+80),frame('lower',top+room,120));
  return d;
}

it('slides the caption into the room between two group rims, from either end of the run',()=>{
  const a=alignLinkLabels(drop(66,59,175)).links[0]!;
  expect(a.labelSegment).toBe(0);
  expect(labelArea(a)!.rotation).toBe(-90);
  // 2 px of clear space at each rim; the place nearest the reserved one (centre y 87.5) is the upper limit
  expect(a.labelBox).toMatchObject({w:11,h:44});
  expect(a.labelBox!.y).toBeCloseTo(68);
  expect(a.labelBox!.x+a.labelBox!.w).toBeLessThan(50);
  const b=alignLinkLabels(drop(66,59,175,true)).links[0]!;
  expect(b.labelSegment).toBe(0);
  expect(b.labelBox!.x).toBeCloseTo(a.labelBox!.x);
  expect(b.labelBox!.y).toBeCloseTo(a.labelBox!.y);
});

it('keeps the horizontal caption when no stretch of the run holds it',()=>{
  // 48 px are necessary: 43 from the terminal to the upper rim, 47 between the rims, 44 to the lower terminal
  const d=drop(46,47,140);
  expect(alignLinkLabels(d)).toBe(d);
  // an exact fit touches both rims, and touching is no collision
  expect(alignLinkLabels(drop(46,48,141)).links[0]!.labelBox).toMatchObject({y:48,h:44});
});

/** Another wire, which the caption of the labelled cable must keep clear of. */
function rung(d:Drawing,id:string,a:Point,b:Point) {
  d.links.push({id,primary:false,from:id+'-a',to:id+'-b',points:[a,b]});
}

it('takes the part of a free stretch that is on the canvas',()=>{
  const d=sample([{x:50,y:0},{x:50,y:200}]), wire=d.links[0]!;
  wire.label={...wire.label!,w:44,h:11};
  // Reserved near the lower end. The canvas ends at y 180, so the caption (48 px with its
  // clear space) can reach no lower than centre y 156.
  wire.labelBox={x:2,y:164.5,w:44,h:11};
  d.canvas={x:-100,y:-100,w:400,h:280};
  // Three crossing wires block every centre from y 16 to y 144, and with it the middle and the quarter points.
  for (const y of [40,80,120]) rung(d,'rung'+y,{x:0,y},{x:100,y});
  const placed=alignLinkLabels(d).links[0]!;
  expect(placed.labelSegment).toBe(0);
  expect(placed.labelBox!.y+placed.labelBox!.h).toBeCloseTo(178,4);
});

it('stops a caption on a diagonal where its upright extent would hold the bend, from either end',()=>{
  // A diagonal run from (0,0) to the bend at (160,160), then a level run. `at` is a point `s` px
  // along the diagonal and `o` px across it.
  const r=Math.SQRT1_2, at=(s:number,o=0)=>({x:(s-o)*r,y:(s+o)*r});
  const drawing=(reversed:boolean)=>{
    const points=[{x:0,y:0},{x:160,y:160},{x:300,y:160}];
    const d=sample(reversed?points.reverse():points);
    // Reserved 206 px along the diagonal, 20 px before the bend. The upright extent of the turned
    // caption is a square of 31.1 px, so it holds the bend from 204.3 px on.
    d.links[0]!.labelBox={x:at(206).x-16,y:at(206).y-6,w:32,h:12};
    // Two parallel cables block both sides of the diagonal. Rungs block its inline places up to
    // 168 px, and all places on the level run.
    rung(d,'left',at(-20,12),at(240,12));
    rung(d,'right',at(-20,-12),at(240,-12));
    for (const s of [20,55,90,125,150]) rung(d,'rung'+s,at(s,-30),at(s,30));
    for (const x of [170,200,230,260,290]) rung(d,'post'+x,{x,y:100},{x,y:220});
    d.canvas={x:-100,y:-100,w:500,h:400};
    return d;
  };
  for (const reversed of [false,true]) {
    const placed=alignLinkLabels(drawing(reversed)).links[0]!;
    expect(placed.labelSegment).toBe(reversed?1:0);
    const box=placed.labelBox!;
    // The extent ends at the bend, on both axes, and does not hold it.
    expect(box.x+box.w).toBeCloseTo(160,3);
    expect(box.y+box.h).toBeCloseTo(160,3);
    expect(box.x+box.w).toBeLessThanOrEqual(160);
  }
});

it('retains the safe original when the run is too short or degenerate',()=>{
  const d=sample([{x:50,y:40},{x:50,y:40},{x:50,y:60}]);
  expect(alignLinkLabels(d)).toBe(d);
});

const vertical=parse(readFileSync('goldens/synthetic/a-vertical-link-label-reads-bottom-to-top.yaml','utf8'));
it('stores and checks rotated bounds, with editable, bound draw.io text and byte-identical replay',()=>{
  const d=autoLayout(vertical).recommended.drawing;
  const wire=d.links[0]!;
  expect(wire.labelSegment).toBe(0);
  expect(wire.labelBox).toMatchObject({w:wire.label!.h,h:wire.label!.w});
  expect(evaluate(makeNetwork(vertical),d).errors).toEqual([]);
  const svg=renderAutoSvg(d);
  expect(svg).toMatch(/class="pg-cable-label" data-pg-kind="link-label" data-cable="named" transform="rotate\(-90 /);
  const xml=renderAutoDrawio(d);
  const cells=Array.from(new DOMParser().parseFromString(xml,'text/xml').getElementsByTagName('object'));
  const child=cells.find(c=>c.getAttribute('pg-kind')==='link-label')!;
  expect(child.getAttribute('pg-of')).toBe('named');
  expect(child.getAttribute('label')).toBe('Hello');
  const cell=child.getElementsByTagName('mxCell')[0]!;
  expect(cell.getAttribute('parent')).toBe('pg-link~named');
  expect(cell.getAttribute('style')).toContain('rotation=-90;');
  expect(cells.filter(c=>c.getAttribute('label')==='Hello')).toHaveLength(1);
  const restored=restoreAutoLayout(vertical,saveAutoLayout(vertical,d));
  expect(renderAutoSvg(restored)).toBe(svg);
  expect(renderAutoDrawio(restored)).toBe(xml);
  wire.labelBox!.w++;
  expect(()=>saveAutoLayout(vertical,d)).toThrow(/Invalid label segment/);
  wire.labelSegment=20;
  expect(()=>renderAutoSvg(d)).toThrow(/invalid label segment/);
});

it('turns every caption of a sheet where the fixed positions of two cables are blocked',()=>{
  const sheet=parse(readFileSync('goldens/synthetic/a-link-label-takes-a-free-stretch-of-its-cable.yaml','utf8'));
  const d=autoLayout(sheet).recommended.drawing;
  expect(evaluate(makeNetwork(sheet),d).errors).toEqual([]);
  expect(d.links.filter(w=>w.labelBox && w.labelSegment===undefined).map(w=>w.id)).toEqual([]);
  const restored=restoreAutoLayout(sheet,saveAutoLayout(sheet,d));
  expect(renderAutoSvg(restored)).toBe(renderAutoSvg(d));
});

it('gives every label of the sheet the reading direction of the gravity rule, and keeps both a steep and a shallow backslash cable',()=>{
  const sheet=parse(readFileSync('goldens/synthetic/a-label-on-a-steep-backslash-cable-reads-bottom-to-top.yaml','utf8'));
  const d=autoLayout(sheet).recommended.drawing;
  expect(evaluate(makeNetwork(sheet),d).errors).toEqual([]);
  const svg=new DOMParser().parseFromString(renderAutoSvg(d),'text/xml');
  const written=new Map(Array.from(svg.getElementsByTagName('g')).filter(g=>g.getAttribute('class')==='pg-cable-label')
    .map(g=>[g.getAttribute('data-cable')!,/^rotate\((-?[\d.e-]+) /.exec(g.getAttribute('transform') ?? '')?.[1]]));
  const drawio=new DOMParser().parseFromString(renderAutoDrawio(d),'text/xml');
  // The labels of the fixture are unique, so the text of a label finds its cell.
  const drawn=new Map(Array.from(drawio.getElementsByTagName('object')).filter(o=>o.getAttribute('pg-kind')==='link-label')
    .map(o=>[o.getAttribute('label')!,/rotation=(-?[\d.e-]+);/.exec(o.getElementsByTagName('mxCell')[0]!.getAttribute('style') ?? '')?.[1]]));
  const leans:number[]=[];
  for (const w of d.links) if (w.labelBox && w.labelSegment!==undefined) {
    const a=w.points[w.labelSegment]!, b=w.points[w.labelSegment+1]!;
    const lean=labelLean(b.x-a.x,b.y-a.y);
    leans.push(lean);
    const expected=lean>GRAVITY_LIMIT+GRAVITY_SLACK ? lean-180 : lean;
    expect(Number(written.get(w.id)??0),w.id).toBeCloseTo(lean===0?0:expected,5);
    // The automatic draw.io export writes the same reading direction in the rotation of the label cell.
    if (lean!==0) expect(Number(drawn.get(w.label!.text)),`draw.io ${w.id}`).toBeCloseTo(expected,5);
    else expect(drawn.has(w.label!.text)).toBe(false);
  }
  const steepest=Math.max(...leans.filter(l=>l>0));
  expect(steepest,'fixture drift: no steep backslash cable').toBeGreaterThan(GRAVITY_LIMIT+GRAVITY_SLACK);
  const shallow=leans.filter(l=>l>0 && l<GRAVITY_LIMIT);
  expect(shallow.length,'fixture drift: no shallow backslash cable').toBeGreaterThan(0);
  const restored=restoreAutoLayout(sheet,saveAutoLayout(sheet,d));
  expect(renderAutoSvg(restored)).toBe(renderAutoSvg(d));
  expect(renderAutoDrawio(restored)).toBe(renderAutoDrawio(d));
});

it('leaves old drawings with horizontal labels unchanged at replay',()=>{
  const d=structuredClone(autoLayout(vertical).recommended.drawing);
  const w=d.links[0]!,r=w.labelBox!,c=w.label!;
  delete w.labelSegment;
  w.labelBox={x:r.x+(r.w-c.w)/2,y:r.y+(r.h-c.h)/2,w:c.w,h:c.h};
  const restored=restoreAutoLayout(vertical,saveAutoLayout(vertical,d));
  expect(renderAutoSvg(restored)).not.toContain('transform="rotate(');
  expect(renderAutoDrawio(restored)).not.toContain('pg-kind="link-label"');
});
