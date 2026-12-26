import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  autoLayout, evaluate, makeNetwork, parseTopology, renderAutoDrawio, renderAutoSvg, restoreAutoLayout, saveAutoLayout,
} from '../src/index.js';

const sample = `title: Test network
nodes:
  edge: [p1, p2, spare]
  storage: [nic, nic]
links:
  - [edge.p1, storage.nic]
  - [edge.p2, storage.nic#2]
`;

describe('local diagram pipeline',()=>{
  it('refuses to certify stale port status under a new topology digest',()=>{
    const input='nodes: {sw: [{name: uplink, class: up}], host: [p]}\nlinks: [[sw.uplink,host.p]]';
    const drawing=autoLayout(parseTopology(input)).recommended.drawing;
    const changed=parseTopology(input.replace('class: up','class: down'));
    expect(()=>saveAutoLayout(changed,drawing)).toThrow(/port sw\.uplink class differs$/);
    const fresh=autoLayout(changed).recommended.drawing;
    const restored=restoreAutoLayout(changed,saveAutoLayout(changed,fresh));
    expect(renderAutoDrawio(restored)).toContain('pg-class="down"');
  });

  it('preserves duplicate authored captions and restores after reordering equivalent node maps',()=>{
    const input=parseTopology(`groups: {g: {role: core}, h: {label: 'g · core'}}
nodes: {c: {label: 'x [a]'}, a: {label: x}, b: {label: x}, r: {role: core}, s: {label: "r\\ncore"}}
links: [[a,b]]`);
    const drawing=autoLayout(input).recommended.drawing;
    expect(Object.fromEntries(drawing.items.map(b=>[b.id,b.title.text]))).toEqual({
      g:'g',h:'g · core',c:'x [a]',a:'x',b:'x',r:'r',s:'r\ncore',
    });
    const sorted={...input,nodes:Object.fromEntries(Object.entries(input.nodes).reverse())};
    expect(restoreAutoLayout(sorted,saveAutoLayout(input,drawing))).toEqual(drawing);
  });
  it('tries grid and continuous placement and ranks only valid drawings',()=>{
    const input=parseTopology(sample);
    const result=autoLayout(input);
    const candidates=[result.recommended,...result.alternatives];
    expect(candidates.length).toBeGreaterThan(0);
    for(const c of candidates) {
      expect(c.metrics.cost).toBeGreaterThanOrEqual(result.recommended.metrics.cost);
      expect(evaluate(makeNetwork(input),c.drawing).errors).toEqual([]);
      expect(c.drawing.pins).toHaveLength(5);
      expect(c.drawing.links).toHaveLength(2);
      expect(c.drawing.items.every(b=>b.kind==='node')).toBe(true);
    }
    for (const engine of ['grid','free'] as const) {
      const c=autoLayout(input,{engine}).recommended;
      expect(c.engine).toBe(engine);
      expect(c.drawing).toEqual(autoLayout(input,{engine}).recommended.drawing);
    }
  });
  it('restores exact editable geometry even after sorting JSON keys and rejects stale input and damaged saves',()=>{
    const doc=parseTopology(sample);
    const drawing=autoLayout(doc).recommended.drawing;
    const saved=saveAutoLayout(doc,drawing);
    const sorted=JSON.stringify(JSON.parse(saved),(_k,v)=>v && typeof v==='object'&&!Array.isArray(v)
      ?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
    const restored=restoreAutoLayout(doc,sorted);
    expect(renderAutoSvg(restored)).toBe(renderAutoSvg(drawing));
    expect(renderAutoDrawio(restored)).toBe(renderAutoDrawio(drawing));
    expect(()=>restoreAutoLayout(parseTopology(sample.replace('spare','mgmt')),saved)).toThrow(/different topology/);
    const bad=JSON.parse(saved);
    bad.drawing.links.pop();
    expect(()=>restoreAutoLayout(doc,JSON.stringify(bad))).toThrow(/damaged/);
    expect(()=>saveAutoLayout(doc,bad.drawing)).toThrow(/invalid/);
  });
  it.each([
    ['empty frames and unconnected nodes','groups: {empty: {}}\nnodes: {a: [mgmt], b: {}}'],
    ['parallel named cables','nodes: {left: [p], right: [q]}\nlinks: [[left.p,right.q],[left.p,right.q]]'],
    ['loop','nodes: {a: [out,in]}\nlinks: [[a.out,a.in]]'],
    ['a group frame as an endpoint','groups: {zone: {}}\nnodes: {a: {group: zone}, b: {}}\nlinks: [[zone,b]]'],
    ['link to own group boundary','groups: {zone: {}}\nnodes: {a: {group: zone}}\nlinks: [[a,zone]]'],
    ['shared ports','nodes: {x: [p], y: [], z: []}\nlinks: [[x.p,y],[z,x.p]]'],
    ['nested labels and intent',`groups: {west: {}, east: {}, inner: {parent: west, role: access}}
nodes:
  a: {group: inner, ports: [wan], description: example}
  b: {group: east, role: core}
links: [[a.wan,b,{label: uplink, id: feed}]]
primaryPath: [feed]
peers: [[a,b]]`],
  ])('supports %s',(_label,source)=>{
    const doc=parseTopology(source);
    const drawing=autoLayout(doc).recommended.drawing;
    expect(evaluate(makeNetwork(doc),drawing).errors).toEqual([]);
    expect(renderAutoDrawio(drawing)).toContain('mxGraphModel');
    expect(renderAutoSvg(drawing)).toContain('svg');
  });
  it('runs the CLI on a topology, saves alternatives, and renders from a saved layout',()=>{
    const dir=mkdtempSync(join(tmpdir(),'auto-cli-'));
    const run=(...args:string[])=>spawnSync(process.execPath,['bin/portograph.mjs',...args],{encoding:'utf8'});
    try{
      const path=(n:string)=>join(dir,n);
      const input=path('input.yaml'),svg=path('diagram.svg'),layout=path('save.json');
      writeFileSync(input,sample);
      const result=run('render',input,'--save-layout',layout,'--alternatives',path('choices'),'-o',svg);
      expect(result.status,result.stderr).toBe(0);
      expect(readFileSync(path('choices/01.svg'),'utf8')).toBe(readFileSync(svg,'utf8'));
      expect(run('render',input,'--layout',path('choices/02.json'),'-o',path('alternative.svg')).status).toBe(0);
      expect(readFileSync(path('alternative.svg'),'utf8')).toBe(readFileSync(path('choices/02.svg'),'utf8'));
      expect(run('layout',input,'-o',path('second.json')).status).toBe(0);
      expect(run('render',input,'--layout',layout,'-o',path('restore.svg')).status).toBe(0);
      expect(readFileSync(path('restore.svg'),'utf8')).toBe(readFileSync(svg,'utf8'));
      expect(run('render',input,'--layout',layout,'--no-legend','-o',path('bare.svg')).status).toBe(0);
      expect(readFileSync(path('bare.svg'),'utf8')).not.toContain('class="pg-legend"');
      for (const flag of ['--preview']) {
        const invalid=run('render',input,'--layout',layout,flag,'-o',path('ignored.svg'));
        expect(invalid.status).toBe(1);
        expect(invalid.stderr).toContain('hand-written layouts');
      }
      for(const ext of ['png','drawio']){
        const out=path('diagram.'+ext);
        expect(run('render',input,'--layout',layout,'-o',out).status).toBe(0);
        const data=readFileSync(out);
        if(ext==='png')expect(data.subarray(1,4).toString()).toBe('PNG');
        else expect(data.toString()).toContain('pg-kind="port"');
      }
      expect(run('render',input,'--save-layout',input,'-o',svg).status).toBe(2);
      expect(readFileSync(input,'utf8')).toBe(sample);
    }finally{rmSync(dir,{recursive:true,force:true})}
  });
});
