import { describe, expect, it } from 'vitest';
import { parseInput, parseTopology } from '../src/parse.js';
import { stringifyInput } from '../src/serialize.js';
import { makeNetwork } from '../src/auto/network.js';
import { center, placeScene } from '../src/auto/place.js';
import { compose, evaluate } from '../src/auto/evaluate.js';
import type { Drawing, Network } from '../src/auto/types.js';

describe('topology only input', () => {
  it('accepts short port lists, distinct unnamed ends and optional frames without inventing a visible group', () => {
    const doc = parseTopology(`nodes: {sw: [a, a, spare], host: {}}
groups: {site: {role: core}, room: {parent: site}}
links: [[sw.a, host], [sw.a, host], [sw.a#2, room]]`);
    expect(parseTopology(stringifyInput(doc))).toEqual(doc);
    expect(() => parseInput('nodes: {host: []}')).toThrow();
    const net = makeNetwork(doc);
    expect(net.items.map(i=>i.id)).toEqual(['site','room','sw','host']);
    expect(net.items.find(i=>i.id==='sw')?.parent).toBeUndefined();
    expect(net.pins.filter(p=>p.kind==='named').map(p=>p.label?.text)).toEqual(['a#1','a#2','spare']);
    expect(net.pins.filter(p=>p.kind==='anonymous')).toHaveLength(2);
    expect(net.pins.find(p=>p.kind==='frame')?.owner).toBe('room');
    expect(net.links[0]!.from).toEqual(net.links[1]!.from);
    expect(net.links[0]!.to).not.toEqual(net.links[1]!.to);
    expect(net.pins.filter(p=>!p.active).map(p=>p.id)).toEqual(['sw.spare']);
  });
  it('keeps intent, visible node identity and labels', () => {
    const net=makeNetwork(parseTopology(`nodes: {a: {role: access, label: A}, b: {label: A}}
links: [[a, b, {id: main, label: transfer}]]
primaryPath: [main]
peers: [[a,b]]
sheet: {aspect: '3:2', flow: RL}`));
    const [a,b]=net.items;
    expect(a!.title.text).toBe('A');
    expect(b!.title.text).toBe('A');
    expect(a!.role).toBe('access');
    expect(net.peers).toEqual([['a','b']]);
    expect(net.links[0]).toMatchObject({primary:true,label:{text:'transfer'}});
    expect(net.aspect).toBe(1.5);
    expect(net.flow).toBe('RL');
  });
  it('rejects invalid endpoints and cycles',()=>{
    expect(()=>parseTopology('nodes: {a: [p]}\nlinks: [[a.p#2,a]]')).toThrow(/Unknown port/);
    expect(()=>parseTopology('nodes: {}\ngroups: {a: {parent: a}}')).toThrow(/cycle/);
  });
});

function fixture() {
  const net = makeNetwork(parseTopology('nodes: {a: [p], b: [q]}\nlinks: [[a.p,b.q]]'));
  const scene=placeScene(net, n=>Object.fromEntries(n.items.map(({id,w,h},i)=>[id,{x:200*i,y:0,w,h}])),0);
  const links=net.links.map(c=>({...c,points:[c.from,c.to].map(id=>center(scene.pins.find(p=>p.id===id)!))}));
  const drawing=compose(net,scene,links);
  return {net,drawing};
}

describe('validate final drawing independently of search cost',()=>{
  it('measures flow from centers even with unequal port widths',()=>{
    const net=makeNetwork(parseTopology('nodes: {a: [wideportlabel], b: [p]}\nlinks: [[a.wideportlabel,b.p]]'));
    const scene=placeScene(net,n=>Object.fromEntries(n.items.map(({id,w,h},i)=>
      [id,{x:-w/2,y:i*250,w,h}])),0);
    const points=scene.pins.map(center);
    expect(points[0]!.x).toBeCloseTo(points[1]!.x);
    expect(scene.pins[0]!.x).not.toEqual(scene.pins[1]!.x);
    const drawing=compose(net,scene,[{...net.links[0]!,points}]);
    for (const flow of ['LR','RL','BT','TB'] as const) {
      expect(evaluate({...net,flow},drawing).metrics.againstFlow).toBe(flow==='TB'?0:1);
    }
  });
  it('measures all boxes before laying out a second time',()=>{
    const {net,drawing}=fixture();
    expect(evaluate(net,drawing).errors).toEqual([]);
    expect(drawing.pins.map(p=>p.side)).toEqual(['E','W']);
  });
  const defects: [string,(d:Drawing,n:Network)=>void][]=[
    ['missing wire',d=>{d.links=[]}],
    ['changed port identity',d=>{d.pins[0]!.id='other'}],
    ['moved endpoint',d=>{d.links[0]!.points[0]!.x+=10}],
    ['obscured label',d=>{d.items[0]!.titleBox.x=d.pins[0]!.x}],
    ['missing port label',d=>{delete d.pins[0]!.label}],
    ['overlapping cables',(d,n)=>{n.links.push({...n.links[0]!,id:'two'});d.links.push({...d.links[0]!,id:'two'})}],
    ['line through device',d=>{d.links[0]!.points.splice(1,0,center(d.items[0]!))}],
    ['invalid geometry',d=>{d.canvas.w=NaN}],
  ];
  it.each(defects)('detects %s',(name,change)=>{
    const {net,drawing}=fixture();
    change(drawing,net);
    expect(evaluate(net,drawing).errors.length).toBeGreaterThan(0);
  });
});
