import { describe, expect, it } from 'vitest';
import { autoLayout, evaluate, makeNetwork, parseTopology, restoreAutoLayout, saveAutoLayout } from '../src/index.js';
import { pairedPatterns, pairedTrials } from '../src/auto/pairs.js';
import { center } from '../src/auto/place.js';

const chain = `nodes: {a: [], b: [], c: [], d: [], e: [], f: [], g: [], h: []}
links: [[a,b],[a,c],[a,d],[b,c],[b,d],[c,d],[c,e],[c,f],[d,e],[d,f],[e,g],[e,h],[f,g],[f,h]]`;

describe('paired placement', () => {
  it.each(['LR','RL','TB','BT'])('compares both axes and can select a paired layout for %s', flow => {
    const doc = parseTopology('sheet: {flow: '+flow+'}\n'+chain);
    const {recommended,alternatives} = autoLayout(doc);
    const choices = [recommended,...alternatives];
    // A revision keeps its proposal's variant and the incumbent stays an alternative.
    const paired = choices.filter(c=>c.engine==='grid' && c.variant>=20 && c.variant<28 && !c.localMoves &&
      !c.revisions?.includes('direct-lines'));
    expect(paired.map(c=>c.variant).sort()).toEqual([20,21]);
    expect(choices.some(c=>c.engine==='free')).toBe(true);
    const columns = flow==='LR' || flow==='RL';
    expect(recommended.variant).toBe(columns ? 20 : 21);
    expect(recommended.paired).toBe(true);
    const [a,b,,,,,g] = recommended.drawing.items.map(center);
    const axis = columns ? 'x' : 'y';
    expect(a![axis]).toBe(b![axis]);
    expect(g![axis]>a![axis]).toBe(flow==='LR'||flow==='TB');
    expect(restoreAutoLayout(doc,saveAutoLayout(doc,recommended.drawing))).toEqual(recommended.drawing);
  });

  it('keeps mirrored feeder pairs lined up across a nested frame with unequal external degrees', () => {
    const doc = parseTopology(`groups: {site: {}, inner: {parent: site}}
nodes:
  head: {group: site, ports: [wan, spare]}
  lower: {group: inner}
  far: {group: site}
  south: {group: site}
  upper: {group: inner}
  north: {group: site}
  outside: [uplink]
links: [[head.wan,outside.uplink],[head,north],[head,south],[far,north],[far,south],
        [south,upper],[north,lower],[site,outside]]`);
    const net = makeNetwork(doc);
    expect(pairedPatterns(net).map(p=>p.frame)).toEqual(['site']);
    const result = autoLayout(doc,{engine:'grid'});
    const variants = new Set(pairedTrials(net,true).map(t=>t.variant));
    const paired = [result.recommended,...result.alternatives].filter(c=>variants.has(c.variant));
    expect(new Set(paired.map(c=>c.variant%2)).size).toBe(2);
    for (const {variant,drawing:d} of paired) {
      expect(evaluate(net,d).errors).toEqual([]);
      expect(d.links).toHaveLength(doc.links.length);
      expect(d.pins.some(p=>!p.active && p.kind==='named')).toBe(true);
      const points = new Map(d.items.map(b=>[b.id,center(b)]));
      const lane = variant%2 ? 'x' : 'y';
      expect(points.get('lower')![lane]).toBe(points.get('north')![lane]);
      expect(points.get('upper')![lane]).toBe(points.get('south')![lane]);
    }
  });

  it('packs two branches of a fork without merging their tiers', () => {
    const net = makeNetwork(parseTopology(`nodes: {a: [], b: [], c: [], d: [], p: [], q: [], r: [], s: []}
links: [[a,c],[b,c],[a,d],[b,d],[c,p],[c,q],[d,p],[d,q],[p,q],[c,r],[c,s],[d,r],[d,s],[r,s]]`));
    const trials = pairedTrials(net,true);
    expect(trials).toHaveLength(2);
    for (const trial of trials) {
      const [,,,,p,q,r,s] = trial.scene().items.map(center);
      const lane = trial.variant%2 ? 'x' : 'y';
      expect(Math.max(p![lane],q![lane])).toBeLessThan(Math.min(r![lane],s![lane]));
    }
  });

  it('rejects a clique with a single tail, a hub and parallel cables posing as pairs',()=>{
    for (const links of [
      '[[a,b],[a,c],[a,d],[b,c],[b,d],[c,d],[c,e],[e,f]]',
      '[[a,b],[a,c],[a,d],[a,e],[a,f]]',
      '[[a,c],[a,c],[b,d],[b,d],[c,e],[d,f]]',
    ]) {
      const doc=parseTopology('nodes: {a: [], b: [], c: [], d: [], e: [], f: []}\nlinks: '+links);
      expect(pairedPatterns(makeNetwork(doc))).toEqual([]);
    }
  });
});
