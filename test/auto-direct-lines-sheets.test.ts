import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parse } from '../src/input.js';
import { autoLayout, makeNetwork } from '../src/auto/index.js';
import { sizeUnit } from '../src/auto/evaluate.js';
import { detourGraph, routeLength, routeSpace } from '../src/auto/detour-graph.js';
import { detourScene } from '../src/auto/detour-scene.js';
import { graphWork } from '../src/auto/detour.js';
import { exposure, rimStrip } from '../src/auto/frame-routes.js';
import { frameGap } from '../src/auto/frames.js';
import type { Drawing } from '../src/auto/types.js';

// Whole corpus sheets through autoLayout: the bent retry after direct lines
// (route 1 of three-continents, the corner sites, the second search and the
// wire limit) and a title turn on a card sheet. Each lays out a large sheet,
// so the file is in the heavy group (vite.config.ts, docs/gates.md).
const sheet=(name:string)=>parse(readFileSync('goldens/synthetic/'+name+'.yaml','utf8'));
const frame=(d:Drawing,id:string)=>d.items.find(b=>b.id===id)!;

it('retries a link that stays bent with the detour search, and counts the retry apart from the chord trials',()=>{
  const doc=sheet('three-continents'),{recommended,work}=autoLayout(doc);
  const bentWork=work!.direct!.bent;
  // Every link still bent after the chords is a candidate, at most six.
  expect(bentWork.selected).toBeGreaterThan(0);
  expect(bentWork.selected).toBeLessThanOrEqual(6);
  expect(bentWork.checked).toBeGreaterThanOrEqual(1);
  expect(bentWork.probes).toBeGreaterThan(0);
  // The retry takes the shortest bent route of t2-2~loc-b-gw (route 1).
  expect(bentWork.changed).toBe(1);
  const w=recommended.drawing.links.find(l=>l.id==='t2-2~loc-b-gw')!;
  expect(w.points.length).toBeGreaterThan(2);
  // The search can close a site: the second route does not use the bends of the first.
  const net=makeNetwork(doc),unit=sizeUnit(net),scene=detourScene(recommended.drawing,net);
  const search=detourGraph(recommended.drawing,w,unit,scene)!;
  const first=search(graphWork(200_000),routeLength(w),false)!;
  const shut=new Set(first.points.slice(1,-1).map(p=>p.x+','+p.y));
  // On this drawing the link already runs on its shortest route, so with its
  // bends shut a second route may not exist; any route found avoids them.
  const second=search(graphWork(200_000),routeLength(w),false,shut);
  for(const p of second?.points.slice(1,-1) ?? []) expect(shut.has(p.x+','+p.y)).toBe(false);
});

it('gives a link that stays bent its shortest bent route past a frame corner, with a first bend beside a link of its own node',()=>{
  // The only corpus sheets that hold the case: three-continents and its twin with Top 3 first.
  for(const name of ['three-continents','three-continents-top-3-first']) {
    const doc=sheet(name),{recommended}=autoLayout(doc),d=recommended.drawing;
    const w=d.links.find(l=>l.id==='t2-2~loc-b-gw')!,pins=new Map(d.pins.map(p=>[p.id,p]));
    // Down off the bottom of Top 2.2, into the east face of Gateway B, three bends.
    expect([pins.get(w.from)!.side,pins.get(w.to)!.side]).toEqual(['S','E']);
    expect(w.points).toHaveLength(4);
    // The first bend stands beside the link of Top 2.2 to Gateway A1 and is not crowded.
    expect(recommended.metrics.crowdedBends).toBe(0);
    // No run along the rim of the MPLS frame.
    const mpls=d.items.find(b=>b.id==='mpls')!;
    expect(w.points.slice(1).reduce((sum,b,i)=>sum+exposure(w.points[i]!,b,mpls),0)).toBe(0);
  }
});

it('offers corner sites of a frame outside its rim strip',()=>{
  const doc=sheet('three-continents'),{recommended}=autoLayout(doc),d=recommended.drawing,net=makeNetwork(doc);
  const w=d.links.find(l=>l.id==='t2-2~loc-b-gw')!;
  const space=routeSpace(w,detourScene(d,net))!;
  const frames=d.items.filter(b=>b.kind==='group');
  const sites=[...space.frameSites(sizeUnit(net),false)];
  expect(sites.length).toBeGreaterThan(0);
  for(const p of sites) {
    // Each site is a corner of one frame, at least rimStrip out on both axes.
    const f=frames.find(r=>[r.x,r.x+r.w].some(x=>Math.abs(Math.abs(p.x-x)-Math.max(frameGap,rimStrip))<1e-9) &&
      [r.y,r.y+r.h].some(y=>Math.abs(Math.abs(p.y-y)-Math.max(frameGap,rimStrip))<1e-9))!;
    expect(f).toBeDefined();
  }
});

it('searches a crowded refusal once more with its crowded bends closed, and says when the wire limit cut the list',()=>{
  const {work}=autoLayout(sheet('three-canton-groups-close-up-to-a-band-gap'));
  const b=work!.direct!.bent;
  // Two first routes had crowded bends; one of the second searches gives a kept route.
  expect(b.reopened).toBe(2);
  expect(b.changed).toBe(3);
  // Six wires searched, more lone bent wires left: the limit cut the list (R4).
  expect(b.selected).toBe(6);
  expect(b.truncated).toBe(true);
  const short=autoLayout(sheet('a-short-lead-does-not-reverse-beside-its-port')).work!.direct!.bent;
  expect(short).toMatchObject({selected:2,truncated:false});
});

it('keeps the margin an ancestor had past its content on a corpus sheet',()=>{
  const {recommended,alternatives}=autoLayout(parse(readFileSync(
    'goldens/synthetic/a-refused-close-up-of-card-nodes-keeps-the-node-labels-in-order.yaml','utf8')));
  const before=alternatives.find(c=>!(c.revisions??[]).includes('direct-lines'))!.drawing,d=recommended.drawing;
  const low=(x:Drawing,id:string)=>{
    const kids=x.items.filter(b=>{
      for(let p=b.parent;p!==undefined;p=x.items.find(q=>q.id===p)!.parent) if(p===id) return true;
      return false;
    });
    const f=frame(x,id);
    return f.y+f.h-Math.max(...kids.map(b=>b.y+b.h));
  };
  for(const b of d.items) if(b.kind==='group' && b.titleBox.y<b.y+b.h/2) expect(low(d,b.id)).toBeLessThanOrEqual(low(before,b.id)+1e-6);
});
