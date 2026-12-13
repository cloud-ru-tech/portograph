import { describe, expect, it } from 'vitest';
import { orientPipeline } from '../src/auto/orientation.js';
import { autoLayout, evaluate, makeNetwork, parseTopology, restoreAutoLayout, saveAutoLayout } from '../src/index.js';

const pipeline = `nodes:
  n0: [left, right]
  n1: [left, right]
  n2: [left, right]
  n3: [left, right]
  n4: [left, right]
links:
  - [n0.right, n1.left, {label: data}]
  - [n1.right, n2.left, {label: data}]
  - [n2.right, n3.left, {label: data}]
  - [n3.right, n4.left, {label: data}]
`;

describe('automatic pipeline direction', () => {
  it('reads left to right with labels and named ports, and replays exactly', () => {
    const doc = parseTopology(pipeline);
    const {drawing} = autoLayout(doc).recommended;
    const body = (id: string) => drawing.items.find(b => b.id === id)!;
    expect(body('n0').x).toBeLessThan(body('n4').x);
    expect(evaluate(makeNetwork(doc),drawing).errors).toEqual([]);
    expect(restoreAutoLayout(doc, saveAutoLayout(doc,drawing))).toEqual(drawing);
  });
});

const nested = `title: A staged service
groups:
  wrapper: {}
  source: {parent: wrapper}
  relay: {parent: wrapper}
  output: {parent: wrapper}
  side: {parent: wrapper}
nodes:
  first: {group: source, ports: [a, b]}
  mid: {group: relay, ports: [in1, in2, out, spare]}
  last: {group: output, ports: [destination]}
  viewer: {group: side}
links:
  - [first.a, mid.in1, {label: payload}]
  - [first.b, mid.in2]
  - [mid.out, last.destination]
  - [first, viewer]
`;

describe('whole drawing orientation', () => {
  const net = makeNetwork(parseTopology(nested));
  const backwards = autoLayout(parseTopology('sheet: {flow: RL}\n'+nested)).recommended;

  it('reflects a nested pipeline once, with a shortcut branch and parallel cables', () => {
    const original = backwards.drawing;
    const before = JSON.stringify(original);
    const result = orientPipeline(net, backwards)!;
    expect(result.revisions?.at(-1)).toBe('orient');
    const d = result.drawing;
    expect(evaluate(net,d).errors).toEqual([]);
    expect(JSON.stringify(original)).toBe(before);
    expect(d.canvas).toEqual(original.canvas);
    expect(d.titleBox).toEqual(original.titleBox);
    const sum = 2*d.canvas.x+d.canvas.w;
    for (const p of d.pins) {
      const old = original.pins.find(b => b.id===p.id)!;
      expect(p.x+p.w+old.x).toBeCloseTo(sum);
      expect(p.side).toBe(({E:'W',W:'E',N:'N',S:'S'})[old.side]);
      expect(p.textRotation).toBe(old.textRotation);
    }
    for (const w of d.links) {
      const old = original.links.find(l => l.id===w.id)!;
      expect([w.from,w.to]).toEqual([old.from,old.to]);
      expect(w.points).toEqual(old.points.map(p => ({x:sum-p.x,y:p.y})));
      if (old.labelBox) expect(w.labelBox!.x+old.labelBox.x+old.labelBox.w).toBeCloseTo(sum);
    }
    expect(orientPipeline(net,result)).toBeUndefined();
    expect(orientPipeline(net,backwards,d)!.stabilityCost).toBe(0);
    expect(orientPipeline(net,backwards,original)).toBeUndefined();
  });

  it.each(['LR','RL','TB','BT'] as const)('leaves explicit %s to the flow-aware search',flow => {
    expect(orientPipeline({...net,flow},backwards)).toBeUndefined();
  });

  it('keeps the original when a checked copy fails evaluation', () => {
    const bad = structuredClone(backwards);
    bad.drawing.links[0]!.points[0]!.y += 4;
    expect(orientPipeline(net,bad)).toBeUndefined();
  });

  it('does not infer a pipeline from one fan, a cycle, or mixed directions', () => {
    for (const links of ['[[c,a],[c,b]]','[[c,b],[b,a],[a,c]]','[[c,b],[b,a],[b,c]]']) {
      const doc = parseTopology('nodes: {a: [], b: [], c: []}\nlinks: '+links);
      const base = autoLayout(doc).recommended;
      expect(orientPipeline(makeNetwork(doc),base)).toBeUndefined();
    }
  });
});
