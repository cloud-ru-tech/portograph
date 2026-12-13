import { describe, expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import { angularCables, spread } from '../src/auto/angular.js';
import { compose, evaluate, finishDrawing } from '../src/auto/evaluate.js';
import { center, placeScene } from '../src/auto/place.js';
import { autoLayout, makeNetwork, parseTopology, renderAutoDrawio, renderAutoSvg } from '../src/index.js';

describe('traceability across routing methods', () => {
  it('detours around an unrelated body, keeps labels and can expand the scene', () => {
    const net = makeNetwork(parseTopology(`nodes: {left: [a], middle: [], right: [b]}
links: [[left.a, right.b, {label: payload}]]`));
    const scene = placeScene(net, n => Object.fromEntries(n.items.map(({id,w,h},i) =>
      [id, {x: 240*i, y: 0, w, h}])), 0);
    for (const placed of [scene, spread(scene, 1.5)]) {
      const drawing = compose(net, placed, angularCables(net, placed));
      expect(evaluate(net, drawing).errors).toEqual([]);
      expect(drawing.links[0]!.points.some(p=>p.y < placed.items[1]!.y || p.y > placed.items[1]!.y+placed.items[1]!.h)).toBe(true);
      expect(drawing.links[0]!.labelBox).toBeDefined();
      expect(drawing.links).toEqual(angularCables(net, placed));
    }
  });

  it('distinguishes a crossing from a bend landing on another cable', () => {
    const net = makeNetwork(parseTopology('nodes: {a: [], b: [], c: [], d: []}\nlinks: [[a,b],[c,d]]'));
    const scene = placeScene(net, n => {
      const coordinates = [[-150,0],[150,0],[0,-150],[0,150]] as const;
      return Object.fromEntries(n.items.map(({id,w,h},i) => {
        const [x,y] = coordinates[i]!;
        return [id,{x:x-w/2,y:y-h/2,w,h}];
      }));
    },0);
    const ends = new Map(scene.pins.map(p => [p.id,center(p)]));
    const links = net.links.map(link => ({...link,points:[ends.get(link.from)!,ends.get(link.to)!]}));
    const drawing = compose(net,scene,links);
    const result = finishDrawing(net,drawing);
    expect(result.errors).toEqual([]);
    expect(result.metrics.crossings).toBe(1);
    expect(drawing.links[0]!.trace).not.toBe(drawing.links[1]!.trace);
    links[1]!.points.splice(1,0,{x:0,y:0},{x:30,y:20});
    expect(evaluate(net,drawing).errors.join(' ')).toMatch(/Ambiguous cable junction/);
  });

  it('keeps one shared box and visibly separate attachments even for many parallel links', () => {
    const count = 24;
    const doc = parseTopology(JSON.stringify({nodes:{a:['p'],b:['q']}, links:Array(count).fill(['a.p','b.q'])}));
    const {drawing} = autoLayout(doc).recommended;
    expect(drawing.pins).toHaveLength(2);
    expect(drawing.links).toHaveLength(count);
    expect(evaluate(makeNetwork(doc),drawing).errors).toEqual([]);
    const xml = new DOMParser().parseFromString(renderAutoDrawio(drawing),'text/xml');
    const edges = Array.from(xml.getElementsByTagName('mxCell')).filter(c=>c.getAttribute('edge')==='1');
    expect(edges).toHaveLength(count);
    const pin = drawing.pins.find(p=>p.id==='a.p')!;
    const xs = edges.map(c=>{
      expect(c.getAttribute('source')).toBe('pg-port~a~p~1');
      expect(c.getAttribute('target')).toBe('pg-port~b~q~1');
      const style = c.getAttribute('style')!;
      const x = Number(/exitX=([^;]+)/.exec(style)![1])*pin.w;
      const y = Number(/exitY=([^;]+)/.exec(style)![1])*pin.h;
      return pin.side==='E'||pin.side==='W'?y:x;
    }).sort((a,b)=>a-b);
    for (let i=1;i<xs.length;i++) expect(xs[i]!-xs[i-1]!).toBeGreaterThan(3);
  });

  it('disambiguates a supplied port label that looks like an ordinal', () => {
    const net=makeNetwork(parseTopology('nodes: {dev: [eth, eth, {name: other, label: "eth#1"}]}'));
    expect(new Set(net.pins.map(p=>p.label!.text)).size).toBe(3);
  });

  it('retains the complete wiring of a generated multilayer topology without prescribed coordinates', () => {
    const ports = (n: number) => Array.from({length:n},(_,i)=>'p'+i);
    const inputs=ports(4), outputs=ports(9);
    const nodes = Object.fromEntries([...inputs.map(p=>['a'+p,outputs]),...outputs.map(p=>['b'+p,inputs])]);
    const links = inputs.flatMap(a=>outputs.map(b=>['a'+a+'.'+b,'b'+b+'.'+a]));
    const doc = parseTopology(JSON.stringify({nodes,links}));
    const {recommended,alternatives} = autoLayout(doc);
    for (const {drawing} of [recommended,...alternatives]) {
      const xml = new DOMParser().parseFromString(renderAutoSvg(drawing),'text/xml');
      const wires = Array.from(xml.getElementsByTagName('*')).filter(e=>e.hasAttribute('data-from'));
      expect(wires.map(w=>[w.getAttribute('data-from'),w.getAttribute('data-to')])).toEqual(links);
      expect(drawing.pins).toHaveLength(2*links.length);
      expect(evaluate(makeNetwork(doc),drawing).errors).toEqual([]);
    }
  });
});
