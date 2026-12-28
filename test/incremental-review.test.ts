// Corrections from the review of the incremental layout: each test failed before its correction.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  autoLayout, autoLayoutParallel, evaluate, linkIds, makeNetwork, parseTopology, renderAutoSvg, restoreFinalLayout, saveAutoLayout, score, stringifyInput,
  type IncrementalReport,
} from '../src/index.js';
import type { InputDocument } from '../src/schema.js';
import type { Drawing } from '../src/auto/types.js';
import { edited } from '../scripts/edit-lib.mjs';

const doc = (text: string) => parseTopology('portograph: 3\n' + text);
const first = (d: InputDocument) => saveAutoLayout(d, autoLayout(d).recommended.drawing);
function redraw(d: InputDocument, previous: string): { drawing: Drawing; report: IncrementalReport; saved: string } {
  const { recommended: { drawing }, incremental } = autoLayout(d, { previous, incremental: true }), saved = saveAutoLayout(d, drawing);
  restoreFinalLayout(saved);
  return { drawing, report: incremental!, saved };
}
const wire = (d: Drawing, id: string) => d.links.find(w => w.id === id)!;
/** `d` with each node at a given left top corner, ports with it. Its wires are the caller's. */
function arranged(d: Drawing, at: Record<string, [number, number]>): Drawing {
  const next = structuredClone(d);
  for (const b of next.items) {
    const [x, y] = at[b.id]!, dx = x - b.x, dy = y - b.y;
    b.x = x; b.y = y; b.titleBox.x += dx; b.titleBox.y += dy;
  }
  next.canvas = { x: -20, y: -100, w: 400, h: 400 };
  return next;
}

describe('a new group round linked nodes', () => {
  it('seats a linked member of a new group', async () => {
    const previous = first(doc('nodes: {a: {}}\nlinks: []')), next = doc('groups: {g: {}}\nnodes: {a: {}, b: {group: g}}\nlinks: [[a, b]]');
    expect(redraw(next, previous).report).toMatchObject({ level: 1, movedNodes: [], added: { nodes: ['b'], groups: ['g'], links: ['a~b'] } });
    const { incremental } = await autoLayoutParallel(next, { previous, incremental: { allowFull: true } });
    expect(incremental?.level).toBe(1);
  });

  it('takes a new duo or a new group round two old nodes', () => {
    const bare = 'nodes: {a: {}, b: {}, c: {}}\nlinks: [[a, b, {id: ab}], [a, c, {id: ac}]]', previous = first(doc(bare));
    for (const text of [bare + '\nduos: {d: {nodes: [a, b], label: Pair}}', bare.replace('a: {}, b: {}', 'a: {group: g}, b: {group: g}') + '\ngroups: {g: {label: Pair}}'])
      expect(redraw(doc(text), previous).report.level).not.toBe('full');
  });
});

describe('a node with another name', () => {
  const text = 'nodes: {a: [uplink], b: [uplink]}\nlinks: [[a.uplink, b.uplink]]', previous = first(doc(text));
  it.each(['i', 'aa', 'aaa'])('keeps the box, the port and the link when "%s" fits', name => {
    const { report } = redraw(doc(text.replace('a: [uplink]', `a: {label: ${name}, ports: [uplink]}`)), previous);
    expect(report).toMatchObject({ level: 0, resized: [], movedPorts: [], reroutedLinks: [] });
  });
  it('grows the box for the name and the ports of each side once', () => {
    const { report, drawing } = redraw(doc(text.replace('a: [uplink]', 'a: {label: aaaaaaaa, ports: [uplink]}')), previous);
    const body = drawing.items.find(b => b.id === 'a')!, port = drawing.pins.find(p => p.id === 'a.uplink')!;
    expect(report.resized.map(r => r.id)).toEqual(['a']);
    // The name, the inner half of the one port, 3 px on each side, and less than 2 px of rounding.
    expect(body.w - body.title.w - port.w / 2).toBeLessThan(8);
  });
});

describe('a longer name', () => {
  const frames = 'groups: {g: {label: Left}, h: {label: Right}}\nnodes: {a: {group: g, ports: [p]}, b: {group: h}}\nlinks: [[a.p, b, {id: ab}]]';
  it('of a port keeps the port in the frame', () => {
    const { drawing } = redraw(doc(frames.replace('[p]', '[{name: p, label: Ethernet1/49}]')), first(doc(frames)));
    const frame = drawing.items.find(b => b.id === 'g')!, port = drawing.pins.find(p => p.id === 'a.p')!;
    expect(port.x + port.w).toBeLessThanOrEqual(frame.x + frame.w);
  });
  it('of a port grows the box, and the port keeps its side', () => {
    const d = doc(frames), { drawing } = redraw(doc(frames.replace('[p]', '[{name: p, label: Ethernet1/49}]')), first(d)), side = (at: Drawing) => at.pins.find(p => p.id === 'a.p')!.side;
    expect(side(drawing)).toBe(side(autoLayout(d).recommended.drawing));
    expect(wire(drawing, 'ab').points).toHaveLength(2);
  });
  it('of a port whose link starts at its outer edge keeps the link', () => {
    const file = 'goldens/synthetic/a-wide-card-row-staggers-under-a-budget.yaml', sheet = parseTopology(readFileSync(file, 'utf8')), next = edited(sheet, 'rename-port', file, linkIds(sheet))!.doc;
    const { drawing, report } = redraw(next, first(sheet));
    expect(report.movedNodes).toEqual([]);
    expect(evaluate(makeNetwork(next), drawing).errors).toEqual([]);
  });
  it('of a node pushes the title of its frame outward', () => {
    const file = 'goldens/synthetic/a-lateral-port-link-crosses-a-tier-gap.yaml', sheet = parseTopology(readFileSync(file, 'utf8')), next = edited(sheet, 'rename-long', file, linkIds(sheet))!.doc;
    expect(redraw(next, first(sheet)).report).toMatchObject({ level: 1, movedNodes: [] });
  });
  it('of a group finds a place in a deeper title strip', () => {
    const sheet = parseTopology(readFileSync('goldens/synthetic/a-ring-closes-above-its-row.yaml', 'utf8')), next = structuredClone(sheet), previous = first(sheet);
    next.groups.row!.label = 'Row and the other place';
    const { report } = redraw(next, previous), [grown] = report.resized;
    expect(report).toMatchObject({ level: 1, movedNodes: [], reroutedLinks: [], resized: [{ id: 'row' }] });
    expect(grown!.to.w - grown!.from.w).toBeLessThan(10);
  });
});

describe('the motion of the neighbours', () => {
  const after = (sheet: string, kind: string) => {
    const file = `goldens/${sheet}.yaml`, d = parseTopology(readFileSync(file, 'utf8')), change = edited(d, kind, file, linkIds(d))!, previous = first(d);
    return { old: autoLayout(d).recommended.drawing, ...redraw(change.doc, previous) };
  };
  it('pushes each neighbour of a wider frame to its own side by a short way', () => {
    const { old, drawing, report } = after('synthetic/a-row-a-pair-settled-keeps-its-order-in-the-pair-below', 'rename-group');
    const order = (d: Drawing) => d.items.filter(b => b.kind === 'group').sort((a, b) => a.x - b.x).map(b => b.id);
    expect(order(drawing)).toEqual(order(old));
    expect(Math.max(...report.movedNodes.map(m => m.distance))).toBeLessThan(100);
  });
  it('moves no neighbour to stretch a group to a node that joins it', () => {
    const { old, drawing } = after('synthetic/a-solid-block-spans-two-far-groups', 'regroup');
    const size = (d: Drawing) => { const b = d.items.find(o => o.id === 'lb')!; return b.w + b.h; };
    expect(size(drawing)).toBeLessThan(2.5 * size(old));
  });
});

describe('a link with a new label', () => {
  const text = 'groups: {g: {label: Left}, h: {label: Right}}\nnodes: {a: {group: g}, b: {group: h}, c: {group: h}}\nlinks: [[a, b, {id: ab}], [b, c, {id: bc}]]', previous = first(doc(text));
  it('opens the gap for the label with one short move, and the label crosses no frame border', () => {
    const { report, drawing } = redraw(doc(text.replace('id: ab', 'id: ab, label: primary uplink')), previous), { labelBox } = wire(drawing, 'ab');
    expect(report).toMatchObject({ level: 2, crossings: { before: 0, after: 0 } });
    expect(report.movedNodes).toHaveLength(1);
    expect(report.movedNodes[0]!.distance).toBeLessThan(labelBox!.w);
    expect(wire(drawing, 'ab').points).toHaveLength(2);
  });
  it('opens a gap that is wider than the node that moves', () => {
    const pair = 'nodes: {a: {}, b: {}}\nlinks: [[a, b, {id: ab}]]', { report, drawing } = redraw(doc(pair.replace('id: ab', 'id: ab, label: ALongLongLongLinkName')), first(doc(pair)));
    expect(report).toMatchObject({ level: 2, movedNodes: [{ from: { y: 21 }, to: { y: 21 } }] });
    expect(wire(drawing, 'ab').points).toHaveLength(2);
  });
  it('moves nothing when the label has room beside the old route', () => {
    const { report, drawing } = redraw(doc(text.replace('id: ab', 'id: ab, label: up')), previous);
    expect(report).toMatchObject({ level: 0, movedNodes: [], reroutedLinks: [] });
    expect(wire(drawing, 'ab').labelBox).toBeDefined();
  });
});

it('gives at level 0 only a drawing that the final check accepts', () => {
  const flow = 'nodes: {a: [], b: []}\nlinks: [[a, b, {class: flow}]]', next = doc(flow + '\nclasses: {flow: {line: solid}}');
  // An older version saved no mark for a solid line of a class.
  const previous = saveAutoLayout(next, autoLayout(doc(flow)).recommended.drawing);
  const { drawing, report } = redraw(next, previous);
  expect(evaluate(makeNetwork(next), drawing).errors).toEqual([]);
  expect(score({ document: next, drawing }).errors).toEqual([]);
  expect(report).toMatchObject({ movedNodes: [], reroutedLinks: [] });
});

describe('parallel links without an id', () => {
  it('uses no part of a wire that the match does not know', () => {
    const two = doc('nodes: {a: {}, b: {}, c: {}}\nlinks: [[a, b], [a, b]]'), one = doc('nodes: {a: {}, b: {}, c: {}}\nlinks: [[a, b]]');
    const results = [0, 1].map(delta => {
      const d = arranged(autoLayout(two).recommended.drawing, { a: [0, 50], b: [300, 50], c: [150, 50] });
      for (const p of d.pins) { const left = p.owner === 'a'; p.x = (left ? 48 : 300) - 3; p.side = left ? 'E' : 'W'; p.y = p.id.includes(':0:') ? 73 : 58; }
      d.links[0]!.points = [{ x: 48, y: 76 }, { x: 169, y: 92 + delta }, { x: 300, y: 76 }];
      d.links[1]!.points = [{ x: 48, y: 61 }, { x: 174, y: 34 }, { x: 300, y: 61 }];
      return redraw(one, saveAutoLayout(two, d));
    });
    for (const { report } of results) expect(report.unreliable.map(u => u.id)).toEqual(['a~b']);
    expect(results[0]!.drawing.links).toEqual(results[1]!.drawing.links);
  });

  const circuits = (...names: string[]) => doc('nodes: {a: {}, b: {}}\nlinks: [' + names.map(n => `[a, b, {meta: {circuit: ${n}}}]`).join(', ') + ']');
  /** The route of each circuit, as the export shows it. */
  const routes = (d: Drawing) => Object.fromEntries((renderAutoSvg(d, 'light', { meta: ['circuit'] }).match(/<polyline[^>]*data-meta-circuit[^>]*>/g) ?? [])
    .map(line => [/data-meta-circuit="([^"]*)"/.exec(line)![1], / points="([^"]*)"/.exec(line)![1]]));
  it('keeps the route of each link that its metadata tells apart', () => {
    const before = circuits('alpha', 'beta'), previous = first(before), was = routes(autoLayout(before).recommended.drawing);
    const { drawing, report } = redraw(circuits('beta', 'alpha'), previous);
    expect(routes(drawing)).toEqual(was);
    expect(report).toMatchObject({ level: 0, reroutedLinks: [], unreliable: [] });
    const left = redraw(circuits('beta'), previous);
    expect(routes(left.drawing)).toEqual({ beta: was.beta });
    expect(left.report).toMatchObject({ reroutedLinks: [], unreliable: [] });
  });
});

describe('the report names links of the author', () => {
  const ring = (...ends: string[]) => doc('nodes: {a: {}, b: {}, c: {}}\nlinks: [' + ends.map(e => `[${e}, {class: sync}]`).join(', ') + ']');
  it('lists the links of a new mesh bus and no taps', () => {
    const { report, drawing } = redraw(ring('a, b', 'b, c', 'a, c'), first(ring('a, b', 'b, c')));
    expect(drawing.items.some(b => b.mesh)).toBe(true);
    expect(report.reroutedLinks).toEqual([{ id: 'a~b', cause: 'edited' }, { id: 'a~c', cause: 'new' }, { id: 'b~c', cause: 'edited' }]);
  });
  it('reads an old file with a mesh as single links', () => {
    const plain = doc('nodes: {a: {}, b: {}, c: {}}\nlinks: [[a, b], [b, c], [a, c]]'), drawing = autoLayout(plain).recommended.drawing;
    for (const w of drawing.links) w.class = 'sync';
    const mesh = ring('a, b', 'b, c', 'a, c'), previous = saveAutoLayout(mesh, drawing), { report, saved } = redraw(mesh, previous);
    expect(saved).toBe(previous);
    expect(report).toMatchObject({ level: 0, reroutedLinks: [], resized: [] });
  });
  it('calls a link relaxed when only a full layout moved its ends', () => {
    // Two groups that turn round: no small change does that.
    const text = 'groups: {g: {}, h: {}}\nnodes: {a: {group: g}, b: {group: h}}\nlinks: [[a, b]]\nplacement: [{above: [g, h]}]';
    const previous = first(doc(text)), next = doc(text.replace('[g, h]', '[h, g]'));
    const { incremental } = autoLayout(next, { previous, incremental: { allowFull: true } });
    expect(incremental).toMatchObject({ level: 'full', reroutedLinks: [{ id: 'a~b', cause: 'relaxed' }] });
  });
});

it('gives level 1 to a new route round a larger idle port', () => {
  const text = 'nodes: {a: {}, b: {}, c: [p]}\nlinks: [[a, b]]', d = arranged(autoLayout(doc(text)).recommended.drawing, { a: [0, 50], b: [300, 50], c: [150, 80] });
  for (const p of d.pins) {
    if (p.owner === 'c') { p.side = 'N'; p.x = 174 - p.w / 2; p.y = 80 - p.h / 2; continue; }
    const left = p.owner === 'a';
    p.x = (left ? 48 : 300) - 3; p.side = left ? 'E' : 'W'; p.y = 67;
  }
  d.links[0]!.points = [{ x: 48, y: 70 }, { x: 300, y: 70 }];
  const previous = saveAutoLayout(doc(text), d), { drawing, report } = redraw(doc(text.replace('c: [p]', 'c: [{name: p, class: big}]') + '\nclasses: {big: {portLabel: {fontSize: 16}}}'), previous);
  expect(wire(drawing, 'a~b').points.length).toBeGreaterThan(2);
  expect(report).toMatchObject({ level: 1, movedNodes: [], reroutedLinks: [{ id: 'a~b', cause: 'obstructed' }] });
});

it('moves one node for a new placement relation between two standing nodes', () => {
  const text = 'nodes: {a: {}, b: {}}\nlinks: [[a, b]]', { report } = redraw(doc(text + '\nplacement: [{above: [b, a]}]'), first(doc(text)));
  expect(report.level).toBe(2);
  expect(report.movedNodes).toHaveLength(1);
});

it('makes an edit of a primary path that stays a valid sheet', () => {
  const path = doc('nodes: {a: {}, b: {}, c: {}, d: {}}\nlinks: [[a, b, {id: ab}], [b, c, {id: bc}], [c, d, {id: cd}]]\nprimaryPath: [ab, bc, cd]');
  const seen = new Map<string, string[] | undefined>();
  for (let i = 0; i < 40; i++) {
    const { doc: next, target } = edited(path, 'remove-link', `seed ${i}`, linkIds(path))!;
    expect(() => parseTopology(stringifyInput(next))).not.toThrow();
    seen.set(target, next.primaryPath);
  }
  expect(Object.fromEntries(seen)).toEqual({ ab: ['bc', 'cd'], bc: undefined, cd: ['ab', 'bc'] });
});
