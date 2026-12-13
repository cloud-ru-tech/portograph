import { describe, expect, it } from 'vitest';
import { autoLayout, evaluate, makeNetwork, parseTopology, renderAutoDrawio, renderAutoSvg, restoreAutoLayout, saveAutoLayout } from '../src/index.js';

const triangle = `nodes: {a: [], b: [], c: []}
links:
  - [a,b,{class: sync, label: clock, id: one}]
  - [c,b,{class: sync, label: clock, id: two}]
  - [a,c,{class: sync, label: clock, id: three}]`;

describe('logical mesh projection', () => {
  it('scopes print colours to the logical bus and taps even when provider tiles share the light blue',()=>{
    const drawing=autoLayout(parseTopology(triangle)).recommended.drawing;
    const css=renderAutoSvg(drawing).split('@media print{')[1]!.split('</style>')[0]!;
    expect(css).toContain('.pg-mesh [fill="#5388d1"]{fill:#707070}');
    expect(css).toContain('.pg-cable[stroke="#5388d1"]{stroke:#707070}');
    expect(css).toContain('.pg-snack [fill="#5388d1"]{fill:#7a7a7a}');
    expect(renderAutoSvg(drawing,'print')).toContain('fill="#707070"');
  });
  it.each(['sync','signal','flow'])('uses one labelled %s bar and keeps the original identities', name => {
    const doc = parseTopology(triangle.replaceAll('sync',name));
    const {recommended,alternatives} = autoLayout(doc);
    expect(doc.links).toHaveLength(3);
    for (const {drawing:d} of [recommended,...alternatives]) {
      const meshes=d.items.filter(b=>b.kind==='mesh');
      expect(meshes).toHaveLength(1);
      expect(meshes[0]!.mesh).toEqual([['one','a','b'],['two','c','b'],['three','a','c']]);
      expect(d.items.filter(b=>b.kind==='node')).toHaveLength(3);
      expect(d.links).toHaveLength(3);
      expect(evaluate(makeNetwork(doc),d).errors).toEqual([]);
      const svg=renderAutoSvg(d), xml=renderAutoDrawio(d);
      expect(svg.match(/clock mesh \(3 nodes\)/g)).toHaveLength(1);
      // The bus is one strip with no binding: a member link has no cell, and every tap ends on the strip.
      expect(xml.match(/<object id="pg-bus~:mesh:0" /g)).toHaveLength(1);
      expect(xml).not.toContain('pg-kind="link"');
      expect(xml.match(/<diagram /g)).toHaveLength(1);
      expect(xml).toContain('&#10;one: a – b&#10;two: c – b&#10;three: a – c"');
      expect(xml.match(/ target="pg-bus~:mesh:0"/g)).toHaveLength(d.links.length);
      const saved=saveAutoLayout(doc,d);
      const replay=restoreAutoLayout(doc,saved);
      expect(renderAutoDrawio(replay)).toBe(xml);
      expect(renderAutoSvg(replay)).toBe(svg);
    }
    const broken=structuredClone(recommended.drawing);
    broken.items.find(b=>b.mesh)!.mesh!.pop();
    expect(()=>saveAutoLayout(doc,broken)).toThrow(/invalid/);
  });

  it.each([
    ['physical',triangle.replaceAll('sync','physical')],
    ['custom',triangle.replaceAll('sync','my-sync')],
    ['different class',triangle.replace('sync','flow')],
    ['different label',triangle.replace('clock','time')],
    ['primary link',triangle+'\nprimaryPath: [one]'],
    ['parallel link',triangle+'\n  - [a,b,{class: sync, label: clock}]'],
    ['missing pair',triangle.split('\n').slice(0,-1).join('\n')],
    ['split ports',triangle.replace('a: []','a: [p,q]').replace('[a,b','[a.p,b').replace('[a,c','[a.q,c')],
    ['mixed named and anonymous',triangle.replace('a: []','a: [p]').replace('[a,b','[a.p,b')],
    ['frame',triangle.replace('a: [], ','')+'\ngroups: {a: {}}'],
  ])('does not aggregate %s',(_why,source)=>{
    const doc=parseTopology(source);
    expect(makeNetwork(doc).items.some(i=>i.mesh)).toBe(false);
    expect(makeNetwork(doc).links).toHaveLength(doc.links.length);
  });

  it('shares one named port across a logical mesh without losing a physical cable or an idle port',()=>{
    const doc=parseTopology(`groups: {site: {}, east: {parent: site}, west: {parent: site}}
nodes:
  a: {group: east, ports: [p, spare]}
  b: {group: west}
  c: {group: west}
  d: {group: east}
links:
  - [a.p,b,{class: sync}]
  - [a.p,c,{class: sync}]
  - [a.p,d,{class: sync}]
  - [b,c,{class: sync}]
  - [b,d,{class: sync}]
  - [c,d,{class: sync}]
  - [a.p,d,{class: physical, id: cable}]`);
    const d=autoLayout(doc).recommended.drawing;
    const bus=d.items.find(b=>b.mesh)!;
    expect(bus.parent).toBe('site');
    expect(bus.mesh).toHaveLength(6);
    expect(d.links).toHaveLength(5);
    expect(d.links.filter(l=>l.from==='a.p')).toHaveLength(2);
    expect(d.links.find(l=>l.id==='cable')?.from).toBe('a.p');
    expect(d.pins.find(p=>p.id==='a.spare')?.active).toBe(false);
    expect(evaluate(makeNetwork(doc),d).errors).toEqual([]);
  });

  it('keeps disjoint components separate even with the same class and label',()=>{
    const doc=parseTopology(triangle.replace('c: []','c: [], d: [], e: [], f: []')+
      '\n  - [d,e,{class: sync}]\n  - [e,f,{class: sync}]\n  - [d,f,{class: sync}]');
    const d=autoLayout(doc).recommended.drawing;
    expect(d.items.filter(b=>b.mesh)).toHaveLength(2);
    expect(evaluate(makeNetwork(doc),d).errors).toEqual([]);
  });
});
