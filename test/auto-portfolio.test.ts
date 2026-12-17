import { describe, expect, it } from 'vitest';
import { autoLayout, evaluate, makeNetwork, parseTopology, rankCandidates, restoreAutoLayout, saveAutoLayout } from '../src/auto/index.js';
import { bentMembers, detectBlocks } from '../src/auto/blocks.js';
import { stabilityCost } from '../src/auto/stability.js';

const source = 'nodes: {hub: [a,b,c], l: [a], m: [a], n: [a]}\nlinks: [[hub.a,l.a],[hub.b,m.a],[hub.c,n.a]]';
const doc = parseTopology(source);

describe('whole-sheet competition', () => {
  it.each([true,false])('compares grouped fabric crossings after block priority, solid %s', solid => {
    const upper = Array.from({length:4},(_,i)=>'top'+i);
    const lower = Array.from({length:8},(_,i)=>'edge'+i);
    const input = parseTopology(JSON.stringify({
      sheet:{nodeContent:'card'},
      groups:{rack:{}, ...Object.fromEntries(lower.map(id=>['g'+id,{}]))},
      nodes:Object.fromEntries([...upper,...lower].map(id=>[id,{
        class:'router',group:upper.includes(id)?'rack':'g'+id,
      }])),
      links:upper.flatMap(a=>lower.map(b=>!solid && a===upper[0] && b===lower[0]?[a,b,{class:'dashed'}]:[a,b])),
    }));
    const {recommended,alternatives} = autoLayout(input);
    const all = [recommended,...alternatives];
    const separated = all.find(c=>c.fabric && !c.metrics.crowdedBends)!;
    expect(separated).toBeDefined();
    expect(all.some(c=>c.engine==='general')).toBe(true);
    const {ids}=detectBlocks(makeNetwork(input));
    if(solid) {
      expect(ids.size).toBe(32);
      expect(bentMembers(recommended.drawing,ids).size).toBeLessThan(bentMembers(separated.drawing,ids).size);
    } else {
      expect(ids.size).toBe(0);
      expect(recommended.metrics.crossings).toBeLessThanOrEqual(separated.metrics.crossings);
      expect(recommended.metrics.maxCrossingsPerLink).toBeLessThanOrEqual(separated.metrics.maxCrossingsPerLink);
    }
    expect(evaluate(makeNetwork(input),recommended.drawing).errors).toEqual([]);
  });

  it('keeps general and established proposals when a pattern matches', () => {
    const {recommended,alternatives} = autoLayout(doc);
    const candidates = [recommended,...alternatives];
    expect(new Set(candidates.map(c=>c.engine))).toEqual(new Set(['free','grid','general']));
    expect(candidates.some(c=>c.strategy==='branches' || c.strategy==='fan')).toBe(true);
    const net = makeNetwork(doc);
    for (const {drawing} of candidates) expect(evaluate(net,drawing).errors).toEqual([]);
  });

  it('discounts a crossing reduction that requires a long detour', () => {
    // Isolate ranking by holding the standalone scores and the endpoints fixed.
    const seed=autoLayout(doc).recommended;
    const direct={...seed,metrics:{...seed.metrics,cost:4,crossings:2}};
    const clearer={...seed,metrics:{...seed.metrics,cost:4.15,crossings:1}};
    const drawing=structuredClone(seed.drawing);
    const {points}=drawing.links[0]!;
    points.splice(1,0,{x:points[0]!.x+seed.metrics.length,y:points[0]!.y});
    const long={...clearer,drawing};
    const crowded={...clearer,metrics:{...clearer.metrics,crowdedBends:1}};
    const list=[long,crowded,direct,clearer];
    rankCandidates(list);
    expect(list[0]).toBe(clearer);
    expect(list[1]).toBe(direct);
    expect(list[2]).toBe(long);
    expect(list[3]).toBe(crowded);
    rankCandidates(list);
    expect(list[0]).toBe(clearer);
    expect(direct.metrics.cost).toBe(4);
  });

  // Isolate ranking from search by varying a single bend and the measured costs.
  function frameRoute(y:number,crossings:number,cost:number,crowdedBends=0) {
    const seed=autoLayout(parseTopology(`groups: {outer: {}, room: {parent: outer}}
nodes: {x: {group: room}, y: {group: room}}
links: [[x,y]]`)).recommended;
    const {drawing}=seed;
    Object.assign(drawing.items.find(b=>b.id==='room')!,{x:0,y:0,w:200,h:200});
    Object.assign(drawing.items.find(b=>b.id==='outer')!,{x:-10,y:-10,w:220,h:220});
    drawing.links[0]!.points=[{x:20,y:20},{x:100,y},{x:180,y:20}];
    return {...seed,metrics:{...seed.metrics,length:400,crossings,cost,crowdedBends}};
  }

  it('counts a detour out of the innermost shared frame once, even through nested frames', () => {
    const outside=frameRoute(-40,3,4);
    const inside=frameRoute(80,2,4.5);
    const list=[outside,inside];
    rankCandidates(list);
    expect(list[0]).toBe(inside);
    // A 40px excursion entails at least 80px out and back, even if it
    // also leaves the outer group. Changing owners removes that saving.
    expect(inside.selectionCost).toBeCloseTo(4.5-Math.log(7/5)-80/400);
    for (const c of list) c.drawing.items.find(b=>b.id==='x')!.parent=undefined;
    rankCandidates(list);
    expect(list[0]).toBe(outside);
    expect(inside.selectionCost).toBeCloseTo(4.5-Math.log(7/5));
  });

  it('allows a crowded turn only when a shorter route also reduces frame excursions', () => {
    const loop=frameRoute(-40,3,4);
    const compact=frameRoute(40,2,4.1,1);
    const longer=frameRoute(140,2,4.1,1);
    const crowded=frameRoute(40,2,4.1,2);
    const list=[loop,longer,crowded,compact];
    rankCandidates(list);
    expect(list[0]).toBe(compact);
    expect(list[1]).toBe(loop);
    expect(longer.selectionCost).toBe(4.1);
    expect(crowded.selectionCost).toBe(4.1);
    const internal=[frameRoute(80,3,4),compact];
    rankCandidates(internal);
    expect(compact.selectionCost).toBe(4.1);
  });

  it('routes named and idle ports, nested frames and a frame endpoint in the general search', () => {
    const nested = parseTopology(`groups: {outer: {}, inner: {parent: outer}}
nodes: {a: {group: inner, ports: [x,spare]}, b: [p,q]}
links: [[a.x,b.p],[inner,b.q]]`);
    const {recommended, alternatives, refused} = autoLayout(nested,{engine:'general'});
    expect([recommended,...alternatives,...refused].every(c=>c.engine==='general')).toBe(true);
    const d = recommended.drawing;
    expect(d.pins.some(p=>p.kind==='frame' && p.owner==='inner')).toBe(true);
    expect(d.pins.some(p=>p.id==='a.spare' && !p.active)).toBe(true);
    expect(restoreAutoLayout(nested,saveAutoLayout(nested,d))).toEqual(d);
  });

  it('uses explicit history for a close edit and leaves the next fresh search unchanged', () => {
    const before = parseTopology(source.replace(',[hub.c,n.a]',''));
    const prior = autoLayout(before).recommended.drawing;
    const previous = saveAutoLayout(before,prior);
    const fresh = autoLayout(doc).recommended;
    const chosen = autoLayout(doc,{previous}).recommended;
    expect(chosen.stabilityCost).toBeLessThan(stabilityCost(prior,fresh.drawing)!);
    expect(chosen.selectionCost!).toBeLessThanOrEqual(fresh.selectionCost!+0.10);
    expect(chosen.drawing.links).toHaveLength(3);
    expect(evaluate(makeNetwork(doc),chosen.drawing).errors).toEqual([]);
    expect(autoLayout(doc).recommended).toEqual(fresh);
    expect(()=>restoreAutoLayout(doc,previous)).toThrow(/different topology/);
  });

  it('rechecks surviving routes after deletion, marks idle ends and allows a better redraw', () => {
    const old = autoLayout(doc).recommended.drawing;
    const previous = saveAutoLayout(doc,old);
    const edited = parseTopology(source.replace(',[hub.c,n.a]',''));
    const result = autoLayout(edited,{previous});
    const retained = [result.recommended,...result.alternatives].find(c=>
      c.strategy==='surviving-routes' && !c.localMoves)!;
    expect(retained.drawing.links.map(l=>l.points)).toEqual(old.links.slice(0,2).map(l=>l.points));
    expect(retained.drawing.pins.filter(p=>!p.active).map(p=>p.id).sort()).toEqual(['hub.c','n.a']);
    expect(evaluate(makeNetwork(edited),retained.drawing).errors).toEqual([]);
    expect(result.recommended.selectionCost!).toBeLessThan(retained.selectionCost!-0.10);
  });

  it('never carries an old route onto a different port with the same cable ID', () => {
    const text = source.replace('hub.a,l.a','hub.a,l.a,{id: main}');
    const original = parseTopology(text);
    const previous = saveAutoLayout(original,autoLayout(original).recommended.drawing);
    const edited = parseTopology(text.replace(',[hub.c,n.a]','').replace('hub.a,l.a','hub.c,l.a'));
    const {recommended,alternatives} = autoLayout(edited,{previous});
    for (const c of [recommended,...alternatives]) {
      expect(c.strategy).not.toBe('surviving-routes');
      expect(c.drawing.links.find(l=>l.id==='main')!.from).toBe('hub.c');
    }
  });

  it('limits the influence of both clearance credit and prior geometry', () => {
    const {recommended,alternatives} = autoLayout(doc);
    const prior = recommended.drawing;
    const moved = alternatives.find(c=>stabilityCost(prior,c.drawing)!>0)!;
    const candidate = (like:typeof moved, cost:number, crowdedBends=0) =>
      ({...like, metrics:{...recommended.metrics,cost,crowdedBends}});
    const near = [candidate(moved,4),candidate(recommended,4.05)];
    rankCandidates(near,prior);
    expect(near[0]!.drawing).toBe(prior);
    rankCandidates(near);
    expect(near[0]!.drawing).toBe(moved.drawing);
    expect(near.every(c=>c.stabilityCost===undefined)).toBe(true);
    const far = [candidate(recommended,4.5),candidate(moved,4,10)];
    rankCandidates(far,prior);
    expect(far[0]!.drawing).toBe(moved.drawing);
    expect(far[1]!.stabilityCost).toBeUndefined();
  });

  it('rejects a damaged reference before comparing any geometry', () => {
    const saved = JSON.parse(saveAutoLayout(doc,autoLayout(doc).recommended.drawing));
    saved.drawing.items[0].x += 1;
    expect(()=>autoLayout(doc,{previous:JSON.stringify(saved)})).toThrow(/damaged/);
    saved.portografLayout = 2;
    expect(()=>autoLayout(doc,{previous:JSON.stringify(saved)})).toThrow(/version 1/);
  });
});
