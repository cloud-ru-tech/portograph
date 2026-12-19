import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parse } from '../src/input.js';
import { autoLayout } from '../src/auto/index.js';
import { crossingSine, sizeUnit } from '../src/auto/evaluate.js';
import { makeNetwork } from '../src/auto/network.js';
import { detourGraph, routeLength } from '../src/auto/detour-graph.js';
import { detourScene } from '../src/auto/detour-scene.js';
import { graphWork } from '../src/auto/detour.js';
import { exposure, rimStrip } from '../src/auto/frame-routes.js';
import { routeSpace } from '../src/auto/detour-graph.js';
import { linkUnits } from '../src/auto/direct-lines.js';
import { frameGap } from '../src/auto/frames.js';
import { seatChords, seatLinks } from '../src/auto/block-chords.js';
import { center, sizeOnFace } from '../src/auto/place.js';
import type { Body, Drawing, Face, Network, Pin, Terminal, Wire } from '../src/auto/types.js';

// Hand-built drawings: the seat rule alone, with no placement or routing.
const body=(id:string,x:number,y:number,w=80,h=40):Body=>
  ({id,kind:'node',x,y,w,h,title:{text:id,lines:[id],width:0,height:0,lineHeight:0},titleBox:{x,y,w:0,h:0}} as unknown as Body);
function pin(id:string,owner:Body,side:Face,at:number,kind:Pin['kind']='anonymous',w=6,h=6):Terminal {
  const row=side==='N'||side==='S';
  const x=row?at-w/2:owner.x+(side==='E'?owner.w:0)-w/2;
  const y=row?owner.y+(side==='S'?owner.h:0)-h/2:at-h/2;
  return {id,owner:owner.id,kind,active:true,side,x,y,w,h};
}
const wire=(id:string,from:Terminal,to:Terminal,points=[center(from),center(to)]):Wire=>({id,from:from.id,to:to.id,primary:false,points});
const drawing=(items:Body[],pins:Terminal[],links:Wire[]):Drawing=>
  ({items,pins,links,canvas:{x:0,y:0,w:1000,h:1000}});

it('seats a new chord end on the side of a fixed end that its link leaves toward, not in the sweep direction',()=>{
  // hub at the top; under stands straight below it, west below and to the left.
  const hub=body('hub',200,0),under=body('under',200,200),west=body('west',0,200);
  const down=pin('hub.down',hub,'S',240),up=pin('under.up',under,'N',240);
  const a=pin('hub.west',hub,'W',20),b=pin('west.n',west,'N',40);
  const d=drawing([hub,under,west],[down,up,a,b],[
    wire('hub~under',down,up),
    // A bent route that the chord replaces.
    wire('hub~west',a,b,[center(a),{x:40,y:20},center(b)]),
  ]);
  const seated=seatChords(d,['hub~west'],new Set(['hub~west']),'y')!;
  const end=seated.pins.find(p=>p.id==='hub.west')!;
  expect(end.side).toBe('S');
  // The face centre (240) is taken; the end stands left of the straight end.
  expect(center(end).x).toBeLessThan(240);
  // Two links of one node do not cross at it.
  const chord=seated.links.find(w=>w.id==='hub~west')!;
  expect(chord.points).toHaveLength(2);
  expect(center(end).x+6/2).toBeLessThan(down.x);

  // The same face with the far body on the right: the end stands right of it.
  const east=body('east',400,200),c=pin('east.n',east,'N',440);
  const mirrored=drawing([hub,under,east],[down,up,{...a,id:'hub.east'},c],[
    wire('hub~under',down,up),wire('hub~east',{...a,id:'hub.east'},c,[center(a),{x:440,y:20},center(c)]),
  ]);
  const right=seatChords(mirrored,['hub~east'],new Set(['hub~east']),'y')!.pins.find(p=>p.id==='hub.east')!;
  expect(right.side).toBe('S');
  expect(center(right).x).toBeGreaterThan(down.x+down.w);
});

it('passes an idle terminal in the sweep, as before: it has no direction',()=>{
  const hub=body('hub',200,0),west=body('west',0,200);
  const idle={...pin('hub.idle',hub,'S',240,'named',8,8),active:false};
  const a=pin('hub.west',hub,'W',20),b=pin('west.n',west,'N',40);
  const d=drawing([hub,west],[idle,a,b],[wire('hub~west',a,b,[center(a),{x:40,y:20},center(b)])]);
  const end=seatChords(d,['hub~west'],new Set(['hub~west']),'y')!.pins.find(p=>p.id==='hub.west')!;
  expect(center(end).x).toBeGreaterThan(idle.x+idle.w);
});

it('puts one end on a side face and the other on a top or bottom face for two bodies apart on both axes',()=>{
  const u=body('u',0,0),v=body('v',300,200),near=body('n',0,300);
  const a=pin('u.a',u,'S',40),b=pin('v.b',v,'N',340);
  const p=pin('n.p',near,'N',40),q=pin('u.q',u,'W',20);
  const d=drawing([u,v,near],[a,b,p,q],[wire('u~v',a,b,[center(a),{x:40,y:220},center(b)]),wire('n~u',p,q,[center(p),{x:-20,y:320},{x:-20,y:20},center(q)])]);
  const sides=(axis:'xy'|'yx',id:string)=>{
    const s=seatChords(d,[id],new Set([id]),axis)!;
    const w=s.links.find(l=>l.id===id)!;
    return [w.from,w.to].map(t=>s.pins.find(x=>x.id===t)!.side);
  };
  expect(sides('xy','u~v')).toEqual(['E','N']);
  expect(sides('yx','u~v')).toEqual(['S','W']);
  // Bodies that overlap on one axis keep one axis for both ends, as `near`.
  expect(sides('xy','n~u')).toEqual(sides('yx','n~u'));
  expect(sides('xy','n~u')).toEqual(['N','S']);
});

it('moves a named end to another face only when the caller gives the port sizes',()=>{
  const u=body('u',0,0,120,60),v=body('v',300,200);
  const label={text:'et1',font:9,weight:400 as const,w:20,h:9,lineHeight:9};
  const port:Pin={id:'u.et1',owner:'u',kind:'named',active:true,label,w:30,h:14};
  const a={...pin('u.et1',u,'W',30,'named',30,14),label},b=pin('v.b',v,'W',220);
  const d=drawing([u,v],[a,b],[wire('u~v',a,b,[center(a),{x:-20,y:30},{x:-20,y:220},center(b)])]);
  // Without sizes the named end keeps its face, so a seat on S fails.
  expect(seatChords(d,['u~v'],new Set(['u~v']),'yx')).toBeUndefined();
  const net={items:[],pins:[port],links:[],peers:[]} as Network;
  // An upright drawing: a port on S keeps its upright size.
  const seated=seatChords(d,['u~v'],new Set(['u~v']),'yx',{net,outward:false})!;
  const end=seated.pins.find(p=>p.id==='u.et1')!;
  expect(end.side).toBe('S');
  expect({w:end.w,h:end.h}).toEqual({w:sizeOnFace(port,'S').w,h:sizeOnFace(port,'S').h});
  expect(end.textRotation).toBeUndefined();
  // An outward candidate turns the label on a top or bottom face.
  const turned=seatChords(d,['u~v'],new Set(['u~v']),'yx',{net,outward:true})!.pins.find(p=>p.id==='u.et1')!;
  expect(turned).toMatchObject({side:'S',textRotation:-90,w:sizeOnFace(port,'S',true).w,h:sizeOnFace(port,'S',true).h});
  // A named port that two links share keeps its seat.
  const c=pin('v.c',v,'N',320);
  const shared=drawing([u,v],[a,b,c],[...d.links,wire('u~v@2',a,c,[center(a),{x:-20,y:30},{x:-20,y:180},{x:320,y:180},center(c)])]);
  expect(seatChords(shared,['u~v'],new Set(['u~v']),'yx',{net,outward:false})).toBeUndefined();
});

const sheet=(name:string)=>parse(readFileSync('goldens/synthetic/'+name+'.yaml','utf8'));
const crossings=(a:Wire,b:Wire)=>{
  let n=0;
  for(let i=1;i<a.points.length;i++) for(let j=1;j<b.points.length;j++) {
    if(crossingSine(a.points[i-1]!,a.points[i]!,b.points[j-1]!,b.points[j]!)) n++;
  }
  return n;
};

it('draws the two links of sink-b apart: the chord to mid-a never crosses the straight link to mid-d',()=>{
  for(const name of ['two-links-of-one-node-do-not-cross-at-its-face','two-links-of-one-node-do-not-cross-at-its-face-reversed']) {
    const {recommended}=autoLayout(sheet(name)),links=new Map(recommended.drawing.links.map(w=>[w.id,w]));
    const chord=links.get('mid-a~sink-b')!,straight=links.get('mid-d~sink-b')!;
    expect(recommended.revisions).toContain('direct-lines');
    expect(chord.points).toHaveLength(2);
    expect(crossings(chord,straight)).toBe(0);
  }
});

it('moves a named end along its face so that its link becomes a chord',()=>{
  for(const name of ['a-named-end-moves-to-the-place-its-chord-leaves-from','a-named-end-moves-to-the-place-its-chord-leaves-from-reversed']) {
    const {recommended}=autoLayout(sheet(name));
    const w=recommended.drawing.links.find(l=>l.id==='spine-2.et15~tip-72.et02')!;
    expect(w.points).toHaveLength(2);
    const end=recommended.drawing.pins.find(p=>p.id===w.from)!;
    expect(end.kind).toBe('named');
    // The end stands below the idle ports of its face, toward tip-72.
    const idle=recommended.drawing.pins.filter(p=>p.owner===end.owner && p.side===end.side && !p.active);
    expect(idle.length).toBeGreaterThan(0);
    for(const p of idle) expect(end.y).toBeGreaterThan(p.y);
  }
});

it('keeps the whole box of a moved named end on its face, not only its centre',()=>{
  // A port 50 px wide on a bottom face 100 px wide: its centre stays 25 px from each corner.
  const u=body('u',0,0,100,60),v=body('v',300,200);
  const label={text:'uplink',font:9,weight:400 as const,w:40,h:9,lineHeight:9};
  const port:Pin={id:'u.up',owner:'u',kind:'named',active:true,label,w:50,h:14};
  const a={...pin('u.up',u,'W',30,'named',50,14),label},b=pin('v.b',v,'W',220);
  const d=drawing([u,v],[a,b],[wire('u~v',a,b,[center(a),{x:-30,y:30},{x:-30,y:220},center(b)])]);
  const net={items:[],pins:[port],links:[],peers:[]} as Network;
  const end=seatChords(d,['u~v'],new Set(['u~v']),'yx',{net,outward:false})!.pins.find(p=>p.id==='u.up')!;
  expect(end).toMatchObject({side:'S',x:25,w:50});
  // An idle port at the face centre pushes the seat right, to x 82: its box
  // would leave the face (it needs its centre at 75 or less), so there is no seat.
  const idle={...pin('u.idle',u,'S',50,'named',8,8),active:false};
  expect(seatChords({...d,pins:[...d.pins,idle]},['u~v'],new Set(['u~v']),'yx',{net,outward:false})).toBeUndefined();
});

it('seats the other chords of a face again when the order of its links leaves a new chord no room',()=>{
  // leaf has one straight chord to mid at the bottom of its east face; the
  // new chord to low (further down) must stand below it, and there is no room.
  const leaf=body('leaf',0,0,80,40),mid=body('mid',300,30),low=body('low',300,300);
  const old=pin('leaf.mid',leaf,'E',32),m=pin('mid.w',mid,'W',50);
  const a=pin('leaf.low',leaf,'N',40),b=pin('low.w',low,'W',320);
  const d=drawing([leaf,mid,low],[old,m,a,b],[
    wire('leaf~mid',old,m),wire('leaf~low',a,b,[center(a),{x:40,y:-20},{x:200,y:-20},{x:200,y:320},center(b)]),
  ]);
  const net={items:[],pins:[],links:[],peers:[]} as Network;
  // Without `net` (block chords) the seat fails as before.
  expect(seatChords(d,['leaf~low'],new Set(['leaf~low']),'x')).toBeUndefined();
  const seated=seatChords(d,['leaf~low'],new Set(['leaf~low']),'x',{net,outward:false})!;
  const at=(id:string)=>center(seated.pins.find(p=>p.id===id)!);
  expect(seated.pins.find(p=>p.id==='leaf.low')!.side).toBe('E');
  // Both ends stand on the face in the order of their far bodies, and the old link is still a chord.
  expect(at('leaf.mid').y).toBeLessThan(at('leaf.low').y);
  const moved=seated.links.find(w=>w.id==='leaf~mid')!;
  expect(moved.points).toEqual([at('leaf.mid'),center(m)]);
  // The chord seated again is reported, so direct lines turns titles and places labels for it too.
  expect(seatLinks(d,['leaf~low'],new Set(['leaf~low']),'x',{net,outward:false})!.released).toEqual(new Set(['leaf~mid']));
});

// Review round 4: the order of the ends of a face (BLOCK-1, FIX-3, FIX-5).
const cross=(a:Wire,b:Wire)=>crossings(a,b);

it('orders a new seat by the direction of a fixed end from that end, not from the body centre (off-centre straight wire)',()=>{
  // A wide body; the fixed end stands at x 30 and goes straight down; the far body is right of it.
  const hub=body('hub',0,0,200,40),deep=body('deep',10,360),far=body('far',40,80);
  const t=pin('hub.t',hub,'S',30),u=pin('deep.n',deep,'N',30);
  const a=pin('hub.a',hub,'W',20),b=pin('far.w',far,'W',100);
  const d=drawing([hub,deep,far],[t,u,a,b],[wire('hub~deep',t,u),wire('hub~far',a,b,[center(a),{x:-20,y:20},{x:-20,y:100},center(b)])]);
  const seated=seatChords(d,['hub~far'],new Set(['hub~far']),'y')!;
  const end=center(seated.pins.find(p=>p.id==='hub.a')!);
  expect(end.x).toBeGreaterThan(t.x+t.w);
  const links=new Map(seated.links.map(w=>[w.id,w]));
  expect(cross(links.get('hub~far')!,links.get('hub~deep')!)).toBe(0);
});

it('orders a new seat by the direction of a fixed end from that end, also when its bent route turns toward the body centre',()=>{
  // The fixed end at x 275 turns left to x 265 15 px below the face; the far body is right of the end.
  const hub=body('hub',200,0,100,40),far=body('far',270,200,40,40),deep=body('deep',225,300);
  const t=pin('hub.t',hub,'S',275),u=pin('deep.n',deep,'N',265);
  const a=pin('hub.a',hub,'E',20),b=pin('far.e',far,'E',220);
  const d=drawing([hub,far,deep],[t,u,a,b],[
    wire('hub~deep',t,u,[center(t),{x:275,y:55},{x:265,y:55},center(u)]),
    wire('hub~far',a,b,[center(a),{x:330,y:20},{x:330,y:220},center(b)]),
  ]);
  const seated=seatChords(d,['hub~far'],new Set(['hub~far']),'y')!;
  expect(center(seated.pins.find(p=>p.id==='hub.a')!).x).toBeGreaterThan(t.x+t.w);
  const links=new Map(seated.links.map(w=>[w.id,w]));
  expect(cross(links.get('hub~far')!,links.get('hub~deep')!)).toBe(0);
});

it('orders two new seats of one face by bearing, so a near and a far body at one coordinate along the face do not cross',()=>{
  const hub=body('hub',200,0),near=body('near',280,80),far=body('far',280,380);
  const a=pin('hub.a',hub,'E',10),p=pin('near.e',near,'E',100);
  const b=pin('hub.b',hub,'E',30),q=pin('far.e',far,'E',400);
  const d=drawing([hub,near,far],[a,p,b,q],[
    wire('hub~near',a,p,[center(a),{x:400,y:10},{x:400,y:100},center(p)]),
    wire('hub~far',b,q,[center(b),{x:420,y:30},{x:420,y:400},center(q)]),
  ]);
  const seated=seatChords(d,['hub~near','hub~far'],new Set(['hub~near','hub~far']),'y')!;
  const at=(id:string)=>center(seated.pins.find(x=>x.id===id)!);
  // The far body is more nearly straight below: its end stands left.
  expect(at('hub.b').x).toBeLessThan(at('hub.a').x);
  const links=new Map(seated.links.map(w=>[w.id,w]));
  expect(cross(links.get('hub~near')!,links.get('hub~far')!)).toBe(0);
});

it('passes a fixed end in the sweep when it leaves at the bearing of the far body within the bearing tolerance (a tie)',()=>{
  // The fixed end and the hub centre are at x 42.27; the far body centre is at
  // 42.269999999999996 (12.27 + 30 in doubles): one direction, 1 ULP apart.
  const hub=body('hub',2.27,0),far=body('far',12.27,200,60,40),deep=body('deep',2.27,400);
  const t=pin('hub.t',hub,'S',42.27,'anonymous',14,6),u=pin('deep.n',deep,'N',42.27,'anonymous',14,6);
  const a=pin('hub.a',hub,'W',20),b=pin('far.w',far,'W',220);
  expect(center(far).x).not.toBe(center(t).x);
  const d=drawing([hub,far,deep],[t,u,a,b],[
    wire('hub~deep',t,u),
    wire('hub~far',a,b,[center(a),{x:-10,y:20},{x:-10,y:220},center(b)]),
  ]);
  const seated=seatChords(d,['hub~far'],new Set(['hub~far']),'y')!;
  // As for an idle end: the sweep passes the fixed end forward.
  expect(center(seated.pins.find(p=>p.id==='hub.a')!).x).toBeGreaterThanOrEqual(t.x+t.w);
});

it('passes a fixed end that two links share in the sweep: it has no one direction',()=>{
  const hub=body('hub',200,0),west=body('west',0,200),l=body('l',100,300),r=body('r',300,300);
  const t=pin('hub.t',hub,'S',240),p=pin('l.n',l,'N',140),q=pin('r.n',r,'N',340);
  const a=pin('hub.west',hub,'W',20),b=pin('west.n',west,'N',40);
  const d=drawing([hub,west,l,r],[t,p,q,a,b],[wire('hub~l',t,p),wire('hub~r',t,q),wire('hub~west',a,b,[center(a),{x:40,y:20},center(b)])]);
  // The far body is left of the shared end, yet the sweep passes the end forward.
  const end=seatChords(d,['hub~west'],new Set(['hub~west']),'y')!.pins.find(x=>x.id==='hub.west')!;
  expect(center(end).x).toBeGreaterThan(t.x+t.w);
});

// Review round 4: chords seated again, port orientation, mixed faces (BLOCK-2, FIX-1, FIX-2, FIX-5).

it('re-seats a released chord toward its far end, which stays, not toward the far body centre',()=>{
  // u.old goes to the west end of a wide hub; the new chord to leaf must stand right of it.
  const u=body('u',200,0,80,40),hub=body('hub',200,200,300,40),leaf=body('leaf',260,200,40,40);
  const old=pin('u.old',u,'S',270),p1=pin('hub.p1',hub,'N',210,'named',6,6);
  const a=pin('u.a',u,'N',240),b=pin('leaf.n',leaf,'N',280);
  const d=drawing([u,hub,leaf],[old,p1,a,b],[
    wire('u~hub',old,p1),wire('u~leaf',a,b,[center(a),{x:240,y:-20},{x:320,y:-20},{x:320,y:180},{x:280,y:180},center(b)]),
  ]);
  const net={items:[],pins:[],links:[],peers:[]} as Network;
  const seated=seatChords(d,['u~leaf'],new Set(['u~leaf']),'y',{net,outward:false})!;
  const links=new Map(seated.links.map(w=>[w.id,w]));
  expect(links.get('u~hub')!.points).toHaveLength(2);
  expect(cross(links.get('u~hub')!,links.get('u~leaf')!)).toBe(0);
});

it('releases only chords between two nodes with no fan end: frame links and fan links keep their routes',()=>{
  const leaf=body('leaf',0,0,80,40),mid=body('mid',300,30),low=body('low',300,300);
  const frame={...body('frame',280,10,140,100),kind:'group'} as Body;
  const old=pin('leaf.mid',leaf,'E',32),m=pin('frame.w',frame,'W',50);
  const a=pin('leaf.low',leaf,'N',40),b=pin('low.w',low,'W',320);
  const links=[wire('leaf~frame',old,m),wire('leaf~low',a,b,[center(a),{x:40,y:-20},{x:200,y:-20},{x:200,y:320},center(b)])];
  const net={items:[],pins:[],links:[],peers:[]} as Network;
  expect(seatChords(drawing([leaf,frame,low],[old,m,a,b],links),['leaf~low'],new Set(['leaf~low']),'x',{net,outward:false})).toBeUndefined();
  const fan:Terminal={...pin('mid.w',mid,'W',50),fan:1};
  expect(seatChords(drawing([leaf,mid,low],[old,fan,a,b],[wire('leaf~mid',old,fan),links[1]!]),['leaf~low'],new Set(['leaf~low']),'x',{net,outward:false})).toBeUndefined();
});

it('puts parallel companions on the same faces under xy and yx, whatever the direction of each link',()=>{
  const u=body('u',0,0),v=body('v',300,200);
  const a1=pin('u.1',u,'W',10),b1=pin('v.1',v,'W',210),a2=pin('u.2',u,'W',30),b2=pin('v.2',v,'W',230);
  const d=drawing([u,v],[a1,b1,a2,b2],[
    wire('u~v',a1,b1,[center(a1),{x:-20,y:10},{x:-20,y:210},center(b1)]),
    wire('v~u',b2,a2,[center(b2),{x:-30,y:230},{x:-30,y:30},center(a2)]),
  ]);
  for(const axis of ['xy','yx'] as const) {
    const s=seatChords(d,['u~v','v~u'],new Set(['u~v','v~u']),axis)!;
    const side=(id:string)=>s.pins.find(p=>p.id===id)!.side;
    expect(side('u.1')).toBe(side('u.2'));
    expect(side('v.1')).toBe(side('v.2'));
  }
});

it('leaves the input drawing unchanged when a later face has no seat (a refused copy)',()=>{
  const u=body('u',0,0,100,60),v=body('v',300,200);
  const label={text:'uplink',font:9,weight:400 as const,w:40,h:9,lineHeight:9};
  const port:Pin={id:'u.up',owner:'u',kind:'named',active:true,label,w:50,h:14};
  const a={...pin('u.up',u,'W',30,'named',50,14),label},b=pin('v.b',v,'N',340);
  // Idle ports fill the west face of v from 208 to 232: no seat there.
  const full=[212,220,228].map((y,i)=>({...pin('v.idle'+i,v,'W',y,'named',8,8),active:false}));
  const net={items:[],pins:[port],links:[],peers:[]} as Network;
  const d=drawing([u,v],[a,b,...full],[wire('u~v',a,b,[center(a),{x:-30,y:30},{x:-30,y:180},{x:340,y:180},center(b)])]);
  const before=JSON.stringify(d);
  // u.S comes first and takes the turned port (add() resizes it); v.W then fails.
  expect(seatChords(d,['u~v'],new Set(['u~v']),'yx',{net,outward:true})).toBeUndefined();
  expect(JSON.stringify(d)).toBe(before);
  // Without the idle ports the same call succeeds, so the refusal comes from v.W.
  expect(seatChords({...d,pins:[a,b]},['u~v'],new Set(['u~v']),'yx',{net,outward:true})).toBeDefined();
});

it('takes the port orientation of the candidate for a moved named end, not a guess from the other ports',()=>{
  // No port of this drawing is turned, but the candidate is outward.
  const u=body('u',0,0,120,60),v=body('v',300,200);
  const label={text:'et1',font:9,weight:400 as const,w:20,h:9,lineHeight:9};
  const port:Pin={id:'u.et1',owner:'u',kind:'named',active:true,label,w:30,h:14};
  const a={...pin('u.et1',u,'W',30,'named',30,14),label},b=pin('v.b',v,'W',220);
  const d=drawing([u,v],[a,b],[wire('u~v',a,b,[center(a),{x:-20,y:30},{x:-20,y:220},center(b)])]);
  const net={items:[],pins:[port],links:[],peers:[]} as Network;
  const end=seatChords(d,['u~v'],new Set(['u~v']),'yx',{net,outward:true})!.pins.find(p=>p.id==='u.et1')!;
  expect(end).toMatchObject({side:'S',textRotation:-90,w:sizeOnFace(port,'S',true).w,h:sizeOnFace(port,'S',true).h});
});

// Review round 5 (NEW-2).
it('does not seat an old chord again when its far end stands on a face where an end moves',()=>{
  // As the release test, but src~mid moves an end onto the west face of mid,
  // where the far end of leaf~mid stands: leaf~mid keeps its seat, so leaf has no room.
  const leaf=body('leaf',0,0,80,40),mid=body('mid',300,30),low=body('low',300,300),src=body('src',150,200);
  const old=pin('leaf.mid',leaf,'E',32),m=pin('mid.w',mid,'W',50);
  const a=pin('leaf.low',leaf,'N',40),b=pin('low.w',low,'W',320);
  const c=pin('src.s',src,'S',190),e=pin('mid.n',mid,'N',340);
  const d=drawing([leaf,mid,low,src],[old,m,a,b,c,e],[
    wire('leaf~mid',old,m),wire('leaf~low',a,b,[center(a),{x:40,y:-20},{x:200,y:-20},{x:200,y:320},center(b)]),
    wire('src~mid',c,e,[center(c),{x:190,y:260},{x:260,y:260},{x:260,y:10},{x:340,y:10},center(e)]),
  ]);
  const net={items:[],pins:[],links:[],peers:[]} as Network;
  // Alone, leaf~low seats leaf~mid again (the release test).
  expect(seatLinks({...d,links:d.links.slice(0,2),pins:[old,m,a,b],items:[leaf,mid,low]},['leaf~low'],new Set(['leaf~low']),'x',{net,outward:false})!.released).toEqual(new Set(['leaf~mid']));
  expect(seatChords(d,['leaf~low','src~mid'],new Set(['leaf~low','src~mid']),'x',{net,outward:false})).toBeUndefined();
});

// Review round 5 (NEW-1).
it('orders the new ends of a face the same way whatever the member order, also for bearings within the tolerance of each other',()=>{
  // Three far bodies 3e-7 px apart, 500 px below: bearings 0, 6e-10 and 1.2e-9 rad.
  // Neighbours are within bearingTolerance, the outer two are not.
  const hub=body('hub',0,0);
  const fars=[0,3e-7,6e-7].map((dx,i)=>body('f'+i,dx,500));
  const ends=fars.map((f,i)=>pin('hub.'+i,hub,'W',10+10*i));
  const tips=fars.map((f,i)=>pin('f'+i+'.w',f,'W',520));
  const links=fars.map((f,i)=>wire('hub~f'+i,ends[i]!,tips[i]!,[center(ends[i]!),{x:-20-5*i,y:10+10*i},{x:-20-5*i,y:520},center(tips[i]!)]));
  const d=drawing([hub,...fars],[...ends,...tips],links);
  const order=(ids:string[])=>{
    const s=seatChords(d,ids,new Set(ids),'y')!;
    return [...s.pins].filter(p=>p.owner==='hub').sort((p,q)=>p.x-q.x).map(p=>p.id).join(' ');
  };
  const ids=links.map(w=>w.id);
  const first=order(ids);
  for(const perm of [[2,1,0],[1,2,0],[0,2,1],[2,0,1],[1,0,2]]) expect(order(perm.map(i=>ids[i]!))).toBe(first);
});

it('retries a link that stays bent with the detour search, and counts the retry apart from the chord trials',()=>{
  const doc=sheet('three-continents'),{recommended,work}=autoLayout(doc);
  const bentWork=work!.direct!.bent;
  // Every link still bent after the chords is a candidate, at most six.
  expect(bentWork.selected).toBeGreaterThan(0);
  expect(bentWork.selected).toBeLessThanOrEqual(6);
  expect(bentWork.checked).toBeGreaterThanOrEqual(1);
  expect(bentWork.probes).toBeGreaterThan(0);
  // The retry takes the shortest bent route of t2-2~loc-b-gw (route 1).
  expect(bentWork.changed).toBe(1);
  const w=recommended.drawing.links.find(l=>l.id==='t2-2~loc-b-gw')!;
  expect(w.points.length).toBeGreaterThan(2);
  // The search can close a site: the second route does not use the bends of the first.
  const net=makeNetwork(doc),unit=sizeUnit(net),scene=detourScene(recommended.drawing,net);
  const search=detourGraph(recommended.drawing,w,unit,scene)!;
  const first=search(graphWork(200_000),routeLength(w),false)!;
  const shut=new Set(first.points.slice(1,-1).map(p=>p.x+','+p.y));
  // On this drawing the link already runs on its shortest route, so with its
  // bends shut a second route may not exist; any route found avoids them.
  const second=search(graphWork(200_000),routeLength(w),false,shut);
  for(const p of second?.points.slice(1,-1) ?? []) expect(shut.has(p.x+','+p.y)).toBe(false);
});

// Round 6: route 1 (the owner's pick) for the link of Top 2.2 to Gateway B.
it('gives a link that stays bent its shortest bent route past a frame corner, with a first bend beside a link of its own node',()=>{
  // The only corpus sheets that hold the case: three-continents and its twin with Top 3 first.
  for(const name of ['three-continents','three-continents-top-3-first']) {
    const doc=sheet(name),{recommended}=autoLayout(doc),d=recommended.drawing;
    const w=d.links.find(l=>l.id==='t2-2~loc-b-gw')!,pins=new Map(d.pins.map(p=>[p.id,p]));
    // Down off the bottom of Top 2.2, into the east face of Gateway B, three bends.
    expect([pins.get(w.from)!.side,pins.get(w.to)!.side]).toEqual(['S','E']);
    expect(w.points).toHaveLength(4);
    // The first bend stands beside the link of Top 2.2 to Gateway A1 and is not crowded.
    expect(recommended.metrics.crowdedBends).toBe(0);
    // No run along the rim of the MPLS frame.
    const mpls=d.items.find(b=>b.id==='mpls')!;
    expect(w.points.slice(1).reduce((sum,b,i)=>sum+exposure(w.points[i]!,b,mpls),0)).toBe(0);
  }
});

it('offers corner sites of a frame outside its rim strip',()=>{
  const doc=sheet('three-continents'),{recommended}=autoLayout(doc),d=recommended.drawing,net=makeNetwork(doc);
  const w=d.links.find(l=>l.id==='t2-2~loc-b-gw')!;
  const space=routeSpace(w,detourScene(d,net))!;
  const frames=d.items.filter(b=>b.kind==='group');
  const sites=[...space.frameSites(sizeUnit(net),false)];
  expect(sites.length).toBeGreaterThan(0);
  for(const p of sites) {
    // Each site is a corner of one frame, at least rimStrip out on both axes.
    const f=frames.find(r=>[r.x,r.x+r.w].some(x=>Math.abs(Math.abs(p.x-x)-Math.max(frameGap,rimStrip))<1e-9) &&
      [r.y,r.y+r.h].some(y=>Math.abs(Math.abs(p.y-y)-Math.max(frameGap,rimStrip))<1e-9))!;
    expect(f).toBeDefined();
  }
});

// Round 7 (FIX-2): the lone-unit rule reads the one unit definition.
it('keeps a link out of the bent retry when its parallel companion has a fan end and cannot change',()=>{
  // w1 and w2 join the same two nodes; w2 ends on a shared fan port, so it is
  // not eligible for direct lines. Its unit for the chords is w1 alone, but
  // w1 is not alone: its companion binds it.
  const rank=new Map([['w1',0],['w2',1],['w3',2]]);
  const {units,alone}=linkUnits(['w1','w3'],[['w1','w2']],new Set(['w1','w3']),rank);
  expect([...units.values()]).toEqual([['w1'],['w3']]);
  expect(alone('w1')).toBe(false);
  expect(alone('w3')).toBe(true);
});

// Round 7 (FIX-3, FIX-4): the second search after a crowded refusal, and the wire limit.
it('searches a crowded refusal once more with its crowded bends closed, and says when the wire limit cut the list',()=>{
  const {work}=autoLayout(sheet('three-canton-groups-close-up-to-a-band-gap'));
  const b=work!.direct!.bent;
  // Two first routes had crowded bends; one of the second searches gives a kept route.
  expect(b.reopened).toBe(2);
  expect(b.changed).toBe(3);
  // Six wires searched, more lone bent wires left: the limit cut the list (R4).
  expect(b.selected).toBe(6);
  expect(b.truncated).toBe(true);
  const short=autoLayout(sheet('a-short-lead-does-not-reverse-beside-its-port')).work!.direct!.bent;
  expect(short).toMatchObject({selected:2,truncated:false});
});
