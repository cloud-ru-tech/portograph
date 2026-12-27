import { blocked, chordHalos, companionCrossings, directLines, turnable } from '../src/auto/direct-lines.js';
import { finalLabels } from '../src/auto/final-labels.js';
import { compose, enters } from '../src/auto/evaluate.js';
import { center, placeScene } from '../src/auto/place.js';
import type { Candidate, Refusal } from '../src/auto/ranking.js';
import type { Body, Drawing, Face, Wire } from '../src/auto/types.js';
import { drawioOrder, haloParent } from '../src/auto/halo.js';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parse } from '../src/input.js';
import { autoLayout, evaluate, makeNetwork, renderAutoDrawio, renderAutoSvg, restoreAutoLayout, saveAutoLayout } from '../src/auto/index.js';
import { assertPreviousGeometry } from '../src/auto/stability.js';
import { beforeFreeAlign } from './free-align-stage.js';


const read=(name:string)=>parse(readFileSync('goldens/synthetic/'+name+'.yaml','utf8'));

it('passes a chord behind a haloed group title through the whole layout, replay and exports',()=>{
  const doc=read('a-chord-can-pass-behind-a-group-title'),net=makeNetwork(doc);
  const full=autoLayout(doc),{recommended,alternatives,work}=beforeFreeAlign(full),drawing=recommended.drawing;
  expect(recommended.revisions?.at(-1)).toBe('direct-lines');
  // Free alignment then moves a block: every link stays a chord, the halos follow the chords,
  // and the final drawing replays and exports as it is.
  const final=full.recommended.drawing;
  expect(full.recommended.revisions?.at(-1)).toBe('free-align');
  expect(final.links.every(w=>w.points.length===2)).toBe(true);
  expect(final.items.map(b=>!!b.titleHalo)).toEqual(chordHalos(final).map(b=>!!b.titleHalo));
  expect(restoreAutoLayout(doc,saveAutoLayout(doc,final))).toEqual(final);
  expect(renderAutoSvg(restoreAutoLayout(doc,saveAutoLayout(doc,final)))).toBe(renderAutoSvg(final));
  expect(alternatives[0]!.metrics.bends).toBeGreaterThan(0);
  expect(work!.direct).toMatchObject({exhausted:false,sceneTooLarge:false,blockLimit:false});
  expect(drawing.links.every(w=>w.points.length===2)).toBe(true);
  expect(drawing.items.find(b=>b.id==='garden')!.titleHalo).toBe(true);
  // Absent and true mean different things: without the halo the title refuses the chord.
  const plain=structuredClone(drawing);
  delete plain.items.find(b=>b.id==='garden')!.titleHalo;
  expect(evaluate(net,plain).errors).toContainEqual(expect.stringContaining('crosses text garden'));
  // A saved layout with sorted keys restores to the same drawing (R11).
  const sort=(v:unknown):unknown=>Array.isArray(v)?v.map(sort):v&&typeof v==='object'?
    Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:1).map(([k,x])=>[k,sort(x)])):v;
  const saved=saveAutoLayout(doc,drawing);
  expect(restoreAutoLayout(doc,saved)).toEqual(drawing);
  expect(restoreAutoLayout(doc,JSON.stringify(sort(JSON.parse(saved))))).toEqual(drawing);
  expect(renderAutoSvg(drawing)).toContain('data-pg-kind="group-title" data-of="garden"');
  const bent=structuredClone(drawing);
  for(const w of bent.links) {
    const [a,b]=w.points;
    w.points.splice(1,0,{x:(a!.x+b!.x)/2+1,y:(a!.y+b!.y)/2});
  }
  expect(()=>saveAutoLayout(doc,bent)).toThrow(/crosses text garden/);
  // The fast budget leaves the pass out.
  const fast=autoLayout(doc,{fast:true});
  expect(fast.work?.direct).toBeUndefined();
  expect(fast.recommended.revisions ?? []).not.toContain('direct-lines');
});

it('reseats an entire bank without moving bodies and replays the extra crossings',()=>{
  const doc=read('a-block-reseats-straight-members-for-direct-lines');
  const full=autoLayout(doc),{recommended:next,alternatives,work}=beforeFreeAlign(full),base=alternatives[0]!;
  expect(next.revisions?.at(-1)).toBe('direct-lines');
  expect(full.recommended.revisions?.at(-1)).toBe('free-align');
  expect(full.recommended.drawing.links.every(w=>w.points.length===2)).toBe(true);
  expect(restoreAutoLayout(doc,saveAutoLayout(doc,full.recommended.drawing))).toEqual(full.recommended.drawing);
  expect(next.drawing.items.map(({x,y,w,h})=>[x,y,w,h])).toEqual(base.drawing.items.map(({x,y,w,h})=>[x,y,w,h]));
  expect(next.drawing.links.every(w=>w.points.length===2)).toBe(true);
  expect(next.metrics.crossings).toBeGreaterThan(base.metrics.crossings);
  expect(next.metrics.bends).toBe(0);
  expect(work!.direct!.changed).toBeGreaterThan(0);
  const reversed=autoLayout({...doc,links:doc.links.slice().reverse(),nodes:Object.fromEntries(Object.entries(doc.nodes).reverse())});
  expect(reversed.recommended.drawing).toEqual(full.recommended.drawing);
  expect(restoreAutoLayout(doc,saveAutoLayout(doc,next.drawing))).toEqual(next.drawing);
});

it('never passes a chord behind the label of another link',()=>{
  const doc=parse(['nodes:','  east: {ports: [one]}','  west: {ports: [two]}','  pine: {}','  ash: {}',
    'links:','  - [east.one, west.two, {id: signal}]','  - [pine, ash, {id: feed, label: Feed}]'].join('\n'));
  const net=makeNetwork(doc);
  const positions:Record<string,[number,number,Face]>={
    east:[240,0,'W'],west:[-240,0,'E'],pine:[0,-120,'S'],ash:[0,120,'N'],
  };
  const plan=new Map(net.pins.map(p=>[p.id,{side:positions[p.owner]![2],order:0}]));
  const {items,pins}=placeScene(net,n=>Object.fromEntries(n.items.map(b=>{
    const [x,y]=positions[b.id]!;
    return [b.id,{x:x-b.w/2,y:y-b.h/2,w:b.w,h:b.h}];
  })),0,false,{plan});
  const point=(id:string)=>center(pins.find(t=>t.id===id)!);
  const links=net.links.map(l=>({...l,points:[point(l.from),...(l.label?[]:[{x:100,y:60},{x:-100,y:60}]),point(l.to)],
    labelBox:l.label?{x:-l.label.w/2,y:-l.label.h/2,w:l.label.w,h:l.label.h}:undefined}));
  const drawing=compose(net,{items,pins},links),{errors,metrics}=evaluate(net,drawing);
  expect(errors).toEqual([]);
  const chord=structuredClone(drawing),signal=chord.links.find(w=>w.id==='signal')!;
  signal.points=[signal.points[0]!,signal.points.at(-1)!];
  expect(evaluate(net,chord).errors).toContain('Link signal crosses link feed');
  const base:Candidate={engine:'grid',variant:0,drawing,metrics},ranked=[base],refused:Refusal[]=[];
  const initial=JSON.stringify(base);
  directLines(net,ranked,refused);
  expect(JSON.stringify(base)).toBe(initial);
  // The chord wins only where the label of feed moved to a clear place on feed.
  const next=ranked[0]!.drawing,label=next.links.find(w=>w.id==='feed')!.labelBox!;
  const [a,b]=next.links.find(w=>w.id==='signal')!.points;
  expect(evaluate(net,next).errors).toEqual([]);
  const s={a:a!,b:b!,minX:Math.min(a!.x,b!.x),maxX:Math.max(a!.x,b!.x),minY:Math.min(a!.y,b!.y),maxY:Math.max(a!.y,b!.y)};
  expect(enters(s,label)).toBe(false);
  // The scene is placed by hand to force the detour round the label; the
  // final label pass of autoLayout keeps the chord clear of the label too.
  const final=finalLabels(net)(next),moved=final.links.find(w=>w.id==='feed')!.labelBox!;
  expect(evaluate(net,final).errors).toEqual([]);
  expect(enters(s,moved)).toBe(false);
});

it('keeps a group title halo when the old routes survive a deleted link',()=>{
  const lines=['sheet: {flow: TB}','groups:','  top: {}','  mid: {titleSide: top, label: Wide middle station frame along the river}','  bot: {}',
    'nodes:','  a: {group: top, ports: [p, q, r]}','  m1: {group: mid, ports: [u, d]}','  m2: {group: mid, ports: [u, d]}','  b: {group: bot, ports: [p, q, r]}',
    'links:','  - [a.p, m1.u]','  - [a.q, b.q]','  - [a.r, m2.u]','  - [m1.d, b.p]'];
  const doc1=parse([...lines,'  - [m2.d, b.r]'].join('\n'));
  const first=autoLayout(doc1).recommended;
  expect(first.drawing.items.find(b=>b.id==='mid')!.titleHalo).toBe(true);
  const doc2=parse(lines.join('\n'));
  const next=autoLayout(doc2,{previous:saveAutoLayout(doc1,first.drawing)});
  const survived=[next.recommended,...next.alternatives].find(c=>c.strategy==='surviving-routes')!;
  expect(survived.drawing.items.find(b=>b.id==='mid')!.titleHalo).toBe(true);
});

it('accepts a title halo only as true on a group, in a previous drawing and in an export',()=>{
  const doc=read('a-chord-can-pass-behind-a-group-title'),net=makeNetwork(doc);
  const d=autoLayout(doc).recommended.drawing;
  const node=structuredClone(d),item=node.items.find(b=>b.kind==='node')!;
  item.titleHalo=true;
  expect(evaluate(net,node).errors).toContainEqual(expect.stringContaining('Missing or invalid body'));
  expect(()=>renderAutoSvg(node)).toThrow(/titleHalo/);
  const saved=JSON.parse(saveAutoLayout(doc,d));
  const halo=(value:unknown,kind:'node'|'group')=>{
    const copy=structuredClone(saved);
    copy.drawing.items.find((b:{kind:string})=>b.kind===kind).titleHalo=value;
    return copy.drawing;
  };
  expect(()=>assertPreviousGeometry(halo(true,'node'))).toThrow(/titleHalo/);
  expect(()=>assertPreviousGeometry(halo(false,'group'))).toThrow(/titleHalo/);
  expect(()=>assertPreviousGeometry(halo(true,'group'))).not.toThrow();
  const odd=structuredClone(d);
  (odd.items.find(b=>b.kind==='group')! as {titleHalo?:unknown}).titleHalo=false;
  expect(evaluate(net,odd).errors).toContainEqual(expect.stringContaining('Missing or invalid body'));
});

it('finds a frame that can hold a chord below each haloed title, or none',()=>{
  const box=(id:string,x:number,parent?:string,titleHalo?:true)=>({id,kind:'group' as const,x,y:0,w:100,h:100,parent,
    titleBox:{x:x+10,y:10,w:80,h:20},...(titleHalo?{titleHalo}:{})}) as unknown as Body;
  const chord={points:[{x:-50,y:20},{x:350,y:20}]};
  // Two sibling frames with haloed titles: whichever paints first stays under the chord.
  expect(haloParent({items:[box('one',0,undefined,true),box('two',200,undefined,true)],links:[]},chord)).toBeNull();
  // A plain sibling paints first, so the haloed frame can hold the chord.
  expect(haloParent({items:[box('one',0,undefined,true),box('two',200)],links:[]},chord)).toBe('one');
  expect(drawioOrder({items:[box('one',0,undefined,true),box('two',200)],links:[]}).map(b=>b.id)).toEqual(['two','one']);
  expect(haloParent({items:[box('one',0),box('two',200)],links:[]},chord)).toBeUndefined();
  // A chord behind the title of one haloed frame that also enters a haloed
  // sibling frame: the sibling paints first, whatever the names and item order.
  const across={id:'c',points:[{x:50,y:60},{x:300,y:20}]} as unknown as Wire;
  for(const [a,b] of [['alpha','mid'],['mid','zeta']] as const) {
    const items=[box(a,0,undefined,true),box(b,200,undefined,true)];
    for(const list of [items,[...items].reverse()]) {
      expect(drawioOrder({items:list,links:[across]}).map(x=>x.id)).toEqual([a,b]);
      expect(haloParent({items:list,links:[across]},across)).toBe(b);
    }
  }
});

it('draws the halo in the group fill of the author style in SVG',()=>{
  const text=readFileSync('goldens/synthetic/a-chord-can-pass-behind-a-group-title.yaml','utf8')+
    'css: ".group { stroke: #800000; } .group-box { fill: #ffe4e1; }"\n';
  const d=autoLayout(parse(text)).recommended.drawing;
  expect(d.items.find(b=>b.id==='garden')!.titleHalo).toBe(true);
  const title=renderAutoSvg(d,'light').match(/<g class="pg-group-title" data-pg-kind="group-title" data-of="garden">(.*?)<\/g>/)![1]!;
  expect(title).toContain('stroke="#ffe4e1"');
  expect(title).toContain('stroke-width="5"');
  // draw.io has no halo: the title is the label of the frame, which has the fill of the author.
  expect(renderAutoDrawio(d,'light')).toMatch(/label="Garden stations along the river" pg-kind="group" pg-id="garden"><mxCell [^>]*fillColor=light-dark\(#ffe4e1,#ffe4e1\);/);
  expect(renderAutoDrawio(d,'light')).not.toContain('pg-kind="group-title"');
});

it('changes a complete solid block as one and leaves a fabric block whole when it cannot',()=>{
  const {recommended,work}=autoLayout(read('a-solid-block-prototype-keeps-terminal-followers-straight'));
  expect(recommended.revisions ?? []).not.toContain('direct-lines');
  expect(work!.direct).toMatchObject({changed:0,blockLimit:false});
  expect(work!.direct!.attempts).toBeGreaterThan(0);
});

it('compares copies that straighten the same links by cost, so fewer crossings win',()=>{
  const full=autoLayout(read('a-block-routes-only-the-refused-member-around-a-body')),{recommended}=beforeFreeAlign(full);
  expect(recommended.revisions?.at(-1)).toBe('direct-lines');
  expect(recommended.metrics).toMatchObject({bends:0,crossings:9,maxCrossingsPerLink:4});
  // Free alignment keeps every ranked term: no more crossings and no bend.
  expect(full.recommended.metrics).toMatchObject({bends:0,crossings:9,maxCrossingsPerLink:4});
});

it('reseats the straight members of a block in its own unit when another unit fails',()=>{
  let text=readFileSync('goldens/synthetic/a-block-reseats-straight-members-for-direct-lines.yaml','utf8');
  text=text.replace('groups:\n','groups:\n  island: {}\n').replace('nodes:\n',['nodes:','  isle_top: {group: island, ports: [s]}',
    '  isle_mid: {group: island, ports: [n, s]}','  isle_bot: {group: island, ports: [n]}',''].join('\n'))+
    ['  - [isle_top.s, isle_mid.n]','  - [isle_mid.s, isle_bot.n]','  - [isle_top, isle_bot]',''].join('\n');
  const {recommended}=autoLayout(parse(text));
  expect(recommended.drawing.links.filter(w=>w.points.length>2).map(w=>w.id)).toEqual(['isle_top~isle_bot']);
});

it('straightens two links between the same two nodes together and never lets them cross',()=>{
  const {recommended,alternatives}=autoLayout(read('sibling-frames-keep-the-band-gap'));
  const pair=(c:Candidate)=>c.drawing.links.filter(w=>w.id.startsWith('a-sync1~c-sync1'));
  const before=alternatives.find(c=>!(c.revisions??[]).includes('direct-lines'))!;
  expect(recommended.revisions).toContain('direct-lines');
  expect(pair(before).every(w=>w.points.length>2)).toBe(true);
  expect(pair(recommended).map(w=>w.points.length)).toEqual([2,2]);
  const net=makeNetwork(read('sibling-frames-keep-the-band-gap'));
  expect(companionCrossings(recommended.drawing)).toBe(0);
  // The guard counts a crossing between companions: swap the far ends of the pair.
  const crossed=structuredClone(recommended.drawing),[one,two]=pair({...recommended,drawing:crossed});
  [one!.points[1],two!.points[1]]=[two!.points[1]!,one!.points[1]!];
  expect(companionCrossings(crossed)).toBe(1);
  expect(net.links.length).toBe(crossed.links.length);
});

it('moves a group title away from the chords, and keeps the side in every record',()=>{
  const doc=read('a-two-by-two-solid-block-prototype-inside-a-canton');
  const {recommended,work}=autoLayout(doc),d=recommended.drawing;
  expect(recommended.revisions).toContain('direct-lines');
  expect(recommended.metrics.bends).toBe(0);
  expect(work!.direct!.titlesTurned).toBe(1);
  // Strategies that seat the same copy cost one trial (R2-F5).
  expect(work!.direct!.repeated).toBeGreaterThan(0);
  const upper=d.items.find(b=>b.id==='upper')!;
  expect(upper.titleBox.y).toBeGreaterThan(upper.y+upper.h/2);
  expect(upper.titleHalo).toBeUndefined();
  // No chord passes the moved title, and the side survives a save and restore.
  for(const w of d.links) expect(w.points.slice(1).some((q,i)=>enters(
    {a:w.points[i]!,b:q,minX:Math.min(q.x,w.points[i]!.x),maxX:Math.max(q.x,w.points[i]!.x),minY:Math.min(q.y,w.points[i]!.y),maxY:Math.max(q.y,w.points[i]!.y)},
    upper.titleBox))).toBe(false);
  expect(restoreAutoLayout(doc,saveAutoLayout(doc,d))).toEqual(d);
  // draw.io hangs the group label on the bottom of the frame, where the turned title stands.
  const cell=renderAutoDrawio(d).match(/pg-id="upper"[^>]*><mxCell [^>]*style="([^"]*)"/)![1]!;
  expect(cell).toMatch(/verticalAlign=bottom;spacing=0;spacingBottom=\d+;/);
  expect(cell).not.toContain('spacingTop=');
});

it('moves the frame round its content when moving the content would flatten the chords',()=>{
  const {recommended,alternatives,work}=autoLayout(read('a-title-turn-moves-the-frame-when-moving-the-content-would-flatten-chords'));
  const before=alternatives.find(c=>!(c.revisions??[]).includes('direct-lines'))!.drawing,d=recommended.drawing;
  expect(recommended.revisions).toContain('direct-lines');
  expect(recommended.metrics.bends).toBe(0);
  expect(work!.direct!.titlesTurned).toBe(1);
  expect(d.items.some(b=>b.titleHalo)).toBe(false);
  const was=before.items.find(b=>b.id==='leaves')!,now=d.items.find(b=>b.id==='leaves')!;
  // Form 2: the frame keeps its size and moves; the content stays where it was.
  expect(now.h).toBe(was.h);
  expect(now.y).toBeGreaterThan(was.y);
  expect(now.titleBox.y).toBeGreaterThan(now.y+now.h/2);
  for(const id of ['L1','L2','L3','L4']) expect(d.items.find(b=>b.id===id)!.y).toBe(before.items.find(b=>b.id===id)!.y);
  expect(d.canvas.h).toBeGreaterThanOrEqual(before.canvas.h);
});

it('turns a title by moving the frame where moving the content would tilt a level link',()=>{
  const family=autoLayout(read('a-group-link-keeps-its-family'));
  expect(family.work!.direct!.titlesTurned).toBe(1);
  const south=family.recommended.drawing.items.find(b=>b.id==='south')!;
  expect(south.titleHalo).toBeUndefined();
  expect(south.titleBox.y).toBeGreaterThan(south.y+south.h/2);
  // Level within the pixel the seat may leave between two terminal centres.
  const echo=family.recommended.drawing.links.find(w=>w.id==='charlie~echo')!;
  expect(Math.abs(echo.points[0]!.y-echo.points[1]!.y)).toBeLessThan(1);
});

it('keeps the title in place, with the halo, where no form of the turn passes',()=>{
  // edge-far has no author side: both forms are tried and refused, and the
  // seating with the title in place still straightens its links.
  const {recommended,work}=autoLayout(read('a-far-end-order-a-full-trial-measures-worse-is-decided-once'));
  const far=recommended.drawing.items.find(b=>b.id==='edge-far')!;
  expect(far.titleSide).toBeUndefined();
  expect(recommended.revisions).toContain('direct-lines');
  expect(work!.direct!.titlesTurned).toBe(0);
  expect(far.titleHalo).toBe(true);
});

it('keeps a chord the clearance band away from a body that is not its end',()=>{
  const {recommended,work}=autoLayout(read('a-top-leaf-row-takes-the-order-of-its-hubs'));
  expect(work!.direct!.blocked).toBeGreaterThan(0);
  // A seat on another face can still give a clear chord; each kept chord is clear.
  const chords=new Set(recommended.drawing.links.filter(w=>w.points.length===2).map(w=>w.id));
  expect(blocked(recommended.drawing,chords)).toBe(false);
});

it('counts whole-drawing trials against the budget and skips a scene over the limit',()=>{
  const doc=read('a-block-routes-only-the-refused-member-around-a-body'),net=makeNetwork(doc);
  const {alternatives}=beforeFreeAlign(autoLayout(doc)),base=alternatives[0]!;
  expect(base.revisions ?? []).not.toContain('direct-lines');
  const ranked=[base],work=directLines(net,ranked,[],undefined,1);
  expect(work).toMatchObject({attempts:1,exhausted:true});
  expect(ranked.length===1 || evaluate(net,ranked[0]!.drawing).errors.length===0).toBe(true);
  const huge={...base,drawing:{...base.drawing,pins:Array.from({length:3001},()=>base.drawing.pins[0]!)}};
  const big=[huge];
  expect(directLines(net,big,[])).toMatchObject({sceneTooLarge:true,attempts:0});
  expect(big).toEqual([huge]);
});

it('turns nested titles deepest first, then by place, whatever their ids and item order',()=>{
  const group=(id:string,y:number,parent?:string)=>({id,kind:'group',parent,x:0,y,title:{text:id}}) as unknown as Body;
  const order=(items:Body[])=>turnable({items} as unknown as Drawing).map(b=>b.id);
  expect(order([group('a_outer',0),group('z_inner',20,'a_outer'),group('side',0)])).toEqual(['z_inner','a_outer','side']);
  // Two stacked siblings: the upper one first, whatever their names or item order.
  expect(order([group('a_upper',0),group('z_lower',150)])).toEqual(['a_upper','z_lower']);
  expect(order([group('z_upper',0),group('a_lower',150)])).toEqual(['z_upper','a_lower']);
  expect(order([group('a_lower',150),group('z_upper',0)])).toEqual(['z_upper','a_lower']);
});

it('lets each group take its own form of the turn: one that needs the frame to move does not move the others',()=>{
  // Two independent sheets side by side: Leaves needs form 2, upper passes form 1.
  const strip=(name:string)=>readFileSync('goldens/synthetic/'+name+'.yaml','utf8').split('\n').filter(l=>!l.startsWith('#')).join('\n');
  const a=strip('a-title-turn-moves-the-frame-when-moving-the-content-would-flatten-chords');
  const b=strip('a-two-by-two-solid-block-prototype-inside-a-canton');
  const pre=(t:string)=>autoLayout(parse(t)).alternatives.find(c=>!(c.revisions??[]).includes('direct-lines'))!;
  const one=pre(a),two=pre(b);
  const part=(t:string,k:string)=>t.match(new RegExp('^'+k+':\\n((?:  .*\\n?)*)','m'))![1]!;
  const net=makeNetwork(parse(['portograph: 2','profile: network','groups:',part(a,'groups')+part(b,'groups')+'nodes:',
    part(a,'nodes')+part(b,'nodes')+'links:',part(a,'links')+part(b,'links')].join('\n')));
  const dx=one.drawing.canvas.x+one.drawing.canvas.w-two.drawing.canvas.x+40,n=one.drawing.links.length;
  const mv=<T extends {x:number}>(r:T):T=>({...r,x:r.x+dx});
  const pin=(id:string)=>id.replace(/:(\d+):/,(_,k:string)=>':'+(Number(k)+n)+':');
  const rank=new Map(net.items.map((b,i)=>[b.id,i]));
  const items=[...one.drawing.items,...two.drawing.items.map(b=>({...mv(b),titleBox:mv(b.titleBox)}))]
    .sort((p,q)=>rank.get(p.id)!-rank.get(q.id)!);
  const pins=[...one.drawing.pins,...two.drawing.pins.map(p=>({...mv(p),id:pin(p.id)}))];
  const links=[...one.drawing.links,...two.drawing.links.map(w=>({...w,from:pin(w.from),to:pin(w.to),
    points:w.points.map(p=>({x:p.x+dx,y:p.y})),...(w.labelBox?{labelBox:mv(w.labelBox)}:{})}))];
  const drawing=compose(net,{items,pins},links),{errors,metrics}=evaluate(net,drawing);
  expect(errors).toEqual([]);
  const ranked=[{...one,drawing,metrics,selectionCost:metrics.cost}];
  expect(directLines(net,ranked,[]).titlesTurned).toBe(2);
  const out=ranked[0]!.drawing,at=(x:Drawing,id:string)=>x.items.find(b=>b.id===id)!;
  // Form 2 for Leaves: its frame moved, its nodes did not.
  expect(at(out,'leaves').y).toBeGreaterThan(at(drawing,'leaves').y);
  expect(at(out,'L1').y).toBe(at(drawing,'L1').y);
  // Form 1 for upper: its frame stayed, its content moved, its canton did not grow.
  expect(at(out,'upper').y).toBe(at(drawing,'upper').y);
  expect(at(out,'hub0').y).not.toBe(at(drawing,'hub0').y);
  expect(at(out,'domain').h).toBe(at(drawing,'domain').h);
});

it('screens only the chords of a copy: a bent link that a title turn carried is not a chord',()=>{
  // A bent link from a to b around m: the straight line between its ends would cross m.
  const box=(id:string,x:number)=>({id,kind:'node',x,y:0,w:40,h:40,title:{text:id}}) as unknown as Body;
  const pin=(id:string,owner:string,x:number,y:number)=>({id,owner,x:x-3,y:y-3,w:6,h:6,side:'S',kind:'anonymous',active:true});
  const d={items:[box('a',0),box('m',100),box('b',200)],
    pins:[pin('a:0:from','a',20,40),pin('b:0:to','b',220,40)],
    links:[{id:'a~b',from:'a:0:from',to:'b:0:to',primary:false,points:[{x:20,y:40},{x:20,y:80},{x:220,y:80},{x:220,y:40}]}]} as unknown as Drawing;
  expect(blocked(d,new Set(['a~b']))).toBe(false);
  // The same ends as a chord pass through m.
  expect(blocked({...d,links:[{...d.links[0]!,points:[{x:20,y:40},{x:220,y:40}]}]},new Set(['a~b']))).toBe(true);
});

it('tries a copy once per batch, also when the batch widens to the straight links',()=>{
  const doc=parse(['portograph: 2','groups:','  g: {}','  h: {}','nodes:','  a: { group: g, ports: [s] }','  b: { group: h, ports: [n] }',
    '  p: { group: g, ports: [s] }','  q: { group: h, ports: [n] }','links:','  - [a.s, b.n]','  - [p.s, q.n]',''].join('\n'));
  const net=makeNetwork(doc),base=autoLayout(doc).alternatives[0]!;
  // Give a.s~b.n a bump: the batch straightens it. Each named port has one
  // link, so a seating may move it on its face: the fixed seats, the centred
  // seats of the bent link, and the centred seats of both links (the widened
  // batch) are three copies; the other eight seatings repeat one of them.
  const w=base.drawing.links.find(l=>l.id==='a.s~b.n')!,s=w.points[0]!,e=w.points.at(-1)!;
  const m=(s.x+e.x)/2,k=Math.sign(e.x-s.x)*10;
  expect(s.y).toBe(e.y);
  const bump={...w,points:[s,{x:m-k,y:s.y},{x:m-k,y:s.y-30},{x:m+k,y:s.y-30},{x:m+k,y:s.y},e]};
  const drawing={...base.drawing,links:base.drawing.links.map(l=>l.id===w.id?bump:l)},{errors,metrics}=evaluate(net,drawing);
  expect(errors).toEqual([]);
  const work=directLines(net,[{...base,drawing,metrics}],[]);
  expect(work).toMatchObject({attempts:3,repeated:8,changed:1});
});

it('turns titles that need each other together, in the first form, before each decides alone',()=>{
  // Turned alone, A moves a0 under a chord to q0; with Q turned too, both pass.
  const {recommended,alternatives,work}=autoLayout(read('overlay-links-reorder-an-indifferent-tier'));
  const before=alternatives.find(c=>!(c.revisions??[]).includes('direct-lines'))!.drawing,d=recommended.drawing;
  expect(work!.direct!.titlesTurned).toBe(2);
  for(const id of ['A','Q']) expect(d.items.find(b=>b.id===id)!.y).toBe(before.items.find(b=>b.id===id)!.y);
  expect(d.canvas).toEqual(before.canvas);
});
