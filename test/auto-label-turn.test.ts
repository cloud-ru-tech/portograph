import { readFileSync } from 'node:fs';
import { DOMParser } from '@xmldom/xmldom';
import type { Element as XmlElement } from '@xmldom/xmldom';
import { describe, expect, it } from 'vitest';
import { autoLayout, evaluate, makeNetwork, renderAutoDrawio, renderAutoSvg, restoreAutoLayout, saveAutoLayout } from '../src/auto/index.js';
import { seatLinks } from '../src/auto/block-chords.js';
import { improveMatrix } from '../src/auto/compact.js';
import { improveCrossings } from '../src/auto/crossing.js';
import { digest } from '../src/auto/digest.js';
import { compose, finishDrawing, inspectionCount } from '../src/auto/evaluate.js';
import { fabricTrials } from '../src/auto/fabric.js';
import { snapshotNetwork } from '../src/auto/network.js';
import { center, keepsTurn, placeScene, policyMatters, seatedOutward, sizeOnFace } from '../src/auto/place.js';
import { searchFamily } from '../src/auto/search.js';
import { sharedHubTrials } from '../src/auto/shared-hubs.js';
import { survivingRoutes } from '../src/auto/surviving.js';
import { visibleTerminal } from '../src/auto/terminal.js';
import type { Drawing, Face, Network, Pin, Terminal } from '../src/auto/types.js';
import { parse } from '../src/input.js';
import { restoreFinalLayout, score, serializeLayoutModel, type Candidate } from '../src/index.js';
import type { InputDocument } from '../src/schema.js';

const source = readFileSync('goldens/synthetic/a-class-turns-the-names-on-top-and-bottom.yaml', 'utf8').replace(/^#.*\n/, ''), doc = parse(source);
const result = autoLayout(doc), drawing = result.recommended.drawing;
const all = (r: typeof result) => [r.recommended, ...r.alternatives];
const onRow = (p: { side: Face }) => p.side === 'N' || p.side === 'S';
const pin = (d: Drawing, id: string) => d.pins.find(p => p.id === id)!;
/** The ports with an authored turn that do not stand as D5 says. */
const wrong = (d: Drawing) => d.pins.filter(p => p.turn && (p.textRotation === -90) !== onRow(p)).map(p => p.id);
const turned = (d: Drawing) => d.pins.filter(p => p.turn && p.textRotation === -90).length;
/** Give the turn (and a size) to the names of the nodes that `takes` selects. */
function always(input: InputDocument, takes: (id: string, i: number) => boolean = () => true, fontSize?: number): InputDocument {
  const copy = structuredClone(input);
  copy.classes = { ...copy.classes, upended: { portLabel: { turn: 'always', ...(fontSize ? { fontSize } : {}) } } };
  Object.entries(copy.nodes).forEach(([id, n], i) => { if (takes(id, i)) n.class = [n.class, 'upended'].filter(Boolean).join(' '); });
  return copy;
}

describe('turn: always', () => {
  it('turns the names on top and bottom sides only, in a drawing that also has upright names there', () => {
    const names = drawing.pins.filter(p => p.kind === 'named');
    expect(names.filter(p => p.turn).map(p => p.id).sort()).toEqual(['Ash.north', 'Ash.spare', 'Ash.tiny']);
    expect(wrong(drawing)).toEqual([]);
    expect(names.some(p => p.turn && p.active && onRow(p) && p.textRotation === -90)).toBe(true);
    expect(names.some(p => p.turn && !onRow(p) && p.textRotation === undefined)).toBe(true);
    expect(names.some(p => !p.turn && onRow(p) && p.textRotation === undefined)).toBe(true);
    expect(result.recommended.portOrientation).toBeUndefined();
    for (const c of all(result)) expect([wrong(c.drawing), score({ document: doc, drawing: c.drawing }).errors]).toEqual([[], []]);
  });
  it('paints the same turn in both exports', () => {
    const elements = (xml: string, tag: string) => Array.from(new DOMParser().parseFromString(xml, 'text/xml').getElementsByTagName(tag)) as XmlElement[];
    const svg = Object.fromEntries(elements(renderAutoSvg(drawing, 'light'), 'g').filter(g => g.getAttribute('data-pg-kind') === 'port')
      .map(g => [g.getAttribute('data-id'), g.getElementsByTagName('text')[0]!.hasAttribute('transform')]));
    const drawio = Object.fromEntries(elements(renderAutoDrawio(drawing, 'light'), 'object').filter(o => o.getAttribute('pg-kind') === 'port')
      .map(o => [o.getAttribute('pg-id')!.replace(':', '.'), /(^|;)horizontal=0(;|$)/.test(o.getElementsByTagName('mxCell')[0]!.getAttribute('style')!)]));
    expect(drawio).toEqual(svg);
    expect(svg).toEqual(Object.fromEntries(drawing.pins.filter(p => p.kind === 'named').map(p => [p.id, p.textRotation === -90])));
    const north = pin(drawing, 'Ash.north'), box = visibleTerminal(north);
    expect(box.h).toBeGreaterThan(box.w);
    expect([box.w, box.h]).toEqual([north.label!.h, north.label!.w]);
  });
  it('is absent for auto, which gives the drawing without the field', () => {
    const auto = parse(source.replace('turn: always', 'turn: auto')), none = parse(source.replace(/, turn: \w+/g, ''));
    expect(makeNetwork(auto)).toEqual(makeNetwork(none));
    expect(JSON.stringify(makeNetwork(none).pins)).not.toContain('turn');
    expect(JSON.stringify(autoLayout(auto).recommended.drawing)).toBe(JSON.stringify(autoLayout(none).recommended.drawing));
  });
  it('works at the default size, with no size in the class and with one', () => {
    const plain = parse(source.replace('fontSize: 16, ', '')), nine = parse(source.replace('fontSize: 16', 'fontSize: 9'));
    const a = autoLayout(plain), b = autoLayout(nine);
    expect(JSON.stringify(a.recommended.drawing)).toBe(JSON.stringify(b.recommended.drawing));
    expect(pin(a.recommended.drawing, 'Ash.north')).toMatchObject({ turn: 'always', label: { font: 9 } });
    expect(pin(a.recommended.drawing, 'Ash.north').labelStyle).toBeUndefined();
    expect(all(a).flatMap(c => wrong(c.drawing))).toEqual([]);
    expect(all(a).some(c => c.portOrientation === undefined && turned(c.drawing) > 0)).toBe(true);
    const saved = saveAutoLayout(plain, a.recommended.drawing);
    expect(saveAutoLayout(plain, restoreAutoLayout(plain, saved))).toBe(saved);
  });
  it('does not depend on the order of nodes and links', () => {
    const reversed = { ...doc, nodes: Object.fromEntries(Object.entries(doc.nodes).reverse()), links: [...doc.links].reverse() };
    const place = (d: Drawing) => Object.fromEntries(d.pins.filter(p => p.kind === 'named').map(p => [p.id, [p.x, p.y, p.w, p.h, p.side, p.textRotation]]));
    expect(place(autoLayout(reversed).recommended.drawing)).toEqual(place(drawing));
  });
  it('is not lost beside many ports of one size: an idle port keeps its own turn', () => {
    const mixed = parse(`classes: {up: {portLabel: {turn: always}}}
nodes: {a: {ports: [link, ${Array.from({ length: 12 }, (_, i) => i % 2 ? `{name: p${i + 10}, class: up}` : `p${i + 10}`).join(', ')}]}, b: [z]}
links: [[a.link, b.z]]`);
    const r = autoLayout(mixed);
    for (const c of all(r)) expect(wrong(c.drawing)).toEqual([]);
    const upright = all(r).filter(c => c.portOrientation === undefined);
    expect(upright.length).toBeGreaterThan(0);
    for (const c of upright) expect(c.drawing.pins.filter(p => !p.turn && p.textRotation)).toEqual([]);
    expect(upright.some(c => turned(c.drawing) > 0 && c.drawing.pins.some(p => !p.turn && !p.active && onRow(p)))).toBe(true);
  });
});

it('leaves an idle port on the side that suits its turn', () => {
  const ports = Array.from({ length: 12 }, (_, i) => i % 2 ? `{name: port${i + 10}, class: up}` : `port${i + 10}`).join(', ');
  const net = makeNetwork(parse(`classes: {up: {portLabel: {turn: always}}}\nnodes: {a: {ports: [link, ${ports}]}, b: [z]}\nlinks: [[a.link, b.z]]`));
  const scene = placeScene(net, n => Object.fromEntries(n.items.map(({ id, w, h }, i) => [id, { x: 900 * i, y: 0, w, h }])), 0);
  const idle = scene.pins.filter(p => p.owner === 'a' && !p.active);
  // A turned name takes less of a top or bottom side, an upright name less of a left or right side.
  expect(idle.map(p => [p.id, onRow(p)])).toEqual(idle.map(p => [p.id, p.turn === 'always']));
});

describe('the rule of the turn', () => {
  const base: Pin = { id: 'a.p', owner: 'a', active: true, kind: 'named', w: 50, h: 20 };
  const up: Pin = { ...base, turn: 'always' };
  it('has one owner for each face, policy and kind of port', () => {
    for (const side of ['N', 'S'] as const) {
      expect(sizeOnFace(base, side)).toEqual({ w: 50, h: 20 });
      for (const outward of [false, true]) expect(sizeOnFace(up, side, outward)).toEqual({ w: 20, h: 50, textRotation: -90 });
      expect(sizeOnFace({ ...up, fan: 34 }, side)).toEqual({ w: 34, h: 50, textRotation: -90 });
      expect(sizeOnFace({ ...up, kind: 'anonymous' }, side)).toEqual({ w: 50, h: 20 });
    }
    for (const side of ['E', 'W'] as const) for (const outward of [false, true]) expect(sizeOnFace(up, side, outward)).toEqual({ w: 50, h: 20 });
  });
  it('reads the policy of a drawing from the ports without an authored turn', () => {
    const placed = (p: Pin, side: Face, outward: boolean): Terminal => ({ ...p, side, x: 0, y: 0, ...sizeOnFace(p, side, outward) });
    expect(seatedOutward([placed(up, 'N', false), placed(base, 'S', false)])).toBe(false);
    expect(seatedOutward([placed(up, 'N', true), placed(base, 'S', true)])).toBe(true);
    expect(seatedOutward([placed(up, 'N', true)])).toBe(false);
    expect([policyMatters([up]), policyMatters([{ ...base, kind: 'frame' }]), policyMatters([up, base])]).toEqual([false, false, true]);
    // An upright `always` port of a side face cannot take a seat on top as it is; an `auto` port can.
    expect([keepsTurn(placed(up, 'E', false), 'N'), keepsTurn(placed(up, 'E', false), 'W')]).toEqual([false, true]);
    expect([keepsTurn(placed(up, 'N', false), 'S'), keepsTurn(placed(up, 'N', false), 'E')]).toEqual([true, false]);
    expect([keepsTurn(placed(base, 'E', false), 'N'), keepsTurn(placed(base, 'N', true), 'S')]).toEqual([true, true]);
  });
  it('refuses an upright name on a top or bottom side and a turned name on another side', () => {
    const net = makeNetwork(doc), edit = (id: string, change: (p: Terminal) => void) => {
      const d = structuredClone(drawing), p = pin(d, id), c = center(p);
      change(p); [p.w, p.h] = [p.h, p.w]; p.x = c.x - p.w / 2; p.y = c.y - p.h / 2;
      return d;
    };
    const flat = edit('Ash.north', p => { delete p.textRotation; });
    expect(evaluate(net, flat).errors).toContain('Missing or invalid port Ash.north');
    expect(() => renderAutoSvg(flat)).toThrow('terminal Ash.north does not keep the turn of its class');
    const side = drawing.pins.find(p => p.turn && !onRow(p))!.id;
    expect(evaluate(net, edit(side, p => { p.textRotation = -90; })).errors).toContain('Missing or invalid port ' + side);
    // The mark itself is part of the check: a drawing cannot drop it.
    const unmarked = structuredClone(drawing);
    delete pin(unmarked, 'Ash.north').turn;
    expect(evaluate(net, unmarked).errors).toContain('Missing or invalid port Ash.north');
  });
});

describe('each path that seats a named port', () => {
  const fabric = parse(readFileSync('goldens/fabric/s02-l04-h1-ebgp.yaml', 'utf8'));
  it('keeps the turn in a routed fabric', () => {
    for (const [takes, size] of [[() => true, undefined], [(_: string, i: number) => i % 2 === 0, 16]] as const) {
      const input = always(fabric, takes, size), r = autoLayout(input);
      expect(all(r).flatMap(c => wrong(c.drawing))).toEqual([]);
      expect(r.refused.flatMap(x => x.errors).filter(e => /invalid port/.test(e))).toEqual([]);
      expect(score({ document: input, drawing: r.recommended.drawing }).errors).toEqual([]);
    }
  });
  const bank = (upper: number, lower: number, takes: (id: string, i: number) => boolean) => {
    const x = Array.from({ length: upper }, (_, i) => 'violet' + i), y = Array.from({ length: lower }, (_, i) => 'amber' + i);
    const nodes = Object.fromEntries([...x.map(id => [id, y.map((_, j) => 'to' + j)]), ...y.map(id => [id, x.map((_, i) => 'up' + i)])]);
    return makeNetwork(always(parse(JSON.stringify({ nodes, links: x.flatMap((a, i) => y.map((b, j) => [`${a}.to${j}`, `${b}.up${i}`])) })), takes));
  };
  for (const [name, takes] of [['all nodes', () => true], ['one partition', (id: string) => id.startsWith('amber')], ['some nodes', (_: string, i: number) => i % 3 === 0]] as const)
    it(`keeps the turn in the fabric banks and their right-angle form: ${name}`, () => {
      const net = bank(6, 8, takes);
      let banks = 0, matrices = 0;
      for (const outward of [false, true]) for (const trial of fabricTrials(net, outward)) for (const move of [undefined, ...trial.moves]) {
        let d: Drawing;
        try { d = trial.draw(1, move); } catch (e) { expect((e as Error).message).toMatch(/Insufficient/); continue; }
        expect(wrong(d)).toEqual([]);
        expect(seatedOutward(d.pins)).toBe(d.pins.some(p => !p.turn && p.textRotation === -90));
        if (move === 'banks') banks++;
        const { metrics, errors } = finishDrawing(net, d);
        expect(errors.filter(e => /invalid port/.test(e))).toEqual([]);
        if (errors.length || move === 'banks') continue;
        const next = improveMatrix(net, { drawing: d, metrics, fabric: trial.layout(1, move) });
        if (!next) continue;
        matrices++;
        expect(wrong(next.drawing)).toEqual([]);
        expect(seatedOutward(next.drawing.pins)).toBe(seatedOutward(d.pins));
      }
      expect([banks > 0, matrices > 0]).toEqual([true, true]);
    });
  it('keeps the turn on the bridge between shared hubs, at each size', () => {
    const units = Array.from({ length: 8 }, (_, i) => 'unit' + i), hubs = ['north', 'south', 'third'];
    const plain = parse(JSON.stringify({
      groups: { northBox: {}, southBox: {}, thirdBox: {} },
      nodes: { ...Object.fromEntries(hubs.map(h => [h, { group: h + 'Box', ports: [...units.map((_, i) => 'p' + i), 'middle'] }])),
        mid: { ports: ['uplink-to-north', 'uplink-to-south', 'spare'] }, ...Object.fromEntries(units.map(u => [u, { ports: ['a', 'b', 'c'] }])) },
      links: [['mid.uplink-to-north', 'north.middle'], ['mid.uplink-to-south', 'south.middle'], ...units.flatMap((u, i) => hubs.map((h, k) => [`${u}.${'abc'[k]}`, `${h}.p${i}`]))],
    }));
    const trials = (input: InputDocument) => {
      const net = makeNetwork(input), drawn = sharedHubTrials(net).map(trial => trial()).filter(d => d !== undefined);
      for (const d of drawn) expect([evaluate(net, d).errors, wrong(d)]).toEqual([[], []]);
      return drawn;
    };
    const before = trials(plain);
    expect(before.length).toBeGreaterThan(0);
    for (const size of [undefined, 6, 16, 40, 72]) for (const takes of [() => true, (id: string) => id === 'mid']) {
      const after = trials(always(plain, takes, size));
      expect(after).toHaveLength(before.length);
      for (const d of after) expect(turned(d)).toBe(takes('north') ? 4 : 2);
    }
  });
  for (const { name, hub, mid, size, label } of [
    { name: 'long', hub: 'a-long-name-of-the-port-to-the-middle', mid: ['a', 'b'], size: 16 },
    { name: 'long on the middle node', hub: 'm', mid: ['a-long-upper-port', 'a-long-lower-port'], size: 16, label: 'a middle node with a wide name' },
    { name: 'short and high', hub: 'm', mid: ['a', 'b'], size: 72 },
    { name: 'narrow and high', hub: 'l', mid: ['i', 'j'], size: 72 },
  ]) it(`leaves room for ${name} names on the bridge`, () => {
    // One-letter names elsewhere: only the names of the bridge set the room that it needs.
    const units = Array.from({ length: 4 }, (_, i) => 'unit' + i), ports = ['r', 's', 't', 'f'];
    const net = makeNetwork(always(parse(JSON.stringify({
      nodes: { north: { ports: [...ports, hub] }, south: { ports: [...ports, hub] }, third: { ports },
        mid: { ...(label ? { label } : {}), ports: mid }, ...Object.fromEntries(units.map(u => [u, { ports: ports.slice(0, 3) }])) },
      links: [[`mid.${mid[0]}`, `north.${hub}`], [`mid.${mid[1]}`, `south.${hub}`],
        ...units.flatMap((u, i) => ['north', 'south', 'third'].map((h, k) => [`${u}.${ports[k]}`, `${h}.${ports[i]}`]))],
    })), () => true, size));
    const drawn = sharedHubTrials(net).map(trial => trial()).filter(d => d !== undefined);
    expect(drawn.length).toBeGreaterThan(0);
    // Hubs far apart can make two leaf cables merge. Stage 5 then refuses this start; the names stand clear all the same.
    const aboutNames = (d: Drawing) => evaluate(net, d).errors.filter(e => !e.startsWith('Overlapping cable strokes unit'));
    for (const d of drawn) expect([aboutNames(d), wrong(d), turned(d)]).toEqual([[], [], 4]);
  });
  it('does not draw a fabric again when the outward policy changes nothing', () => {
    // All ports of the wide partition have the turn, so both policies give one drawing for one of the two axes.
    const net = bank(6, 8, id => id.startsWith('amber'));
    const both = [false, true].map(outward => fabricTrials(net, outward).map(t => JSON.stringify(t.draw(1).pins)));
    const same = both[1]!.filter((pins, i) => pins === both[0]![i]);
    expect(same.length).toBeGreaterThan(0);
    const { candidates, refused } = searchFamily({ net, family: 'established', only: 'grid', fast: false });
    for (const c of candidates) if (c.portOrientation && c.fabric) expect(seatedOutward(c.drawing.pins)).toBe(true);
    expect([...candidates, ...refused].filter(c => c.portOrientation && c.variant >= 40 && c.variant < 48)).toHaveLength(both[1]!.length - same.length);
  });
  it('turns a name that direct lines move to a top or bottom side, and stands it upright again', () => {
    const net = makeNetwork(always(parse('nodes: {a: [alpha], b: [beta]}\nlinks: [{from: a.alpha, to: b.beta, id: l}]'), id => id === 'a'));
    const at = (dx: number, dy: number) => {
      const scene = placeScene(net, n => Object.fromEntries(n.items.map(({ id, w, h }, i) => [id, { x: i * dx, y: i * dy, w: w + 60, h: h + 60 }])), 0);
      return compose(net, scene, net.links.map(l => ({ ...l, points: [l.from, l.to].map(id => center(scene.pins.find(p => p.id === id)!)) })));
    };
    const side = at(500, 0), low = at(0, 500);
    expect([pin(side, 'a.alpha').side, pin(low, 'a.alpha').side]).toEqual(['E', 'S']);
    const seat = (d: Drawing, axis: 'x' | 'y', outward: boolean) => seatLinks(d, ['l'], new Set(['l']), axis, { net, outward })!.drawing;
    // The far node is level: `y` puts the ends on the top and bottom faces all the same.
    const moved = seat(side, 'y', false);
    expect(onRow(pin(moved, 'a.alpha'))).toBe(true);
    expect([wrong(moved), pin(moved, 'a.alpha').textRotation, pin(moved, 'b.beta').textRotation]).toEqual([[], -90, undefined]);
    expect(pin(seat(side, 'y', true), 'b.beta').textRotation).toBe(-90);
    const back = seat(low, 'x', false);
    expect([onRow(pin(back, 'a.alpha')), wrong(back), pin(back, 'a.alpha').textRotation]).toEqual([false, [], undefined]);
  });
  it('does not exchange an upright `always` port with a port on a top side', () => {
    // Two crossing links end on the right side and on the top of one node. The boxes of the two ports are equal.
    const build = (turn: boolean) => {
      const input = parse('nodes: {a: [p1, p2], b: [q], c: [r]}\nlinks: [[a.p1, b.q], [a.p2, c.r]]');
      if (turn) { input.classes = { up: { portLabel: { turn: 'always' } } }; input.nodes.a!.ports[0]!.class = 'up'; }
      const net: Network = makeNetwork(input);
      const boxes: Record<string, [number, number, number, number]> = { a: [0, 300, 120, 120], b: [270, 0, 60, 40], c: [500, 230, 60, 40] };
      const seats: Record<string, [Face, number, number]> = { 'a.p1': ['E', 120, 345], 'a.p2': ['N', 70, 300], 'b.q': ['S', 300, 40], 'c.r': ['W', 500, 250] };
      const items = net.items.map(b => { const [x, y, w, h] = boxes[b.id]!; return { ...b, x, y, w, h, titleBox: { x: x + w / 2 - b.title.w / 2, y: b.id === 'a' ? y + h - 2 - b.title.h : y + 2, w: b.title.w, h: b.title.h } }; });
      const pins = net.pins.map(p => { const [side, x, y] = seats[p.id]!, s = sizeOnFace(p, side); return { ...p, ...s, side, x: x - s.w / 2, y: y - s.h / 2 }; });
      const d = compose(net, { items, pins }, net.links.map(l => ({ ...l, points: [l.from, l.to].map(id => center(pins.find(p => p.id === id)!)) })));
      return { net, base: { drawing: d, ...finishDrawing(net, d) } };
    };
    // The exchange is not tried at all: no attempt of the budget goes to a drawing that stage 5 refuses.
    const checked = (turn: boolean) => { const { net, base } = build(turn), before = inspectionCount(); improveCrossings(net, base, 24); return inspectionCount() - before; };
    expect([checked(false) > 0, checked(true)]).toEqual([true, 0]);
    const swapped = (turn: boolean) => {
      const { net, base } = build(turn);
      expect([base.errors, base.metrics.crossings]).toEqual([[], 1]);
      const next = improveCrossings(net, base, 24);
      if (next) expect([evaluate(net, next.drawing).errors, wrong(next.drawing)]).toEqual([[], []]);
      return next !== undefined && pin(next.drawing, 'a.p1').side === 'N';
    };
    expect([swapped(false), swapped(true)]).toEqual([true, false]);
  });
  // Each sheet has a candidate with turned names that this revision changed.
  for (const [name, expected] of [['a-weighted-bundle-keeps-its-member-gap', ['direct-lines', 'end-exit']], ['row4-duo', ['block-chords']],
    ['a-stem-tip-stands-beyond-its-pill-text', ['free-align']]] as const) it(`keeps the turn through ${expected.join(' and ')}`, () => {
    const r = autoLayout(always(parse(readFileSync(`goldens/synthetic/${name}.yaml`, 'utf8'))));
    const revisions = new Set(all(r).filter(c => turned(c.drawing) > 0).flatMap(c => c.revisions ?? []));
    for (const revision of expected) expect(revisions).toContain(revision);
    // Stage 5 refuses a wrong turn before a drawing is a candidate, so a path that loses the turn shows here.
    expect(r.refused.flatMap(x => x.errors).filter(e => /invalid port/.test(e))).toEqual([]);
  });
  it('does not search with the outward policy when every name has the turn', () => {
    const input = parse(readFileSync('goldens/synthetic/named-ports-widen-the-line-gap.yaml', 'utf8')), r = autoLayout(always(input));
    // Counted work (R4). A second pass places the same scenes again: 20 cache hits. With two policies to compare, the
    // general family takes 8 starts and not 10: 34 routes.
    expect(r.work).toMatchObject({ routes: 41, gridCacheHits: 10 });
    expect(all(r).some(c => c.portOrientation)).toBe(false);
    expect(all(autoLayout(input)).some(c => c.portOrientation)).toBe(true);
  });
});

describe('a previous drawing', () => {
  const less = (input: InputDocument) => ({ ...input, links: input.links.slice(0, -1) });
  const kept = (c: Candidate) => c.strategy === 'surviving-routes' && !c.localMoves;
  it('with names that only their class turns keeps the upright policy', () => {
    const net = makeNetwork(less(doc)), old = survivingRoutes(net, drawing)!;
    expect(old.errors).toEqual([]);
    expect([wrong(old.drawing), turned(old.drawing) > 0, seatedOutward(old.drawing.pins)]).toEqual([[], true, false]);
    const next = autoLayout(less(doc), { previous: saveAutoLayout(doc, drawing) }), c = all(next).find(kept);
    expect(c).toBeDefined();
    expect(c!.portOrientation).toBeUndefined();
    expect(all(next).flatMap(x => wrong(x.drawing))).toEqual([]);
  });
  it('without the turn gives a recorded refusal and a valid new drawing', () => {
    const plain = parse(source.replace('turn: always', 'turn: auto')), r = autoLayout(plain);
    const upright = all(r).find(c => pin(c.drawing, 'Ash.north').side === 'N' && c.portOrientation === undefined) ?? all(r).find(c => c.portOrientation === undefined && ['Ash.north', 'Ash.tiny', 'Ash.spare'].some(id => onRow(pin(c.drawing, id))))!;
    const next = autoLayout(less(doc), { previous: saveAutoLayout(plain, upright.drawing) });
    expect(next.refused.some(x => /^Surviving routes: Missing or invalid port Ash\./.test(x.errors[0]!))).toBe(true);
    expect([wrong(next.recommended.drawing), score({ document: less(doc), drawing: next.recommended.drawing }).errors]).toEqual([[], []]);
  });
  it('must hold a known turn', () => {
    const saved = JSON.parse(saveAutoLayout(doc, drawing));
    saved.drawing.pins.find((p: Terminal) => p.id === 'Ash.north').turn = 'sometimes';
    saved.geometry = digest(saved.drawing);
    expect(() => autoLayout(doc, { previous: JSON.stringify(saved) })).toThrow(/turn must be always or absent/);
  });
});

describe('replay with turned names', () => {
  const saved = saveAutoLayout(doc, drawing);
  const sorted = (v: unknown): unknown => Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sorted((v as Record<string, unknown>)[k])])) : v;
  it('restores with the input, on its own and with sorted keys', () => {
    expect(restoreAutoLayout(doc, saved)).toEqual(drawing);
    expect(serializeLayoutModel(restoreFinalLayout(saved))).toBe(saved);
    const again = restoreFinalLayout(JSON.stringify(sorted(JSON.parse(saved))));
    expect(again.drawing).toEqual(drawing);
    expect([renderAutoSvg(again.drawing), renderAutoDrawio(again.drawing)]).toEqual([renderAutoSvg(drawing), renderAutoDrawio(drawing)]);
  });
  it('names the changed turn of the input, and the changed field of a drawing', () => {
    const now = (text: string) => () => restoreAutoLayout(parse(text), saved);
    expect(now(source.replace('turn: always', 'turn: auto'))).toThrow('$.classes.provider.portLabel.turn is always in the saved layout and auto in the input');
    expect(now(source.replace(', turn: always', ''))).toThrow('$.classes.provider.portLabel.turn is always in the saved layout and absent in the input');
    const damaged = (edit: (p: Terminal) => void) => () => {
      const copy = JSON.parse(saved);
      edit(copy.drawing.pins.find((p: Terminal) => p.id === 'Ash.north'));
      return restoreAutoLayout(doc, JSON.stringify({ ...copy, geometry: digest(copy.drawing) }));
    };
    expect(damaged(p => { delete p.turn; })).toThrow('port Ash.north turn is absent in the drawing and must be always');
    expect(damaged(p => { delete p.textRotation; })).toThrow('port Ash.north textRotation is absent in the drawing and must be -90');
  });
  it('never reads a sheet with a turn as an old text style', () => {
    const plain = parse('classes: {up: {portLabel: {turn: always}}}\nnodes: {a: {class: up, ports: [p]}, b: [q]}\nlinks: [[a.p, b.q]]');
    const bold = structuredClone(autoLayout(plain).recommended.drawing);
    for (const p of bold.pins) p.label = { ...p.label!, font: 10, weight: 700 };
    expect(snapshotNetwork(plain, bold).pins.map(p => p.label!.font)).toEqual([9, 9]);
  });
});
