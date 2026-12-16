import { readFileSync } from 'node:fs';
import { parse } from '../src/input.js';
import { expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import { autoLayout, evaluate, makeNetwork, renderAutoDrawio, renderAutoSvg,
  restoreAutoLayout, saveAutoLayout } from '../src/auto/index.js';
import { alignLinkLabels, labelArea } from '../src/auto/link-labels.js';
import { labelAngle } from '../src/geometry/link-label.js';
import type { Drawing, Point } from '../src/auto/types.js';

it.each([[1,0,0],[0,2,-90],[1,1,45],[-1,1,-45],[0.000002,40,-90],[100,0.000001,0]] as const)(
  'keeps text upright for (%d,%d) in either direction',(dx,dy,degrees)=>{
    expect(labelAngle(dx,dy)).toBeCloseTo(degrees);
    expect(labelAngle(-dx,-dy)).toBeCloseTo(degrees);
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

/** Whether a caption sits on its run: the feet of its letters point to the cable. `across` is
 * the way from the centre of the caption to the run, measured along the feet. */
function sits(d:Drawing,id='a') {
  const wire=d.links.find(w=>w.id===id)!, area=labelArea(wire)!;
  const a=wire.points[wire.labelSegment!]!, b=wire.points[wire.labelSegment!+1]!;
  const turn=labelAngle(b.x-a.x,b.y-a.y)*Math.PI/180, feet={x:-Math.sin(turn),y:Math.cos(turn)};
  const centre={x:area.x+area.w/2,y:area.y+area.h/2}, len=Math.hypot(b.x-a.x,b.y-a.y);
  const t=((centre.x-a.x)*(b.x-a.x)+(centre.y-a.y)*(b.y-a.y))/len/len;
  const across=(a.x+t*(b.x-a.x)-centre.x)*feet.x+(a.y+t*(b.y-a.y)-centre.y)*feet.y;
  return across>1;
}

it.each([
  ['a backslash run',[{x:0,y:0},{x:60,y:200}],{x:-10,y:100}],
  ['a slash run',[{x:60,y:0},{x:0,y:200}],{x:70,y:100}],
  ['a shallow run',[{x:0,y:0},{x:200,y:40}],{x:100,y:40}],
] as const)('sits a caption on %s when its reserved place is on the hanging side, from either end',(_,points,reserved)=>{
  for (const run of [[...points],[...points].reverse()]) {
    const d=sample(run);
    d.links[0]!.labelBox={x:reserved.x-16,y:reserved.y-6,w:32,h:12};
    const placed=alignLinkLabels(d);
    expect(placed.links[0]!.labelSegment).toBe(0);
    expect(sits(placed)).toBe(true);
    // Above the cable: the centre of the caption is higher than the point of the run below it.
    const box=placed.links[0]!.labelBox!, x=box.x+box.w/2;
    const [a,b]=points, level=a.y+(x-a.x)*(b.y-a.y)/(b.x-a.x);
    expect(box.y+box.h/2).toBeLessThan(level);
  }
});

it('sits a caption on the left of a vertical run when its reserved place is on the right',()=>{
  for (const points of [[{x:50,y:0},{x:50,y:100}],[{x:50,y:100},{x:50,y:0}]]) {
    const d=sample(points);
    // `sample` reserves the place from x 52 to x 84: right of the cable.
    const placed=alignLinkLabels(d);
    expect(labelArea(placed.links[0]!)!.rotation).toBe(-90);
    expect(sits(placed)).toBe(true);
    expect(placed.links[0]!.labelBox!.x+placed.links[0]!.labelBox!.w).toBeCloseTo(46);
  }
});

// This test passes with the search before the sitting rule too: it guards a caption that the
// rule must not lose, not the rule. The tests above and below fail without the rule.
it('does not lose a caption whose sitting side is blocked: it takes the other side',()=>{
  // A parallel wire on the sitting side of each run: 10 px left of the vertical, 10 px above the leaning one.
  const vertical=sample([{x:50,y:0},{x:50,y:100}]);
  rung(vertical,'beside',{x:40,y:0},{x:40,y:100});
  const hung=alignLinkLabels(vertical);
  expect(hung.links[0]!.labelSegment).toBe(0);
  expect(sits(hung)).toBe(false);
  expect(hung.links[0]!.labelBox!.x).toBeCloseTo(54);
  const leaning=sample([{x:0,y:0},{x:60,y:200}]);
  leaning.links[0]!.labelBox={x:54,y:94,w:32,h:12};
  rung(leaning,'beside',{x:10,y:-3},{x:70,y:197});
  const under=alignLinkLabels(leaning);
  expect(under.links[0]!.labelSegment).toBe(0);
  expect(labelArea(under.links[0]!)!.rotation).toBeCloseTo(labelAngle(60,200));
  expect(sits(under)).toBe(false);
});

it('lifts a caption from below a level run to the clear place above it, and only then',()=>{
  const level=(y:number)=>{
    const d=sample([{x:0,y:50},{x:200,y:50}]);
    d.links[0]!.labelBox={x:84,y,w:32,h:12};
    return d;
  };
  // Reserved 4 px below the cable: the caption takes the same place along the run, 4 px above it.
  const lifted=alignLinkLabels(level(54)).links[0]!;
  expect(lifted.labelSegment).toBeUndefined();
  expect(lifted.labelBox).toEqual({x:84,y:34,w:32,h:12});
  // An inline chip rises too.
  expect(alignLinkLabels(level(44)).links[0]!.labelBox).toEqual({x:84,y:34,w:32,h:12});
  // A caption that sits keeps its reserved place, also when that is not a place of the search.
  const sitting=level(35);
  sitting.links[0]!.labelBox!.x=91;
  expect(alignLinkLabels(sitting)).toBe(sitting);
  // A wire 10 px above the whole run blocks the sitting side: the caption stays below, where it was.
  const blocked=level(54);
  rung(blocked,'above',{x:0,y:40},{x:200,y:40});
  expect(alignLinkLabels(blocked)).toBe(blocked);
  // A wire above the middle only: the caption slides along the run to the nearest clear place above.
  const partly=level(54);
  rung(partly,'above',{x:60,y:40},{x:140,y:40});
  const slid=alignLinkLabels(partly).links[0]!.labelBox!;
  expect(slid.y).toBe(34);
  expect(slid.x+slid.w<=58 || slid.x>=142).toBe(true);
});

it('takes an opening on the sitting side before a fixed position on the other side of the same run',()=>{
  const d=sample([{x:50,y:0},{x:50,y:200}]);
  // Stubs on the left end 2 px from the cable. Each blocks the centres within 18 px of it, so
  // the reserved place (centre y 50), the middle, the quarter points and the two ends are
  // blocked on the left, and four stretches of 5 px stay free. The right side is clear.
  for (const y of [18,59,100,141,182]) rung(d,'stub'+y,{x:30,y},{x:48,y});
  const placed=alignLinkLabels(d);
  expect(sits(placed)).toBe(true);
  // The free stretch nearest the reserved place is centre y 36 to 41; its near end is 41.
  expect(placed.links[0]!.labelBox!.y).toBeCloseTo(25);
});

it('takes the other side of the nearest run before a sitting place on a farther run',()=>{
  const d=sample([{x:0,y:0},{x:60,y:200},{x:260,y:260}]);
  // Reserved left of the steep run. A parallel wire 10 px to its right blocks its sitting side.
  d.links[0]!.labelBox={x:4,y:94,w:32,h:12};
  rung(d,'beside',{x:10,y:-3},{x:70,y:197});
  const placed=alignLinkLabels(d);
  expect(placed.links[0]!.labelSegment).toBe(0);
  expect(sits(placed)).toBe(false);
  // Without the blocking wire, the caption sits on that run.
  d.links.pop();
  expect(sits(alignLinkLabels(d))).toBe(true);
});

it('takes the other side where the sitting place is next to the cable of another link',()=>{
  const beside=(x:number)=>{
    const d=sample([{x:50,y:0},{x:50,y:100}]);
    rung(d,'near',{x,y:0},{x,y:100});
    return alignLinkLabels(d);
  };
  // The sitting caption is from x 34 to x 46. A cable at x 30 is 4 px from it: no room. The
  // right side is free, so the caption stands there.
  const away=beside(30);
  expect(sits(away)).toBe(false);
  expect(away.links[0]!.labelBox!.x).toBeCloseTo(54);
  // A cable 11 px from the caption leaves the room, and a cable 10 px from it does not.
  expect(sits(beside(23))).toBe(true);
  expect(sits(beside(24))).toBe(false);
});

it('sits next to the cable of another link when neither side has room',()=>{
  const d=sample([{x:50,y:0},{x:50,y:100}]);
  rung(d,'left',{x:30,y:0},{x:30,y:100});
  rung(d,'right',{x:70,y:0},{x:70,y:100});
  const placed=alignLinkLabels(d);
  expect(sits(placed)).toBe(true);
  expect(placed.links[0]!.labelBox!.x+placed.links[0]!.labelBox!.w).toBeCloseTo(46);
});

it('moves along the sitting side to a place with room before it takes the other side',()=>{
  const d=sample([{x:50,y:0},{x:50,y:200}]);
  // A cable 4 px from the sitting caption, from y 0 to y 110. The reserved place (centre y 50)
  // and the middle have no room. The quarter point at y 141 has: the caption starts at y 125.
  rung(d,'near',{x:30,y:0},{x:30,y:110});
  const placed=alignLinkLabels(d);
  expect(sits(placed)).toBe(true);
  expect(placed.links[0]!.labelBox!.y).toBeCloseTo(125);
});

it('leaves a caption below a level run when the place above is next to the cable of another link',()=>{
  const level=(y:number)=>{
    const d=sample([{x:0,y:50},{x:200,y:50}]);
    d.links[0]!.labelBox={x:84,y:54,w:32,h:12};
    rung(d,'above',{x:0,y},{x:200,y});
    return d;
  };
  // The caption above is from y 34 to y 46. A cable at y 28 is 6 px from it.
  const near=level(28);
  expect(alignLinkLabels(near)).toBe(near);
  expect(alignLinkLabels(level(23)).links[0]!.labelBox).toEqual({x:84,y:34,w:32,h:12});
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

it('sits every caption of a sheet with steep, shallow, vertical and level cables',()=>{
  const sheet=parse(readFileSync('goldens/synthetic/a-link-label-sits-on-its-cable.yaml','utf8'));
  const d=autoLayout(sheet).recommended.drawing;
  expect(evaluate(makeNetwork(sheet),d).errors).toEqual([]);
  const labelled=d.links.filter(w=>w.labelBox);
  expect(labelled.map(w=>w.label!.text).sort()).toEqual(['quay','ramp','rise','spare','steep','trunk','uplink']);
  const turned=labelled.filter(w=>w.labelSegment!==undefined);
  // The sitting place of `ramp` is between its cable and the cable of `quay`: it takes the other side.
  expect(turned.filter(w=>!sits(d,w.id)).map(w=>w.label!.text)).toEqual(['ramp']);
  // The feet point right on a vertical run: the caption is on its left.
  const upright=turned.filter(w=>labelArea(w)!.rotation===-90);
  expect(upright.map(w=>w.label!.text).sort()).toEqual(['quay','ramp','rise']);
  for (const w of upright) {
    const cable=w.points[w.labelSegment!]!.x, box=w.labelBox!;
    if (w.label!.text==='ramp') expect(box.x).toBeGreaterThan(cable);
    else expect(box.x+box.w).toBeLessThan(cable);
  }
  // A caption beside a level cable is not turned: it stands above the cable.
  const flat=labelled.filter(w=>w.labelSegment===undefined);
  expect(flat.map(w=>w.label!.text)).toEqual(['spare']);
  for (const w of flat) expect(w.labelBox!.y+w.labelBox!.h).toBeLessThan(Math.min(...w.points.map(p=>p.y)));
  const restored=restoreAutoLayout(sheet,saveAutoLayout(sheet,d));
  expect(renderAutoSvg(restored)).toBe(renderAutoSvg(d));
});

it('keeps the captions of two parallel cables outside the pair',()=>{
  const sheet=parse(readFileSync('goldens/synthetic/a-link-label-stands-clear-of-the-cable-of-another-link.yaml','utf8'));
  const d=autoLayout(sheet).recommended.drawing;
  expect(evaluate(makeNetwork(sheet),d).errors).toEqual([]);
  const named=(text:string)=>d.links.find(w=>w.label?.text===text)!;
  const pair=[named('shaft'),named('stair')].sort((p,q)=>p.points[0]!.x-q.points[0]!.x);
  const [left,right]=pair.map(w=>w.points[w.labelSegment!]!.x) as [number,number];
  expect(pair.map(w=>labelArea(w)!.rotation)).toEqual([-90,-90]);
  expect(pair[0]!.labelBox!.x+pair[0]!.labelBox!.w).toBeLessThan(left);
  expect(pair[1]!.labelBox!.x).toBeGreaterThan(right);
  expect(sits(d,pair[0]!.id)).toBe(true);
  expect(sits(d,pair[1]!.id)).toBe(false);
  for (const text of ['tunnel','bridge']) {
    const w=named(text);
    expect(w.labelSegment).toBeUndefined();
    expect(w.labelBox!.y+w.labelBox!.h).toBeLessThan(Math.min(...w.points.map(p=>p.y)));
  }
  const restored=restoreAutoLayout(sheet,saveAutoLayout(sheet,d));
  expect(renderAutoSvg(restored)).toBe(renderAutoSvg(d));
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
