import { describe, it, expect, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { autoLayout, evaluate, makeNetwork, parseTopology, renderAutoPng, saveAutoLayout } from '../src/auto/index.js';
import * as families from '../src/auto/search.js';
import { gridCache, placeGrid } from '../src/auto/grid.js';
import { checkRasterSize } from '../src/render/raster.js';

const source='nodes: {left: [a,b], right: [c,d]}\nlinks: [[left.a,right.c],[left.b,right.d]]';
const doc=parseTopology(source);

describe('request-local work and distinct results',()=>{
  it('shares paired grid starts and isolates writes, resizing and owner projections',()=>{
    const net=makeNetwork(doc);
    const cache=gridCache();
    cache.place(net,0).left!.x+=1000;
    for (const i of [1,0]) expect(cache.place(net,i)).toEqual(placeGrid(net,i));
    expect(cache.stats).toEqual({searches:1,hits:2});
    net.items[0]!.w+=100;
    expect(cache.place(net,0)).toEqual(placeGrid(net,0));
    net.pins[0]!.owner=net.items[1]!.id;
    expect(cache.place(net,0)).toEqual(placeGrid(net,0));
    expect(cache.place(net,2)).toEqual(placeGrid(net,2));
    expect(cache.stats).toEqual({searches:4,hits:2});
    expect(gridCache().stats.hits).toBe(0);
  });

  it('reports provenance for duplicates without returning identical drawings',()=>{
    const d=parseTopology('nodes: {a: {}, b: {}}\nlinks: [[a,b]]');
    const result=autoLayout(d);
    const all=[result.recommended,...result.alternatives];
    expect(new Set(all.map(c=>JSON.parse(saveAutoLayout(d,c.drawing)).geometry)).size).toBe(all.length);
    expect(result.recommended.alsoFoundBy?.some(p=>p.engine==='general')).toBe(true);
    expect(result.work!.duplicates).toBeGreaterThan(0);
    const isolated=autoLayout(parseTopology('nodes: {alone: {}}'));
    expect(isolated.alternatives).toHaveLength(0);
    expect(isolated.recommended.alsoFoundBy).toHaveLength(isolated.work!.duplicates);
  });

  it('budgets both families deterministically and keeps validation',()=>{
    const a=autoLayout(doc,{fast:true});
    expect(a).toEqual(autoLayout(doc,{fast:true}));
    expect(a.work!.budget).toBe('fast');
    expect(a.work!.routes).toBeLessThanOrEqual(24);
    expect(a.work!.refinements).toBeLessThanOrEqual(4);
    for(const c of [a.recommended,...a.alternatives]) expect(evaluate(makeNetwork(doc),c.drawing).errors).toEqual([]);
  });

  it('retries the full portfolio only after both shortlists fail and retains the diagnostics',()=>{
    const full=autoLayout(doc);
    const original=families.searchFamily;
    const spy=vi.spyOn(families,'searchFamily').mockImplementation(job=>{
      if(!job.fast) return original(job);
      return {candidates:[],refused:[{engine:job.family==='general'?'general':'grid',variant:0,errors:['no route']}],
        gridSearches:0,gridCacheHits:0,routes:1,refinements:0};
    });
    try {
      const retried=autoLayout(doc,{fast:true});
      expect(spy.mock.calls.map(([j])=>[j.family,j.fast])).toEqual([
        ['established',true],['general',true],['established',false],['general',false]]);
      expect(retried.recommended).toEqual(full.recommended);
      expect(retried.alternatives).toEqual(full.alternatives);
      expect(retried.refused).toHaveLength(full.refused.length+2);
      expect(retried.work).toEqual({...full.work,budget:'fallback',routes:full.work!.routes+2});
    } finally { spy.mockRestore(); }
  });

  it('supports parallel library calls from an inline Node module',()=>{
    const result=spawnSync(process.execPath,['--input-type=module','-e',`
      import {autoLayoutParallel,parseTopology} from './dist/index.js';
      const result=await autoLayoutParallel(parseTopology('nodes: {a: {}}'));
      if (!result.recommended.drawing) process.exitCode=1;
    `],{encoding:'utf8'});
    expect(result.status,result.stderr).toBe(0);
  });

  it('executes both compiled workers and exports the same ordered choices after an edit',()=>{
    const dir=mkdtempSync(join(tmpdir(),'pg-workers-'));
    const path=(n:string)=>join(dir,n);
    try {
      writeFileSync(path('prior.json'),saveAutoLayout(doc,autoLayout(doc).recommended.drawing));
      writeFileSync(path('edit.yaml'),source.replace(',[left.b,right.d]',''));
      for(const fast of [false,true]) {
        const run=(parallel:boolean)=>{
          const name=String(fast)+'-'+parallel;
          const result=spawnSync(process.execPath,['bin/portograph.mjs','layout',path('edit.yaml'),
            '--previous',path('prior.json'),'-o',path(name+'.json'),'--alternatives',path(name),
            ...(fast?['--fast']:[]),...(parallel?['--parallel']:[])],{encoding:'utf8'});
          expect(result.status,result.stderr).toBe(0);
          return [readFileSync(path(name+'.json'),'utf8'),...readdirSync(path(name)).sort().map(f=>readFileSync(join(path(name),f),'utf8'))];
        };
        expect(run(true)).toEqual(run(false));
      }
    } finally { rmSync(dir,{recursive:true,force:true}); }
  });
});

it('preflights the PNG allocation and offers a usable lower scale',()=>{
  const canvas={w:26256,h:9193};
  let message='';
  try { checkRasterSize(canvas.w,canvas.h,2); }
  catch(e) {message=String(e);}
  expect(message).toContain('52512 × 18386');
  const scale=Number(/--scale (\S+)/.exec(message)![1]);
  expect(()=>checkRasterSize(canvas.w,canvas.h,scale)).not.toThrow();
  const drawing=autoLayout(doc).recommended.drawing;
  expect(()=>renderAutoPng({...drawing,canvas:{...drawing.canvas,...canvas}})).toThrow(/--scale/);
  expect(()=>checkRasterSize(8192,8192,1)).not.toThrow();
  expect(()=>checkRasterSize(8193,8192,1)).toThrow(/PNG size/);
});
