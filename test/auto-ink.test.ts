import { describe, expect, it } from 'vitest';
import { autoLayout, makeNetwork, parseTopology, renderAutoDrawio, renderAutoSvg, restoreAutoLayout, saveAutoLayout } from '../src/index.js';
import { compose, finishDrawing } from '../src/auto/evaluate.js';
import { center, placeScene } from '../src/auto/place.js';
import { iconPath } from '../src/render/icons.js';
import { iconStencilShape } from '../src/render/icon-stencil.js';

function replay(source:string) {
  const doc=parseTopology(source);
  const saved=saveAutoLayout(doc,autoLayout(doc).recommended.drawing);
  return restoreAutoLayout(doc,saved);
}

const flow='nodes: {a: [], b: []}\nlinks: [[a,b,{class: flow}]]';
describe('cable and card inks on replay',()=>{
  it.each([flow, 'nodes: {a: [], b: [], c: []}\nlinks: [[a,b,{class: flow}],[b,c,{class: flow}],[c,a,{class: flow}]]'])(
    'keeps explicit solid overrides on cables and mesh taps %s',source=>{
      const drawing=replay(source+'\nclasses: {flow: {line: solid}}');
      if(drawing.links.length===3) expect(drawing.items.some(b=>b.kind==='mesh')).toBe(true);
      for(const theme of ['auto','print'] as const) {
        const svg=renderAutoSvg(drawing,theme);
        expect(svg.match(/class="pg-cable"[^>]*stroke-dasharray="none"/g)).toHaveLength(drawing.links.length);
        if(theme==='auto') expect(svg).toContain('[data-class~="flow"]:not([stroke-dasharray])');
        expect(renderAutoDrawio(drawing,theme).match(/dashed=0;/g)).toHaveLength(drawing.links.length);
      }
    });
  it('retains the default print pattern and respects declaration order',()=>{
    for(const [drawing,dash] of [[replay(flow),'8 2 2 2'],
      [replay(flow.replace('class: flow','class: special flow')+'\nclasses: {flow: {line: solid}, special: {line: dotted}}'),'1 3']] as const){
      expect(renderAutoSvg(drawing,'print')).toContain('stroke-dasharray="'+dash+'"');
      expect(renderAutoDrawio(drawing,'print')).toContain('dashPattern='+dash+';');
    }
  });
  it('keeps old solid snapshots readable without a declaration marker',()=>{
    const doc=parseTopology(flow+'\nclasses: {flow: {line: solid}}');
    const old=autoLayout(parseTopology(flow)).recommended.drawing;
    const saved=saveAutoLayout(doc,old);
    expect(saveAutoLayout(doc,restoreAutoLayout(doc,saved))).toBe(saved);
  });
  it('distinguishes crossing primary runs in both exports while preserving width',()=>{
    const doc=parseTopology(`nodes: {a: [], b: [], c: [], d: []}
links: [[a,b,{id: across}],[b,c,{id: join}],[c,d,{id: down}]]
primaryPath: [across,join,down]`);
    const net=makeNetwork(doc);
    const positions=[[-150,0],[150,0],[0,-150],[0,150]] as const;
    const scene=placeScene(net,n=>Object.fromEntries(n.items.map(({id,w,h},i)=>{
      const [x,y]=positions[i]!;
      return [id,{x:x-w/2,y:y-h/2,w,h}];
    })),0);
    const ends=new Map(scene.pins.map(p=>[p.id,center(p)]));
    const drawing=compose(net,scene,net.links.map(l=>({...l,points:[ends.get(l.from)!,ends.get(l.to)!]})));
    expect(finishDrawing(net,drawing)).toMatchObject({errors:[],metrics:{crossings:1}});
    const d=restoreAutoLayout(doc,saveAutoLayout(doc,drawing));
    for(const theme of ['auto','light','dark','print','classic'] as const) {
      const svg=renderAutoSvg(d,theme), xml=renderAutoDrawio(d,theme);
      const strokes=Array.from(svg.matchAll(/class="pg-cable pg-primary"[^>]*stroke="([^"]+)" stroke-width="2.5"/g),m=>m[1]);
      const inks=Array.from(xml.matchAll(/strokeColor=([^;]+);strokeWidth=2.5;/g),m=>m[1]);
      for(const colours of [strokes,inks]){
        expect(colours).toHaveLength(3);
        expect(colours[0]).not.toBe(colours[2]);
      }
    }
  });
  it.each(['constructor','toString','__proto__'])('falls back to the star for %s',name=>{
    const d=replay('sheet: {nodeContent: card}\nnodes: {a: {icon: '+name+'}}\nlinks: []');
    const star=iconPath('default');
    expect(renderAutoSvg(d)).toContain('d="'+star+'"');
    expect(renderAutoDrawio(d)).toContain('shape='+iconStencilShape('default')+';');
  });
});
